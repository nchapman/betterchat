import { eq, sql } from 'drizzle-orm';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { startMcpFixture } from '../../../tests/fixtures/mcp.js';
import { openDatabase } from '../db/database.js';
import { mcpConnections, mcpExecutions, users } from '../db/schema.js';
import { McpService } from './mcp.js';
import { SecretBox } from './secret-box.js';
import type { McpExecutionInput } from '../../shared/mcp.js';
const cleanup: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function setup(
  secret = 'Bearer fixture-mcp-secret',
  options: Parameters<typeof startMcpFixture>[2] = {},
) {
  const fixture = await startMcpFixture(0, secret, options);
  cleanup.push(() => fixture.close());
  const dir = mkdtempSync(join(tmpdir(), 'mcp-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(() => database.close());
  const owner = randomUUID(),
    member = randomUUID(),
    other = randomUUID();
  for (const id of [owner, member, other])
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: id,
        passwordHash: 'unused',
        role: id === member ? 'member' : 'owner',
        createdAt: Date.now(),
      })
      .run();
  const secrets = new SecretBox(randomBytes(32));
  const service = new McpService(database.db, secrets);
  cleanup.push(() => service.close());
  const input = {
    name: 'Fixture',
    url: fixture.url,
    scope: 'shared' as const,
    enabled: true,
    enabledTools: [
      'fixture_sum',
      'fixture_structured',
      'fixture_controlled',
      'fixture_delay',
      'fixture_large',
      'fixture_error',
      'fixture_image',
      'fixture_oversize',
    ],
    headerName: 'Authorization' as const,
    secret,
  };
  const connection = service.save(owner, input);
  const request = (
    values: Partial<McpExecutionInput> = {},
  ): McpExecutionInput => ({
    requestId: randomUUID(),
    connectionId: connection.id,
    kind: 'tool',
    name: 'fixture_sum',
    arguments: { a: 3, b: 4 },
    approved: true,
    ...values,
  });
  return {
    fixture,
    database,
    secrets,
    service,
    owner,
    member,
    other,
    input,
    connection,
    request,
  };
}
it('uses real SDK discovery and explicitly invokes tools/resources/prompts once with durable replay', async () => {
  const f = await setup();
  const catalog = await f.service.catalog(
    f.member,
    f.connection.id,
    new AbortController().signal,
  );
  expect(catalog.tools.map((t) => t.name)).toContain('fixture_sum');
  expect(catalog.resources[0]?.uri).toBe('fixture://policy');
  const request = f.request();
  const result = await f.service.execute(f.member, request);
  expect(result).toMatchObject({ status: 'completed', text: 'Fixture sum: 7' });
  expect(await f.service.execute(f.member, request)).toEqual(result);
  expect(f.fixture.calls.filter((c) => c.name === 'fixture_sum')).toHaveLength(
    1,
  );
  await expect(
    f.service.execute(f.member, { ...request, arguments: { a: 1, b: 1 } }),
  ).rejects.toMatchObject({ status: 409 });
  const restored = new McpService(f.database.db, f.secrets);
  expect(await restored.execute(f.member, request)).toEqual(result);
  restored.close();
  expect(f.fixture.calls.filter((c) => c.name === 'fixture_sum')).toHaveLength(
    1,
  );
  expect(
    await f.service.execute(
      f.member,
      f.request({ kind: 'resource', name: 'fixture://policy', arguments: {} }),
    ),
  ).toMatchObject({
    status: 'completed',
    text: 'Fixture travel budget is 72 credits.',
  });
  const prompt = await f.service.execute(
    f.member,
    f.request({
      kind: 'prompt',
      name: 'fixture_brief',
      arguments: { topic: 'travel' },
    }),
  );
  expect(prompt.text).toBe('Summarize travel using supplied evidence.');
  expect(f.service.context(f.member, prompt.id).text).toBe(prompt.text);
  expect(() => f.service.context(f.owner, prompt.id)).toThrow('not found');
});
it('requires explicit approval/allowlist and isolates personal connections and records', async () => {
  const f = await setup();
  expect(() => f.service.save(f.member, f.input)).toThrow('Only');
  const personal = f.service.save(f.owner, { ...f.input, scope: 'personal' });
  expect(f.service.list(f.other).map((c) => c.id)).not.toContain(personal.id);
  await expect(
    f.service.execute(f.other, f.request({ connectionId: personal.id })),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    f.service.execute(f.owner, {
      ...f.request(),
      approved: false,
    } as unknown as McpExecutionInput),
  ).rejects.toMatchObject({ status: 400 });
  f.service.save(f.owner, { ...f.input, enabledTools: [] }, f.connection.id);
  await expect(f.service.execute(f.member, f.request())).rejects.toMatchObject({
    status: 403,
  });
  expect(f.fixture.calls).toHaveLength(0);
});
it('encrypts full header values, retains or explicitly clears them, and redacts errors', async () => {
  const f = await setup();
  const row = f.database.db.select().from(mcpConnections).get()!;
  expect(row.secret).not.toContain('fixture-mcp-secret');
  expect(f.secrets.open(row.secret, row.id)).toBe(f.input.secret);
  expect(JSON.stringify(f.service.list(f.member))).not.toContain(
    'fixture-mcp-secret',
  );
  expect(
    f.service.save(f.owner, { ...f.input, secret: '' }, row.id).hasSecret,
  ).toBe(true);
  const error = await f.service.execute(
    f.member,
    f.request({ name: 'fixture_error', arguments: {} }),
  );
  expect(error.status).toBe('failed');
  expect(JSON.stringify(error)).not.toContain('private upstream');
  expect(JSON.stringify(error)).not.toContain('fixture-mcp-secret');
  expect(
    f.service.save(
      f.owner,
      { ...f.input, secret: '', clearSecret: true },
      row.id,
    ).hasSecret,
  ).toBe(false);
  await expect(
    f.service.catalog(f.member, row.id, new AbortController().signal),
  ).rejects.toThrow(/authentication|OAuth/i);
});
it('bounds text and rejects unadvertised targets', async () => {
  const f = await setup();
  expect(
    await f.service.execute(
      f.owner,
      f.request({ name: 'fixture_large', arguments: {} }),
    ),
  ).toMatchObject({
    status: 'completed',
    limited: true,
    text: 'x'.repeat(16000),
  });
  expect(
    await f.service.execute(
      f.owner,
      f.request({ kind: 'resource', name: 'fixture://missing', arguments: {} }),
    ),
  ).toMatchObject({ status: 'failed' });
});
it('cancels independently of caller disconnect and marks durable running records interrupted on restart', async () => {
  const f = await setup();
  const request = f.request({ name: 'fixture_delay', arguments: {} });
  const started = new Promise<void>((resolve) => {
    const push = f.fixture.calls.push.bind(f.fixture.calls);
    f.fixture.calls.push = (...calls) => {
      const length = push(...calls);
      if (calls.some((call) => call.name === 'fixture_delay')) resolve();
      return length;
    };
  });
  const pending = f.service.execute(f.owner, request);
  await started;
  expect(f.service.executions(f.owner)[0]?.status).toBe('running');
  expect(() => f.service.cancel(f.member, request.requestId)).toThrow(
    'not found',
  );
  await expect(f.service.execute(f.owner, f.request())).rejects.toMatchObject({
    status: 429,
  });
  expect(f.service.cancel(f.owner, request.requestId).status).toBe('cancelled');
  expect((await pending).status).toBe('cancelled');
  expect((await f.service.execute(f.owner, request)).status).toBe('cancelled');
  const id = randomUUID();
  f.database.db
    .insert(mcpExecutions)
    .values({
      id,
      ownerId: f.owner,
      hash: 'old',
      createdAt: Date.now(),
      record: JSON.stringify({
        ...f.service.executions(f.owner)[0],
        id,
        status: 'running',
      }),
    })
    .run();
  const restored = new McpService(f.database.db, f.secrets);
  expect(restored.executions(f.owner).find((r) => r.id === id)).toMatchObject({
    status: 'interrupted',
    error: expect.stringContaining('may have completed'),
  });
  restored.close();
});

