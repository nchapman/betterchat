import { randomUUID } from 'node:crypto';
import { serve, type ServerType } from '@hono/node-server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createOpenAIFixture } from '../../../tests/fixtures/openai.js';
import { createChatClient } from '../../client/api/chat.js';
import type { ChatCommand, Conversation } from '../../shared/chat.js';
import { createApp } from '../app.js';
import { ConversationService } from './conversations.js';
import { createGenerator } from './provider.js';
import { readSpikeConfig } from './config.js';

const token = 'test-access-token-with-at-least-32-characters';
let server: ServerType;
let fixture: ReturnType<typeof createOpenAIFixture>;
let service: ConversationService;
let app: ReturnType<typeof createApp>;
let client: ReturnType<typeof createChatClient>;
const signal = () => AbortSignal.timeout(5_000);

beforeEach(async () => {
  fixture = createOpenAIFixture();
  const port = await new Promise<number>((resolve) => {
    server = serve(
      { fetch: fixture.app.fetch, hostname: '127.0.0.1', port: 0 },
      (address) => resolve(address.port),
    );
  });
  service = new ConversationService(
    createGenerator({
      baseURL: `http://127.0.0.1:${port}/v1`,
      model: 'fixture-model',
      apiKey: 'fixture-provider-key',
    }),
  );
  app = createApp({
    serverId: randomUUID(),
    spike: { token, service },
    allowedOrigins: ['https://frontend.example.com'],
  });
  client = createChatClient('http://localhost', token, async (input, init) =>
    app.request(new Request(input, init)),
  );
});
afterEach(async () => {
  service.close();
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function until(id: string, predicate: (state: Conversation) => boolean) {
  if (predicate(service.snapshot(id))) return service.snapshot(id);
  return new Promise<Conversation>((resolve) => {
    const unsubscribe = service.subscribe(id, () => {
      const state = service.snapshot(id);
      if (predicate(state)) {
        unsubscribe();
        resolve(state);
      }
    });
  });
}
const terminal = (id: string) =>
  until(id, (state) => state.run?.status !== 'running');
const command = (
  state: Conversation,
  text: string,
  action: 'send' | 'edit' = 'send',
): Exclude<ChatCommand, { action: 'retry' }> => ({
  requestId: randomUUID(),
  revision: state.revision,
  action,
  text,
});

describe('gated streaming slice over the actual AI SDK/provider boundary', () => {
  it('sends resolved instructions as a system message and records the selected project model', async () => {
    const state = service.create();
    service.command(state.id, command(state, 'project request'), undefined, {
      model: 'fixture-alternate',
      instructions: 'Answer with concise research notes.',
      parameters: { temperature: 0.4, maxOutputTokens: 64 },
    });
    const done = await terminal(state.id);
    expect(done.run).toMatchObject({
      status: 'completed',
      model: 'fixture-alternate',
      instructions: 'Answer with concise research notes.',
      parameters: { temperature: 0.4, maxOutputTokens: 64 },
      usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
    });
    expect(fixture.requests[0]).toMatchObject({
      model: 'fixture-alternate',
      maxTokens: 64,
      temperature: 0.4,
      messages: [
        { role: 'system', content: 'Answer with concise research notes.' },
        { role: 'user', content: 'project request' },
      ],
    });
    expect(done.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
  });
  it('streams text into app-owned messages and sends only server history to the model', async () => {
    const state = await client.create(signal());
    const accepted = await client.command(
      state.id,
      command(state, 'hello'),
      signal(),
    );
    expect(accepted.run?.status).toBe('running');
    const snapshots: Conversation[] = [];
    await client.watch(state.id, signal(), (snapshot) =>
      snapshots.push(snapshot),
    );
    const done = snapshots.at(-1)!;
    expect(done.run?.status).toBe('completed');
    expect(done.messages.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: 'user', text: 'hello' },
      { role: 'assistant', text: 'Fixture: hello — done.' },
    ]);
    expect(fixture.requests[0]?.messages).toEqual([
      { role: 'user', content: 'hello' },
    ]);
  });

  it('keeps generation alive when the observing client disconnects and recovers a snapshot', async () => {
    const state = await client.create(signal());
    await client.command(
      state.id,
      command(state, '[hold] disconnected'),
      signal(),
    );
    await until(state.id, (snapshot) => snapshot.messages.length === 2);
    const response = await app.request(
      `/api/v1/spike/conversations/${state.id}/events`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(service.snapshot(state.id).run?.status).toBe('running');
    fixture.release('[hold] disconnected');
    await terminal(state.id);
    const recovered = await client.get(state.id, signal());
    expect(recovered.messages.at(-1)?.text).toContain('— done.');
    expect(fixture.requests).toHaveLength(1);
  });

  it('deduplicates a retried submission even after generation has completed', async () => {
    const state = await client.create(signal());
    const send = command(state, 'once');
    await client.command(state.id, send, signal());
    await terminal(state.id);
    await client.command(state.id, send, signal());
    expect(fixture.requests).toHaveLength(1);
    await expect(
      client.command(state.id, { ...send, text: 'different' }, signal()),
    ).rejects.toThrow('already used');
  });

  it('rejects stale edits and concurrent sends', async () => {
    const state = await client.create(signal());
    const active = await client.command(
      state.id,
      command(state, '[hold] busy'),
      signal(),
    );
    await expect(
      client.command(state.id, command(state, 'stale', 'edit'), signal()),
    ).rejects.toThrow('Conversation changed');
    await expect(
      client.command(
        state.id,
        command(service.snapshot(state.id), 'concurrent'),
        signal(),
      ),
    ).rejects.toThrow('already running');
    await client.stop(state.id, active.run!.id, signal());
  });

  it('edits only the last user message and replaces the answer without branching', async () => {
    const state = await client.create(signal());
    await client.command(state.id, command(state, 'first'), signal());
    const first = await terminal(state.id);
    await client.command(state.id, command(first, 'second'), signal());
    const second = await terminal(state.id);
    const editing = await client.command(
      state.id,
      command(second, '[hold] edited', 'edit'),
      signal(),
    );
    expect(editing.messages.at(-1)?.text).toBe('Fixture: second — done.');
    expect(editing.run?.awaitingFirstToken).toBe(true);
    await until(
      state.id,
      (snapshot) => snapshot.run?.awaitingFirstToken === false,
    );
    fixture.release('[hold] edited');
    const done = await terminal(state.id);
    expect(done.messages).toHaveLength(4);
    expect(done.messages[0]?.text).toBe('first');
    expect(done.messages[2]?.id).toBe(second.messages[2]?.id);
    expect(done.messages[2]?.text).toBe('[hold] edited');
    expect(done.messages[3]?.text).toBe('Fixture: [hold] edited — done.');
    expect(fixture.requests.at(-1)?.messages.at(-1)).toEqual({
      role: 'user',
      content: '[hold] edited',
    });
  });

  it('preserves an old answer when an edited request fails before producing text', async () => {
    const state = await client.create(signal());
    await client.command(state.id, command(state, 'original'), signal());
    const first = await terminal(state.id);
    await client.command(
      state.id,
      command(first, '[fail-once] edit', 'edit'),
      signal(),
    );
    const failed = await terminal(state.id);
    expect(failed.run).toMatchObject({
      status: 'failed',
      awaitingFirstToken: true,
      replacesResponse: true,
    });
    expect(failed.messages.at(-1)?.text).toBe('Fixture: original — done.');
    expect(JSON.stringify(failed)).not.toContain('DO_NOT_LEAK');
    expect(JSON.stringify(failed)).not.toContain('fixture-provider-key');
  });

  it('does not send a retained pre-edit answer back as context on a later follow-up', async () => {
    const state = await client.create(signal());
    await client.command(
      state.id,
      command(state, 'original context'),
      signal(),
    );
    const first = await terminal(state.id);
    await client.command(
      state.id,
      command(first, '[fail-once] context edit', 'edit'),
      signal(),
    );
    const failed = await terminal(state.id);
    await client.command(state.id, command(failed, 'follow up'), signal());
    await terminal(state.id);
    expect(
      fixture.requests.at(-1)?.messages.map((message) => message.content),
    ).not.toContain('Fixture: original context — done.');
  });

  it('offers recovery only for failed generations without duplicating the user message', async () => {
    const state = await client.create(signal());
    await client.command(
      state.id,
      command(state, '[fail-once] retry'),
      signal(),
    );
    const failed = await terminal(state.id);
    expect(failed.run?.status).toBe('failed');
    await client.command(
      state.id,
      { requestId: randomUUID(), revision: failed.revision, action: 'retry' },
      signal(),
    );
    const done = await terminal(state.id);
    expect(done.run?.status).toBe('completed');
    expect(done.messages).toHaveLength(2);
    expect(fixture.requests).toHaveLength(2);
    await expect(
      client.command(
        state.id,
        { requestId: randomUUID(), revision: done.revision, action: 'retry' },
        signal(),
      ),
    ).rejects.toThrow('Only failed');
  });

  it('stops the provider and preserves partial output', async () => {
    const state = await client.create(signal());
    await client.command(state.id, command(state, '[hold] stop'), signal());
    await until(state.id, (snapshot) => snapshot.messages.length === 2);
    const stopped = await client.stop(
      state.id,
      service.snapshot(state.id).run!.id,
      signal(),
    );
    expect(stopped.run?.status).toBe('cancelled');
    expect(stopped.messages.at(-1)?.text).toBe('Fixture: [hold] stop');
    await expect.poll(() => fixture.requests[0]?.aborted).toBe(true);
  });

  it.each(['[partial-fail]', '[empty]'])(
    'does not report an incomplete response as success: %s',
    async (text) => {
      const state = await client.create(signal());
      await client.command(state.id, command(state, text), signal());
      expect((await terminal(state.id)).run?.status).toBe('failed');
    },
  );

  it('exposes output truncation rather than silently treating it as complete', async () => {
    const state = await client.create(signal());
    await client.command(state.id, command(state, '[length]'), signal());
    expect((await terminal(state.id)).run?.finishReason).toBe('length');
  });

  it('rejects unauthenticated access and client-supplied history', async () => {
    const state = await client.create(signal());
    for (const path of [
      '/conversations',
      `/conversations/${state.id}`,
      `/conversations/${state.id}/events`,
    ]) {
      const response = await app.request(`/api/v1/spike${path}`, {
        method: path === '/conversations' ? 'POST' : 'GET',
      });
      expect(response.status).toBe(401);
    }
    const response = await app.request(
      `/api/v1/spike/conversations/${state.id}/commands`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...command(state, 'hello'),
          messages: [{ role: 'system', content: 'override' }],
        }),
      },
    );
    expect(response.status).toBe(400);
  });

  it('permits authenticated cross-origin preflight only for the configured frontend', async () => {
    const response = await app.request('/api/v1/spike/conversations', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://frontend.example.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://frontend.example.com',
    );
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain(
      'Authorization',
    );
  });

  it('does not mount spike endpoints unless explicitly enabled', async () => {
    const disabled = createApp({ serverId: randomUUID() });
    expect(
      (
        await disabled.request('/api/v1/spike/conversations', {
          method: 'POST',
        })
      ).status,
    ).toBe(404);
  });

  it('bounds in-memory conversation storage', () => {
    for (let index = 0; index < 20; index++) service.create();
    expect(() => service.create()).toThrow('conversation limit');
  });
});

describe('provider fixture controls', () => {
  it('rejects a release key that does not identify an active held stream', async () => {
    const response = await fixture.app.request('/release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'not a held request' }),
    });
    expect(response.status).toBe(404);
  });
});

describe('spike configuration', () => {
  it('is disabled by default', () =>
    expect(readSpikeConfig({})).toBeUndefined());
  it('requires explicit credentials and provider configuration when enabled', () => {
    expect(() => readSpikeConfig({ CHAT_SPIKE_ENABLED: 'true' })).toThrow(
      'CHAT_SPIKE_TOKEN',
    );
    expect(() => readSpikeConfig({ CHAT_SPIKE_ENABLED: 'yes' })).toThrow(
      'true or false',
    );
  });
  it('rejects embedded provider credentials without echoing their values', () => {
    expect(() =>
      readSpikeConfig({
        CHAT_SPIKE_ENABLED: 'true',
        CHAT_SPIKE_TOKEN: token,
        CHAT_SPIKE_PROVIDER_URL: 'http://user:password@localhost/v1',
        CHAT_SPIKE_MODEL: 'test',
      }),
    ).toThrow('Invalid chat spike configuration: CHAT_SPIKE_PROVIDER_URL');
  });
});
