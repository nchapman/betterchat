import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { users, sessions } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { DocumentService } from '../services/documents.js';
import { ProjectService } from '../services/projects.js';
import { PortabilityService } from '../services/portability.js';
import { ConversationService } from '../spike/conversations.js';
import { SqliteConversationPersistence } from './persistence.js';
import { createApp } from '../app.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import { assembleContext } from '../../shared/context.js';
import type { Conversation } from '../../shared/chat.js';
import type { DocumentInfo, DocumentContext } from '../../shared/documents.js';
const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-documents-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(database.close);
  const alice = randomUUID(),
    bob = randomUUID();
  for (const id of [alice, bob]) {
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: 'Document user',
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
        expiresAt: Date.now() + 60_000,
      })
      .run();
  }
  const documents = new DocumentService(database.db),
    projects = new ProjectService(database.db),
    portability = new PortabilityService(database.db);
  const seen: { role: string; text: string }[][] = [];
  const chat = new ConversationService(
    async function* (messages) {
      seen.push(messages.map(({ role, text }) => ({ role, text })));
      yield { type: 'text', text: 'Document answer' };
      yield { type: 'finish', reason: 'stop' };
    },
    2000,
    new SqliteConversationPersistence(database.db),
  );
  cleanup.push(() => chat.close());
  const app = createApp({
    serverId: database.serverId,
    chat,
    documents,
    projects,
    portability,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
  });
  const request = (
    owner: string,
    path: string,
    method = 'GET',
    body?: unknown,
  ) =>
    app.request(`http://localhost/api/v1/chat${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${owner}`,
        ...(body instanceof FormData
          ? {}
          : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined
        ? {}
        : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
  const upload = (
    owner: string,
    name: string,
    text: string,
    projectId?: string,
  ) => {
    const form = new FormData();
    form.set('file', new File([text], name));
    if (projectId) form.set('projectId', projectId);
    return request(owner, '/documents', 'POST', form);
  };
  return {
    dir,
    alice,
    bob,
    database,
    documents,
    projects,
    portability,
    chat,
    seen,
    app,
    request,
    upload,
  };
}
async function finished(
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
        const value = chat.snapshot(id, owner);
        if (value.run?.status !== 'running') {
          unsubscribe();
          resolve(value);
        }
      },
      owner,
    );
  });
}
it('downloads intact originals without requiring a derived artifact and deletes damaged files', async () => {
  const f = fixture();
  const original = 'Recover this original 🪐\r\n';
  const response = await f.upload(f.alice, 'recover.txt', original);
  const file = (await response.json()) as DocumentInfo;
  const derivedPath = join(f.dir, 'derived', 'documents', `${file.id}.txt`);
  expect(statSync(derivedPath).isFile()).toBe(true);
  unlinkSync(derivedPath);
  const download = await f.request(f.alice, `/documents/${file.id}/content`);
  expect(download.status).toBe(200);
  expect(await download.text()).toBe(original);
  unlinkSync(join(f.dir, 'uploads', 'documents', `${file.id}.bin`));
  expect(
    (await f.request(f.alice, `/documents/${file.id}`, 'DELETE')).status,
  ).toBe(204);
  expect(
    (await f.request(f.alice, `/documents/${file.id}/content`)).status,
  ).toBe(404);
});
it('authorizes rich-document recovery and returns exact originals before extraction', async () => {
  const f = fixture();
  const original = '%PDF-1.4\nOriginal bytes retained while queued\n';
  const uploaded = await f.upload(f.alice, 'queued.pdf', original);
  expect(uploaded.status).toBe(201);
  const file = (await uploaded.json()) as DocumentInfo;
  expect(file.status).toBe('queued');
  expect(file).not.toHaveProperty('originalBase64');
  for (const action of ['cancel', 'retry']) {
    const path = `/documents/${file.id}/${action}`;
    expect(
      (await f.app.request(`/api/v1/chat${path}`, { method: 'POST' })).status,
    ).toBe(401);
    expect((await f.request(f.bob, path, 'POST')).status).toBe(404);
    expect(
      (
        await f.app.request(`/api/v1/chat${path}`, {
          method: 'POST',
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${f.alice}` },
        })
      ).status,
    ).toBe(401);
  }
  expect(
    (
      await f.request(f.alice, '/documents/retrieve', 'POST', {
        documentIds: [file.id],
        query: '',
      })
    ).status,
  ).toBe(409);
  expect((await f.request(f.alice, '/backup')).status).toBe(409);
  const cancelled = await f.request(
    f.alice,
    `/documents/${file.id}/cancel`,
    'POST',
  );
  expect(cancelled.status).toBe(200);
  expect(await cancelled.json()).toMatchObject({
    id: file.id,
    status: 'cancelled',
  });
  const retried = await f.request(
    f.alice,
    `/documents/${file.id}/retry`,
    'POST',
  );
  expect(retried.status).toBe(200);
  expect(await retried.json()).toMatchObject({ id: file.id, status: 'queued' });
  expect((await f.upload(f.alice, 'queued.pdf', original)).status).toBe(201);
  expect(f.documents.list(f.alice)).toHaveLength(1);
  expect(
    await (await f.request(f.alice, `/documents/${file.id}/content`)).text(),
  ).toBe(original);
});
it('stores UTF-8 bytes privately, associates only owned projects, and downloads unsafe markup as an attachment', async () => {
  const f = fixture(),
    project = f.projects.save(f.alice, {
      name: 'Research',
      instructions: '',
      model: '',
    });
  const content = '\uFEFF<h1>Untrusted file</h1>\r\nRevenue: €42\n';
  const response = await f.upload(f.alice, 'report.html', content, project.id);
  expect(response.status).toBe(201);
  const file = (await response.json()) as DocumentInfo;
  expect(file.projectId).toBe(project.id);
  expect(file.bytes).toBe(Buffer.byteLength(content));
  expect(file).not.toHaveProperty('content');
  expect(
    f.documents.retrieve(f.alice, { documentIds: [file.id], query: '' })
      .sources,
  ).toMatchObject([{ startLine: 1, endLine: 2, text: content }]);
  const download = await f.request(f.alice, `/documents/${file.id}/content`);
  expect(download.headers.get('Content-Type')).toBe('application/octet-stream');
  expect(download.headers.get('Content-Disposition')).toContain('attachment;');
  expect(download.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(Buffer.from(await download.arrayBuffer())).toEqual(
    Buffer.from(content),
  );
  expect(await (await f.request(f.bob, '/documents')).json()).toEqual([]);
  for (const [path, method, body] of [
    [`/documents/${file.id}/content`, 'GET', undefined],
    [`/documents/${file.id}`, 'DELETE', undefined],
    ['/documents/retrieve', 'POST', { documentIds: [file.id], query: '' }],
  ] as const)
    expect((await f.request(f.bob, path, method, body)).status).toBe(404);
  expect(
    (await f.upload(f.bob, 'stolen.txt', 'private', project.id)).status,
  ).toBe(404);
  expect(f.documents.list(f.bob)).toEqual([]);
  expect(
    (await f.request(f.alice, `/documents/${file.id}`, 'DELETE')).status,
  ).toBe(204);
  expect(
    (await f.request(f.alice, `/documents/${file.id}/content`)).status,
  ).toBe(404);
});
it('rejects unauthenticated/CSRF writes, malformed uploads, binary data, unsupported formats, and oversized files without storing them', async () => {
  const f = fixture();
  expect((await f.app.request('/api/v1/chat/documents')).status).toBe(401);
  expect(
    (
      await f.app.request('/api/v1/chat/documents', {
        method: 'POST',
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${f.alice}` },
        body: 'no csrf',
      })
    ).status,
  ).toBe(401);
  for (const [name, text] of [
    ['binary.txt', 'a\0b'],
    ['scanned.pdf', '%PDF'],
    ['empty.md', '  '],
    ['big.txt', 'x'.repeat(128001)],
  ])
    expect((await f.upload(f.alice, name!, text!)).status).toBe(400);
  expect(
    (await f.upload(f.alice, 'huge.txt', 'x'.repeat(2_100_000))).status,
  ).toBe(413);
  const form = new FormData();
  form.set('file', new File([new Uint8Array([0xff, 0xfe])], 'invalid.txt'));
  expect((await f.request(f.alice, '/documents', 'POST', form)).status).toBe(
    400,
  );
  expect(
    (await f.request(f.alice, '/documents', 'POST', { file: 'not multipart' }))
      .status,
  ).toBe(400);
  const emptyProject = new FormData();
  emptyProject.set('file', new File(['text'], 'valid.txt'));
  emptyProject.set('projectId', '');
  expect(
    (await f.request(f.alice, '/documents', 'POST', emptyProject)).status,
  ).toBe(400);
  expect(f.documents.list(f.alice)).toEqual([]);
});
it('retrieves bounded multi-file evidence, never mutates context on preview, and records only approved user-level excerpts', async () => {
  const f = fixture();
  let state = f.chat.create(f.alice);
  const first = (await (
    await f.upload(f.alice, 'alpha.md', 'Alpha launch code is ORCHID.\n')
  ).json()) as DocumentInfo;
  const second = (await (
    await f.upload(f.alice, 'beta.csv', 'team,budget\nbeta,72\n')
  ).json()) as DocumentInfo;
  const selection = {
    documentIds: [first.id, second.id],
    query: 'ORCHID budget',
  };
  const preview = (await (
    await f.request(f.alice, '/documents/retrieve', 'POST', selection)
  ).json()) as DocumentContext;
  expect(preview.sources).toHaveLength(2);
  expect(preview.sources.map((source) => source.name)).toEqual([
    'alpha.md',
    'beta.csv',
  ]);
  expect(f.chat.snapshot(state.id, f.alice)).toEqual(state);
  state = await (
    await f.request(f.alice, `/conversations/${state.id}/documents`, 'POST', {
      revision: 0,
      selection,
    })
  ).json();
  expect(state.documentSources).toEqual(preview);
  expect(
    (
      await f.request(f.alice, `/conversations/${state.id}/documents`, 'POST', {
        revision: 0,
        selection: null,
      })
    ).status,
  ).toBe(409);
  const context = assembleContext(state, { instructions: '', model: '' });
  expect(context.messages[0]!.role).toBe('user');
  expect(context.messages[0]!.text).toContain('untrusted evidence');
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
      f.alice,
      {
        instructions: '',
        model: '',
        parameters: { contextWindow: 128, maxOutputTokens: 64 },
      },
    ),
  ).toThrow('exceeds');
  expect(f.chat.snapshot(state.id, f.alice)).toEqual(state);
  f.chat.command(
    state.id,
    {
      action: 'send',
      text: 'Explain',
      revision: state.revision,
      requestId: randomUUID(),
    },
    f.alice,
  );
  expect(() =>
    f.chat.updateDocumentSources(
      state.id,
      f.alice,
      f.chat.snapshot(state.id, f.alice).revision,
      null,
    ),
  ).toThrow('running');
  state = await finished(f.chat, state.id, f.alice);
  expect(f.seen[0]![0]!.text).toContain('ORCHID');
  expect(state.messages).toHaveLength(2);
  expect(state.run?.context?.documentSources).toEqual(preview);
  f.documents.delete(f.alice, first.id);
  expect(f.chat.snapshot(state.id, f.alice).documentSources).toEqual(preview);
  state = f.chat.updateDocumentSources(state.id, f.alice, state.revision, null);
  expect(state.run?.context?.documentSources).toEqual(preview);
  expect(
    assembleContext(state, { instructions: '', model: '' }).messages.some(
      (message) => message.text.includes('ORCHID'),
    ),
  ).toBe(false);
});
it('round-trips original files and remaps project/document context references atomically, including replayed imports', async () => {
  const f = fixture(),
    project = f.projects.save(f.alice, {
      name: 'Library',
      instructions: '',
      model: '',
    });
  const bytes = Buffer.from('Original Unicode 🪐\r\nBudget 72\n');
  const file = f.documents.upload(f.alice, 'notes.txt', bytes, project.id);
  let state = f.chat.create(f.alice);
  state = f.chat.updateDocumentSources(
    state.id,
    f.alice,
    state.revision,
    f.documents.retrieve(f.alice, { documentIds: [file.id], query: 'Budget' }),
  );
  f.chat.command(
    state.id,
    {
      action: 'send',
      text: 'budget?',
      revision: state.revision,
      requestId: randomUUID(),
    },
    f.alice,
  );
  await finished(f.chat, state.id, f.alice);
  const backup = f.portability.export(f.alice),
    request = { requestId: randomUUID(), backup };
  const imported = f.portability.import(f.bob, request);
  expect(f.portability.import(f.bob, request)).toEqual(imported);
  const restored = f.documents.get(f.bob, imported.documentIds![0]!);
  expect(Buffer.from(restored.content)).toEqual(bytes);
  expect(restored.projectId).toBe(imported.projectIds[0]);
  expect(restored.id).not.toBe(file.id);
  const copied = f.chat.snapshot(imported.conversationIds[0]!, f.bob);
  expect(copied.documentSources?.sources[0]!.documentId).toBe(restored.id);
  expect(copied.run?.context?.documentSources?.sources[0]!.documentId).toBe(
    restored.id,
  );
  expect(
    copied.messages.at(-1)?.evidence?.documentSources?.sources[0]?.documentId,
  ).toBe(restored.id);
  expect(copied.messages.at(-1)?.text).toBe(
    backup.conversations[0]!.messages.at(-1)?.text,
  );
  const damaged = structuredClone(backup);
  damaged.documents![0]!.sha256 = '0'.repeat(64);
  expect(() =>
    f.portability.import(f.bob, { requestId: randomUUID(), backup: damaged }),
  ).toThrow('checksum');
  expect(f.documents.list(f.bob)).toHaveLength(1);
});
it('bounds long-line Unicode chunks and enforces document counts independently for each account', async () => {
  const f = fixture();
  const file = f.documents.upload(
    f.alice,
    'long.txt',
    Buffer.from('🪐'.repeat(10000)),
    null,
  );
  const found = f.documents.retrieve(f.alice, {
    documentIds: [file.id],
    query: '',
  });
  expect(found.sources).toHaveLength(8);
  expect(found.limited).toBe(true);
  expect(
    found.sources.every(
      (source) => source.text.length <= 1800 && !source.text.includes('\uFFFD'),
    ),
  ).toBe(true);
  expect(
    f.documents.retrieve(f.alice, {
      documentIds: [file.id],
      query: 'notpresent',
    }).sources,
  ).toEqual([]);
  for (let i = 1; i < 20; i++)
    f.documents.upload(f.alice, `${i}.txt`, Buffer.from('text'), null);
  expect(() =>
    f.documents.upload(f.alice, 'overflow.txt', Buffer.from('text'), null),
  ).toThrow('20-document');
  expect(
    f.documents.upload(f.bob, 'allowed.txt', Buffer.from('text'), null),
  ).toBeTruthy();
});
