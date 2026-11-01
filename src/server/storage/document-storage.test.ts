import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FileStore, digest } from './file-store.js';
import { richDocumentFixtures } from '../../../tests/fixtures/rich-documents.js';

it('bounds and verifies reads, rejects keys and symlinks, and never overwrites originals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'file-store-'));
  try {
    const store = new FileStore(dir);
    const id = randomUUID();
    const bytes = Buffer.from('exact\r\nbytes');
    store.putOriginal(id, bytes);
    expect(
      store.original({ id, bytes: bytes.length, sha256: digest(bytes) }),
    ).toEqual(bytes);
    expect(() => store.putOriginal(id, Buffer.from('different'))).toThrow();
    expect(() => store.putOriginal('../escape', bytes)).toThrow();
    const other = randomUUID();
    symlinkSync(
      join(dir, 'uploads/documents', `${id}.bin`),
      join(dir, 'uploads/documents', `${other}.bin`),
    );
    expect(() =>
      store.original({ id: other, bytes: bytes.length, sha256: digest(bytes) }),
    ).toThrow();
    writeFileSync(
      join(dir, 'uploads/documents', `${id}.bin`),
      Buffer.alloc(2_000_001),
    );
    expect(() =>
      store.original({ id, bytes: bytes.length, sha256: digest(bytes) }),
    ).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { readdirSync, unlinkSync, statSync, mkdirSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';
import Database from 'better-sqlite3';
import { openDatabase } from '../db/database.js';
import { documents, users, documentGarbage } from '../db/schema.js';
import { DocumentService } from '../services/documents.js';
import { PortabilityService } from '../services/portability.js';
import { fileStore } from './file-store.js';

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'document-storage-'));
  let database = openDatabase(dir);
  const owner = randomUUID();
  database.db
    .insert(users)
    .values({
      id: owner,
      username: owner,
      displayName: owner,
      role: 'member',
      passwordHash: '',
      createdAt: 0,
    })
    .run();
  return {
    dir,
    owner,
    get db() {
      return database.db;
    },
    service: () => new DocumentService(database.db),
    reopen() {
      database.close();
      database = openDatabase(dir);
    },
    dispose() {
      database.close();
      rmSync(dir, { recursive: true, force: true });
    },
    original: (id: string) => join(dir, 'uploads/documents', `${id}.bin`),
    derived: (id: string) => join(dir, 'derived/documents', `${id}.txt`),
  };
}

it('migrates legacy text and binary exactly, resumes files-before-metadata interruption, and clears payloads', () => {
  const f = fixture();
  try {
    const text = '\ufeffhéllo\r\nexact';
    const binary = Buffer.from('%PDF-1.4\n\x00\xff', 'latin1');
    const ids = [randomUUID(), randomUUID()];
    for (const [index, bytes] of [Buffer.from(text), binary].entries()) {
      f.db
        .insert(documents)
        .values({
          id: ids[index]!,
          ownerId: f.owner,
          name: index ? 'legacy.pdf' : 'legacy.txt',
          bytes: bytes.length,
          sha256: digest(bytes),
          content: index ? 'derived legacy' : text,
          originalBase64: index ? bytes.toString('base64') : null,
          createdAt: new Date().toISOString(),
        })
        .run();
    }
    f.db.run(
      sql`CREATE TRIGGER stop_migration BEFORE UPDATE OF storage_version ON documents BEGIN SELECT RAISE(ABORT, 'interrupted'); END`,
    );
    expect(() => f.reopen()).toThrow('interrupted');
    // The failing open closed its connection; remove the durable failure externally.
    const raw = new Database(join(f.dir, 'app.sqlite'));
    raw.exec('DROP TRIGGER stop_migration');
    raw.close();
    f.reopen();
    const service = f.service();
    expect(service.original(f.owner, ids[0]!)).toEqual(Buffer.from(text));
    expect(service.original(f.owner, ids[1]!)).toEqual(binary);
    expect(service.get(f.owner, ids[0]!).content).toBe(text);
    for (const row of f.db.select().from(documents).all())
      expect(row).toMatchObject({
        content: '',
        originalBase64: null,
        storageVersion: 1,
        extractionVersion: 1,
      });
    f.reopen();
    expect(f.service().original(f.owner, ids[1]!)).toEqual(binary);
  } finally {
    f.dispose();
  }
});

