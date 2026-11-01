import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createCanvas } from '@napi-rs/canvas';
import { DocumentService } from '../services/documents.js';
import { openDatabase } from '../db/database.js';
import {
  backupImports,
  documents,
  conversations,
  projects,
  providers,
  sessions,
  users,
} from '../db/schema.js';
import { PortabilityService } from '../services/portability.js';
import { AccountService } from '../services/accounts.js';
import { ConversationService } from '../spike/conversations.js';
import { SqliteConversationPersistence } from './persistence.js';
import { createApp } from '../app.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import { MAX_ACCOUNT_CONVERSATIONS } from '../../shared/history.js';
import { MAX_BACKUP_BYTES, type Backup } from '../../shared/backup.js';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-backups-'));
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
        displayName: 'Backup user',
        role: 'member',
        passwordHash: 'private-password-hash',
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
  const persistence = new SqliteConversationPersistence(database.db);
  const chat = new ConversationService(
    async function* () {
      yield { type: 'finish', reason: 'stop' };
    },
    1000,
    persistence,
  );
  cleanup.push(() => chat.close());
  const portability = new PortabilityService(database.db);
  const app = createApp({
    serverId: database.serverId,
    chat,
    portability,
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
  function seed(actor: string, backup: Backup) {
    for (const project of backup.projects)
      database.db
        .insert(projects)
        .values({
          ...project,
          ownerId: actor,
          parameters: JSON.stringify(project.parameters ?? {}),
        })
        .run();
    for (const state of backup.conversations) persistence.create(actor, state);
  }
  return {
    dir,
    database,
    owner,
    other,
    persistence,
    chat,
    portability,
    app,
    request,
    seed,
  };
}
it('rejects an expanded-valid account whose unique transcript bytes exceed the wire cap without changing it', async () => {
  const f = fixture();
  const source: Backup = {
    format: 'betterchat.backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: [],
    conversations: Array.from({ length: 20 }, () => ({
      id: randomUUID(),
      revision: 0,
      run: null,
      messages: Array.from({ length: 41 }, () => ({
        id: randomUUID(),
        role: 'assistant' as const,
        text: 'x'.repeat(32000),
      })),
    })),
  };
  for (const state of source.conversations)
    f.persistence.create(f.owner, state);
  const response = await f.request(f.owner, '/backup');
  expect(response.status).toBe(409);
  expect(await response.text()).toContain('No partial backup was exported');
  expect(f.persistence.count(f.owner)).toBe(20);
  expect(f.persistence.load(f.owner, source.conversations[0]!.id)).toEqual(
    source.conversations[0],
  );
}, 15000);

it('round-trips more than 20 chats without truncation or duplicate retry imports', () => {
  const f = fixture();
  const source = sample();
  source.conversations = Array.from({ length: 21 }, () => ({
    ...source.conversations[0]!,
    id: randomUUID(),
  }));
  f.seed(f.owner, source);
  const backup = f.portability.export(f.owner);
  expect(backup.conversations).toHaveLength(21);
  const request = { requestId: randomUUID(), backup };
  const imported = f.portability.import(f.other, request);
  expect(imported.conversationIds).toHaveLength(21);
  expect(f.portability.import(f.other, request)).toEqual(imported);
  expect(f.persistence.count(f.other)).toBe(21);
  expect(
    f.persistence.load(f.other, imported.conversationIds[20]!)?.messages,
  ).toMatchObject(
    source.conversations[20]!.messages.map(({ role, text }) => ({
      role,
      text,
    })),
  );
});

it('rejects oversized stored snapshots before parsing their removable fields', () => {
  const f = fixture();
  const state = f.chat.create(f.owner);
  f.database.db.$client
    .prepare(
      `UPDATE conversations SET state = json_object(
    'id', id, 'revision', 0, 'run', NULL, 'messages', json('[]'),
    'unused', printf('%*s', ?, '')) WHERE id = ?`,
    )
    .run(64_000_001, state.id);
  expect(() => f.portability.export(f.owner)).toThrow('64 MB');
  expect(f.persistence.count(f.owner)).toBe(1);
}, 15_000);

it('backs up image originals without OCR text and restores provenance without restoring send consent', () => {
  const f = fixture();
  const files = new DocumentService(f.database.db);
  const canvas = createCanvas(32, 32);
  canvas.getContext('2d').fillRect(0, 0, 32, 32);
  const bytes = canvas.toBuffer('image/png');
  const document = files.upload(f.owner, 'photo.png', bytes, null);
  f.database.db
    .update(documents)
    .set({ status: 'failed', error: 'No readable text' })
    .where(eq(documents.id, document.id))
    .run();
  const image = {
    documentId: document.id,
    name: document.name,
    sha256: document.sha256,
    bytes: document.bytes,
    mediaType: 'image/png' as const,
  };
  const state = f.chat.create(f.owner);
  state.imageSources = [image];
  state.messages = [
    { id: randomUUID(), role: 'user', text: 'Describe this image' },
    {
      id: randomUUID(),
      role: 'assistant',
      text: 'A dark square.',
      evidence: { imageSources: [image] },
    },
  ];
  f.persistence.save(f.owner, state);
  const backup = f.portability.export(f.owner);
  const imported = f.portability.import(f.other, {
    requestId: randomUUID(),
    backup,
  });
  const restored = f.persistence.load(f.other, imported.conversationIds[0]!)!;
  expect(restored.imageSources).toBeNull();
  expect(restored.messages[1]!.evidence?.imageSources).toEqual([
    { ...image, documentId: imported.documentIds![0] },
  ]);
  expect(
    Buffer.from(files.original(f.other, imported.documentIds![0]!)),
  ).toEqual(bytes);
  expect(f.persistence.load(f.owner, state.id)?.imageSources).toEqual([image]);
});

function sample(): Backup {
  const projectId = randomUUID();
  return {
    format: 'betterchat.backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: [
      {
        id: projectId,
        name: 'Private research',
        instructions: 'Explain clearly.',
        model: 'fixture-model',
        revision: 4,
      },
    ],
    conversations: [
      {
        id: randomUUID(),
        projectId,
        revision: 12,
        title: 'Astronomy notes',
        pinned: true,
        archived: true,
        messages: [
          { id: randomUUID(), role: 'user', text: 'Explain nebulae.' },
          {
            id: randomUUID(),
            role: 'assistant',
            text: 'Clouds of gas and dust.',
          },
        ],
        run: {
          id: randomUUID(),
          status: 'completed',
          awaitingFirstToken: false,
          replacesResponse: false,
          instructions: 'Explain clearly.',
          model: 'fixture-model',
          providerId: randomUUID(),
          finishReason: 'stop',
        },
      },
    ],
  };
}

