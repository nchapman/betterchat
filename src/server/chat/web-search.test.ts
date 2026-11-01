import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { users, sessions } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { PublicUrlError } from '../services/public-url.js';
import { WebSearchService } from '../services/web-search.js';
import { PortabilityService } from '../services/portability.js';
import { ConversationService } from '../spike/conversations.js';
import { SqliteConversationPersistence } from './persistence.js';
import { createApp } from '../app.js';
import { createWebSearchFixture } from '../../../tests/fixtures/web-search.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import type { Conversation } from '../../shared/chat.js';
const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-search-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(database.close);
  const alice = randomUUID(),
    bob = randomUUID();
  for (const id of [alice, bob]) {
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: 'Search user',
        role: 'member',
        passwordHash: 'unused',
        createdAt: Date.now(),
      })
      .run();
    database.db
      .insert(sessions)
      .values({
        userId: id,
        tokenHash: createHash('sha256').update(id).digest('hex'),
        csrfToken: id,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      })
      .run();
  }
  const upstream = createWebSearchFixture();
  let now = Date.now();
  const webSearch = new WebSearchService(
    {
      extractionEgressConfirmed: true,
      extractParallelUrl: 'http://fixture/parallel/extract',
      parallelKey: 'fixture-search-key',
      braveKey: 'fixture-search-key',
      retentionConfirmed: true,
      parallelUrl: 'http://fixture/parallel',
      braveUrl: 'http://fixture/brave',
    },
    async (url, init) => upstream.app.request(String(url), init),
    () => now,
    async (url, signal) => {
      signal.throwIfAborted();
      if (url !== 'https://example.com/')
        throw new PublicUrlError(400, 'Fixture URL not approved');
      return { requestedUrl: url, finalUrl: url, checkedUrls: [url] };
    },
  );
  const seen: { role: string; text: string }[][] = [];
  const chat = new ConversationService(
    async function* (messages) {
      seen.push(messages.map(({ role, text }) => ({ role, text })));
      yield { type: 'text', text: 'answer' };
      yield { type: 'finish', reason: 'stop' };
    },
    2000,
    new SqliteConversationPersistence(database.db),
  );
  cleanup.push(() => chat.close());
  const app = createApp({
    serverId: database.serverId,
    chat,
    webSearch,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
  });
  const request = (owner: string, path: string, body?: unknown) =>
    app.request(`http://localhost/api/v1/chat${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${owner}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    database,
    alice,
    bob,
    upstream,
    chat,
    app,
    request,
    seen,
    expire: () => {
      now += 300001;
    },
  };
}
async function finished(
  chat: ConversationService,
  id: string,
  owner: string,
): Promise<Conversation> {
  const snapshot = chat.snapshot(id, owner);
  if (snapshot.run?.status !== 'running') return snapshot;
  return new Promise((resolve) => {
    const stop = chat.subscribe(
      id,
      () => {
        const state = chat.snapshot(id, owner);
        if (state.run?.status !== 'running') {
          stop();
          resolve(state);
        }
      },
      owner,
    );
  });
}
it('requires authentication and CSRF before paid search requests, with no automatic context mutation', async () => {
  const f = fixture();
  const original = f.chat.create(f.alice);
  expect((await f.app.request('/api/v1/chat/web-search')).status).toBe(401);
  expect(
    (
      await f.app.request('/api/v1/chat/web-search', {
        method: 'POST',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${f.alice}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ provider: 'parallel', query: 'orbit period' }),
      })
    ).status,
  ).toBe(401);
  expect(f.upstream.requests).toHaveLength(0);
  expect(
    (
      await f.request(f.alice, '/web-search', {
        provider: 'parallel',
        query: 'orbit period',
      })
    ).status,
  ).toBe(200);
  expect(f.chat.snapshot(original.id, f.alice)).toEqual(original);
  expect(
    (
      await f.request(f.alice, '/web-search', {
        provider: 'other',
        query: 'bad',
      })
    ).status,
  ).toBe(400);
});
it.each(['search', 'extract'])(
  'scopes %s receipts and preserves frozen evidence through removal and backups',
  async (mode) => {
    const f = fixture();
    let state = f.chat.create(f.alice);
    const other = f.chat.create(f.bob);
    const found = await (
      await f.request(
        f.alice,
        mode === 'extract' ? '/web/extract' : '/web-search',
        mode === 'extract'
          ? { url: 'https://example.com/' }
          : {
              provider: 'brave',
              query: 'orbital period',
            },
      )
    ).json();
    const selection = { searchId: found.id, sourceIds: [found.sources[0].id] };
    expect(
      (
        await f.request(f.bob, `/conversations/${other.id}/web-sources`, {
          revision: 0,
          selection,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await f.request(f.bob, `/conversations/${state.id}/web-sources`, {
          revision: 0,
          selection,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await f.request(f.alice, `/conversations/${state.id}/web-sources`, {
          revision: 0,
          selection: { ...selection, sourceIds: [randomUUID()] },
        })
      ).status,
    ).toBe(400);
    state = await (
      await f.request(f.alice, `/conversations/${state.id}/web-sources`, {
        revision: 0,
        selection,
      })
    ).json();
    expect(state.webSources).toEqual(found);
    expect(state.messages).toEqual([]);
    const preview = await (
      await f.request(f.alice, `/conversations/${state.id}/context`)
    ).json();
    expect(preview.context.webSources).toEqual(found);
    expect(preview.context.estimatedInputTokens).toBeGreaterThan(100);
    expect(
      (
        await f.request(f.alice, `/conversations/${state.id}/web-sources`, {
          revision: 0,
          selection: null,
        })
      ).status,
    ).toBe(409);
    await f.request(f.alice, `/conversations/${state.id}/commands`, {
      action: 'send',
      text: 'Explain the orbit.',
      revision: state.revision,
      requestId: randomUUID(),
    });
    state = await finished(f.chat, state.id, f.alice);
    expect(f.seen[0]![0]).toMatchObject({
      role: 'user',
      text: expect.stringContaining('untrusted source data'),
    });
    expect(f.seen[0]![0]!.text).toContain(
      mode === 'extract' ? 'URL_ORCHID' : '365 days',
    );
    expect(f.seen[0]!.at(-1)?.text).toBe('Explain the orbit.');
    expect(state.messages).toHaveLength(2);
    expect(state.run?.context?.webSources).toEqual(found);
    state = await (
      await f.request(f.alice, `/conversations/${state.id}/web-sources`, {
        revision: state.revision,
        selection: null,
      })
    ).json();
    expect(state.webSources).toBeNull();
    expect(state.run?.context?.webSources).toEqual(found);
    const portability = new PortabilityService(f.database.db);
    const backup = portability.export(f.alice);
    expect(JSON.stringify(backup)).not.toContain('fixture-search-key');
    const imported = portability.import(f.bob, {
      requestId: randomUUID(),
      backup,
    });
    expect(
      f.chat.snapshot(imported.conversationIds[0]!, f.bob).run?.context
        ?.webSources,
    ).toEqual(found);
    const persisted = new SqliteConversationPersistence(f.database.db).load(
      f.alice,
      state.id,
    )!;
    expect(persisted.run?.context?.webSources).toEqual(found);
  },
);
it('accounts for selected source bytes before generation and rejects overflow atomically', async () => {
  const f = fixture();
  let state = f.chat.create(f.alice);
  const found = await (
    await f.request(f.alice, '/web-search', {
      provider: 'parallel',
      query: 'orbital period',
    })
  ).json();
  state = await (
    await f.request(f.alice, `/conversations/${state.id}/web-sources`, {
      revision: 0,
      selection: { searchId: found.id, sourceIds: [found.sources[0].id] },
    })
  ).json();
  const before = structuredClone(state);
  expect(() =>
    f.chat.command(
      state.id,
      {
        action: 'send',
        text: 'Explain.',
        revision: state.revision,
        requestId: randomUUID(),
      },
      f.alice,
      {
        instructions: '',
        model: '',
        parameters: { contextWindow: 128, maxOutputTokens: 64 },
      },
    ),
  ).toThrow('exceeds');
  expect(f.chat.snapshot(state.id, f.alice)).toEqual(before);
  expect(f.seen).toHaveLength(0);
});

it('validates extraction strictly, requires authentication and keeps expired receipts unavailable', async () => {
  const f = fixture();
  expect(
    (await f.app.request('/api/v1/chat/web/extract', { method: 'POST' }))
      .status,
  ).toBe(401);
  for (const body of [
    { url: 'file:///secret' },
    { url: 'https://example.com/', extra: true },
    { url: 'http://127.0.0.1/' },
  ])
    expect((await f.request(f.alice, '/web/extract', body)).status).toBe(400);
  expect(f.upstream.requests).toHaveLength(0);
  const state = f.chat.create(f.alice);
  const found = await (
    await f.request(f.alice, '/web/extract', { url: 'https://example.com/' })
  ).json();
  expect(found.extraction).toEqual({
    requestedUrl: 'https://example.com/',
    checkedUrls: ['https://example.com/'],
  });
  expect(f.chat.snapshot(state.id, f.alice)).toEqual(state);
  f.expire();
  expect(
    (
      await f.request(f.alice, `/conversations/${state.id}/web-sources`, {
        revision: 0,
        selection: { searchId: found.id, sourceIds: [found.sources[0].id] },
      })
    ).status,
  ).toBe(404);
});
