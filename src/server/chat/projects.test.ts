import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { sessions, users } from '../db/schema.js';
import { ProjectService } from '../services/projects.js';
import { PreferenceService } from '../services/preferences.js';
import { PortabilityService } from '../services/portability.js';
import { AccountService } from '../services/accounts.js';
import { ConversationService } from '../spike/conversations.js';
import type { Generate } from '../spike/provider.js';
import { SqliteConversationPersistence } from './persistence.js';
import { createApp } from '../app.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import type { Conversation } from '../../shared/chat.js';
import { contextPreviewSchema } from '../../shared/context.js';

const cleanups: (() => void)[] = [];
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);
function fixture(
  generate: Generate = async function* () {
    yield { type: 'text', text: 'response' };
    yield { type: 'finish', reason: 'stop' };
  },
) {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-projects-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanups.push(database.close);
  const owner = randomUUID(),
    other = randomUUID();
  for (const id of [owner, other]) {
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: 'Project user',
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
        expiresAt: Date.now() + 60000,
      })
      .run();
  }
  const projects = new ProjectService(database.db);
  const preferences = new PreferenceService(database.db);
  const chat = new ConversationService(
    generate,
    2000,
    new SqliteConversationPersistence(database.db),
  );
  cleanups.push(() => chat.close());
  const app = createApp({
    serverId: database.serverId,
    chat,
    projects,
    preferences,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
  });
  const request = (
    actor: string,
    path: string,
    method = 'GET',
    body?: unknown,
  ) =>
    app.request(`http://localhost/api/v1/chat${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${actor}`,
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    dir,
    database,
    owner,
    other,
    projects,
    preferences,
    chat,
    app,
    request,
  };
}
async function terminal(
  chat: ConversationService,
  id: string,
  owner: string,
): Promise<Conversation> {
  const snapshot = chat.snapshot(id, owner);
  if (snapshot.run?.status !== 'running') return snapshot;
  return new Promise((resolve) => {
    const unsubscribe = chat.subscribe(
      id,
      () => {
        const state = chat.snapshot(id, owner);
        if (state.run?.status !== 'running') {
          unsubscribe();
          resolve(state);
        }
      },
      owner,
    );
  });
}
const input = {
  name: 'Research',
  instructions: 'Use clear explanations.',
  model: 'fixture-model',
};

it('persists private member projects, rejects stale edits, and deletes only the caller’s project', async () => {
  const f = fixture();
  const response = await f.request(f.owner, '/projects', 'POST', input);
  expect(response.status).toBe(200);
  const project = await response.json();
  expect(await (await f.request(f.other, '/projects')).json()).toEqual([]);
  expect(
    (
      await f.request(f.other, `/projects/${project.id}`, 'POST', {
        ...input,
        revision: 0,
      })
    ).status,
  ).toBe(404);
  expect(
    (await f.request(f.other, `/projects/${project.id}`, 'DELETE')).status,
  ).toBe(404);
  const saved = await f.request(f.owner, `/projects/${project.id}`, 'POST', {
    ...input,
    name: 'Renamed research',
    revision: 0,
  });
  expect(await saved.json()).toMatchObject({
    revision: 1,
    name: 'Renamed research',
  });
  expect(
    (
      await f.request(f.owner, `/projects/${project.id}`, 'POST', {
        ...input,
        revision: 0,
      })
    ).status,
  ).toBe(409);
  const reopened = openDatabase(f.dir);
  cleanups.push(reopened.close);
  expect(new ProjectService(reopened.db).list(f.owner)).toMatchObject([
    { id: project.id, name: 'Renamed research', revision: 1 },
  ]);
  expect(
    (await f.request(f.owner, `/projects/${project.id}`, 'DELETE')).status,
  ).toBe(200);
  expect(f.projects.list(f.owner)).toEqual([]);
});

it('validates limits and requires authentication and cookie CSRF for project mutations', async () => {
  const f = fixture();
  expect((await f.app.request('/api/v1/chat/projects')).status).toBe(401);
  expect(
    (
      await f.app.request('/api/v1/chat/projects', {
        method: 'POST',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${f.owner}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(input),
      })
    ).status,
  ).toBe(401);
  for (const invalid of [
    { ...input, name: '' },
    { ...input, instructions: 'x'.repeat(8001) },
    { ...input, model: 'x'.repeat(201) },
    { ...input, ownerId: f.other },
  ])
    expect(
      (await f.request(f.owner, '/projects', 'POST', invalid)).status,
    ).toBe(400);
  for (let i = 0; i < 20; i++)
    f.projects.save(f.owner, { ...input, name: `Project ${i}` });
  expect((await f.request(f.owner, '/projects', 'POST', input)).status).toBe(
    409,
  );
  expect((await f.request(f.other, '/projects', 'POST', input)).status).toBe(
    200,
  );
});