it('exports only caller-owned text records with attachment headers and no account/session secrets', async () => {
  const f = fixture(),
    source = sample();
  f.seed(f.owner, source);
  f.seed(f.other, sample());
  f.database.db
    .insert(providers)
    .values({
      id: source.conversations[0]!.run!.providerId!,
      ownerId: f.owner,
      scope: 'personal',
      name: 'Private provider',
      baseURL: 'http://private-model.example/v1',
      model: 'fixture-model',
      credentials: 'ciphertext-must-not-leak',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    .run();
  const response = await f.request(f.owner, '/backup');
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Disposition')).toContain(
    'attachment; filename="betterchat-backup-v2.json"',
  );
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  const body = await response.json();
  expect(body).toMatchObject({
    format: 'betterchat.backup',
    version: 2,
    projects: source.projects,
    conversations: source.conversations,
  });
  expect(body.projects).toHaveLength(1);
  expect(body.conversations).toHaveLength(1);
  const text = JSON.stringify(body);
  for (const secret of [
    f.owner,
    f.other,
    'private-password-hash',
    'tokenHash',
    'csrfToken',
    'credentials',
    'ciphertext-must-not-leak',
    'private-model.example',
  ])
    expect(text).not.toContain(secret);
  expect((await f.app.request('/api/v1/chat/backup')).status).toBe(401);
});

it('round-trips into fresh records, remaps membership and IDs, preserves content, and indexes imported messages', () => {
  const f = fixture(),
    source = sample();
  f.seed(f.owner, source);
  const backup = f.portability.export(f.owner);
  const result = f.portability.import(f.other, {
    requestId: randomUUID(),
    backup,
  });
  expect(result.projectIds[0]).not.toBe(source.projects[0]!.id);
  expect(result.conversationIds[0]).not.toBe(source.conversations[0]!.id);
  const restored = f.chat.snapshot(result.conversationIds[0]!, f.other);
  expect(restored).toMatchObject({
    revision: 0,
    projectId: result.projectIds[0],
    title: 'Astronomy notes',
    pinned: true,
    archived: true,
    run: {
      instructions: 'Explain clearly.',
      model: 'fixture-model',
      providerId: source.conversations[0]!.run!.providerId,
    },
  });
  expect(restored.messages.map(({ role, text }) => ({ role, text }))).toEqual(
    source.conversations[0]!.messages.map(({ role, text }) => ({ role, text })),
  );
  expect(restored.messages[0]!.id).not.toBe(
    source.conversations[0]!.messages[0]!.id,
  );
  expect(restored.run!.id).not.toBe(source.conversations[0]!.run!.id);
  expect(() => f.chat.snapshot(restored.id, f.owner)).toThrow(
    'Conversation not found',
  );
  expect(f.persistence.search(f.other, 'nebulae')).toContainEqual(
    expect.objectContaining({
      conversationId: restored.id,
      messageId: restored.messages[0]!.id,
    }),
  );
  expect(f.chat.snapshot(source.conversations[0]!.id, f.owner)).toEqual(
    source.conversations[0],
  );
  const reopened = openDatabase(f.dir);
  cleanup.push(reopened.close);
  expect(
    new PortabilityService(reopened.db).export(f.other).conversations,
  ).toEqual([restored]);
});

it('persists import receipts, prevents duplicate retries and rejects changed payloads for a reused request ID', () => {
  const f = fixture(),
    backup = sample(),
    requestId = randomUUID();
  const first = f.portability.import(f.owner, { requestId, backup });
  const reopened = openDatabase(f.dir);
  cleanup.push(reopened.close);
  expect(
    new PortabilityService(reopened.db).import(f.owner, { requestId, backup }),
  ).toEqual(first);
  expect(f.persistence.count(f.owner)).toBe(1);
  expect(() =>
    f.portability.import(f.owner, {
      requestId,
      backup: { ...backup, conversations: [] },
    }),
  ).toThrow('different backup');
  // Receipts are account scoped, not a way to access the original importer’s records.
  expect(
    f.portability.import(f.other, { requestId, backup }).conversationIds,
  ).not.toEqual(first.conversationIds);
});

it('rejects unknown formats, duplicate IDs, dangling projects, oversized fields, and cookie requests without CSRF', async () => {
  const f = fixture(),
    backup = sample();
  for (const invalid of [
    { ...backup, version: 2 },
    { ...backup, files: [] },
    { ...backup, projects: [] },
    {
      ...backup,
      conversations: [backup.conversations[0], backup.conversations[0]],
    },
    {
      ...backup,
      projects: [{ ...backup.projects[0], instructions: 'x'.repeat(8001) }],
    },
  ]) {
    expect(
      (
        await f.request(f.owner, '/backup/import', 'POST', {
          requestId: randomUUID(),
          backup: invalid,
        })
      ).status,
    ).toBe(400);
  }
  expect(
    (
      await f.app.request('/api/v1/chat/backup/import', {
        method: 'POST',
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${f.owner}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ requestId: randomUUID(), backup }),
      })
    ).status,
  ).toBe(401);
  expect(
    (
      await f.app.request('/api/v1/chat/backup/import', {
        method: 'POST',
        headers: { Authorization: `Bearer ${f.owner}` },
        body: 'x'.repeat(MAX_BACKUP_BYTES + 1001),
      })
    ).status,
  ).toBe(413);
  expect(f.persistence.count(f.owner)).toBe(0);
  expect(f.database.db.select().from(projects).all()).toEqual([]);
});

