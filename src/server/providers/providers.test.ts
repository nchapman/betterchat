import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModelList, Provider } from '../../shared/api.js';
import { FAKE_API_KEY } from '../../../tests/fixtures/fake-openai.js';
import {
  startTestServer,
  type TestServer,
} from '../../../tests/helpers/server.js';

let server: TestServer;

beforeEach(async () => {
  server = await startTestServer();
  await server.setup();
});

afterEach(async () => {
  await server.close();
});

describe('providers', () => {
  it('discovers models with default capabilities', async () => {
    const providerId = await server.addProvider();

    const list = await server.owner.json<ModelList>('/api/models');

    expect(list.errors).toEqual([]);
    expect(list.models.map((model) => model.id)).toEqual([
      'fake-model',
      'fake-vision',
    ]);
    expect(list.models[0]).toMatchObject({
      providerId,
      providerName: 'Fake',
      vision: false,
      tools: true,
      contextWindow: 32768,
    });
  });

  it('applies owner capability overrides', async () => {
    const providerId = await server.addProvider();
    await server.owner.json('/api/models/settings', {
      method: 'PUT',
      json: {
        providerId,
        modelId: 'fake-vision',
        vision: true,
        tools: false,
        contextWindow: 8000,
      },
    });

    const list = await server.owner.json<ModelList>('/api/models');

    expect(list.models[1]).toMatchObject({
      vision: true,
      tools: false,
      contextWindow: 8000,
      overrides: { vision: true, tools: false, contextWindow: 8000 },
    });
  });

  it('reports connections that fail', async () => {
    await server.owner.json('/api/providers', {
      method: 'POST',
      json: { name: 'Broken', baseUrl: server.fake.baseUrl, apiKey: 'wrong' },
    });

    const list = await server.owner.json<ModelList>('/api/models');

    expect(list.models).toEqual([]);
    expect(list.errors).toEqual([
      expect.objectContaining({ providerName: 'Broken' }),
    ]);
  });

  it('hides connection details from members', async () => {
    await server.addProvider();
    const member = await server.addMember('member');

    const [provider] = await member.json<Provider[]>('/api/providers');

    expect(provider).toEqual({ id: expect.any(String), name: 'Fake' });
    expect(JSON.stringify(provider)).not.toContain(FAKE_API_KEY);
    const create = await member.request('/api/providers', {
      method: 'POST',
      json: { name: 'Mine', baseUrl: 'http://example.com/v1' },
    });
    expect(create.status).toBe(403);
  });

  it('lets the owner choose the default model for new chats', async () => {
    const providerId = await server.addProvider();
    const member = await server.addMember('member');
    const model = { providerId, modelId: 'fake-vision' };

    await server.owner.json('/api/models/default', {
      method: 'PUT',
      json: { model },
    });

    const list = await member.json<ModelList>('/api/models');
    expect(list.defaultModel).toEqual(model);
    const denied = await member.request('/api/models/default', {
      method: 'PUT',
      json: { model: null },
    });
    expect(denied.status).toBe(403);

    await server.owner.json('/api/models/default', {
      method: 'PUT',
      json: { model: null },
    });
    expect(
      (await member.json<ModelList>('/api/models')).defaultModel,
    ).toBeNull();
  });
});
