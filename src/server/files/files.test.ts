import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, FileInfo, Project } from '../../shared/api.js';
import {
  readEvents,
  startTestServer,
  type TestServer,
} from '../../../tests/helpers/server.js';
import { splitIntoChunks, toMatchQuery } from './files.js';

let server: TestServer;
let providerId: string;

beforeEach(async () => {
  server = await startTestServer();
  await server.setup();
  providerId = await server.addProvider();
});

afterEach(async () => {
  await server.close();
});

async function upload(
  name: string,
  content: BlobPart,
  type: string,
  projectId?: string,
  client = server.owner,
) {
  const form = new FormData();
  form.set('file', new File([content], name, { type }));
  if (projectId) form.set('projectId', projectId);
  return client.request('/api/files', { method: 'POST', body: form });
}

async function uploadOk(
  name: string,
  content: BlobPart,
  type: string,
  projectId?: string,
) {
  const response = await upload(name, content, type, projectId);
  expect(response.status).toBe(201);
  return (await response.json()) as FileInfo;
}

function attachmentMessage(text: string, file: FileInfo): ChatMessage {
  return {
    id: randomUUID(),
    role: 'user',
    parts: [
      {
        type: 'file',
        mediaType: file.mediaType,
        filename: file.name,
        url: `/api/files/${file.id}`,
      },
      { type: 'text', text },
    ],
  };
}

async function send(
  message: ChatMessage,
  projectId: string | null = null,
  modelId = 'fake-model',
) {
  const response = await server.owner.request(
    `/api/chats/${randomUUID()}/messages`,
    {
      method: 'POST',
      json: {
        message,
        parentId: null,
        model: { providerId, modelId },
        projectId,
        webSearch: false,
      },
    },
  );
  expect(response.status).toBe(200);
  await readEvents(response);
  return server.fake.requests.at(-1)!;
}

function imageWithText(text: string) {
  const canvas = createCanvas(600, 160);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, 600, 160);
  context.fillStyle = 'black';
  context.font = '48px sans-serif';
  context.fillText(text, 30, 100);
  return new Uint8Array(canvas.toBuffer('image/png'));
}

describe('uploads', () => {
  it('stores a file and serves it back to its owner only', async () => {
    const file = await uploadOk('notes.txt', 'Plain notes', 'text/plain');

    expect(file).toMatchObject({
      name: 'notes.txt',
      mediaType: 'text/plain',
      size: 11,
      hasText: true,
    });
    const download = await server.owner.request(`/api/files/${file.id}`);
    expect(await download.text()).toBe('Plain notes');
    const member = await server.addMember('member');
    expect((await member.request(`/api/files/${file.id}`)).status).toBe(404);
  });

  it('rejects binary files it cannot read', async () => {
    const response = await upload(
      'blob.bin',
      new Uint8Array([0, 159, 146, 150]),
      'application/octet-stream',
    );
    expect(response.status).toBe(415);
  });

  it('removes the stored file when deleted', async () => {
    const file = await uploadOk('gone.txt', 'Bye', 'text/plain');

    await server.owner.request(`/api/files/${file.id}`, { method: 'DELETE' });

    expect((await server.owner.request(`/api/files/${file.id}`)).status).toBe(
      404,
    );
    expect(existsSync(join(server.dataDir, 'files', file.id))).toBe(false);
  });

  it('reads text in images with OCR', { timeout: 30_000 }, async () => {
    // A committed fixture, because drawing text at test time depends on host
    // fonts and CI runners may not have any.
    const file = await uploadOk(
      'sign.png',
      readFileSync(
        new URL('../../../tests/fixtures/hello-world.png', import.meta.url),
      ),
      'image/png',
    );
    expect(file.hasText).toBe(true);

    const request = await send(attachmentMessage('What does it say?', file));

    expect(JSON.stringify(request.messages)).toMatch(/HELLO\s+WORLD/);
  });
});

