import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from './database.js';

const directories: string[] = [];
afterEach(() =>
  directories
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true })),
);
function directory() {
  const path = mkdtempSync(join(tmpdir(), 'betterchat-db-'));
  directories.push(path);
  return path;
}

describe('SQLite initialization', () => {
  it('migrates a clean database and preserves identity across reopening', () => {
    const path = directory();
    const first = openDatabase(path);
    const id = first.serverId;
    first.close();
    const second = openDatabase(path);
    try {
      expect(second.serverId).toBe(id);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    } finally {
      second.close();
    }
  });

  it('uses WAL, foreign keys, and a busy timeout', () => {
    const database = openDatabase(directory());
    try {
      expect(database.db.get(sql`PRAGMA journal_mode`)).toEqual({
        journal_mode: 'wal',
      });
      expect(database.db.get(sql`PRAGMA foreign_keys`)).toEqual({
        foreign_keys: 1,
      });
      expect(database.db.get(sql`PRAGMA busy_timeout`)).toEqual({
        timeout: 5000,
      });
    } finally {
      database.close();
    }
  });

  it('gives separate instances different identities', () => {
    const first = openDatabase(directory());
    const second = openDatabase(directory());
    try {
      expect(first.serverId).not.toBe(second.serverId);
    } finally {
      first.close();
      second.close();
    }
  });
});