it('rejects binary results and incrementally bounded oversized responses', async () => {
  const f = await setup();
  for (const name of ['fixture_image', 'fixture_oversize']) {
    const result = await f.service.execute(
      f.owner,
      f.request({ name, arguments: {} }),
    );
    expect(result).toMatchObject({ status: 'failed', text: '', isError: true });
    expect(result.error!.length).toBeLessThanOrEqual(500);
  }
});

it('does not follow redirects or send credentials to another origin', async () => {
  const f = await setup();
  const seen: {
    url: string;
    headers: Headers;
    redirect: RequestRedirect | undefined;
  }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    seen.push({
      url: String(url),
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
    });
    return new Response(null, {
      status: 302,
      headers: { Location: 'http://elsewhere.invalid/mcp' },
    });
  };
  const service = new McpService(f.database.db, f.secrets, fetcher);
  try {
    await expect(
      service.catalog(f.owner, f.connection.id, new AbortController().signal),
    ).rejects.toMatchObject({ status: 502 });
    expect(seen.length).toBeGreaterThan(0);
    expect(
      seen.every(
        (request) =>
          request.url === f.fixture.url && request.redirect === 'error',
      ),
    ).toBe(true);
    expect(seen[0]!.headers.get('Authorization')).toBe(f.input.secret);
  } finally {
    service.close();
  }
});