it('rolls back projects, chats, index entries, and the receipt together when persistence fails', () => {
  const f = fixture(),
    backup = sample(),
    requestId = randomUUID();
  f.database.db.run(
    `CREATE TRIGGER reject_import BEFORE INSERT ON conversations BEGIN SELECT RAISE(ABORT, 'injected storage failure'); END;`,
  );
  expect(() => f.portability.import(f.owner, { requestId, backup })).toThrow();
  expect(f.database.db.select().from(projects).all()).toEqual([]);
  expect(f.persistence.count(f.owner)).toBe(0);
  expect(f.database.db.select().from(backupImports).all()).toEqual([]);
  expect(f.persistence.search(f.owner, 'nebulae')).toEqual([]);
  f.database.db.run('DROP TRIGGER reject_import');
  expect(
    f.portability.import(f.owner, { requestId, backup }).conversationIds,
  ).toHaveLength(1);
});

it('rejects active or damaged exports and normalizes imported unfinished runs without executing them', () => {
  const f = fixture(),
    backup = sample();
  backup.conversations[0]!.run!.status = 'running';
  f.seed(f.owner, backup);
  expect(() => f.portability.export(f.owner)).toThrow(
    'Stop or finish all responses',
  );
  const result = f.portability.import(f.other, {
    requestId: randomUUID(),
    backup,
  });
  expect(f.chat.snapshot(result.conversationIds[0]!, f.other)).toMatchObject({
    messages: [
      { role: 'user', text: 'Explain nebulae.' },
      { role: 'assistant', text: 'Clouds of gas and dust.' },
    ],
    run: { status: 'failed', error: expect.stringContaining('unfinished') },
  });
  f.database.db
    .update(conversations)
    .set({ state: '{invalid JSON' })
    .where(eq(conversations.ownerId, f.owner))
    .run();
  expect(() => f.portability.export(f.owner)).toThrow('damaged');
});