it('moves chats without altering messages, rejects foreign projects, and requires an empty project before deletion', async () => {
  const f = fixture();
  const project = f.projects.save(f.owner, input);
  const foreign = f.projects.save(f.other, input);
  expect(
    (
      await f.request(f.owner, '/conversations', 'POST', {
        projectId: foreign.id,
      })
    ).status,
  ).toBe(404);
  expect(
    (await f.request(f.owner, '/conversations', 'POST', { projectId: 'bad' }))
      .status,
  ).toBe(400);
  const created = await (
    await f.request(f.owner, '/conversations', 'POST', {
      projectId: project.id,
    })
  ).json();
  expect(created.projectId).toBe(project.id);
  expect(
    (await f.request(f.owner, `/projects/${project.id}`, 'DELETE')).status,
  ).toBe(409);
  expect(
    (
      await f.request(f.other, `/conversations/${created.id}/history`, 'POST', {
        revision: 0,
        projectId: foreign.id,
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await f.request(f.owner, `/conversations/${created.id}/history`, 'POST', {
        revision: 0,
        projectId: foreign.id,
      })
    ).status,
  ).toBe(404);
  const archived = await (
    await f.request(f.owner, `/conversations/${created.id}/history`, 'POST', {
      revision: 0,
      archived: true,
    })
  ).json();
  expect(
    (await f.request(f.owner, `/projects/${project.id}`, 'DELETE')).status,
  ).toBe(409);
  const moved = await (
    await f.request(f.owner, `/conversations/${created.id}/history`, 'POST', {
      revision: archived.revision,
      projectId: null,
    })
  ).json();
  expect(moved).toMatchObject({
    projectId: null,
    messages: [],
    archived: true,
  });
  expect(
    (await f.request(f.owner, `/projects/${project.id}`, 'DELETE')).status,
  ).toBe(200);
  expect(f.chat.snapshot(created.id, f.owner)).toMatchObject({
    projectId: null,
    archived: true,
  });
});

it('freezes project instructions per run, keeps replay idempotent, and lets explicit models override project defaults', async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const seen: unknown[] = [];
  const f = fixture(async function* (messages, _signal, model, context) {
    seen.push({ messages, model, context });
    await held;
    yield { type: 'text', text: 'project answer' };
    yield { type: 'finish', reason: 'stop' };
  });
  const project = f.projects.save(f.owner, input);
  const state = f.chat.create(f.owner, project.id);
  const command = {
    action: 'send',
    requestId: randomUUID(),
    revision: state.revision,
    text: 'Explain stars',
  };
  const accepted = await f.request(
    f.owner,
    `/conversations/${state.id}/commands`,
    'POST',
    command,
  );
  expect(accepted.status).toBe(202);
  expect(await accepted.json()).toMatchObject({
    run: { instructions: input.instructions, model: input.model },
  });
  expect(
    (
      await f.request(f.owner, `/conversations/${state.id}/history`, 'POST', {
        revision: f.chat.snapshot(state.id, f.owner).revision,
        projectId: null,
      })
    ).status,
  ).toBe(409);
  f.projects.save(
    f.owner,
    { ...input, instructions: 'New project instructions.', revision: 0 },
    project.id,
  );
  release();
  const done = await terminal(f.chat, state.id, f.owner);
  expect(done.run?.instructions).toBe(input.instructions);
  const replay = await f.request(
    f.owner,
    `/conversations/${state.id}/commands`,
    'POST',
    command,
  );
  expect(await replay.json()).toEqual(done);
  expect(seen).toHaveLength(1);
  await f.request(f.owner, `/conversations/${state.id}/commands`, 'POST', {
    action: 'send',
    requestId: randomUUID(),
    revision: done.revision,
    text: 'And planets?',
    model: 'fixture-alternate',
  });
  const next = await terminal(f.chat, state.id, f.owner);
  expect(next.run).toMatchObject({
    instructions: 'New project instructions.',
    model: 'fixture-alternate',
    status: 'completed',
  });
  expect(seen[1]).toMatchObject({
    model: 'fixture-alternate',
    context: { instructions: 'New project instructions.' },
  });
  expect(next.messages.map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'user',
    'assistant',
  ]);
  const reopened = openDatabase(f.dir);
  cleanups.push(reopened.close);
  expect(
    new SqliteConversationPersistence(reopened.db).load(f.owner, state.id)?.run
      ?.instructions,
  ).toBe('New project instructions.');
});

