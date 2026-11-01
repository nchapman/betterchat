import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { sessions, users } from '../db/schema.js';
import { ConversationService } from '../spike/conversations.js';
import { SqliteConversationPersistence } from './persistence.js';
import { pdfAdmission } from '../services/resource-admission.js';
import { AccountService } from '../services/accounts.js';
import { createApp } from '../app.js';
import { exportConversation, conversationTitle } from '../../shared/history.js';
import type { Conversation } from '../../shared/chat.js';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-history-'));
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
        displayName: 'User',
        role: 'owner',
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
  const persistence = new SqliteConversationPersistence(database.db);
  const service = new ConversationService(
    async function* (messages) {
      yield { type: 'text', text: `Answer about ${messages.at(-1)?.text}` };
      yield { type: 'finish', reason: 'stop' };
    },
    2000,
    persistence,
  );
  cleanup.push(() => service.close());
  const app = createApp({
    serverId: database.serverId,
    chat: service,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
  });
  return { dir, database, owner, other, service, persistence, app };
}
async function completed(
  service: ConversationService,
  id: string,
  owner: string,
): Promise<Conversation> {
  const state = service.snapshot(id, owner);
  if (state.run?.status !== 'running') return state;
  return new Promise((resolve) => {
    const unsubscribe = service.subscribe(
      id,
      () => {
        const state = service.snapshot(id, owner);
        if (state.run?.status !== 'running') {
          unsubscribe();
          resolve(state);
        }
      },
      owner,
    );
  });
}
async function send(service: ConversationService, owner: string, text: string) {
  const state = service.create(owner);
  service.command(
    state.id,
    { action: 'send', revision: 0, requestId: randomUUID(), text },
    owner,
  );
  return completed(service, state.id, owner);
}