describe('attachments in chats', () => {
  it('sends document text to the model', async () => {
    const file = await uploadOk(
      'report.md',
      '# Quarterly report\nRevenue grew.',
      'text/markdown',
    );

    const request = await send(attachmentMessage('Summarize', file));

    const content = JSON.stringify(request.messages.at(-1));
    expect(content).toContain('Revenue grew.');
    expect(content).toContain('report.md');
  });

  it('sends images to vision models as images', async () => {
    await server.owner.json('/api/models/settings', {
      method: 'PUT',
      json: {
        providerId,
        modelId: 'fake-vision',
        vision: true,
        tools: null,
        contextWindow: null,
      },
    });
    const file = await uploadOk('dot.png', imageWithText('.'), 'image/png');

    const request = await send(
      attachmentMessage('Look', file),
      null,
      'fake-vision',
    );

    const parts = request.messages.at(-1)!.content as {
      type: string;
      image_url?: { url: string };
    }[];
    expect(
      parts.find((part) => part.type === 'image_url')?.image_url?.url,
    ).toMatch(/^data:image\/png;base64,/);
  });

  it('sends only relevant passages of documents that are too long', async () => {
    await server.owner.json('/api/models/settings', {
      method: 'PUT',
      json: {
        providerId,
        modelId: 'fake-model',
        vision: null,
        tools: null,
        contextWindow: 4000,
      },
    });
    const filler = Array.from(
      { length: 60 },
      (_, index) => `Paragraph ${index} talks about weather.`,
    ).join('\n\n');
    const text = `${filler.repeat(3)}\n\nThe secret ingredient is cardamom.\n\n${filler.repeat(3)}`;
    const file = await uploadOk('long.txt', text, 'text/plain');

    const request = await send(
      attachmentMessage('What is the secret ingredient?', file),
    );

    const content = JSON.stringify(request.messages.at(-1));
    expect(content).toContain('cardamom');
    expect(content).toContain('too long to include');
    expect(content.length).toBeLessThan(text.length);
  });
});

describe('project knowledge', () => {
  it('adds project instructions and files to the system prompt', async () => {
    const project = await server.owner.json<Project>('/api/projects', {
      method: 'POST',
      json: { name: 'Garden', instructions: 'Answer like a gardener.' },
    });
    await uploadOk(
      'plants.txt',
      'Tomatoes need full sun.',
      'text/plain',
      project.id,
    );

    const request = await send(
      {
        id: randomUUID(),
        role: 'user',
        parts: [{ type: 'text', text: 'Where do tomatoes go?' }],
      },
      project.id,
    );

    const system = request.messages[0]!.content as string;
    expect(system).toContain('Answer like a gardener.');
    expect(system).toContain('Tomatoes need full sun.');
  });

  it('deletes project files with the project', async () => {
    const project = await server.owner.json<Project>('/api/projects', {
      method: 'POST',
      json: { name: 'Temp' },
    });
    const file = await uploadOk('a.txt', 'A', 'text/plain', project.id);
    expect(
      await server.owner.json(`/api/projects/${project.id}/files`),
    ).toHaveLength(1);

    await server.owner.request(`/api/projects/${project.id}`, {
      method: 'DELETE',
    });

    expect(existsSync(join(server.dataDir, 'files', file.id))).toBe(false);
  });
});

describe('text helpers', () => {
  it('splits text into passages at paragraph breaks', () => {
    const paragraph = 'x'.repeat(1000);
    expect(splitIntoChunks(`${paragraph}\n\n${paragraph}\n\nshort`)).toEqual([
      paragraph,
      `${paragraph}\n\nshort`,
    ]);
  });

  it('builds an any-word full-text query', () => {
    expect(toMatchQuery('What is the "secret" ingredient? is')).toBe(
      '"what" OR "the" OR "secret" OR "ingredient"',
    );
    expect(toMatchQuery('a ?')).toBe('');
  });
});
