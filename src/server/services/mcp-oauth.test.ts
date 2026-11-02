import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { startMcpOAuthFixture } from '../../../tests/fixtures/mcp-oauth.js';
import { openDatabase } from '../db/database.js';
import { mcpOAuthGrants, users } from '../db/schema.js';
import { McpService } from './mcp.js';
import { SecretBox } from './secret-box.js';
const cleanup: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function setup(
  options: Parameters<typeof startMcpOAuthFixture>[1] = {},
  fetcher: typeof fetch = fetch,
) {
  const fixture = await startMcpOAuthFixture(0, options);
  cleanup.push(() => fixture.close());
  const dir = mkdtempSync(join(tmpdir(), 'oauth-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(() => database.close());
  const owner = randomUUID(),
    member = randomUUID();
  for (const id of [owner, member])
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: id,
        passwordHash: 'unused',
        role: id === owner ? 'owner' : 'member',
        createdAt: Date.now(),
      })
      .run();
  const box = new SecretBox(randomBytes(32));
  const service = new McpService(database.db, box, fetcher);
  cleanup.push(() => service.close());
  const input = {
    name: 'OAuth',
    url: fixture.url,
    scope: 'shared' as const,
    enabled: true,
    enabledTools: ['oauth_identity'],
    headerName: 'Authorization' as const,
    authType: 'oauth' as const,
    oauthIssuer: fixture.issuer,
    oauthScopes: ['mcp:read'],
  };
  const connection = service.save(owner, input);
  const signal = new AbortController().signal;
  const start = (actor = owner, token = 'session-one') =>
    service.oauthStart(
      actor,
      token,
      connection.id,
      'http://localhost/?mcp_oauth_callback=1',
      signal,
      () => {},
    );
  const complete = (
    state: string,
    code: string,
    actor = owner,
    token = 'session-one',
    validate = () => {},
  ) =>
    service.oauthComplete(
      actor,
      token,
      connection.id,
      state,
      code,
      signal,
      validate,
    );
  return {
    fixture,
    database,
    service,
    owner,
    member,
    connection,
    input,
    signal,
    start,
    complete,
    box,
  };
}
it('binds state to exact login without burning mismatched claims; isolates shared grants and seals secrets', async () => {
  const f = await setup();
  const start = await f.start();
  const auth = await f.fixture.authorize({
    authorizationUrl: start.authorizationUrl,
    subject: 'alice',
  });
  await expect(
    f.complete(auth.state, auth.code, f.owner, 'another-login'),
  ).rejects.toThrow('state');
  await expect(f.complete(auth.state, auth.code, f.member)).rejects.toThrow(
    'state',
  );
  expect(await f.complete(auth.state, auth.code)).toMatchObject({
    authorized: true,
    scopes: ['mcp:read'],
  });
  expect(f.service.oauthStatus(f.member, f.connection.id)).toEqual({
    authorized: false,
    scopes: [],
  });
  await expect(f.complete(auth.state, auth.code)).rejects.toThrow('state');
  const stored = f.database.db.select().from(mcpOAuthGrants).all();
  for (const token of f.fixture.tokens.keys())
    expect(JSON.stringify(stored)).not.toContain(token);
  const restarted = new McpService(f.database.db, f.box);
  cleanup.push(() => restarted.close());
  expect(restarted.oauthStatus(f.owner, f.connection.id).authorized).toBe(true);
  await f.service.oauthDisconnect(f.owner, f.connection.id, f.signal);
  expect(restarted.oauthStatus(f.owner, f.connection.id).authorized).toBe(
    false,
  );
});
it('rejects configuration A to B to A and revoked initiating sessions before token writes', async () => {
  const f = await setup();
  const start = await f.start();
  const auth = await f.fixture.authorize({
    authorizationUrl: start.authorizationUrl,
  });
  f.service.save(f.owner, { ...f.input, enabled: false }, f.connection.id);
  f.service.save(f.owner, f.input, f.connection.id);
  await expect(f.complete(auth.state, auth.code)).rejects.toThrow();
  const next = await f.start();
  const approved = await f.fixture.authorize({
    authorizationUrl: next.authorizationUrl,
  });
  await expect(
    f.complete(approved.state, approved.code, f.owner, 'session-one', () => {
      throw new Error('revoked');
    }),
  ).rejects.toThrow();
  expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
    false,
  );
});
it('fails closed for advertised untrusted resource and cross-origin authorization endpoints', async () => {
  const f = await setup({
    protectedResourceMetadata: { resource: 'https://evil.example/mcp' },
  });
  await expect(f.start()).rejects.toThrow('resource');
  const g = await setup({
    authorizationServerMetadata: {
      token_endpoint: 'https://evil.example/token',
    },
  });
  await expect(g.start()).rejects.toThrow('origins');
});
it('does not resurrect a grant disconnected during exchange', async () => {
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((r) => {
    started = r;
  });
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  const f = await setup({ holdExchange: { started, release: barrier } });
  const start = await f.start();
  const approved = await f.fixture.authorize({
    authorizationUrl: start.authorizationUrl,
  });
  const pending = f.complete(approved.state, approved.code);
  await waiting;
  await f.service.oauthDisconnect(f.owner, f.connection.id, f.signal);
  release();
  await expect(pending).rejects.toThrow('changed');
  expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
    false,
  );
});

