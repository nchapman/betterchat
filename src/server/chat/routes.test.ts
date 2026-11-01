import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Generate } from '../spike/provider.js';
import { openDatabase } from '../db/database.js';
import { sessions, users } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { ConversationService } from '../spike/conversations.js';
import { createApp } from '../app.js';
import { SqliteConversationPersistence } from './persistence.js';

const directories: string[] = [];
afterEach(() =>
  directories
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true })),
);
function directory() {
  const path = mkdtempSync(join(tmpdir(), 'betterchat-chat-routes-'));
  directories.push(path);
  return path;
}
function identity(db: ReturnType<typeof openDatabase>['db']) {
  const userId = randomUUID();
  const token = randomUUID().replaceAll('-', '').repeat(2);
  const csrfToken = randomUUID().replaceAll('-', '').repeat(2);
  const now = Date.now();
  db.insert(users)
    .values({
      id: userId,
      username: userId.replaceAll('-', ''),
      displayName: 'Test user',
      passwordHash: 'unused-test-hash',
      role: 'owner',
      disabledAt: null,
      mustChangePassword: false,
      createdAt: now,
    })
    .run();
  db.insert(sessions)
    .values({
      tokenHash: createHash('sha256').update(token).digest('hex'),
      userId,
      csrfToken,
      createdAt: now,
      expiresAt: now + 60_000,
    })
    .run();
  return { userId, token, csrfToken };
}
const generate: Generate = async function* () {
  yield { type: 'text', text: 'response' };
  yield { type: 'finish', reason: 'stop' };
};

describe('account chat routes', () => {
  it('enforces session auth, CSRF for cookies, and owner isolation', async () => {
    const database = openDatabase(directory());
    const owner = identity(database.db);
    const other = identity(database.db);
    const accounts = new AccountService(database.db);
    const service = new ConversationService(
      generate,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    const app = createApp({
      serverId: randomUUID(),
      accounts: { service: accounts, setupToken: 'unused' },
      chat: service,
    });
    const unauthorized = await app.request('/api/v1/chat/conversations', {
      method: 'POST',
    });
    expect(unauthorized.status).toBe(401);

    const noCsrf = await app.request('/api/v1/chat/conversations', {
      method: 'POST',
      headers: { Cookie: `betterchat_session=${owner.token}` },
    });
    expect(noCsrf.status).toBe(401);

    const createdResponse = await app.request('/api/v1/chat/conversations', {
      method: 'POST',
      headers: {
        Cookie: `betterchat_session=${owner.token}`,
        'X-CSRF-Token': owner.csrfToken,
      },
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as { id: string };

    const ownerRead = await app.request(
      `/api/v1/chat/conversations/${created.id}`,
      {
        headers: { Authorization: `Bearer ${owner.token}` },
      },
    );
    expect(ownerRead.status).toBe(200);
    const otherRead = await app.request(
      `/api/v1/chat/conversations/${created.id}`,
      {
        headers: { Authorization: `Bearer ${other.token}` },
      },
    );
    expect(otherRead.status).toBe(404);
    const otherEvents = await app.request(
      `/api/v1/chat/conversations/${created.id}/events`,
      { headers: { Authorization: `Bearer ${other.token}` } },
    );
    expect(otherEvents.status).toBe(404);
    const ownerList = await app.request('/api/v1/chat/conversations', {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    expect(ownerList.status).toBe(200);
    expect(await ownerList.json()).toMatchObject([{ id: created.id }]);
    const deleted = await app.request(
      `/api/v1/chat/conversations/${created.id}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${owner.token}` },
      },
    );
    expect(deleted.status).toBe(200);
    const afterDelete = await app.request(
      `/api/v1/chat/conversations/${created.id}`,
      { headers: { Authorization: `Bearer ${owner.token}` } },
    );
    expect(afterDelete.status).toBe(404);

    service.close();
    database.close();
  });
});