describe('history organization, search, and export', () => {
  it('persists titles/pins/archive flags and rejects stale or cross-account edits', async () => {
    const { service, owner, other, dir } = fixture();
    const state = await send(service, owner, 'automatic title');
    expect(conversationTitle(state)).toBe('automatic title');
    const saved = service.updateHistory(state.id, owner, {
      revision: state.revision,
      title: 'Research notes',
      pinned: true,
      archived: true,
    });
    expect(saved).toMatchObject({
      title: 'Research notes',
      pinned: true,
      archived: true,
    });
    expect(() =>
      service.updateHistory(state.id, owner, {
        revision: state.revision,
        title: 'Stale',
      }),
    ).toThrow('changed');
    expect(() =>
      service.updateHistory(state.id, other, {
        revision: saved.revision,
        title: 'Private',
      }),
    ).toThrow('not found');
    const reopened = openDatabase(dir);
    try {
      expect(
        new SqliteConversationPersistence(reopened.db).load(owner, state.id),
      ).toEqual(saved);
    } finally {
      reopened.close();
    }
  });
  it('searches Unicode titles/messages, updates edited content, and removes deleted sources', async () => {
    const { service, owner, other } = fixture();
    let state = await send(service, owner, 'Café telescope');
    await send(service, other, 'private telescope');
    expect(
      service
        .search(owner, 'cafe telescope')
        .some((result) => result.messageId === state.messages[0]?.id),
    ).toBe(true);
    expect(service.search(owner, 'private')).toEqual([]);
    expect(service.search(other, 'cafe')).toEqual([]);
    expect(() => service.search(owner, '" OR *')).not.toThrow();
    state = service.updateHistory(state.id, owner, {
      revision: state.revision,
      title: 'Astronomy archive',
      archived: true,
    });
    expect(service.search(owner, 'Astronomy')).toEqual([
      expect.objectContaining({
        conversationId: state.id,
        messageId: null,
        archived: true,
      }),
    ]);
    service.command(
      state.id,
      {
        action: 'edit',
        requestId: randomUUID(),
        revision: state.revision,
        text: 'replacement microscope',
      },
      owner,
    );
    state = await completed(service, state.id, owner);
    expect(service.search(owner, 'telescope')).toEqual([]);
    expect(
      service
        .search(owner, 'microscope')
        .some((result) => result.messageId === state.messages[0]?.id),
    ).toBe(true);
    service.delete(state.id, owner);
    expect(service.search(owner, 'Astronomy')).toEqual([]);
    expect(service.search(owner, 'microscope')).toEqual([]);
    expect(service.search(other, 'private').length).toBeGreaterThan(0);
  });
  it('authenticates metadata/search/export routes and exports without connection secrets', async () => {
    const { app, service, owner, other } = fixture();
    const state = await send(service, owner, 'export & search');
    const root = `/api/v1/chat/conversations/${state.id}`;
    expect((await app.request('/api/v1/chat/search?q=export')).status).toBe(
      401,
    );
    expect(
      (
        await app.request(`${root}/export`, {
          headers: { Authorization: `Bearer ${other}` },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(`${root}/history`, {
          method: 'POST',
          headers: {
            Cookie: `betterchat_session=${owner}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ revision: state.revision, title: 'New' }),
        })
      ).status,
    ).toBe(401);
    const updated = await app.request(`${root}/history`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ revision: state.revision, title: 'Export notes' }),
    });
    expect(updated.status).toBe(200);
    const result = await app.request('/api/v1/chat/search?q=export', {
      headers: { Authorization: `Bearer ${owner}` },
    });
    expect(result.status).toBe(200);
    expect((await result.json()).length).toBeGreaterThan(0);
    const json = await app.request(`${root}/export?format=json`, {
      headers: { Authorization: `Bearer ${owner}` },
    });
    expect(json.headers.get('content-disposition')).toContain(
      `conversation-${state.id}.json`,
    );
    expect(await json.json()).toMatchObject({
      format: 'betterchat.conversation',
      version: 1,
      conversation: { title: 'Export notes' },
    });
    const markdown = await app.request(`${root}/export?format=markdown`, {
      headers: { Authorization: `Bearer ${owner}` },
    });
    expect(await markdown.text()).toContain('# Export notes');
    expect(
      exportConversation(
        {
          ...state,
          messages: [
            {
              id: randomUUID(),
              role: 'assistant',
              text: '<script>alert(1)</script>',
            },
          ],
        },
        'markdown',
      ),
    ).not.toContain('<script>');
  });
  it('returns the PDF quota contract over authenticated HTTP while another owner can export', async () => {
    const { app, service, owner, other } = fixture();
    const state = await send(service, owner, 'Busy PDF');
    const otherState = await send(service, other, 'Independent PDF');
    // Hold the same lease an actual PDF child retains until close, avoiding
    // timing assumptions about authentication microtasks and worker startup.
    const lease = pdfAdmission.acquire(owner);
    try {
      const [blocked, independent] = await Promise.all([
        app.request(
          `/api/v1/chat/conversations/${state.id}/export?format=pdf`,
          {
            headers: { Authorization: `Bearer ${owner}` },
          },
        ),
        app.request(
          `/api/v1/chat/conversations/${otherState.id}/export?format=pdf`,
          {
            headers: { Authorization: `Bearer ${other}` },
          },
        ),
      ]);
      expect(independent.status).toBe(200);
      expect(independent.headers.get('content-type')).toBe('application/pdf');
      expect(
        Buffer.from(await independent.arrayBuffer())
          .subarray(0, 5)
          .toString(),
      ).toBe('%PDF-');
      expect(blocked.status).toBe(429);
      expect
        .soft(await blocked.json())
        .toMatchObject({ error: { code: 'PDF_EXPORT_FAILED' } });
      expect(blocked.headers.get('Retry-After')).toBe('1');
    } finally {
      lease.release();
    }
  });
  it('returns the PDF quota contract when the authenticated owner exhausts starts', async () => {
    const { app, service, owner } = fixture();
    const state = await send(service, owner, 'Rate limited PDF');
    for (let i = 0; i < 12; i++) pdfAdmission.acquire(owner).release();
    const response = await app.request(
      `/api/v1/chat/conversations/${state.id}/export?format=pdf`,
      {
        headers: { Authorization: `Bearer ${owner}` },
      },
    );
    expect(response.status).toBe(429);
    expect
      .soft(await response.json())
      .toMatchObject({ error: { code: 'PDF_EXPORT_FAILED' } });
    expect(response.headers.get('Retry-After')).toMatch(/^[1-9]\d*$/);
    expect(Number(response.headers.get('Retry-After'))).toBeLessThanOrEqual(60);
  });
  it('downloads an owner-private searchable PDF without modifying the conversation', async () => {
    const { app, service, owner, other } = fixture();
    const state = await send(
      service,
      owner,
      'Café PDF <script>alert(1)</script> 🌱',
    );
    const url = `/api/v1/chat/conversations/${state.id}/export?format=pdf`;
    expect((await app.request(url)).status).toBe(401);
    expect(
      (
        await app.request(url, {
          headers: { Authorization: `Bearer ${other}` },
        })
      ).status,
    ).toBe(404);
    const response = await app.request(url, {
      headers: { Authorization: `Bearer ${owner}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-disposition')).toContain(
      `conversation-${state.id}.pdf`,
    );
    const data = new Uint8Array(await response.arrayBuffer());
    expect(Buffer.from(data.subarray(0, 5)).toString()).toBe('%PDF-');
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const pdf = await getDocument({ data, isEvalSupported: false }).promise;
    try {
      const content = await (await pdf.getPage(1)).getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ');
      expect(text).toContain('Café PDF <script>alert(1)</script>');
      expect(text).toContain('U+1F331');
      expect(text).toContain('Answer about');
      expect(await pdf.getJSActions()).toBeNull();
      expect(await (await pdf.getPage(1)).getAnnotations()).toEqual([]);
    } finally {
      await pdf.destroy();
    }
    expect(service.snapshot(state.id, owner)).toEqual(state);
  });
  it('backfills existing conversations when the FTS migration is applied', () => {
    const sqlite = new Database(':memory:');
    try {
      sqlite.exec(
        'CREATE TABLE conversations (id TEXT PRIMARY KEY, owner_id TEXT, state TEXT)',
      );
      sqlite.prepare('INSERT INTO conversations VALUES (?, ?, ?)').run(
        'chat',
        'owner',
        JSON.stringify({
          messages: [{ id: 'message', text: 'migration comet' }],
        }),
      );
      sqlite.exec(
        readFileSync(
          new URL('../../../drizzle/0004_history_search.sql', import.meta.url),
          'utf8',
        ),
      );
      expect(
        sqlite
          .prepare(
            "SELECT message_id FROM history_fts WHERE history_fts MATCH 'comet' AND message_id != ''",
          )
          .all(),
      ).toEqual([{ message_id: 'message' }]);
      sqlite.prepare('DELETE FROM conversations WHERE id = ?').run('chat');
      expect(
        sqlite.prepare('SELECT count(*) AS n FROM history_fts').get(),
      ).toEqual({ n: 0 });
    } finally {
      sqlite.close();
    }
  });
});

it('backfills summary metadata without requiring valid snapshots for every row', () => {
  const sqlite = new Database(':memory:');
  try {
    sqlite.pragma('foreign_keys = ON');
    sqlite.exec(
      'CREATE TABLE conversations (id TEXT PRIMARY KEY, owner_id TEXT, state TEXT, updated_at INTEGER)',
    );
    const insert = sqlite.prepare(
      'INSERT INTO conversations VALUES (?, ?, ?, ?)',
    );
    insert.run(
      'valid',
      'owner',
      JSON.stringify({
        revision: 3,
        pinned: true,
        messages: [
          { role: 'assistant', text: 'Not the title' },
          { role: 'user', text: 'User title' },
        ],
        run: null,
      }),
      42,
    );
    insert.run('damaged', 'owner', 'invalid json', 43);
    sqlite.exec(
      readFileSync(
        new URL(
          '../../../drizzle/0014_overjoyed_mephisto.sql',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    expect(
      sqlite
        .prepare(
          'SELECT id, first_user_text, revision, pinned, updated_at FROM conversation_summaries',
        )
        .all(),
    ).toEqual([
      {
        id: 'valid',
        first_user_text: 'User title',
        revision: 3,
        pinned: 1,
        updated_at: 42,
      },
    ]);
    sqlite.prepare('DELETE FROM conversations WHERE id = ?').run('valid');
    expect(
      sqlite.prepare('SELECT id FROM conversation_summaries').all(),
    ).toEqual([]);
  } finally {
    sqlite.close();
  }
});

it('selects the latest summary independently of pins and within history filters', () => {
  const { database, owner, other } = fixture();
  let now = 1;
  const persistence = new SqliteConversationPersistence(
    database.db,
    () => now++,
  );
  const projectId = randomUUID();
  const create = (
    ownerId: string,
    pinned = false,
    archived = false,
    project: string | null = null,
  ) => {
    const id = randomUUID();
    persistence.create(ownerId, {
      id,
      revision: 0,
      pinned,
      archived,
      projectId: project,
      messages: [],
      run: null,
    });
    return id;
  };
  const pinned = create(owner, true);
  const recent = create(owner);
  const project = create(owner, false, false, projectId);
  const archived = create(owner, false, true);
  create(other);
  const page = persistence.historyPage(owner, {
    archived: 'false',
    projectId: 'unassigned',
  });
  expect(page.items[0]?.id).toBe(pinned);
  expect(page.latestId).toBe(recent);
  expect(persistence.historyPage(owner, { archived: 'false' }).latestId).toBe(
    project,
  );
  expect(
    persistence.historyPage(owner, { archived: 'false', projectId }).latestId,
  ).toBe(project);
  expect(persistence.historyPage(owner, { archived: 'true' }).latestId).toBe(
    archived,
  );
  expect(
    persistence.historyPage(owner, { archived: 'true', projectId }).latestId,
  ).toBeNull();
});

it('pages projection with tie-safe ordering, filters, isolation and strict cursors', async () => {
  const { database, owner, other, persistence, app } = fixture();
  const projectId = randomUUID();
  const fixed = new SqliteConversationPersistence(database.db, () => 123);
  for (let i = 0; i < 115; i++)
    fixed.create(owner, {
      id: randomUUID(),
      revision: 0,
      pinned: i % 3 === 0,
      archived: i >= 110,
      projectId: i % 2 ? projectId : null,
      messages: [{ id: randomUUID(), role: 'user', text: 'hello\n  world' }],
      run: null,
    });
  fixed.create(other, {
    id: randomUUID(),
    revision: 0,
    messages: [],
    run: null,
  });
  const seen = [];
  let cursor: string | undefined;
  do {
    const page = fixed.historyPage(owner, { archived: 'false', cursor });
    expect(page.items.length).toBeLessThanOrEqual(50);
    expect(JSON.stringify(page)).not.toContain('messages');
    expect(page.items.every((item) => item.title === 'hello world')).toBe(true);
    seen.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(seen).toHaveLength(110);
  expect(new Set(seen.map((item) => item.id)).size).toBe(110);
  expect(seen).toEqual(
    [...seen].sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.id.localeCompare(a.id),
    ),
  );
  expect(fixed.historyPage(owner, { archived: 'true' }).items).toHaveLength(5);
  expect(
    fixed
      .historyPage(owner, { archived: 'false', projectId })
      .items.every((item) => item.projectId === projectId),
  ).toBe(true);
  expect(
    fixed
      .historyPage(owner, { archived: 'false', projectId: 'unassigned' })
      .items.every((item) => item.projectId === null),
  ).toBe(true);
  expect(() =>
    persistence.historyPage(owner, { archived: 'false', cursor: 'e30' }),
  ).toThrow('cursor');
  for (const query of [
    'archived=bad',
    'projectId=bad',
    'cursor=e30',
    'archived=true&archived=false',
  ]) {
    const response = await app.request(`/api/v1/chat/history?${query}`, {
      headers: { Authorization: `Bearer ${owner}` },
    });
    expect(response.status).toBe(400);
  }
  const response = await app.request('/api/v1/chat/conversations', {
    headers: { Authorization: `Bearer ${owner}` },
  });
  expect(response.status).toBe(400);
});

it('maintains summaries on writes and delete, bounds idle cache and enforces durable cap', () => {
  const { owner, persistence, service } = fixture();
  const first = service.create(owner);
  for (let i = 1; i < 40; i++) service.create(owner);
  expect(
    (service as unknown as { entries: Map<string, unknown> }).entries.size,
  ).toBeLessThanOrEqual(32);
  expect(service.snapshot(first.id, owner)).toEqual(first);
  persistence.save(owner, {
    ...first,
    revision: 4,
    title: 'Changed',
    archived: true,
  });
  expect(
    persistence.historyPage(owner, { archived: 'true' }).items[0],
  ).toMatchObject({ id: first.id, title: 'Changed', revision: 4 });
  persistence.delete(owner, first.id);
  expect(persistence.historyPage(owner, { archived: 'true' }).items).toEqual(
    [],
  );
  for (let i = 39; i < 1000; i++)
    persistence.create(owner, {
      id: randomUUID(),
      revision: 0,
      messages: [],
      run: null,
    });
  expect(() => service.create(owner)).toThrow('1000-conversation');
});
