import { randomUUID } from 'node:crypto';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readSync,
  mkdirSync,
  unlinkSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { FileStore, digest } from './file-store.js';

vi.mock('node:fs', async (actual) => {
  const fs = await actual<typeof import('node:fs')>();
  return {
    ...fs,
    writeFileSync: vi.fn(fs.writeFileSync),
    readSync: vi.fn(fs.readSync),
    mkdirSync: vi.fn(fs.mkdirSync),
    unlinkSync: vi.fn(fs.unlinkSync),
  };
});
afterEach(() => vi.restoreAllMocks());

it.each([
  ['ENOSPC', 'capacity'],
  ['EDQUOT', 'capacity'],
  ['EACCES', 'permission'],
  ['EPERM', 'permission'],
  ['EROFS', 'permission'],
  ['EIO', 'unavailable'],
  ['EMFILE', 'unavailable'],
  ['ENFILE', 'unavailable'],
  ['SECRET/path/payload', 'unavailable'],
])(
  'classifies %s without leaking details or damaging originals',
  (code, message) => {
    const root = mkdtempSync(join(tmpdir(), 'storage-errors-'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = new FileStore(root);
      const id = randomUUID();
      const bytes = Buffer.from('healthy');
      store.putOriginal(id, bytes);
      const fault = Object.assign(new Error('/secret payload SQL'), { code });
      vi.mocked(writeFileSync).mockImplementationOnce(() => {
        throw fault;
      });
      expect(() => store.putDerived(id, 'new')).toThrow(message);
      expect(log).toHaveBeenCalledExactlyOnceWith(
        'Document storage failure:',
        code.startsWith('SECRET') ? 'UNKNOWN' : code,
      );
      expect(
        store.original({ id, bytes: bytes.length, sha256: digest(bytes) }),
      ).toEqual(bytes);
      vi.mocked(readSync).mockImplementationOnce(() => {
        throw fault;
      });
      expect(() =>
        store.original({ id, bytes: bytes.length, sha256: digest(bytes) }),
      ).toThrow('Retry');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('classifies constructor and path faults and defers individual orphan failures', () => {
  const root = mkdtempSync(join(tmpdir(), 'storage-errors-'));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const fault = Object.assign(new Error('/secret payload'), { code: 'EACCES' });
  try {
    vi.mocked(mkdirSync).mockImplementationOnce(() => {
      throw fault;
    });
    expect(() => new FileStore(root)).toThrow('permission');
    const store = new FileStore(root);
    vi.mocked(mkdirSync).mockImplementationOnce(() => {
      throw fault;
    });
    expect(() => store.putOriginal(randomUUID(), Buffer.from('new'))).toThrow(
      'Retry',
    );
    const orphan = join(root, 'uploads', 'documents', `${randomUUID()}.temp`);
    writeFileSync(orphan, 'orphan');
    vi.mocked(unlinkSync).mockImplementationOnce(() => {
      throw fault;
    });
    expect(() => store.sweep(new Set())).not.toThrow();
    expect(existsSync(orphan)).toBe(true);
    store.sweep(new Set());
    expect(existsSync(orphan)).toBe(false);
    expect(log.mock.calls).toEqual(
      Array.from({ length: 3 }, () => ['Document storage failure:', 'EACCES']),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps a healthy original ready on startup IO faults but fails checksum damage', async () => {
  const { openDatabase } = await import('../db/database.js');
  const { users, documents } = await import('../db/schema.js');
  const { DocumentService } = await import('../services/documents.js');
  const { initializeDocuments } = await import('./lifecycle.js');
  const { fileStore, StorageUnavailableError } =
    await import('./file-store.js');
  const root = mkdtempSync(join(tmpdir(), 'storage-errors-'));
  const database = openDatabase(root);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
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
    const doc = service.upload(owner, 'good.txt', Buffer.from('healthy'), null);
    vi.mocked(readSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('secret'), { code: 'EIO' });
    });
    expect(() =>
      initializeDocuments(database.db, fileStore(database.db)),
    ).toThrow(StorageUnavailableError);
    expect(database.db.select().from(documents).get()!.status).toBe('ready');
    expect(service.original(owner, doc.id)).toEqual(Buffer.from('healthy'));
    writeFileSync(
      join(root, 'uploads', 'documents', `${doc.id}.bin`),
      'damaged',
    );
    initializeDocuments(database.db, fileStore(database.db));
    expect(database.db.select().from(documents).get()).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('Restore'),
    });
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});