it('repairs derived text, requeues binary, and never substitutes derived for missing originals', async () => {
  const f = fixture();
  try {
    const text = f
      .service()
      .upload(f.owner, 'text.txt', Buffer.from('original'), null);
    const service = new DocumentService(f.db, async () => ({
      content: 'extracted',
    }));
    const binary = service.upload(
      f.owner,
      'rich.pdf',
      Buffer.from('%PDF-test'),
      null,
    );
    service.start();
    await service.drain();
    service.close();
    writeFileSync(f.derived(text.id), 'corrupt');
    unlinkSync(f.derived(binary.id));
    expect(() => f.service().get(f.owner, text.id)).toThrow('Restore');
    expect(f.service().original(f.owner, text.id)).toEqual(
      Buffer.from('original'),
    );
    f.reopen();
    expect(f.service().get(f.owner, text.id).content).toBe('original');
    expect(f.service().get(f.owner, binary.id).status).toBe('queued');
    unlinkSync(f.original(text.id));
    f.reopen();
    expect(
      f
        .service()
        .list(f.owner)
        .find((row) => row.id === text.id)?.status,
    ).toBe('failed');
    expect(() => f.service().original(f.owner, text.id)).toThrow('Restore');
    expect(() => f.service().delete(randomUUID(), text.id)).toThrow(
      'not found',
    );
    f.service().delete(f.owner, text.id);
    expect(f.db.select().from(documents).all()).toHaveLength(1);
  } finally {
    f.dispose();
  }
});

it('rolls back upload and entire import on real SQLite trigger failures without leaking files', () => {
  const f = fixture();
  try {
    f.db.run(
      sql`CREATE TRIGGER stop_upload BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'upload failure'); END`,
    );
    expect(() =>
      f.service().upload(f.owner, 'a.txt', Buffer.from('original'), null),
    ).toThrow('upload failure');
    expect(readdirSync(join(f.dir, 'uploads/documents'))).toEqual([]);
    expect(readdirSync(join(f.dir, 'derived/documents'))).toEqual([]);
    f.db.run(sql`DROP TRIGGER stop_upload`);
    const doc = f
      .service()
      .upload(f.owner, 'a.txt', Buffer.from('original'), null);
    const portability = new PortabilityService(f.db);
    const input = {
      requestId: randomUUID(),
      backup: portability.export(f.owner),
    };
    f.db.run(
      sql`CREATE TRIGGER stop_receipt BEFORE INSERT ON backup_imports BEGIN SELECT RAISE(ABORT, 'receipt failure'); END`,
    );
    expect(() => portability.import(f.owner, input)).toThrow('receipt failure');
    expect(readdirSync(join(f.dir, 'uploads/documents'))).toEqual([
      `${doc.id}.bin`,
    ]);
    expect(readdirSync(join(f.dir, 'derived/documents'))).toEqual([
      `${doc.id}.txt`,
    ]);
    f.db.run(sql`DROP TRIGGER stop_receipt`);
    const imported = portability.import(f.owner, input);
    const spy = vi.spyOn(fileStore(f.db), 'putOriginal');
    expect(portability.import(f.owner, input)).toEqual(imported);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    for (const row of f.db.select().from(documents).all())
      expect(row).toMatchObject({
        content: '',
        originalBase64: null,
        storageVersion: 1,
      });
  } finally {
    f.dispose();
  }
});

it('retains durable GC on unlink failure and retries startup; sweeps only recognized owned files', () => {
  const f = fixture();
  try {
    const doc = f
      .service()
      .upload(f.owner, 'a.txt', Buffer.from('original'), null);
    const spy = vi.spyOn(fileStore(f.db), 'remove').mockImplementation(() => {
      throw new Error('simulated unlink failure');
    });
    f.service().delete(f.owner, doc.id);
    expect(f.db.select().from(documents).all()).toEqual([]);
    expect(f.db.select().from(documentGarbage).all()).toEqual([{ id: doc.id }]);
    spy.mockRestore();
    const orphan = randomUUID();
    fileStore(f.db).putOriginal(orphan, Buffer.from('orphan'));
    writeFileSync(
      join(f.dir, 'uploads/documents', `${randomUUID()}.temp`),
      'partial',
    );
    writeFileSync(join(f.dir, 'uploads/documents', 'operator.bin'), 'preserve');
    writeFileSync(
      join(f.dir, 'uploads', `${randomUUID()}.bin`),
      'outside owned scope',
    );
    f.reopen();
    expect(f.db.select().from(documentGarbage).all()).toEqual([]);
    expect(readdirSync(join(f.dir, 'uploads/documents'))).toEqual([
      'operator.bin',
    ]);
    expect(readdirSync(join(f.dir, 'uploads'))).toHaveLength(2);
  } finally {
    f.dispose();
  }
});

