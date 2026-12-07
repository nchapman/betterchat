import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DataService } from '../data/data.js';
import { openDatabase } from '../db/index.js';
import { users } from '../db/schema.js';
import { ChatService } from './chats.js';

const user = 'owner';
const id = 'client-id';
const model = { providerId: null, modelId: null, projectId: null };
let dir: string;
let database: ReturnType<typeof openDatabase>;
let service: ChatService;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'betterchat-titles-'));
  database = openDatabase(dir);
  database.db
    .insert(users)
    .values({
      id: user,
      username: user,
      displayName: user,
      passwordHash: '',
      role: 'owner',
    })
    .run();
  service = new ChatService(database.db);
});

afterEach(() => {
  database.close();
  rmSync(dir, { recursive: true, force: true });
});

function receive() {
  service.receive(
    id,
    { id: 'msg', role: 'user', parts: [{ type: 'text', text: 'Placeholder' }] },
    null,
  );
}

function claim() {
  const token = service.claimTitle(id);
  expect(token).toEqual(expect.any(String));
  return token!;
}

it('publishes only a live claim and completes exactly once without bumping recency', () => {
  service.ensure(user, id, model);
  receive();
  database.sqlite
    .prepare('UPDATE chats SET updated_at = 17 WHERE id = ?')
    .run(id);
  const token = claim();
  expect(service.claimTitle(id)).toBeUndefined();
  expect(service.search(user, 'placeholder')[0]).toHaveProperty(
    'titlePending',
    true,
  );
  expect(service.update(user, id, { pinned: true })).toHaveProperty(
    'titlePending',
    true,
  );
  service.finishTitle(id, 'wrong token', 'Wrong');
  expect(service.list(user, { archived: false })[0]).toHaveProperty(
    'titlePending',
    true,
  );
  service.finishTitle(id, token, 'Generated');
  service.finishTitle(id, token, 'Duplicate');
  const chat = service.get(user, id);
  expect(chat).toMatchObject({ title: 'Generated', updatedAt: 17 });
  expect(chat).not.toHaveProperty('titlePending');
  expect(service.claimTitle(id)).toBeUndefined();
});

it('does not retry or report an abandoned claim after reopening the database', () => {
  service.ensure(user, id, model);
  claim();
  database.close();
  database = openDatabase(dir);
  service = new ChatService(database.db);
  service.ensure(user, id, model);
  expect(service.get(user, id)).not.toHaveProperty('titlePending');
  expect(service.claimTitle(id)).toBeUndefined();
});

it.each(['Placeholder', ''])(
  'protects an explicit rename to %j before or after claiming',
  (title) => {
    service.ensure(user, id, model);
    receive();
    const token = claim();
    expect(service.update(user, id, { title })).not.toHaveProperty(
      'titlePending',
    );
    service.finishTitle(id, token, 'Stale');
    receive();
    expect(service.get(user, id).title).toBe(title);
    expect(service.claimTitle(id)).toBeUndefined();
    service.delete(user, id);
    service.ensure(user, id, model);
    service.update(user, id, { title });
    expect(service.claimTitle(id)).toBeUndefined();
  },
);

it('cannot complete the claim of another chat that reuses the same id', () => {
  service.ensure(user, id, model);
  const stale = claim();
  service.delete(user, id);
  service.ensure(user, id, model);
  receive();
  const fresh = claim();
  expect(fresh).not.toBe(stale);
  service.finishTitle(id, stale, 'Deleted');
  expect(service.get(user, id)).toMatchObject({
    title: 'Placeholder',
    titlePending: true,
  });
  service.finishTitle(id, fresh);
  expect(service.get(user, id)).not.toHaveProperty('titlePending');
  expect(service.get(user, id).title).toBe('Placeholder');
  expect(service.claimTitle(id)).toBeUndefined();
});

it('does not enroll imported chats even if the export had a pending job', () => {
  const data = new DataService(database.db, service);
  service.ensure(user, id, model);
  claim();
  data.import(user, data.export(user));
  const imported = service
    .list(user, { archived: false })
    .find((row) => row.id !== id)!;
  service.ensure(user, imported.id, model);
  expect(imported).not.toHaveProperty('titlePending');
  expect(service.claimTitle(imported.id)).toBeUndefined();
});