it('previews and backs up the maximum reachable transcript after an empty failed response', async () => {
  let attempts = 0;
  const f = fixture(async function* () {
    if (attempts++ > 0) yield { type: 'text', text: 'answer' };
    yield { type: 'finish', reason: 'stop' };
  });
  let state = f.chat.create(f.owner);
  for (let index = 0; index < 21; index++) {
    f.chat.command(
      state.id,
      {
        action: 'send',
        text: `question ${index}`,
        revision: state.revision,
        requestId: randomUUID(),
      },
      f.owner,
    );
    state = await terminal(f.chat, state.id, f.owner);
  }
  expect(state.messages).toHaveLength(41);
  const response = await f.request(
    f.owner,
    `/conversations/${state.id}/context`,
  );
  expect(
    contextPreviewSchema.parse(await response.json()).context.messageIds,
  ).toHaveLength(41);
  const portability = new PortabilityService(f.database.db);
  const result = portability.import(f.other, {
    requestId: randomUUID(),
    backup: portability.export(f.owner),
  });
  expect(
    f.chat.snapshot(result.conversationIds[0]!, f.other).messages,
  ).toHaveLength(41);
});

it('keeps global defaults private, revision checked, CSRF protected, and durable', async () => {
  const f = fixture();
  const settings = {
    revision: 0,
    instructions: 'Private global instructions',
    model: 'fixture-model',
    parameters: { temperature: 0.2, maxOutputTokens: 64 },
  };
  expect(
    (await f.request(f.owner, '/preferences', 'POST', settings)).status,
  ).toBe(200);
  expect(
    (await f.request(f.owner, '/preferences', 'POST', settings)).status,
  ).toBe(409);
  expect(await (await f.request(f.other, '/preferences')).json()).toMatchObject(
    { revision: 0, instructions: '', parameters: {} },
  );
  expect(
    (
      await f.app.request('/api/v1/chat/preferences', {
        method: 'POST',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${f.owner}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(settings),
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await f.request(f.owner, '/preferences', 'POST', {
        ...settings,
        parameters: { temperature: 3 },
      })
    ).status,
  ).toBe(400);
  const reopened = openDatabase(f.dir);
  cleanups.push(reopened.close);
  expect(new PreferenceService(reopened.db).get(f.owner)).toMatchObject({
    ...settings,
    revision: 1,
  });
});

it('applies all settings levels and compacts requests without changing transcripts, including backup remapping', async () => {
  const seen: {
    messages: { role: string; text: string }[];
    model: string | undefined;
    context: unknown;
  }[] = [];
  const f = fixture(async function* (messages, _signal, model, context) {
    seen.push({
      messages: messages.map(({ role, text }) => ({ role, text })),
      model,
      context,
    });
    yield { type: 'text', text: 'answer' };
    yield {
      type: 'finish',
      reason: 'stop',
      usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
    };
  });
  f.preferences.save(f.owner, {
    revision: 0,
    instructions: 'Global',
    model: 'fixture-model',
    parameters: { temperature: 0.2, contextWindow: 8192, maxOutputTokens: 64 },
  });
  const project = f.projects.save(f.owner, {
    ...input,
    instructions: 'Project',
    model: 'fixture-alternate',
    parameters: { maxOutputTokens: 128 },
  });
  let state = f.chat.create(f.owner, project.id);
  state = await (
    await f.request(f.owner, `/conversations/${state.id}/context`, 'POST', {
      revision: state.revision,
      settings: {
        instructions: 'Conversation',
        parameters: { temperature: 0.7 },
      },
    })
  ).json();
  for (const text of ['first question', 'second question']) {
    expect(
      (
        await f.request(
          f.owner,
          `/conversations/${state.id}/commands`,
          'POST',
          {
            action: 'send',
            text,
            revision: state.revision,
            requestId: randomUUID(),
          },
        )
      ).status,
    ).toBe(202);
    state = await terminal(f.chat, state.id, f.owner);
  }
  expect(state.run).toMatchObject({
    instructions: 'Conversation',
    model: 'fixture-alternate',
    parameters: { temperature: 0.7, maxOutputTokens: 128, contextWindow: 8192 },
    context: { instructionSource: 'conversation' },
    usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 },
  });
  const visible = structuredClone(state.messages);
  const boundary = state.messages[2]!.id;
  state = await (
    await f.request(f.owner, `/conversations/${state.id}/context`, 'POST', {
      revision: state.revision,
      compaction: { fromMessageId: boundary, summary: 'Earlier facts.' },
    })
  ).json();
  expect(state.messages).toEqual(visible);
  const preview = await (
    await f.request(f.owner, `/conversations/${state.id}/context`)
  ).json();
  expect(preview.context.messageIds).toEqual(
    visible.slice(2).map((message) => message.id),
  );
  await f.request(f.owner, `/conversations/${state.id}/commands`, 'POST', {
    action: 'send',
    text: 'third question',
    model: 'fixture-model',
    revision: state.revision,
    requestId: randomUUID(),
  });
  state = await terminal(f.chat, state.id, f.owner);
  expect(seen[2]).toMatchObject({
    model: 'fixture-model',
    messages: [
      {
        role: 'user',
        text: 'Earlier conversation summary (user-provided context):\nEarlier facts.',
      },
      { role: 'user', text: 'second question' },
      { role: 'assistant', text: 'answer' },
      { role: 'user', text: 'third question' },
    ],
  });
  expect(state.messages.slice(0, 4)).toEqual(visible);
  const portability = new PortabilityService(f.database.db);
  const backup = portability.export(f.owner);
  const result = portability.import(f.other, {
    requestId: randomUUID(),
    backup,
  });
  const copy = f.chat.snapshot(result.conversationIds[0]!, f.other);
  expect(copy.compaction?.fromMessageId).toBe(copy.messages[2]!.id);
  expect(copy.compaction?.fromMessageId).not.toBe(boundary);
  expect(copy.run?.context?.compaction?.fromMessageId).toBe(
    copy.messages[2]!.id,
  );
  expect(copy.run?.context?.messageIds).toEqual(
    copy.messages.slice(2, 5).map((message) => message.id),
  );
  expect(copy.settings).toEqual(state.settings);
  expect(f.projects.get(f.other, copy.projectId!).parameters).toEqual(
    project.parameters,
  );
  const invalid = structuredClone(backup);
  invalid.conversations[0]!.compaction!.fromMessageId = randomUUID();
  expect(() =>
    portability.import(f.other, { requestId: randomUUID(), backup: invalid }),
  ).toThrow('Invalid version-1');
  state = f.chat.updateContext(state.id, f.owner, {
    revision: state.revision,
    compaction: null,
  });
  expect(state.messages).toHaveLength(6);
  expect(
    (
      await (
        await f.request(f.owner, `/conversations/${state.id}/context`)
      ).json()
    ).context.messageIds,
  ).toHaveLength(6);
});

it('rejects estimated overflow before changing history and rejects foreign, stale, or running context mutations', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture(async function* () {
    await gate;
    yield { type: 'text', text: 'done' };
    yield { type: 'finish', reason: 'stop' };
  });
  f.preferences.save(f.owner, {
    revision: 0,
    instructions: '',
    model: '',
    parameters: { contextWindow: 128, maxOutputTokens: 128 },
  });
  const original = f.chat.create(f.owner);
  const command = {
    action: 'send',
    text: 'hello',
    revision: 0,
    requestId: randomUUID(),
  };
  expect(
    (
      await f.request(
        f.owner,
        `/conversations/${original.id}/commands`,
        'POST',
        command,
      )
    ).status,
  ).toBe(409);
  expect(f.chat.snapshot(original.id, f.owner)).toEqual(original);
  f.preferences.save(f.owner, {
    revision: 1,
    instructions: '',
    model: '',
    parameters: { contextWindow: 8192, maxOutputTokens: 64 },
  });
  expect(
    (
      await f.request(
        f.owner,
        `/conversations/${original.id}/commands`,
        'POST',
        command,
      )
    ).status,
  ).toBe(202);
  let current = f.chat.snapshot(original.id, f.owner);
  expect(
    (
      await f.request(
        f.owner,
        `/conversations/${original.id}/context`,
        'POST',
        { revision: current.revision, settings: { instructions: 'blocked' } },
      )
    ).status,
  ).toBe(409);
  release();
  current = await terminal(f.chat, original.id, f.owner);
  expect(
    (
      await f.request(
        f.owner,
        `/conversations/${original.id}/context`,
        'POST',
        { revision: 0, settings: {} },
      )
    ).status,
  ).toBe(409);
  expect(
    (await f.request(f.other, `/conversations/${original.id}/context`)).status,
  ).toBe(404);
  expect(
    (
      await f.request(
        f.other,
        `/conversations/${original.id}/context`,
        'POST',
        { revision: current.revision, settings: {} },
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await f.request(
        f.owner,
        `/conversations/${original.id}/context`,
        'POST',
        {
          revision: current.revision,
          compaction: {
            fromMessageId: current.messages[0]!.id,
            summary: 'bad boundary',
          },
        },
      )
    ).status,
  ).toBe(409);
});
