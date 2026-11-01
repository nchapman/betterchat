import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { sessions, users } from '../db/schema.js';
import { ProjectService } from '../services/projects.js';
import { AccountService } from '../services/accounts.js';
import { ConversationService } from '../spike/conversations.js';
import type { Generate } from '../spike/provider.js';
import { SqliteConversationPersistence } from './persistence.js';
import { createApp } from '../app.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import type { Conversation } from '../../shared/chat.js';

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
  return { dir, database, owner, other, projects, chat, app, request };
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
