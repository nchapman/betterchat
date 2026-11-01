import { createHash, randomUUID } from 'node:crypto';
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  writeFileSync,
  fsyncSync,
  renameSync,
  unlinkSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  chmodSync,
  realpathSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { ChatError } from '../spike/conversations.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const digest = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');
export const storageError = () =>
  new ChatError(
    409,
    'Document files are missing or damaged. Restore from a full backup or delete the document.',
  );
const operationalCodes = new Set([
  'ENOSPC',
  'EDQUOT',
  'EACCES',
  'EPERM',
  'EROFS',
  'EIO',
  'EMFILE',
  'ENFILE',
]);
export class StorageUnavailableError extends ChatError {
  constructor(code = 'UNKNOWN') {
    const reason = ['ENOSPC', 'EDQUOT'].includes(code)
      ? 'Document storage capacity is exhausted.'
      : ['EACCES', 'EPERM', 'EROFS'].includes(code)
        ? 'Document storage permission or read-only fault.'
        : 'Document storage is unavailable.';
    super(
      409,
      `${reason} Ask an operator to repair storage. Retry after repair.`,
    );
  }
}
function classified(error: unknown): ChatError {
  if (error instanceof ChatError) return error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT' || code === 'ELOOP' || code === 'ENOTDIR')
    return storageError();
  const safeCode = code && operationalCodes.has(code) ? code : 'UNKNOWN';
  console.error('Document storage failure:', safeCode);
  return new StorageUnavailableError(safeCode);
}
function absent(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
}

/** Bounded synchronous local-volume storage. One process owns these directories.
 * Clearing legacy columns is not forensic erasure of old SQLite pages, WAL or backups.
 */
export class FileStore {
  private readonly originalDir: string;
  private readonly derivedDir: string;
  private readonly root: string;
  constructor(root: string) {
    // DATA_DIR is trusted configuration; owned subdirectories still reject symlinks.
    try {
      this.root = realpathSync(root);
    } catch (error) {
      throw classified(error);
    }
    this.originalDir = join(this.root, 'uploads', 'documents');
    this.derivedDir = join(this.root, 'derived', 'documents');
    this.directories();
  }
  private directories() {
    try {
      this.ensureDirectories();
    } catch (error) {
      throw classified(error);
    }
  }
  private ensureDirectories() {
    for (const part of ['uploads', 'derived']) {
      for (const path of [
        join(this.root, part),
        join(this.root, part, 'documents'),
      ]) {
        try {
          mkdirSync(path, { mode: 0o700 });
          // Persist new directory entries before any committed row can refer to files inside.
          this.sync(dirname(path));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        const stat = lstatSync(path);
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw storageError();
        chmodSync(path, 0o700);
      }
    }
  }
  private path(id: string, derived: boolean) {
    if (!uuid.test(id)) throw storageError();
    this.directories();
    return join(
      derived ? this.derivedDir : this.originalDir,
      `${id}.${derived ? 'txt' : 'bin'}`,
    );
  }
  private read(id: string, derived: boolean) {
    const fd = openSync(
      this.path(id, derived),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > (derived ? 128_000 : 2_000_000))
        throw storageError();
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!n) throw storageError();
        offset += n;
      }
      if (fstatSync(fd).size !== stat.size) throw storageError();
      return bytes;
    } finally {
      closeSync(fd);
    }
  }
  original(row: { id: string; bytes: number; sha256: string }) {
    try {
      const bytes = this.read(row.id, false);
      if (bytes.length !== row.bytes || digest(bytes) !== row.sha256)
        throw storageError();
      return bytes;
    } catch (error) {
      throw classified(error);
    }
  }
  derived(row: { id: string; derivedSha256: string | null }) {
    try {
      const bytes = this.read(row.id, true);
      if (digest(bytes) !== row.derivedSha256) throw storageError();
      try {
        return new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(bytes);
      } catch {
        throw storageError();
      }
    } catch (error) {
      throw classified(error);
    }
  }
  private sync(dir: string) {
    const fd = openSync(dir, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  private put(id: string, bytes: Uint8Array, derived: boolean) {
    const path = this.path(id, derived);
    if (bytes.length > (derived ? 128_000 : 2_000_000)) throw storageError();
    if (!derived) {
      try {
        if (!this.read(id, false).equals(Buffer.from(bytes)))
          throw storageError();
        // A prior process may have stopped after rename but before directory fsync.
        this.sync(this.originalDir);
        return;
      } catch (error) {
        if (!absent(error)) throw error;
      }
    }
    const dir = derived ? this.derivedDir : this.originalDir;
    const temp = join(dir, `${randomUUID()}.temp`);
    const fd = openSync(
      temp,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, path);
      this.sync(dir);
    } finally {
      try {
        unlinkSync(temp);
      } catch {
        /* Recognizable temporary orphan is removed at startup. */
      }
    }
  }
  /** New UUID only. Failure cleans this attempt, never pre-existing files. */
  create(id: string, bytes: Uint8Array, content?: string) {
    for (const derived of [false, true]) {
      try {
        lstatSync(this.path(id, derived));
      } catch (error) {
        if (absent(error)) continue;
        throw classified(error);
      }
      throw storageError();
    }
    try {
      this.putOriginal(id, bytes);
      return content === undefined ? null : this.putDerived(id, content);
    } catch (error) {
      try {
        this.remove(id);
      } catch {
        /* Startup removes recognizable orphans. */
      }
      throw error;
    }
  }
  putOriginal(id: string, bytes: Uint8Array) {
    try {
      this.put(id, bytes, false);
    } catch (error) {
      throw classified(error);
    }
  }
  putDerived(id: string, content: string) {
    try {
      const bytes = Buffer.from(content);
      this.put(id, bytes, true);
      return digest(bytes);
    } catch (error) {
      throw classified(error);
    }
  }
  remove(id: string) {
    try {
      this.removeFiles(id);
    } catch (error) {
      throw classified(error);
    }
  }
  private removeFiles(id: string) {
    for (const derived of [false, true]) {
      try {
        unlinkSync(this.path(id, derived));
      } catch (error) {
        if (!absent(error)) throw error;
      }
      this.sync(derived ? this.derivedDir : this.originalDir);
    }
  }
  sweep(referenced: Set<string>) {
    try {
      this.sweepFiles(referenced);
    } catch (error) {
      throw classified(error);
    }
  }
  private sweepFiles(referenced: Set<string>) {
    this.directories();
    for (const [dir, extension] of [
      [this.originalDir, 'bin'],
      [this.derivedDir, 'txt'],
    ] as const) {
      for (const name of readdirSync(dir)) {
        const [id, ext, extra] = name.split('.');
        if (!id || !uuid.test(id) || extra !== undefined) continue;
        if (ext === 'temp' || (ext === extension && !referenced.has(id))) {
          try {
            unlinkSync(join(dir, name));
          } catch (error) {
            if (!absent(error)) classified(error);
          }
        }
      }
      this.sync(dir);
    }
  }
}
const stores = new WeakMap<object, FileStore>();
export function registerStore(db: object, store: FileStore) {
  stores.set(db, store);
}
export function fileStore(db: object) {
  const store = stores.get(db);
  if (!store) throw new Error('Database has no document file store');
  return store;
}