it('accepts a trusted symlinked data root while keeping owned-directory symlinks forbidden', () => {
  const dir = mkdtempSync(join(tmpdir(), 'document-root-'));
  try {
    const target = join(dir, 'volume');
    mkdirSync(target);
    const alias = join(dir, 'data');
    symlinkSync(target, alias);
    const store = new FileStore(alias);
    const id = randomUUID();
    const bytes = Buffer.from('trusted root alias');
    store.putOriginal(id, bytes);
    expect(
      store.original({ id, bytes: bytes.length, sha256: digest(bytes) }),
    ).toEqual(bytes);
    expect(
      statSync(join(target, 'uploads/documents', `${id}.bin`)).isFile(),
    ).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(['docx', 'xlsx'])(
  'requeues damaged derived text for an accepted bare %s filename',
  async (name) => {
    const f = fixture();
    try {
      const sample = richDocumentFixtures().find((file) =>
        file.name.endsWith(`.${name}`),
      )!;
      const service = f.service();
      const document = service.upload(f.owner, name, sample.bytes, null);
      service.start();
      await service.drain();
      expect(service.get(f.owner, document.id).content).toContain(sample.text);
      service.close();
      unlinkSync(f.derived(document.id));
      f.reopen();
      const recovered = f.service();
      expect(recovered.list(f.owner)[0]?.status).toBe('queued');
      recovered.start();
      await recovered.drain();
      expect(recovered.get(f.owner, document.id).content).toContain(
        sample.text,
      );
      expect(recovered.original(f.owner, document.id)).toEqual(sample.bytes);
      recovered.close();
    } finally {
      f.dispose();
    }
  },
);

it('uses private modes and rejects symlinked owned directories', () => {
  const dir = mkdtempSync(join(tmpdir(), 'document-permissions-'));
  try {
    const store = new FileStore(dir);
    const id = randomUUID();
    store.putOriginal(id, Buffer.from('test'));
    expect(statSync(join(dir, 'uploads/documents')).mode & 0o777).toBe(0o700);
    expect(
      statSync(join(dir, 'uploads/documents', `${id}.bin`)).mode & 0o777,
    ).toBe(0o600);
    rmSync(join(dir, 'derived/documents'), { recursive: true });
    mkdirSync(join(dir, 'elsewhere'));
    symlinkSync(join(dir, 'elsewhere'), join(dir, 'derived/documents'));
    expect(() => new FileStore(dir)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it('authorizes deletion through metadata and rolls back durable GC with SQL deletion', () => {
  const f = fixture();
  try {
    const doc = f
      .service()
      .upload(f.owner, 'a.txt', Buffer.from('original'), null);
    unlinkSync(f.derived(doc.id));
    f.db.run(
      sql`CREATE TRIGGER stop_delete BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'delete failure'); END`,
    );
    expect(() => f.service().delete(f.owner, doc.id)).toThrow('delete failure');
    expect(f.db.select().from(documentGarbage).all()).toEqual([]);
    expect(f.service().original(f.owner, doc.id)).toEqual(
      Buffer.from('original'),
    );
    f.db.run(sql`DROP TRIGGER stop_delete`);
    f.service().delete(f.owner, doc.id);
    expect(readdirSync(join(f.dir, 'uploads/documents'))).toEqual([]);
  } finally {
    f.dispose();
  }
});

it('retries from original despite corrupt derived, detects corrupt original, and cleans account cascade orphans', async () => {
  const f = fixture();
  try {
    const service = new DocumentService(f.db, async () => ({
      content: 'fresh derived',
    }));
    const bytes = Buffer.from('%PDF-test');
    const doc = service.upload(f.owner, 'rich.pdf', bytes, null);
    service.start();
    await service.drain();
    writeFileSync(f.derived(doc.id), 'wrong hash');
    expect(() => service.get(f.owner, doc.id)).toThrow('Restore');
    f.db.run(sql`UPDATE documents SET status = 'failed' WHERE id = ${doc.id}`);
    service.retry(f.owner, doc.id);
    await service.drain();
    expect(service.get(f.owner, doc.id).content).toBe('fresh derived');
    service.close();
    writeFileSync(f.original(doc.id), Buffer.from('%PDF-evil'));
    expect(() => service.original(f.owner, doc.id)).toThrow('Restore');
    f.reopen();
    expect(f.service().list(f.owner)[0]?.status).toBe('failed');
    expect(() => f.service().retry(f.owner, doc.id)).toThrow('Restore');
    f.db.run(sql`DELETE FROM users WHERE id = ${f.owner}`);
    f.reopen();
    expect(readdirSync(join(f.dir, 'uploads/documents'))).toEqual([]);
    expect(readdirSync(join(f.dir, 'derived/documents'))).toEqual([]);
  } finally {
    f.dispose();
  }
});

it('never cleans an existing UUID on create conflict, and rejects oversized writes', () => {
  const f = fixture();
  try {
    const store = fileStore(f.db);
    const id = randomUUID();
    const bytes = Buffer.from('stable');
    store.create(id, bytes, 'stable');
    expect(() =>
      store.create(id, Buffer.from('conflict'), 'conflict'),
    ).toThrow();
    expect(
      store.original({ id, bytes: bytes.length, sha256: digest(bytes) }),
    ).toEqual(bytes);
    expect(() => store.create(randomUUID(), Buffer.alloc(2_000_001))).toThrow();
    expect(() =>
      store.create(randomUUID(), bytes, 'x'.repeat(128_001)),
    ).toThrow();
    expect(readdirSync(join(f.dir, 'uploads/documents'))).toEqual([
      `${id}.bin`,
    ]);
    expect(readdirSync(join(f.dir, 'derived/documents'))).toEqual([
      `${id}.txt`,
    ]);
  } finally {
    f.dispose();
  }
});