it('requires explicit credential replacement or clearing on origin changes', async () => {
  const f = await setup();
  const changed = { ...f.input, url: 'http://another.invalid/mcp', secret: '' };
  expect(() => f.service.save(f.owner, changed, f.connection.id)).toThrow(
    /credential/i,
  );
  expect(f.service.list(f.owner)[0]?.url).toBe(f.input.url);
  expect(
    f.service.save(
      f.owner,
      { ...f.input, url: f.input.url + '/path', secret: '' },
      f.connection.id,
    ).hasSecret,
  ).toBe(true);
  expect(
    f.service.save(
      f.owner,
      { ...changed, secret: 'replacement' },
      f.connection.id,
    ).hasSecret,
  ).toBe(true);
  expect(
    f.service.save(
      f.owner,
      { ...f.input, secret: '', clearSecret: true },
      f.connection.id,
    ).hasSecret,
  ).toBe(false);
});
it('caps owned connections at 20 without blocking updates or other accounts', async () => {
  const f = await setup();
  for (let i = 1; i < 20; i++)
    f.service.save(f.owner, { ...f.input, scope: 'personal' });
  expect(() => f.service.save(f.owner, f.input)).toThrow(/limit/i);
  expect(
    f.service.save(f.owner, { ...f.input, name: 'Updated' }, f.connection.id)
      .name,
  ).toBe('Updated');
  expect(f.service.save(f.other, f.input).id).toBeTruthy();
});
it('preserves labeled structured tool JSON with redaction and normal bounds', async () => {
  const f = await setup();
  for (const large of [false, true]) {
    const result = await f.service.execute(
      f.owner,
      f.request({ name: 'fixture_structured', arguments: { large } }),
    );
    expect(result.status).toBe('completed');
    expect(result.text).toContain(
      'Structured result\nStructured content (JSON):\n',
    );
    expect(result.text).toContain('"credential":"[redacted]"');
    expect(result.text).not.toContain(f.input.secret);
    expect(result.limited).toBe(large);
    if (large) expect(result.text).toHaveLength(16000);
    else expect(result.text).toContain('"value":42');
    expect(f.service.context(f.owner, result.id).text).toBe(result.text);
  }
});
it.each([false, true])(
  'settles disabled-account in-flight calls durably (failure=%s)',
  async (fail) => {
    const f = await setup();
    const request = f.request({
      name: 'fixture_controlled',
      arguments: { fail },
    });
    const pending = f.service.execute(f.owner, request);
    await f.fixture.controlledStarted;
    f.database.db
      .update(users)
      .set({ disabledAt: Date.now() })
      .where(eq(users.id, f.owner))
      .run();
    expect(() => f.service.executions(f.owner)).toThrow('Account unavailable');
    await expect(f.service.execute(f.owner, request)).rejects.toMatchObject({
      status: 403,
    });
    f.fixture.release();
    const result = await pending;
    expect(result.status).toBe(fail ? 'failed' : 'completed');
    expect(() => f.service.context(f.owner, result.id)).toThrow(
      'Account unavailable',
    );
    f.database.db
      .update(users)
      .set({ disabledAt: null })
      .where(eq(users.id, f.owner))
      .run();
    expect(f.service.executions(f.owner)[0]).toEqual(result);
    expect(await f.service.execute(f.owner, request)).toEqual(result);
    expect(
      f.fixture.calls.filter((c) => c.name === 'fixture_controlled'),
    ).toHaveLength(1);
  },
);

