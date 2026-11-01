import { eq, sql } from 'drizzle-orm';
import { documents as documentTable } from '../db/schema.js';
import { PortabilityService } from './portability.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openDatabase } from '../db/database.js';
import { users } from '../db/schema.js';
import { DocumentService } from './documents.js';

it('durably queues originals, cancels without late resurrection, and retries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'document-jobs-'));
  const database = openDatabase(dir);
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
  let finish!: (value: { content: string }) => void;
  const service = new DocumentService(
    database.db,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const bytes = Buffer.from('%PDF-1.4\n%%EOF');
    const doc = service.upload(owner, 'a.pdf', bytes, null);
    expect(doc.status).toBe('queued');
    expect(service.original(owner, doc.id)).toEqual(bytes);
    expect(() => service.cancel(randomUUID(), doc.id)).toThrow('not found');
    expect(() =>
      service.retrieve(owner, { documentIds: [doc.id], query: '' }),
    ).toThrow();
    service.start();
    expect(service.get(owner, doc.id).status).toBe('processing');
    service.cancel(owner, doc.id);
    finish({ content: 'late' });
    await service.drain();
    expect(service.get(owner, doc.id).status).toBe('cancelled');
    service.retry(owner, doc.id);
    finish({ content: 'fresh' });
    await service.drain();
    expect(service.get(owner, doc.id).content).toBe('fresh');
  } finally {
    service.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('recovers startup, settles disabled actors, and reextracts backup originals', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'document-recovery-'));
  const database = openDatabase(dir);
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
  const bytes = Buffer.from('%PDF-1.4\n%%EOF');
  let finish!: (value: { content: string }) => void;
  const service = new DocumentService(
    database.db,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  try {
    const doc = service.upload(owner, 'a.pdf', bytes, null);
    expect(service.upload(owner, 'a.pdf', bytes, null).id).toBe(doc.id);
    database.db
      .update(documentTable)
      .set({ status: 'processing' })
      .where(eq(documentTable.id, doc.id))
      .run();
    service.start();
    expect(service.get(owner, doc.id).status).toBe('interrupted');
    await service.drain();
    service.retry(owner, doc.id);
    database.db
      .update(users)
      .set({ disabledAt: 1 })
      .where(eq(users.id, owner))
      .run();
    finish({ content: 'derived' });
    await service.drain();
    expect(service.get(owner, doc.id).status).toBe('ready');
    expect(() => service.upload(owner, 'b.pdf', bytes, null)).toThrow(
      'disabled',
    );
    database.db
      .update(users)
      .set({ disabledAt: null })
      .where(eq(users.id, owner))
      .run();
    const portability = new PortabilityService(database.db);
    const backup = portability.export(owner);
    backup.documents![0]!.content = 'untrusted derived text';
    const imported = portability.import(owner, {
      requestId: randomUUID(),
      backup,
    });
    const id = imported.documentIds![0]!;
    expect(service.get(owner, id)).toMatchObject({
      status: 'queued',
      content: '',
    });
    expect(service.original(owner, id)).toEqual(bytes);
    expect(() => portability.export(owner)).toThrow('retry or delete');
    service.wake();
    service.delete(owner, id);
    finish({ content: 'late' });
    await service.drain();
    expect(() => service.get(owner, id)).toThrow('not found');
    const pending = service.upload(owner, 'c.pdf', bytes, null);
    service.close();
    finish({ content: 'late after close' });
    await service.drain();
    expect(service.get(owner, pending.id).status).toBe('interrupted');
  } finally {
    service.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function queueFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'document-queue-'));
  const database = openDatabase(dir);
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
    database,
    owner,
    cleanup() {
      database.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
const original = Buffer.from('%PDF-1.4\n%%EOF');

it('leaves never-started backlog queued across close and restart', async () => {
  const { database, owner, cleanup } = queueFixture();
  let finish!: (value: { content: string }) => void;
  const service = new DocumentService(
    database.db,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const restarted = new DocumentService(database.db, async () => ({
    content: 'recovered',
  }));
  try {
    const files = ['a.pdf', 'b.pdf', 'c.pdf'].map((name) =>
      service.upload(owner, name, original, null),
    );
    service.start();
    service.close();
    finish({ content: 'late' });
    await service.drain();
    expect(files.map((file) => service.get(owner, file.id).status)).toEqual([
      'interrupted',
      'queued',
      'queued',
    ]);
    restarted.start();
    await restarted.drain();
    expect(files.map((file) => restarted.get(owner, file.id).status)).toEqual([
      'interrupted',
      'ready',
      'ready',
    ]);
    for (const file of files)
      expect(restarted.original(owner, file.id)).toEqual(original);
  } finally {
    service.close();
    restarted.close();
    cleanup();
  }
});

it('pauses on SQLite write failure with a sanitized diagnostic until explicit wake', async () => {
  const { database, owner, cleanup } = queueFixture();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const extractor = vi.fn(async () => ({ content: 'recovered' }));
  const service = new DocumentService(database.db, extractor);
  try {
    const file = service.upload(owner, 'a.pdf', original, null);
    database.db.run(
      sql`CREATE TRIGGER fail_processing BEFORE UPDATE OF status ON documents WHEN NEW.status = 'processing' BEGIN SELECT RAISE(FAIL, 'secret SQL blob /private/path'); END`,
    );
    service.start();
    await service.drain();
    await new Promise((resolve) => setImmediate(resolve));
    expect(log.mock.calls).toEqual([
      ['Document queue storage failure; paused until next wake.'],
    ]);
    expect(extractor).not.toHaveBeenCalled();
    expect(service.get(owner, file.id).status).toBe('queued');
    expect(service.original(owner, file.id)).toEqual(original);
    database.db.run(sql`DROP TRIGGER fail_processing`);
    service.wake();
    await service.drain();
    expect(service.get(owner, file.id).status).toBe('ready');
    service.close();
    service.wake();
    service.close();
    await service.drain();
  } finally {
    service.close();
    log.mockRestore();
    cleanup();
  }
});

it('puts a retry behind already queued uploads without changing createdAt', async () => {
  const { database, owner, cleanup } = queueFixture();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
  const calls: string[] = [];
  let finish!: (value: { content: string }) => void;
  const service = new DocumentService(database.db, (name) => {
    calls.push(name);
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  try {
    const first = service.upload(owner, 'a.pdf', original, null);
    clock.mockReturnValue(200);
    service.upload(owner, 'b.pdf', original, null);
    clock.mockReturnValue(300);
    service.upload(owner, 'c.pdf', original, null);
    service.start();
    service.cancel(owner, first.id);
    finish({ content: 'cancelled' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toEqual(['a.pdf', 'b.pdf']);
    clock.mockReturnValue(400);
    service.retry(owner, first.id);
    finish({ content: 'second' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toEqual(['a.pdf', 'b.pdf', 'c.pdf']);
    finish({ content: 'third' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(calls).toEqual(['a.pdf', 'b.pdf', 'c.pdf', 'a.pdf']);
    finish({ content: 'retry' });
    await service.drain();
    expect(service.get(owner, first.id).createdAt).toBe(first.createdAt);
    expect(service.list(owner).every((file) => file.status === 'ready')).toBe(
      true,
    );
  } finally {
    service.close();
    clock.mockRestore();
    cleanup();
  }
});

it('pauses on derived storage failure and retries the original after repair', async () => {
  const { fileStore, StorageUnavailableError } =
    await import('../storage/file-store.js');
  const { database, owner, cleanup } = queueFixture();
  const extractor = vi.fn(async () => ({ content: 'recovered' }));
  const service = new DocumentService(database.db, extractor);
  const store = fileStore(database.db);
  try {
    const files = ['a.pdf', 'b.pdf'].map((name) =>
      service.upload(owner, name, original, null),
    );
    const put = vi.spyOn(store, 'putDerived').mockImplementationOnce(() => {
      throw new StorageUnavailableError('ENOSPC');
    });
    service.start();
    await service.drain();
    expect(files.map((file) => service.get(owner, file.id).status)).toEqual([
      'interrupted',
      'queued',
    ]);
    expect(extractor).toHaveBeenCalledTimes(1);
    for (const file of files)
      expect(service.original(owner, file.id)).toEqual(original);
    put.mockRestore();
    service.retry(owner, files[0]!.id);
    await service.drain();
    expect(files.map((file) => service.get(owner, file.id).status)).toEqual([
      'ready',
      'ready',
    ]);
    expect(extractor).toHaveBeenCalledTimes(3);
  } finally {
    vi.restoreAllMocks();
    service.close();
    cleanup();
  }
});

import { ocrDocumentFixtures } from '../../../tests/fixtures/ocr-documents.js';
it('preserves image originals through backup/import and discards imported OCR text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ocr-backup-'));
  const database = openDatabase(dir);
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
  const service = new DocumentService(database.db);
  try {
    service.start();
    const fixture = ocrDocumentFixtures()[0]!;
    const doc = service.upload(owner, fixture.name, fixture.bytes, null);
    await service.drain();
    expect(service.get(owner, doc.id).status).toBe('ready');
    expect(service.original(owner, doc.id)).toEqual(fixture.bytes);
    const portability = new PortabilityService(database.db);
    const backup = portability.export(owner);
    expect(backup.documents![0]!.originalBase64).toBe(
      fixture.bytes.toString('base64'),
    );
    backup.documents![0]!.content = 'forged OCR';
    const imported = portability.import(owner, {
      requestId: randomUUID(),
      backup,
    });
    const id = imported.documentIds![0]!;
    expect(service.get(owner, id)).toMatchObject({
      status: 'queued',
      content: '',
    });
    expect(service.original(owner, id)).toEqual(fixture.bytes);
    service.wake();
    await service.drain();
    expect(service.get(owner, id).content).toContain('Mission Polaris');
    expect(service.get(owner, id).content).not.toContain('forged');
    const forged = Buffer.from('broken');
    Object.assign(backup.documents![0]!, {
      originalBase64: forged.toString('base64'),
      bytes: forged.length,
      sha256: createHash('sha256').update(forged).digest('hex'),
    });
    expect(() =>
      portability.import(owner, { requestId: randomUUID(), backup }),
    ).toThrow(
      'Invalid document content, format, byte count, or checksum. Nothing was imported.',
    );
  } finally {
    service.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 90_000);
