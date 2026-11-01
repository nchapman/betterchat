import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { users, sessions } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { McpService } from '../services/mcp.js';
import { SecretBox } from '../services/secret-box.js';
import { PortabilityService } from '../services/portability.js';
import { ConversationService } from '../spike/conversations.js';
import { SqliteConversationPersistence } from './persistence.js';
import { createApp } from '../app.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import { startMcpFixture } from '../../../tests/fixtures/mcp.js';
import { assembleContext } from '../../shared/context.js';
import type { Conversation } from '../../shared/chat.js';
import { eq } from 'drizzle-orm';
const cleanup: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function fixture() {
  const upstream = await startMcpFixture();
  cleanup.push(() => upstream.close());
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-mcp-api-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(database.close);
  const owner = randomUUID(),
    other = randomUUID();
  for (const id of [owner, other]) {
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: 'MCP user',
        role: id === owner ? 'owner' : 'member',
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
  const mcp = new McpService(database.db, new SecretBox(randomBytes(32)));
  cleanup.push(() => mcp.close());
  const chat = new ConversationService(
    async function* () {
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
    mcp,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
  });
  const request = (actor: string, path: string, body?: unknown) =>
    app.request(`http://localhost/api/v1/chat${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: `Bearer ${actor}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const connection = mcp.save(owner, {
    name: 'Private server',
    url: upstream.url,
    scope: 'shared',
    enabled: true,
    enabledTools: ['fixture_sum', 'fixture_delay'],
    headerName: 'Authorization',
    secret: 'Bearer fixture-mcp-secret',
  });
  return {
    upstream,
    database,
    owner,
    other,
    mcp,
    chat,
    app,
    request,
    connection,
  };
}
it.each(['tool', 'resource-template'] as const)(
  'authenticates MCP API calls, checks CSRF and record ownership, and copies approved evidence into bounded durable conversation context',
  async (kind) => {
    const f = await fixture();
    const command = {
      requestId: randomUUID(),
      connectionId: f.connection.id,
      kind,
      name:
        kind === 'tool' ? 'fixture_sum' : 'notes://projects/{project}/budget',
      arguments: kind === 'tool' ? { a: 20, b: 22 } : { project: 'iris' },
      approved: true,
    };
    expect((await f.app.request('/api/v1/chat/mcp/executions')).status).toBe(
      401,
    );
    expect(
      (
        await f.app.request('/api/v1/chat/mcp/executions', {
          method: 'POST',
          headers: {
            Cookie: `${SESSION_COOKIE_NAME}=${f.owner}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(command),
        })
      ).status,
    ).toBe(401);
    expect(f.upstream.calls).toHaveLength(0);
    expect(
      (
        await f.request(f.owner, '/mcp/executions', {
          ...command,
          approved: false,
        })
      ).status,
    ).toBe(400);
    const result = await (
      await f.request(f.owner, '/mcp/executions', command)
    ).json();
    expect(result).toMatchObject({
      status: 'completed',
      text:
        kind === 'tool'
          ? 'Fixture sum: 42'
          : 'Project iris budget 137 approval TEMPLATE_IRIS',
      ...(kind === 'resource-template'
        ? { resourceUri: 'notes://projects/iris/budget' }
        : {}),
    });
    expect(
      await (await f.request(f.owner, '/mcp/executions', command)).json(),
    ).toEqual(result);
    expect(
      f.upstream.calls.filter(
        (item) =>
          item.name === (kind === 'tool' ? 'fixture_sum' : 'Project budget'),
      ),
    ).toHaveLength(1);
    let state = f.chat.create(f.owner);
    const other = f.chat.create(f.other);
    expect(
      (
        await f.request(f.other, `/conversations/${other.id}/mcp-context`, {
          revision: 0,
          executionId: result.id,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await f.request(f.other, `/conversations/${state.id}/mcp-context`, {
          revision: 0,
          executionId: result.id,
        })
      ).status,
    ).toBe(404);
    expect(
      (await f.request(f.other, `/mcp/executions/${result.id}/cancel`, {}))
        .status,
    ).toBe(404);
    state = await (
      await f.request(f.owner, `/conversations/${state.id}/mcp-context`, {
        revision: 0,
        executionId: result.id,
      })
    ).json();
    expect(state.messages).toEqual([]);
    const context = assembleContext(state, { instructions: '', model: '' });
    expect(context.messages[0]).toMatchObject({
      role: 'user',
      text: expect.stringContaining('untrusted user-level data'),
    });
    expect(context.snapshot.estimatedInputTokens).toBeGreaterThan(100);
    expect(() =>
      f.chat.command(
        state.id,
        {
          action: 'send',
          text: 'Explain',
          revision: state.revision,
          requestId: randomUUID(),
        },
        f.owner,
        {
          instructions: '',
          model: '',
          parameters: { contextWindow: 128, maxOutputTokens: 64 },
        },
      ),
    ).toThrow('exceeds');
    expect(f.chat.snapshot(state.id, f.owner)).toEqual(state);
    const portability = new PortabilityService(f.database.db),
      backup = portability.export(f.owner);
    expect(JSON.stringify(backup)).not.toContain('fixture-mcp-secret');
    const imported = portability.import(f.other, {
      requestId: randomUUID(),
      backup,
    });
    expect(
      f.chat.snapshot(imported.conversationIds[0]!, f.other).mcpContext,
    ).toEqual(state.mcpContext);
    // Imported evidence is user-supplied text, not an execution capability or permission.
    expect(f.mcp.executions(f.other)).toEqual([]);
    expect(() => f.mcp.context(f.other, result.id)).toThrow('not found');
    expect(
      assembleContext(f.chat.snapshot(imported.conversationIds[0]!, f.other), {
        instructions: '',
        model: '',
      }).messages[0]?.role,
    ).toBe('user');
    const persisted = new SqliteConversationPersistence(f.database.db).load(
      f.owner,
      state.id,
    )! as Conversation;
    expect(persisted.mcpContext).toEqual(state.mcpContext);
    expect(
      (
        await f.request(f.owner, `/conversations/${state.id}/mcp-context`, {
          revision: 0,
          executionId: null,
        })
      ).status,
    ).toBe(409);
    state = await (
      await f.request(f.owner, `/conversations/${state.id}/mcp-context`, {
        revision: state.revision,
        executionId: null,
      })
    ).json();
    expect(state.mcpContext).toBeNull();
    expect(
      assembleContext(state, { instructions: '', model: '' }).messages,
    ).toEqual([]);
  },
);
it('withholds an asynchronous MCP result after session revocation without replaying the action', async () => {
  const f = await fixture();
  let started!: () => void;
  const arrived = new Promise<void>((resolve) => {
    started = resolve;
  });
  const push = f.upstream.calls.push.bind(f.upstream.calls);
  f.upstream.calls.push = (...calls) => {
    const count = push(...calls);
    if (calls.some((call) => call.name === 'fixture_delay')) started();
    return count;
  };
  const input = {
    requestId: randomUUID(),
    connectionId: f.connection.id,
    kind: 'tool',
    name: 'fixture_delay',
    arguments: {},
    approved: true,
  };
  const pending = f.request(f.owner, '/mcp/executions', input);
  await arrived;
  f.database.db.delete(sessions).where(eq(sessions.userId, f.owner)).run();
  f.mcp.cancel(f.owner, input.requestId);
  expect((await pending).status).toBe(401);
  expect(f.mcp.executions(f.owner)[0]?.status).toBe('cancelled');
  expect(
    f.upstream.calls.filter((call) => call.name === 'fixture_delay'),
  ).toHaveLength(1);
});
