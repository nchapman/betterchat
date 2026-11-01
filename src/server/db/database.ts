import { FileStore, registerStore } from '../storage/file-store.js';
import { initializeDocuments } from '../storage/lifecycle.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { instanceMetadata } from './schema.js';

export function openDatabase(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  const sqlite = new Database(join(dataDir, 'app.sqlite'));
  try {
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
    const db = drizzle(sqlite);
    migrate(db, {
      migrationsFolder: fileURLToPath(
        new URL('../../../drizzle/', import.meta.url),
      ),
    });
    const store = new FileStore(dataDir);
    registerStore(db, store);
    initializeDocuments(db, store);
    db.insert(instanceMetadata)
      .values({ key: 'server_id', value: randomUUID() })
      .onConflictDoNothing()
      .run();
    const identity = db
      .select()
      .from(instanceMetadata)
      .where(eq(instanceMetadata.key, 'server_id'))
      .get();
    if (!identity)
      throw new Error('Missing server identity after database initialization');
    return { db, serverId: identity.value, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}