it('uses per-user bearer credentials for real MCP execution and refreshes encrypted grants after restart', async () => {
  const f = await setup({ tokenLifetimeSeconds: 1 });
  for (const [actor, session, subject] of [
    [f.owner, 'owner-login', 'alice'],
    [f.member, 'member-login', 'bob'],
  ] as const) {
    const flow = await f.start(actor, session);
    const approved = await f.fixture.authorize({
      authorizationUrl: flow.authorizationUrl,
      subject,
    });
    await f.complete(approved.state, approved.code, actor, session);
  }
  const restarted = new McpService(f.database.db, f.box);
  cleanup.push(() => restarted.close());
  for (const [actor, subject] of [
    [f.owner, 'alice'],
    [f.member, 'bob'],
  ] as const) {
    const result = await restarted.execute(actor, {
      requestId: randomUUID(),
      connectionId: f.connection.id,
      kind: 'tool',
      name: 'oauth_identity',
      arguments: {},
      approved: true,
    });
    expect(result.status).toBe('completed');
    expect(result.text).toContain(subject);
  }
  expect(
    f.fixture.calls
      .filter((c) => c.name === 'oauth_identity')
      .map((c) => c.subject),
  ).toEqual(['alice', 'bob']);
});

it('invalidates a refresh in flight on disconnect without resurrecting credentials', async () => {
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((r) => {
    started = r;
  });
  const barrier = new Promise<void>((r) => {
    release = r;
  });
  const f = await setup({
    tokenLifetimeSeconds: 1,
    holdRefresh: { started, release: barrier },
  });
  const flow = await f.start();
  const approved = await f.fixture.authorize({
    authorizationUrl: flow.authorizationUrl,
  });
  await f.complete(approved.state, approved.code);
  const pending = f.service.catalog(f.owner, f.connection.id, f.signal);
  await waiting;
  await f.service.oauthDisconnect(f.owner, f.connection.id, f.signal);
  release();
  await expect(pending).rejects.toThrow();
  expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
    false,
  );
});

it('retains the encrypted grant when a view cancels a token refresh', async () => {
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = await setup({
    tokenLifetimeSeconds: 1,
    holdRefresh: { started, release: barrier },
  });
  const flow = await f.start();
  const approved = await f.fixture.authorize({
    authorizationUrl: flow.authorizationUrl,
  });
  await f.complete(approved.state, approved.code);
  const before = f.database.db.select().from(mcpOAuthGrants).all();
  const controller = new AbortController();
  const pending = f.service.catalog(
    f.owner,
    f.connection.id,
    controller.signal,
  );
  const rejected = expect(pending).rejects.toThrow();
  try {
    await waiting;
    controller.abort();
    await rejected;
    expect(f.database.db.select().from(mcpOAuthGrants).all()).toEqual(before);
    expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
      true,
    );
  } finally {
    release();
  }
});

it('disconnects locally even when the encrypted grant cannot be opened', async () => {
  const f = await setup();
  const flow = await f.start();
  const approved = await f.fixture.authorize({
    authorizationUrl: flow.authorizationUrl,
  });
  await f.complete(approved.state, approved.code);
  f.database.db.update(mcpOAuthGrants).set({ sealed: 'corrupt' }).run();
  expect(
    await f.service.oauthDisconnect(f.owner, f.connection.id, f.signal),
  ).toEqual({ authorized: false, scopes: [] });
  expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
    false,
  );
});

it('bounds starts per identity while preserving non-security edits', async () => {
  const f = await setup();
  const flow = await f.start();
  const approved = await f.fixture.authorize({
    authorizationUrl: flow.authorizationUrl,
  });
  f.service.save(
    f.owner,
    { ...f.input, name: 'Renamed', enabledTools: [] },
    f.connection.id,
  );
  expect(await f.complete(approved.state, approved.code)).toMatchObject({
    authorized: true,
  });
  for (let i = 1; i < 12; i++) await f.start();
  await expect(f.start()).rejects.toThrow('limit');
});

it('expires flows and invalidates pending flows across service restart', async () => {
  const f = await setup();
  const flow = await f.start();
  const approved = await f.fixture.authorize({
    authorizationUrl: flow.authorizationUrl,
  });
  const restarted = new McpService(f.database.db, f.box);
  cleanup.push(() => restarted.close());
  await expect(
    restarted.oauthComplete(
      f.owner,
      'session-one',
      f.connection.id,
      approved.state,
      approved.code,
      f.signal,
      () => {},
    ),
  ).rejects.toThrow('restart');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600001);
  try {
    await expect(f.complete(approved.state, approved.code)).rejects.toThrow(
      'expired',
    );
  } finally {
    clock.mockRestore();
  }
});

it.each(['503', 'garbled JSON', 'network', 'invalid_grant', 'invalid_client'])(
  'handles refresh failure: %s',
  async (failure) => {
    let tokenRequests = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname.endsWith('/token') && ++tokenRequests === 2) {
        if (failure === 'network') throw new TypeError('fetch failed');
        if (failure === '503')
          return new Response('Unavailable', { status: 503 });
        if (failure === 'garbled JSON') return new Response('{');
        return Response.json({ error: failure }, { status: 400 });
      }
      return fetch(input, init);
    };
    const f = await setup({ tokenLifetimeSeconds: 1 }, fetcher);
    const flow = await f.start();
    const approved = await f.fixture.authorize({
      authorizationUrl: flow.authorizationUrl,
    });
    await f.complete(approved.state, approved.code);
    const before = f.database.db.select().from(mcpOAuthGrants).all();
    await expect(
      f.service.catalog(f.owner, f.connection.id, f.signal),
    ).rejects.toThrow();
    expect(tokenRequests).toBe(2);
    const terminal = failure.startsWith('invalid_');
    expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
      !terminal,
    );
    if (!terminal) {
      expect(f.database.db.select().from(mcpOAuthGrants).all()).toEqual(before);
      await f.service.catalog(f.owner, f.connection.id, f.signal);
      expect(tokenRequests).toBe(3);
      expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
        true,
      );
    }
  },
);
