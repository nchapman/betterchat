import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { users, sessions } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { DocumentService } from '../services/documents.js';
import { ConversationService } from '../spike/conversations.js';
import { SqliteConversationPersistence } from './persistence.js';
import { createApp } from '../app.js';
import { assembleContext } from '../../shared/context.js';
import {
  imageSourcesSchema,
  IMAGE_TOKEN_RESERVE,
} from '../../shared/images.js';

it('requires explicit consent, rejects foreign/non-image originals and permits clearing without consent in SQLite app', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vision-'));
  const database = openDatabase(dir);
  const owner = randomUUID();
  database.db
    .insert(users)
    .values({
      id: owner,
      username: owner,
      displayName: 'Vision',
      role: 'member',
      passwordHash: 'unused',
      createdAt: Date.now(),
    })
    .run();
  database.db
    .insert(sessions)
    .values({
      userId: owner,
      tokenHash: createHash('sha256').update(owner).digest('hex'),
      csrfToken: owner,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60000,
    })
    .run();
  let calls = 0;
  const chat = new ConversationService(
    async function* () {
      calls++;
      yield { type: 'text', text: 'answer' };
    },
    2000,
    new SqliteConversationPersistence(database.db),
  );
  const documents = new DocumentService(database.db);
  const app = createApp({
    serverId: database.serverId,
    chat,
    documents,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
  });
  const state = chat.create(owner);
  const post = (body: unknown) =>
    app.request(
      `http://localhost/api/v1/chat/conversations/${state.id}/images`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${owner}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      },
    );
  try {
    expect(
      (await post({ revision: 0, documentIds: [randomUUID()] })).status,
    ).toBe(400);
    expect(
      (await post({ revision: 0, documentIds: [randomUUID()], consent: false }))
        .status,
    ).toBe(400);
    expect(
      (await post({ revision: 0, documentIds: [randomUUID()], consent: true }))
        .status,
    ).toBe(409);
    expect(
      (
        await post({
          revision: 0,
          documentIds: Array.from({ length: 5 }, () => randomUUID()),
          consent: true,
        })
      ).status,
    ).toBe(400);
    const id = randomUUID();
    expect(
      (await post({ revision: 0, documentIds: [id, id], consent: true }))
        .status,
    ).toBe(400);
    expect(
      (await post({ revision: state.revision, documentIds: [] })).status,
    ).toBe(200);
    expect(chat.snapshot(state.id, owner).imageSources).toEqual([]);
    expect(calls).toBe(0);
  } finally {
    chat.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('reserves image tokens, excludes historical image evidence and prevents service text downgrade', () => {
  const source = {
    documentId: randomUUID(),
    name: 'photo.png',
    sha256: 'a'.repeat(64),
    bytes: 100,
    mediaType: 'image/png' as const,
  };
  expect(imageSourcesSchema.safeParse([source, source]).success).toBe(false);
  const chat = new ConversationService(async function* () {
    yield { type: 'text', text: 'answer' };
  });
  const state = chat.create();
  const selected = chat.updateImageSources(
    state.id,
    undefined as unknown as string,
    state.revision,
    [source],
  );
  const command = {
    action: 'send' as const,
    text: 'describe',
    requestId: randomUUID(),
    revision: selected.revision,
  };
  expect(() => chat.command(state.id, command)).toThrow(
    'matching prepared images',
  );
  expect(chat.snapshot(state.id).messages).toEqual([]);
  const context = assembleContext(
    {
      ...selected,
      messages: [{ id: randomUUID(), role: 'user', text: 'describe' }],
    },
    { instructions: '', model: '' },
  );
  expect(context.snapshot.estimatedImageTokens).toBe(IMAGE_TOKEN_RESERVE);
  expect(context.snapshot.estimatedInputTokens).toBeGreaterThan(
    IMAGE_TOKEN_RESERVE,
  );
  expect(context.messages[0]!.text).toContain('#source-image-1');
  const historical = assembleContext(
    {
      messages: [
        {
          id: randomUUID(),
          role: 'assistant',
          text: 'old',
          evidence: { imageSources: [source] },
        },
      ],
    },
    { instructions: '', model: '' },
  );
  expect(historical.snapshot.imageSources).toBeUndefined();
  chat.close();
});

it('sends sanitized JPEG file parts only on the last user turn and freezes metadata, not bytes', async () => {
  const { createServer } = await import('node:http');
  const { createCanvas } = await import('@napi-rs/canvas');
  const { normalizeVisionImages } =
    await import('../services/vision-normalizer.js');
  const { createGenerator } = await import('../spike/provider.js');
  const { exportConversation } = await import('../../shared/history.js');
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'A photo' }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('address');
  const chat = new ConversationService(
    createGenerator({
      baseURL: `http://127.0.0.1:${address.port}`,
      model: 'vision',
    }),
  );
  const wait = (id: string) =>
    new Promise<void>((resolve) => {
      const off = chat.subscribe(id, () => {
        if (chat.snapshot(id).run?.status !== 'running') {
          off();
          resolve();
        }
      });
    });
  try {
    const original = createCanvas(32, 16).toBuffer('image/png');
    const [normalized] = await normalizeVisionImages(
      [{ bytes: original, format: 'png' }],
      new AbortController().signal,
    );
    const source = {
      documentId: randomUUID(),
      name: 'photo.png',
      sha256: createHash('sha256').update(original).digest('hex'),
      bytes: original.length,
      mediaType: 'image/png' as const,
    };
    const state = chat.create();
    const selected = chat.updateImageSources(
      state.id,
      undefined as unknown as string,
      0,
      [source],
    );
    const images = [
      {
        data: normalized!.data,
        mediaType: 'image/jpeg' as const,
        source: {
          ...source,
          normalized: {
            sha256: createHash('sha256').update(normalized!.data).digest('hex'),
            bytes: normalized!.data.length,
            width: 32,
            height: 16,
          },
        },
      },
    ];
    const command = {
      action: 'send' as const,
      text: 'Describe',
      requestId: randomUUID(),
      revision: selected.revision,
      providerId: randomUUID(),
    };
    expect(() =>
      chat.command(
        state.id,
        command,
        undefined,
        {
          instructions: '',
          model: 'vision',
          parameters: { contextWindow: 2048, maxOutputTokens: 1 },
        },
        { images },
      ),
    ).toThrow('Estimated context');
    const done = wait(state.id);
    chat.command(state.id, command, undefined, undefined, { images });
    await done;
    const completed = chat.snapshot(state.id);
    expect(completed.run?.status).toBe('completed');
    const content = requests[0]!.messages.at(-1)!.content as {
      type: string;
      image_url?: { url: string };
    }[];
    expect(content[0]!.type).toBe('text');
    expect(content[1]!.image_url?.url).toMatch(/^data:image\/jpeg;base64,/);
    const jpeg = Buffer.from(
      content[1]!.image_url!.url.split(',')[1]!,
      'base64',
    );
    expect([...jpeg.subarray(0, 3)]).toEqual([255, 216, 255]);
    expect(jpeg.includes('Exif')).toBe(false);
    expect(
      requests[0]!.messages
        .slice(0, -1)
        .every((message) => typeof message.content === 'string'),
    ).toBe(true);
    expect(JSON.stringify(completed)).not.toContain('base64');
    expect(JSON.stringify(completed)).not.toContain(
      Buffer.from(normalized!.data).toString('base64'),
    );
    expect(
      completed.messages.at(-1)?.evidence?.imageSources?.[0]?.normalized,
    ).toMatchObject({ width: 32, height: 16 });
    expect(exportConversation(completed, 'text')).toContain('#source-image-1');
    expect(chat.commandResult(state.id, command)).toEqual(completed);
    expect(() =>
      chat.commandResult(state.id, { ...command, text: 'different' }),
    ).toThrow('Request ID');
    expect(() =>
      chat.command(
        state.id,
        { ...command, requestId: randomUUID() },
        undefined,
        undefined,
        { images },
      ),
    ).toThrow('Conversation changed');
    const cleared = chat.updateImageSources(
      state.id,
      undefined as unknown as string,
      completed.revision,
      [],
    );
    const next = wait(state.id);
    chat.command(state.id, {
      action: 'send',
      text: 'Now text only',
      requestId: randomUUID(),
      revision: cleared.revision,
    });
    await next;
    expect(
      requests[1]!.messages.every(
        (message) => typeof message.content === 'string',
      ),
    ).toBe(true);
    expect(chat.snapshot(state.id).run?.context?.imageSources).toBeUndefined();
  } finally {
    chat.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
