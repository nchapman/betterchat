import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../db/database.js';
import { users } from '../db/schema.js';
import { DocumentService } from './documents.js';
let dir: string;
let database: ReturnType<typeof openDatabase>;
let service: DocumentService;
const upload = (name: string, text: string, owner = 'owner') =>
  service.upload(owner, name, Buffer.from(text), null);
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fts-docs-'));
  database = openDatabase(dir);
  service = new DocumentService(database.db);
  for (const id of ['owner', 'foreign'])
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: id,
        role: 'member',
        passwordHash: '',
        createdAt: 0,
      })
      .run();
});
afterEach(() => {
  database.close();
  rmSync(dir, { recursive: true, force: true });
});
it('matches quoted prefixes, case, diacritics, Unicode and code without substring or operator injection', () => {
  const a = upload(
    'a.txt',
    'Café ALPHABET foo_bar Ελληνικά 中文\n' + '😀'.repeat(1000),
  );
  upload('unselected.txt', 'exclusive');
  const foreign = upload('foreign.txt', 'exclusive', 'foreign');
  const search = (query: string) =>
    service.retrieve('owner', { documentIds: [a.id], query });
  expect(
    database.db.get<{ n: number }>(sql`SELECT count(*) n FROM document_index`)!
      .n,
  ).toBe(0);
  for (const term of ['cafe', 'ALPHA', 'foo', 'bar', 'Ελλην', '中文'])
    expect(search(term).sources).toHaveLength(1);
  for (const term of [
    'phabet',
    'exclusive',
    '---',
    '" OR *',
    "'; DROP TABLE documents; --",
  ])
    expect(search(term).sources).toHaveLength(0);
  expect(() =>
    service.retrieve('owner', { documentIds: [foreign.id], query: '' }),
  ).toThrow();
  const sources = search('').sources;
  expect(sources.map((s) => s.text).join('')).toBe(
    service.get('owner', a.id).content,
  );
  for (const source of sources) {
    expect(source.text.length).toBeLessThanOrEqual(1800);
    expect(Buffer.from(source.text).toString() === source.text).toBe(true);
    expect(source.endLine).toBe(2);
    expect(source.documentId).toBe(a.id);
    expect(source.sha256).toBe(a.sha256);
  }
});
it.each([
  {
    content: 'a'.repeat(1799) + '\n' + '😀'.repeat(900) + '\nZ',
    lines: [
      [1, 1],
      [2, 2],
      [2, 3],
    ],
  },
  {
    content: 'a'.repeat(1799) + '😀\nZ',
    lines: [
      [1, 1],
      [1, 2],
    ],
  },
])(
  'preserves newline ownership and complete Unicode at chunk boundaries: $lines',
  ({ content, lines }) => {
    const file = upload('boundaries.txt', content);
    const result = service.retrieve('owner', {
      documentIds: [file.id],
      query: '',
    });
    expect(result.sources.map((source) => source.text).join('')).toBe(content);
    expect(
      result.sources.map((source) => [source.startLine, source.endLine]),
    ).toEqual(lines);
    expect(
      result.sources.every(
        (source) =>
          Buffer.from(source.text).toString() === source.text &&
          source.text.length <= 1800,
      ),
    ).toBe(true);
  },
);

it('backfills cold, reopens warm, invalidates versions and metadata, and purges deletion postings', () => {
  const a = upload('a.txt', 'café');
  const search = (query: string) =>
    service.retrieve('owner', { documentIds: [a.id], query });
  search('cafe');
  database.close();
  database = openDatabase(dir);
  service = new DocumentService(database.db);
  expect(search('cafe').sources).toHaveLength(1);
  database.db.run(sql`UPDATE document_index SET version=0`);
  expect(search('cafe').sources).toHaveLength(1);
  expect(
    database.db.get<{ version: number }>(
      sql`SELECT version FROM document_index`,
    )!.version,
  ).toBe(1);
  database.db.run(
    sql`UPDATE documents SET name='renamed.txt' WHERE id=${a.id}`,
  );
  expect(
    database.db.get<{ n: number }>(sql`SELECT count(*) n FROM document_chunks`)!
      .n,
  ).toBe(0);
  expect(search('cafe').sources[0]!.name).toBe('renamed.txt');
  service.delete('owner', a.id);
  expect(
    database.db.get<{ n: number }>(sql`SELECT count(*) n FROM document_chunks`)!
      .n,
  ).toBe(0);
  expect(
    database.db.all(
      sql`SELECT rowid FROM document_fts WHERE document_fts MATCH 'cafe'`,
    ),
  ).toEqual([]);
});

it('ranks distinct terms before stable selection and chunk order', () => {
  const a = upload('a.txt', 'alpha '.repeat(250));
  const b = upload('b.txt', 'alpha beta');
  const c = upload('c.txt', 'alpha beta');
  const result = service.retrieve('owner', {
    documentIds: [a.id, c.id, b.id],
    query: 'alpha beta alpha',
  });
  expect(result.sources.map((s) => s.documentId)).toEqual([c.id, b.id, a.id]);
});

