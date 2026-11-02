import { eq } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { startMcpFixture } from '../../../tests/fixtures/mcp.js';
import { openDatabase } from '../db/database.js';
import { mcpConnections, users } from '../db/schema.js';
import { McpService } from './mcp.js';
import { ModelToolGateway } from './model-tools.js';
import { SecretBox } from './secret-box.js';
import { WebSearchService } from './web-search.js';
import type { McpExecutionInput } from '../../shared/mcp.js';

const cleanup: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function setup() {
  const remote = await startMcpFixture(0);
  cleanup.push(() => remote.close());
  const dir = mkdtempSync(join(tmpdir(), 'mcp-model-guard-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(() => database.close());
  const owner = randomUUID();
  database.db
    .insert(users)
    .values({
      id: owner,
      username: owner,
      displayName: owner,
      passwordHash: 'unused',
      role: 'owner',
      createdAt: Date.now(),
    })
    .run();
  const held = latch(),
    release = latch();
  let hold = false;
  const requests: { method: string; authorization: string | null }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const method =
      typeof init?.body === 'string'
        ? ((JSON.parse(init.body) as { method?: string }).method ?? '')
        : '';
    requests.push({
      method,
      authorization: new Headers(init?.headers).get('Authorization'),
    });
    const response = await fetch(url, init);
    if (hold && method === 'tools/list') {
      hold = false;
      held.resolve();
      await release.promise;
    }
    return response;
  };
  const service = new McpService(
    database.db,
    new SecretBox(randomBytes(32)),
    fetcher,
  );
  cleanup.push(() => service.close());
  cleanup.push(() => release.resolve());
  const input = {
    name: 'Fixture',
    url: remote.url,
    scope: 'personal' as const,
    enabled: true,
    enabledTools: ['fixture_sum'],
    headerName: 'Authorization' as const,
    secret: 'Bearer fixture-mcp-secret',
  };
  const connection = service.save(owner, input);
  const request: McpExecutionInput = {
    requestId: randomUUID(),
    connectionId: connection.id,
    kind: 'tool',
    name: 'fixture_sum',
    arguments: { a: 3, b: 4 },
    approved: true,
  };
  const execute = service.execute.bind(service);
  return {
    service,
    database,
    owner,
    input,
    connection,
    request,
    execute,
    remote,
    requests,
    held,
    release,
    pause: () => {
      hold = true;
    },
  };
}

it('blocks actual tool RPC when session authorization is revoked during SDK discovery and redacts validator errors', async () => {
  const f = await setup();
  let authorized = true;
  f.pause();
  const pending = f.execute(f.owner, f.request, () => {
    if (!authorized) throw new Error('private validator detail / secret-token');
  });
  await f.held.promise;
  authorized = false;
  f.release.resolve();
  const result = await pending;
  expect(result.status).toBe('failed');
  expect(JSON.stringify(result)).not.toMatch(/private validator|secret-token/);
  expect(f.requests.filter((r) => r.method === 'tools/call')).toHaveLength(0);
  expect(f.remote.calls).toHaveLength(0);
  expect(f.service.executions(f.owner)[0]).toEqual(result);
});

it.each(['rotate', 'ABA', 'enabled-ABA', 'allowlist', 'header'] as const)(
  'blocks old credentials after %s configuration changes while tools/list is held',
  async (change) => {
    const f = await setup();
    f.pause();
    const pending = f.execute(f.owner, f.request);
    await f.held.promise;
    const boundary = f.requests.length;
    const fingerprint = f.service.authorizationFingerprint(
      f.owner,
      f.connection.id,
    );
    f.service.save(
      f.owner,
      {
        ...f.input,
        enabledTools: [],
        enabled: change !== 'enabled-ABA',
        secret: ['enabled-ABA', 'allowlist'].includes(change)
          ? ''
          : 'Bearer replacement',
        headerName: change === 'header' ? 'X-API-Key' : 'Authorization',
      },
      f.connection.id,
    );
    if (change === 'ABA' || change === 'enabled-ABA')
      f.service.save(
        f.owner,
        {
          ...f.input,
          secret: change === 'enabled-ABA' ? '' : f.input.secret,
        },
        f.connection.id,
      );
    expect(
      f.service.authorizationFingerprint(f.owner, f.connection.id),
    ).not.toBe(fingerprint);
    f.release.resolve();
    expect((await pending).status).toBe('failed');
    expect(f.requests.slice(boundary)).toHaveLength(0);
    expect(f.remote.calls).toHaveLength(0);
  },
);

it('passes the gateway authorization guard into execution discovery, not only catalog discovery', async () => {
  const f = await setup();
  let authorized = true;
  const runtime = await new ModelToolGateway(f.service).prepare(
    f.owner,
    { enabled: true, toolIds: [`mcp:${f.connection.id}:fixture_sum`] },
    new AbortController().signal,
    () => {
      if (!authorized) throw new Error('revoked');
    },
  );
  // Runtime execution first refreshes the catalog; pause only the later execution session.
  const original = f.service.execute.bind(f.service);
  f.service.execute = (...args) => {
    f.pause();
    return original(...args);
  };
  const pending = runtime.execute(
    { id: 'call-1', name: 'tool_0', arguments: { a: 3, b: 4 } },
    new AbortController().signal,
    f.request.requestId,
  );
  const outcome = pending.catch((error: unknown) => error);
  await f.held.promise;
  authorized = false;
  f.release.resolve();
  expect(await outcome).toBeInstanceOf(Error);
  expect(f.requests.filter((r) => r.method === 'tools/call')).toHaveLength(0);
  expect(f.remote.calls).toHaveLength(0);
  expect(f.service.executions(f.owner)[0]?.status).toBe('failed');
});

it('fingerprints the entire canonical row internally and enforces actor/connection access', async () => {
  const f = await setup();
  const fingerprint = f.service.authorizationFingerprint(
    f.owner,
    f.connection.id,
  );
  expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(f.service.authorizationFingerprint(f.owner, f.connection.id)).toBe(
    fingerprint,
  );
  const row = f.database.db.select().from(mcpConnections).get()!;
  expect(fingerprint).not.toContain(row.secret);
  expect(JSON.stringify(f.service.list(f.owner))).not.toContain(fingerprint);
  expect(() =>
    f.service.authorizationFingerprint(randomUUID(), f.connection.id),
  ).toThrow('Account unavailable');
  const other = randomUUID();
  f.database.db
    .insert(users)
    .values({
      id: other,
      username: other,
      displayName: other,
      passwordHash: 'unused',
      role: 'member',
      createdAt: Date.now(),
    })
    .run();
  expect(() =>
    f.service.authorizationFingerprint(other, f.connection.id),
  ).toThrow('not found');
  f.database.db
    .update(users)
    .set({ disabledAt: Date.now() })
    .where(eq(users.id, f.owner))
    .run();
  expect(() =>
    f.service.authorizationFingerprint(f.owner, f.connection.id),
  ).toThrow('Account unavailable');
});

it('validates before reservation and before viewing a completed idempotent record without leaking validator exceptions', async () => {
  const f = await setup();
  const deny = () => {
    throw new Error('private session/credential detail');
  };
  await expect(f.execute(f.owner, f.request, deny)).rejects.toMatchObject({
    status: 409,
    message: 'MCP execution authorization changed.',
  });
  expect(f.service.executions(f.owner)).toHaveLength(0);
  expect(f.requests).toHaveLength(0);
  const completed = await f.execute(f.owner, f.request);
  expect(completed.status).toBe('completed');
  const count = f.requests.length;
  await expect(f.execute(f.owner, f.request, deny)).rejects.toMatchObject({
    status: 409,
    message: 'MCP execution authorization changed.',
  });
  expect(f.requests).toHaveLength(count);
  expect(f.service.executions(f.owner)[0]).toEqual(completed);
});

it.each([
  { kind: 'resource' as const, name: 'fixture://policy', arguments: {} },
  {
    kind: 'prompt' as const,
    name: 'fixture_brief',
    arguments: { topic: 'travel' },
  },
])(
  'applies the optional execution validator to $kind dispatch too',
  async (operation) => {
    const f = await setup();
    let authorized = true;
    f.pause();
    const pending = f.execute(f.owner, { ...f.request, ...operation }, () => {
      if (!authorized) throw new Error('revoked');
    });
    await f.held.promise;
    authorized = false;
    f.release.resolve();
    expect((await pending).status).toBe('failed');
    expect(f.remote.calls).toHaveLength(0);
  },
);

it('rejects oversized model results explicitly while retaining the original MCP ledger and durable replay', async () => {
  const f = await setup();
  f.service.save(
    f.owner,
    { ...f.input, enabledTools: ['fixture_large'] },
    f.connection.id,
  );
  const runtime = await new ModelToolGateway(f.service).prepare(
    f.owner,
    { enabled: true, toolIds: [`mcp:${f.connection.id}:fixture_large`] },
    new AbortController().signal,
    () => {},
  );
  const invoke = () =>
    runtime.execute(
      { id: 'large', name: 'tool_0', arguments: {} },
      new AbortController().signal,
      f.request.requestId,
    );
  await expect(invoke()).rejects.toMatchObject({
    status: 409,
    message:
      'Tool result exceeds model-tool bound; inspect execution history and choose a smaller result.',
  });
  expect(f.service.executions(f.owner)[0]).toMatchObject({
    status: 'completed',
    limited: true,
    text: 'x'.repeat(16000),
  });
  await expect(invoke()).rejects.toMatchObject({ status: 409 });
  expect(f.requests.filter((r) => r.method === 'tools/call')).toHaveLength(1);
});

it('rejects web model text exceeding the bound rather than silently clipping it and claiming all sources', async () => {
  const web = new WebSearchService(
    { parallelKey: 'secret', retentionConfirmed: true },
    async () =>
      new Response(
        JSON.stringify({
          results: Array.from({ length: 5 }, (_, i) => ({
            url: `https://example.org/${i}`,
            title: 'title',
            excerpts: ['"'.repeat(1800)],
          })),
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
  );
  const runtime = await new ModelToolGateway(undefined, web).prepare(
    'owner',
    { enabled: true, toolIds: ['web:parallel'] },
    new AbortController().signal,
    () => {},
  );
  await expect(
    runtime.execute(
      { id: 'web', name: 'tool_0', arguments: { query: 'evidence' } },
      new AbortController().signal,
      randomUUID(),
    ),
  ).rejects.toMatchObject({
    status: 409,
    message:
      'Tool result exceeds model-tool bound; inspect execution history and choose a smaller result.',
  });
});