it('withholds endpoint addresses and rejects contradictory credential edits', async () => {
  const f = await setup();
  expect(f.service.list(f.member)[0]).not.toHaveProperty('url');
  expect(f.service.list(f.owner)[0]?.url).toBe(f.input.url);
  expect(() =>
    f.service.save(f.owner, { ...f.input, clearSecret: true }, f.connection.id),
  ).toThrow();
});
it('releases reservations after a real SQLite insert failure', async () => {
  const f = await setup();
  f.database.db.run(
    sql`CREATE TRIGGER reject_execution BEFORE INSERT ON mcp_executions BEGIN SELECT RAISE(ABORT, 'test insert failure'); END`,
  );
  await expect(f.service.execute(f.owner, f.request())).rejects.toThrow();
  f.database.db.run(sql`DROP TRIGGER reject_execution`);
  expect((await f.service.execute(f.owner, f.request())).status).toBe(
    'completed',
  );
});
it('archives results to restore capacity without erasing durable replay protection', async () => {
  const f = await setup();
  const request = f.request();
  const result = await f.service.execute(f.owner, request);
  for (let i = 1; i < 100; i++) {
    const id = randomUUID();
    f.database.db
      .insert(mcpExecutions)
      .values({
        ownerId: f.owner,
        id,
        hash: 'retained',
        createdAt: Date.now(),
        record: JSON.stringify({ ...result, id }),
      })
      .run();
  }
  await expect(f.service.execute(f.owner, f.request())).rejects.toMatchObject({
    status: 409,
  });
  expect(() => f.service.archive(f.member, result.id)).toThrow('not found');
  const archived = f.service.archive(f.owner, result.id);
  expect(archived).toMatchObject({
    status: 'archived',
    text: '',
    isError: true,
  });
  expect(archived.error).toMatch(/request ID.*retained/i);
  expect(f.service.executions(f.owner)).toHaveLength(99);
  expect((await f.service.execute(f.owner, f.request())).status).toBe(
    'completed',
  );
  const restored = new McpService(f.database.db, f.secrets);
  expect(await restored.execute(f.owner, request)).toEqual(archived);
  await expect(
    restored.execute(f.owner, { ...request, arguments: {} }),
  ).rejects.toMatchObject({ status: 409 });
  restored.close();
  expect(f.fixture.calls).toHaveLength(2);
});
it('rejects running archives and retains owned evidence after connection deletion', async () => {
  const f = await setup();
  const request = f.request({
    name: 'fixture_controlled',
    arguments: { fail: false },
  });
  const pending = f.service.execute(f.owner, request);
  await f.fixture.controlledStarted;
  expect(() => f.service.archive(f.owner, request.requestId)).toThrow(
    /running/i,
  );
  f.fixture.release();
  const result = await pending;
  f.service.delete(f.owner, f.connection.id);
  expect(f.service.context(f.owner, result.id).text).toBe(result.text);
  expect(() => f.service.context(f.member, result.id)).toThrow('not found');
  await expect(f.service.execute(f.owner, f.request())).rejects.toMatchObject({
    status: 404,
  });
});

it('redacts JSON-escaped credentials from structured results and stored evidence', async () => {
  const secret = 'Bearer quote"slash\\token';
  const f = await setup(secret);
  const result = await f.service.execute(
    f.owner,
    f.request({ name: 'fixture_structured', arguments: { large: false } }),
  );
  expect(result.status).toBe('completed');
  expect(result.text).toContain('"credential":"[redacted]"');
  expect(result.text).not.toContain(JSON.stringify(secret).slice(1, -1));
  expect(f.service.context(f.owner, result.id).text).toBe(result.text);
});
it('bounds durable tombstones at 10,000 without permitting replay or leaking reservations', async () => {
  const f = await setup();
  const request = f.request();
  await f.service.execute(f.owner, request);
  const archived = f.service.archive(f.owner, request.requestId);
  f.database.db.transaction((tx) => {
    for (let i = 1; i < 10000; i++) {
      const id = randomUUID();
      tx.insert(mcpExecutions)
        .values({
          ownerId: f.owner,
          id,
          hash: 'retained',
          createdAt: Date.now(),
          record: JSON.stringify({ ...archived, id }),
        })
        .run();
    }
  });
  expect(f.service.executions(f.owner)).toEqual([]);
  await expect(f.service.execute(f.owner, f.request())).rejects.toThrow(
    /10,000/,
  );
  expect(await f.service.execute(f.owner, request)).toEqual(archived);
  await expect(
    f.service.catalog(f.owner, f.connection.id, new AbortController().signal),
  ).resolves.toHaveProperty('tools');
  expect(f.fixture.calls).toHaveLength(1);
});
it('fails closed on corrupt history while releasing the pre-session reservation', async () => {
  const f = await setup();
  const id = randomUUID();
  f.database.db
    .insert(mcpExecutions)
    .values({
      ownerId: f.owner,
      id,
      hash: 'retained',
      createdAt: Date.now(),
      record: '{',
    })
    .run();
  await expect(f.service.execute(f.owner, f.request())).rejects.toThrow();
  expect(f.fixture.calls).toHaveLength(0);
  await expect(
    f.service.catalog(f.owner, f.connection.id, new AbortController().signal),
  ).resolves.toHaveProperty('tools');
});
it('discovers exact templates, expands scalar values server-side, and freezes URI provenance', async () => {
  const f = await setup();
  const name = 'notes://projects/{project}/budget';
  expect(
    (
      await f.service.catalog(
        f.member,
        f.connection.id,
        new AbortController().signal,
      )
    ).resourceTemplates,
  ).toEqual([
    {
      uriTemplate: name,
      name: 'Project budget',
      description: '',
      variables: ['project'],
    },
  ]);
  for (const project of ['iris', 'a/b ?#é']) {
    const command = f.request({
      kind: 'resource-template',
      name,
      arguments: { project },
    });
    const result = await f.service.execute(f.member, command);
    expect(result).toMatchObject({
      status: 'completed',
      resourceUri: `notes://projects/${encodeURIComponent(project)}/budget`,
    });
    expect(await f.service.execute(f.member, command)).toEqual(result);
    expect(f.service.context(f.member, result.id).resourceUri).toBe(
      result.resourceUri,
    );
  }
  const calls = f.fixture.calls.length;
  for (const args of [
    {},
    { project: 1 },
    { project: 'iris', unknown: '' },
    { project: '\n' },
    { project: 'x'.repeat(2050) },
  ]) {
    expect(
      await f.service.execute(
        f.member,
        f.request({ kind: 'resource-template', name, arguments: args }),
      ),
    ).toMatchObject({ status: 'failed' });
  }
  expect(
    await f.service.execute(
      f.member,
      f.request({
        kind: 'resource-template',
        name: 'notes://projects/iris/budget',
        arguments: {},
      }),
    ),
  ).toMatchObject({ status: 'failed' });
  expect(f.fixture.calls).toHaveLength(calls);
});