it('bounds blank excerpts to eight in selection order with valid surrogates and line numbers', () => {
  const a = upload('a.txt', '😀'.repeat(10000));
  const b = upload('b.txt', 'first\nsecond');
  const result = service.retrieve('owner', {
    documentIds: [b.id, a.id],
    query: '',
  });
  expect(result.sources).toHaveLength(8);
  expect(result.limited).toBe(true);
  expect(result.sources[0]).toMatchObject({
    documentId: b.id,
    startLine: 1,
    endLine: 2,
    text: 'first\nsecond',
  });
  for (const source of result.sources.slice(1)) {
    expect(source.text.length).toBeLessThanOrEqual(1800);
    expect(Buffer.from(source.text).toString() === source.text).toBe(true);
    expect(source.startLine).toBe(1);
    expect(source.endLine).toBe(1);
  }
});

it.each(['foreign', 'missing', 'queued'])(
  'validates every %s selection before indexing any source',
  (kind) => {
    const a = upload('a.txt', 'alpha');
    const b = upload('b.txt', 'beta', kind === 'foreign' ? 'foreign' : 'owner');
    if (kind === 'queued')
      database.db.run(
        sql`UPDATE documents SET status='queued' WHERE id=${b.id}`,
      );
    if (kind === 'missing') service.delete('owner', b.id);
    expect(() =>
      service.retrieve('owner', { documentIds: [a.id, b.id], query: 'alpha' }),
    ).toThrow();
    expect(database.db.all(sql`SELECT * FROM document_index`)).toEqual([]);
  },
);

it('rolls back an aborted rebuild rather than returning partial or stale results', () => {
  const a = upload('a.txt', 'alpha '.repeat(1000));
  const search = () =>
    service.retrieve('owner', { documentIds: [a.id], query: 'alpha' });
  const before = search();
  database.db.run(sql`UPDATE document_index SET version=0`);
  database.db.run(
    sql`CREATE TRIGGER abort_chunk BEFORE INSERT ON document_chunks WHEN new.ordinal=1 BEGIN SELECT RAISE(ABORT, 'rebuild failed'); END`,
  );
  expect(search).toThrow();
  expect(
    database.db.get<{ version: number }>(
      sql`SELECT version FROM document_index`,
    )!.version,
  ).toBe(0);
  database.db.run(sql`DROP TRIGGER abort_chunk`);
  expect(search()).toEqual(before);
});

it('isolates selected postings from a larger foreign and unselected corpus', () => {
  const a = upload('selected.txt', 'alpha beta');
  for (const owner of ['owner', 'foreign']) {
    const ids = Array.from(
      { length: 18 },
      (_, i) => upload(`${i}.txt`, 'alpha foreignword '.repeat(7000), owner).id,
    );
    for (const id of ids)
      service.retrieve(owner, { documentIds: [id], query: 'alpha' });
  }
  expect(
    service
      .retrieve('owner', { documentIds: [a.id], query: 'alpha foreignword' })
      .sources.map((s) => s.documentId),
  ).toEqual([a.id]);
  expect(
    service.retrieve('owner', { documentIds: [a.id], query: 'foreignword' })
      .sources,
  ).toEqual([]);
});

it.each([
  'original missing',
  'original corrupt',
  'derived missing',
  'derived corrupt',
])('fails closed on %s even with a warm index', (kind) => {
  const a = upload('a.txt', 'alpha');
  const search = () =>
    service.retrieve('owner', { documentIds: [a.id], query: 'alpha' });
  search();
  const derived = kind.startsWith('derived');
  const path = join(
    dir,
    derived ? 'derived' : 'uploads',
    'documents',
    `${a.id}.${derived ? 'txt' : 'bin'}`,
  );
  if (kind.endsWith('missing')) rmSync(path);
  else writeFileSync(path, 'wrong');
  expect(search).toThrow();
});
it('purges postings on status change and retry', () => {
  const a = upload('a.txt', 'alpha');
  service.retrieve('owner', { documentIds: [a.id], query: 'alpha' });
  database.db.run(sql`UPDATE documents SET status='failed' WHERE id=${a.id}`);
  expect(
    database.db.all(
      sql`SELECT rowid FROM document_fts WHERE document_fts MATCH 'alpha'`,
    ),
  ).toEqual([]);
  expect(() =>
    service.retrieve('owner', { documentIds: [a.id], query: 'alpha' }),
  ).toThrow();
  const rich = service.upload(
    'owner',
    'retry.pdf',
    Buffer.from('%PDF-test'),
    null,
  );
  database.db.run(
    sql`UPDATE documents SET status='failed' WHERE id=${rich.id}`,
  );
  service.retry('owner', rich.id);
  expect(database.db.all(sql`SELECT * FROM document_index`)).toEqual([]);
});