it('accepts backups above the ordinary JSON body limit without relaxing other routes', async () => {
  const f = fixture(),
    backup = sample();
  for (const message of backup.conversations[0]!.messages)
    message.text = 'x'.repeat(25_000);
  expect(
    (
      await f.request(f.owner, '/backup/import', 'POST', {
        requestId: randomUUID(),
        backup,
      })
    ).status,
  ).toBe(200);
  expect(f.persistence.list(f.owner)[0]!.messages[0]!.text).toHaveLength(
    25_000,
  );
  expect(
    (
      await f.request(f.owner, '/conversations', 'POST', {
        extra: 'x'.repeat(50_000),
      })
    ).status,
  ).toBe(413);
});

it('checks destination capacity before importing any projects or chats', () => {
  const f = fixture();
  for (let i = 0; i < MAX_ACCOUNT_CONVERSATIONS; i++)
    f.persistence.create(f.owner, {
      id: randomUUID(),
      revision: 0,
      run: null,
      messages: [],
    });
  expect(() =>
    f.portability.import(f.owner, {
      requestId: randomUUID(),
      backup: sample(),
    }),
  ).toThrow('account limit');
  expect(f.persistence.count(f.owner)).toBe(MAX_ACCOUNT_CONVERSATIONS);
  expect(f.database.db.select().from(projects).all()).toEqual([]);
  expect(f.database.db.select().from(backupImports).all()).toEqual([]);
});
