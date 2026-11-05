import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Chat, ChatSummary, Project } from '../../shared/api.js';
import {
  readEvents,
  startTestServer,
  type TestServer,
} from '../../../tests/helpers/server.js';
import type { DataExport } from './data.js';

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

describe('data export and import', () => {
  it('round-trips chats and projects into another account', async () => {
    const project = await server.owner.json<Project>('/api/projects', {
      method: 'POST',
      json: { name: 'Work', instructions: 'Formal tone.' },
    });
    const chatId = randomUUID();
    await readEvents(
      await server.owner.request(`/api/chats/${chatId}/messages`, {
        method: 'POST',
        json: {
          message: {
            id: randomUUID(),
            role: 'user',
            parts: [{ type: 'text', text: 'Keep me' }],
          },
          parentId: null,
          model: { providerId, modelId: 'fake-model' },
          projectId: project.id,
          webSearch: false,
        },
      }),
    );

    const exported = await server.owner.json<DataExport>('/api/data/export');
    const member = await server.addMember('member');
    const result = await member.json('/api/data/import', {
      method: 'POST',
      json: exported,
    });

    expect(result).toEqual({ projects: 1, chats: 1 });
    const [imported] = await member.json<ChatSummary[]>('/api/chats');
    const chat = await member.json<Chat>(`/api/chats/${imported!.id}`);
    expect(chat.id).not.toBe(chatId);
    expect(chat.title).toBe('Keep me');
    expect(chat.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    const [memberProject] = await member.json<Project[]>('/api/projects');
    expect(memberProject).toMatchObject({
      name: 'Work',
      instructions: 'Formal tone.',
    });
    expect(chat.projectId).toBe(memberProject!.id);
    expect(await member.json('/api/chats/search?q=keep')).toHaveLength(1);
  });

  it('rejects files that are not BetterChat exports', async () => {
    const response = await server.owner.request('/api/data/import', {
      method: 'POST',
      json: { hello: 'world' },
    });
    expect(response.status).toBe(400);
  });
});
