import { eq } from 'drizzle-orm';
import { isRichDocument } from '../../shared/documents.js';
import type { openDatabase } from '../db/database.js';
import { documents, documentGarbage } from '../db/schema.js';
import {
  FileStore,
  digest,
  storageError,
  StorageUnavailableError,
} from './file-store.js';
type DB = ReturnType<typeof openDatabase>['db'];
export function collectGarbage(db: DB, store: FileStore) {
  for (const row of db.select().from(documentGarbage).all()) {
    try {
      store.remove(row.id);
    } catch {
      continue;
    }
    db.delete(documentGarbage).where(eq(documentGarbage.id, row.id)).run();
  }
}
/** Startup only: never scan while document writers/workers are active. */
export function initializeDocuments(db: DB, store: FileStore) {
  // Select IDs only; legacy payloads are loaded and released one row at a time.
  for (const { id } of db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.storageVersion, 0))
    .all()) {
    const row = db.select().from(documents).where(eq(documents.id, id)).get()!;
    const bytes =
      row.originalBase64 === null
        ? Buffer.from(row.content)
        : Buffer.from(row.originalBase64, 'base64');
    if (
      bytes.length !== row.bytes ||
      digest(bytes) !== row.sha256 ||
      (row.originalBase64 !== null &&
        bytes.toString('base64') !== row.originalBase64)
    )
      throw storageError();
    store.putOriginal(id, bytes);
    const hash =
      row.status === 'ready' ? store.putDerived(id, row.content) : null;
    db.update(documents)
      .set({
        storageVersion: 1,
        content: '',
        originalBase64: null,
        derivedSha256: hash,
        extractionVersion: hash ? 1 : null,
      })
      .where(eq(documents.id, id))
      .run();
  }
  for (const row of db.select().from(documents).all()) {
    let original: Buffer;
    try {
      original = store.original(row);
    } catch (error) {
      if (error instanceof StorageUnavailableError) throw error;
      db.update(documents)
        .set({ status: 'failed', error: storageError().message })
        .where(eq(documents.id, row.id))
        .run();
      continue;
    }
    if (row.status !== 'ready') continue;
    try {
      store.derived(row);
    } catch (error) {
      if (error instanceof StorageUnavailableError) throw error;
      if (isRichDocument(row.name)) {
        db.update(documents)
          .set({
            status: 'queued',
            queuedAt: Date.now(),
            content: '',
            derivedSha256: null,
            error: null,
          })
          .where(eq(documents.id, row.id))
          .run();
      } else {
        const content = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(original);
        const hash = store.putDerived(row.id, content);
        db.update(documents)
          .set({ derivedSha256: hash, extractionVersion: 1 })
          .where(eq(documents.id, row.id))
          .run();
      }
    }
  }
  collectGarbage(db, store);
  const referenced = new Set(
    db
      .select({ id: documents.id })
      .from(documents)
      .all()
      .map((row) => row.id),
  );
  // Pending GC is retried above; leave failed entries for the next startup.
  for (const row of db.select().from(documentGarbage).all())
    referenced.add(row.id);
  store.sweep(referenced);
}
