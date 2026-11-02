import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { chatRoutes } from './routes.js';
import { SqliteConversationPersistence } from './persistence.js';
import { openDatabase } from '../db/database.js';
import { sessions, users } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { ProviderService } from '../services/providers.js';
import { SecretBox } from '../services/secret-box.js';
import { WebSearchService } from '../services/web-search.js';
import { ConversationService } from '../spike/conversations.js';
import type { Generate } from '../spike/provider.js';
import type { ModelSummary } from '../../shared/models.js';

const cleanup: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const generate: Generate = async function* () {
  yield { type: 'text', text: 'Answer' };
  yield { type: 'finish', reason: 'stop' };
};
function fixture(
  options: {
    model?: ModelSummary;
    generate?: Generate;
    retention?: boolean;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'model-tool-api-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(() => database.close());
  function identity() {
    const id = randomUUID(),
      token = randomUUID(),
      csrf = randomUUID();
    const tokenHash = createHash('sha256').update(token).digest('hex');
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: id,
        role: 'owner',
        passwordHash: 'unused',
        createdAt: Date.now(),
      })
      .run();
    database.db
      .insert(sessions)
      .values({
        userId: id,
        tokenHash,
        csrfToken: csrf,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60000,
      })
      .run();
    return { id, token, csrf, tokenHash };
  }
  const owner = identity(),
    other = identity();
  const accounts = new AccountService(database.db);
  const providers = new ProviderService(
    database.db,
    new SecretBox(Buffer.alloc(32, 9)),
    false,
  );
  const config = {
    name: 'Tools',
    scope: 'personal' as const,
    baseURL: 'http://localhost:11313/v1',
    model: 'tool-model',
    apiKey: 'provider-secret',
  };
  const provider = providers.save(owner.id, config);
  const catalog = {
    defaultModel: 'tool-model',
    models: [
      options.model ?? {
        id: 'tool-model',
        name: 'Tools',
        capabilities: { toolCalling: true },
        contextWindow: 128000,
      },
    ],
    metadataStatus: 'unavailable' as const,
  };
  const models = vi.spyOn(providers, 'models').mockResolvedValue(catalog);
  const fetcher = vi.fn<typeof fetch>(
    async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              title: 'Source',
              url: 'https://example.org/',
              excerpts: ['Evidence'],
            },
          ],
        }),
      ),
  );
  const web = new WebSearchService(
    {
      parallelKey: 'search-secret',
      retentionConfirmed: options.retention ?? true,
    },
    fetcher,
  );
  const service = new ConversationService(
    options.generate ?? generate,
    2000,
    new SqliteConversationPersistence(database.db),
  );
  cleanup.push(() => service.close());
  const app = new Hono().route(
    '/api/v1/chat',
    chatRoutes(
      service,
      accounts,
      undefined,
      providers,
      undefined,
      undefined,
      undefined,
      web,
    ),
  );
  const conversation = service.create(owner.id);
  const snapshot = () => service.snapshot(conversation.id, owner.id);
  const request = (
    suffix: string,
    body?: unknown,
    method = 'POST',
    headers: Record<string, string> = {
      Authorization: `Bearer ${owner.token}`,
    },
  ) =>
    app.request(`/api/v1/chat${suffix}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const path = `/conversations/${conversation.id}`;
  const enable = () =>
    request(
      `${path}/tool-policy`,
      {
        revision: snapshot().revision,
        policy: { enabled: true, toolIds: ['web:parallel'] },
      },
      'PUT',
    );
  const command = () => ({
    action: 'send' as const,
    requestId: randomUUID(),
    revision: snapshot().revision,
    text: 'Research this',
    model: 'tool-model',
    providerId: provider.id,
  });
  return {
    database,
    accounts,
    owner,
    other,
    service,
    providers,
    provider,
    config,
    models,
    catalog,
    fetcher,
    app,
    path,
    snapshot,
    request,
    enable,
    command,
  };
}

it('authenticates discovery, enforces mutation CSRF and conversation ownership, and rejects stale revisions', async () => {
  const f = fixture();
  expect((await f.app.request('/api/v1/chat/model-tools/catalog')).status).toBe(
    401,
  );
  const discovery = await f.request('/model-tools/catalog', undefined, 'GET');
  expect(discovery.status).toBe(200);
  expect(
    (await discovery.json()).tools.map((tool: { id: string }) => tool.id),
  ).toEqual(['web:parallel']);
  expect(
    (
      await f.request(
        '/model-tools/catalog?connectionId=invalid',
        undefined,
        'GET',
      )
    ).status,
  ).toBe(400);
  const body = {
    revision: f.snapshot().revision,
    policy: { enabled: true, toolIds: ['web:parallel'] },
  };
  const cookie = { Cookie: `betterchat_session=${f.owner.token}` };
  expect(
    (await f.request(`${f.path}/tool-policy`, body, 'PUT', cookie)).status,
  ).toBe(401);
  expect(
    (
      await f.request(`${f.path}/tool-policy`, body, 'PUT', {
        Authorization: `Bearer ${f.other.token}`,
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await f.request(`${f.path}/tool-policy`, body, 'PUT', {
        ...cookie,
        'X-CSRF-Token': f.owner.csrf,
      })
    ).status,
  ).toBe(200);
  expect((await f.request(`${f.path}/tool-policy`, body, 'PUT')).status).toBe(
    409,
  );
  const approval = {
    runId: randomUUID(),
    callId: randomUUID(),
    approved: true,
  };
  expect(
    (await f.request(`${f.path}/tool-approvals`, approval, 'POST', cookie))
      .status,
  ).toBe(401);
  expect(
    (
      await f.request(`${f.path}/tool-approvals`, approval, 'POST', {
        Authorization: `Bearer ${f.other.token}`,
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await f.request(`${f.path}/tool-approvals`, {
        ...approval,
        approved: 'yes',
      })
    ).status,
  ).toBe(400);
  expect((await f.request(`${f.path}/tool-approvals`, approval)).status).toBe(
    409,
  );
  expect(f.fetcher).not.toHaveBeenCalled();
});

it.each([
  { id: 'tool-model', name: 'Unknown' },
  {
    id: 'tool-model',
    name: 'No tools',
    capabilities: { toolCalling: false },
    contextWindow: 128000,
  },
  { id: 'tool-model', name: 'No context', capabilities: { toolCalling: true } },
  {
    id: 'different-model',
    name: 'Wrong model',
    capabilities: { toolCalling: true },
    contextWindow: 128000,
  },
])(
  'rejects unknown or unsupported model capabilities/context before mutating messages: $name',
  async (model) => {
    const f = fixture({ model });
    expect((await f.enable()).status).toBe(200);
    const before = f.snapshot();
    expect((await f.request(`${f.path}/commands`, f.command())).status).toBe(
      409,
    );
    expect(f.snapshot()).toEqual(before);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

it('rejects stale commands before model discovery and accepts an explicitly configured context limit', async () => {
  const f = fixture({
    model: {
      id: 'tool-model',
      name: 'Tools',
      capabilities: { toolCalling: true },
    },
  });
  await f.enable();
  const stale = f.command();
  f.service.updateContext(f.snapshot().id, f.owner.id, {
    revision: f.snapshot().revision,
    settings: { parameters: { contextWindow: 128000 } },
  });
  expect((await f.request(`${f.path}/commands`, stale)).status).toBe(409);
  expect(f.models).not.toHaveBeenCalled();
  expect(f.snapshot().messages).toEqual([]);
  expect((await f.request(`${f.path}/commands`, f.command())).status).toBe(202);
});

it('requires an explicit saved provider and configured storage consent, but leaves tools off by default', async () => {
  const f = fixture({ retention: false });
  expect(f.snapshot().toolPolicy?.enabled ?? false).toBe(false);
  expect((await f.enable()).status).toBe(200);
  const before = f.snapshot();
  const { providerId: _, ...withoutProvider } = f.command();
  void _;
  expect((await f.request(`${f.path}/commands`, withoutProvider)).status).toBe(
    409,
  );
  expect((await f.request(`${f.path}/commands`, f.command())).status).toBe(409);
  expect(f.snapshot()).toEqual(before);
});

it.each(['provider', 'revision', 'session', 'password'] as const)(
  'revalidates %s after asynchronous model discovery without accepting a message',
  async (change) => {
    const f = fixture();
    await f.enable();
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.models.mockImplementationOnce(async () => {
      entered();
      await gate;
      return f.catalog;
    });
    const response = f.request(`${f.path}/commands`, f.command());
    await started;
    if (change === 'provider')
      f.providers.save(
        f.owner.id,
        { ...f.config, apiKey: 'rotated' },
        f.provider.id,
      );
    if (change === 'revision')
      f.service.setToolPolicy(
        f.snapshot().id,
        f.owner.id,
        f.snapshot().revision,
        { enabled: false, toolIds: [] },
      );
    if (change === 'session')
      f.database.db
        .delete(sessions)
        .where(eq(sessions.tokenHash, f.owner.tokenHash))
        .run();
    if (change === 'password')
      f.database.db
        .update(users)
        .set({ mustChangePassword: true })
        .where(eq(users.id, f.owner.id))
        .run();
    release();
    expect((await response).status).toBe(
      change === 'session' || change === 'password' ? 403 : 409,
    );
    expect(f.snapshot().messages).toEqual([]);
    expect(f.fetcher).not.toHaveBeenCalled();
  },
);

it('supplies exact catalog context, persists an approval barrier, executes once, and replays without rediscovery', async () => {
  let receivedWindow: number | undefined;
  const toolGenerator: Generate = async function* (
    _messages,
    _signal,
    _model,
    context,
  ) {
    receivedWindow = context?.parameters?.contextWindow;
    if (!context?.toolTurns?.length) {
      yield {
        type: 'tool-call',
        call: {
          id: 'provider-call',
          name: context!.tools![0]!.name,
          arguments: { query: 'research' },
        },
      };
      yield { type: 'finish', reason: 'tool-calls' };
    } else {
      yield { type: 'text', text: 'Answer from evidence' };
      yield { type: 'finish', reason: 'stop' };
    }
  };
  const f = fixture({ generate: toolGenerator });
  await f.enable();
  const command = f.command();
  expect((await f.request(`${f.path}/commands`, command)).status).toBe(202);
  await vi.waitFor(() =>
    expect(f.snapshot().run?.toolCalls?.[0]?.status).toBe('awaiting-approval'),
  );
  expect(receivedWindow).toBe(128000);
  expect(f.fetcher).not.toHaveBeenCalled();
  const run = f.snapshot().run!;
  const approval = {
    runId: run.id,
    callId: run.toolCalls![0]!.id,
    approved: true,
  };
  expect((await f.request(`${f.path}/tool-approvals`, approval)).status).toBe(
    200,
  );
  await vi.waitFor(() => expect(f.snapshot().run?.status).toBe('completed'));
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  expect(f.snapshot().run?.toolCalls?.[0]?.status).toBe('completed');
  expect(f.snapshot().webSources).toBeUndefined();
  expect((await f.request(`${f.path}/commands`, command)).status).toBe(202);
  expect(f.models).toHaveBeenCalledTimes(1);
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});

it('rechecks the exact initiating session at approval-time dispatch', async () => {
  const toolGenerator: Generate = async function* (
    _messages,
    _signal,
    _model,
    context,
  ) {
    yield {
      type: 'tool-call',
      call: {
        id: 'provider-call',
        name: context!.tools![0]!.name,
        arguments: { query: 'research' },
      },
    };
    yield { type: 'finish', reason: 'tool-calls' };
  };
  const f = fixture({ generate: toolGenerator });
  await f.enable();
  expect((await f.request(`${f.path}/commands`, f.command())).status).toBe(202);
  await vi.waitFor(() =>
    expect(f.snapshot().run?.toolCalls?.[0]?.status).toBe('awaiting-approval'),
  );
  const run = f.snapshot().run!;
  // A different, still-valid session for the same user cannot renew the run's
  // authorization after its initiating token has been revoked.
  const replacement = randomUUID();
  f.database.db
    .delete(sessions)
    .where(eq(sessions.tokenHash, f.owner.tokenHash))
    .run();
  f.database.db
    .insert(sessions)
    .values({
      userId: f.owner.id,
      tokenHash: createHash('sha256').update(replacement).digest('hex'),
      csrfToken: 'replacement-csrf',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60000,
    })
    .run();
  expect(
    (
      await f.request(
        `${f.path}/tool-approvals`,
        { runId: run.id, callId: run.toolCalls![0]!.id, approved: true },
        'POST',
        { Authorization: `Bearer ${replacement}` },
      )
    ).status,
  ).toBe(200);
  await vi.waitFor(() => expect(f.snapshot().run?.status).not.toBe('running'));
  expect(f.fetcher).not.toHaveBeenCalled();
});