it.each(['http500', 'malformed', 'null'] as const)(
  'isolates %s template listing failures from other MCP capabilities',
  async (templateListFailure) => {
    const f = await setup(undefined, { templateListFailure });
    const catalog = await f.service.catalog(
      f.member,
      f.connection.id,
      new AbortController().signal,
    );
    expect(catalog).toMatchObject({ limited: true, resourceTemplates: [] });
    expect(catalog.tools.map((tool) => tool.name)).toContain('fixture_sum');
    expect(
      f.fixture.requests.filter(
        (method) => method === 'resources/templates/list',
      ),
    ).toHaveLength(1);
    f.fixture.requests.length = 0;
    for (const command of [
      f.request(),
      f.request({ kind: 'resource', name: 'fixture://policy', arguments: {} }),
      f.request({
        kind: 'prompt',
        name: 'fixture_brief',
        arguments: { topic: 'travel' },
      }),
    ])
      expect(await f.service.execute(f.member, command)).toMatchObject({
        status: 'completed',
      });
    expect(f.fixture.requests).not.toContain('resources/templates/list');
    f.fixture.requests.length = 0;
    expect(
      await f.service.execute(
        f.member,
        f.request({
          kind: 'resource-template',
          name: 'notes://projects/{project}/budget',
          arguments: { project: 'iris' },
        }),
      ),
    ).toMatchObject({ status: 'failed' });
    expect(f.fixture.requests).toContain('resources/templates/list');
    expect(f.fixture.requests).not.toContain('resources/read');
    expect(f.fixture.calls.map((call) => call.name)).toEqual([
      'fixture_sum',
      'policy',
      'fixture_brief',
    ]);
  },
);

it('rejects catalog discovery aborted while the template listing is in flight', async () => {
  let signalStarted!: () => void;
  let releaseHold!: () => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const release = new Promise<void>((resolve) => {
    releaseHold = resolve;
  });
  const f = await setup(undefined, {
    templateListHold: {
      started: signalStarted,
      release,
    },
  });
  const controller = new AbortController();
  const result = f.service.catalog(f.owner, f.connection.id, controller.signal);
  const rejected = expect(result).rejects.toThrow();
  try {
    await started;
    controller.abort();
    await rejected;
  } finally {
    releaseHold();
  }
});

it('returns HTTP 400 for malformed fixture JSON rather than hanging', async () => {
  const f = await setup();
  const response = await fetch(f.fixture.url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer fixture-mcp-secret',
      'Content-Type': 'application/json',
    },
    body: '{',
    signal: AbortSignal.timeout(1000),
  });
  expect(response.status).toBe(400);
});
