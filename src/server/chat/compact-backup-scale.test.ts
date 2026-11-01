import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { evidenceHeavyConversations } from '../../../tests/fixtures/evidence-backup.js';
import { MAX_BACKUP_BYTES } from '../../shared/backup.js';
import { openDatabase } from '../db/database.js';
import { users } from '../db/schema.js';
import { PortabilityService } from '../services/portability.js';
import { SqliteConversationPersistence } from './persistence.js';

it('exports and restores all evidence in a 20-chat account that exceeds the legacy wire cap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-evidence-scale-'));
  const database = openDatabase(dir);
  try {
    const owner = randomUUID(),
      other = randomUUID();
    for (const id of [owner, other])
      database.db
        .insert(users)
        .values({
          id,
          username: id,
          displayName: 'Scale fixture',
          role: 'member',
          passwordHash: 'unused',
          createdAt: Date.now(),
        })
        .run();
    const persistence = new SqliteConversationPersistence(database.db);
    const states = evidenceHeavyConversations();
    for (const state of states) persistence.create(owner, state);
    expect(Buffer.byteLength(JSON.stringify(states))).toBeGreaterThan(
      MAX_BACKUP_BYTES,
    );
    const service = new PortabilityService(database.db);
    expect(() => service.export(owner)).not.toThrow();
    const backup = service.export(owner);
    expect(backup.version).toBe(2);
    expect(Buffer.byteLength(JSON.stringify(backup))).toBeLessThan(
      MAX_BACKUP_BYTES,
    );
    const request = { requestId: randomUUID(), backup };
    const imported = service.import(other, request);
    expect(imported.conversationIds).toHaveLength(20);
    expect(service.import(other, request)).toEqual(imported);
    // Compare ordered answer evidence and citation text, ignoring remapped message IDs.
    const expected = states
      .map((state) => ({
        title: state.title,
        messages: state.messages.map(({ role, text, evidence }) => ({
          role,
          text,
          evidence,
        })),
      }))
      .sort((a, b) => a.title!.localeCompare(b.title!));
    const restored = imported.conversationIds
      .map((id) => persistence.load(other, id)!)
      .map((record) => ({
        title: record.title,
        messages: record.messages.map(({ role, text, evidence }) => ({
          role,
          text,
          evidence,
        })),
      }))
      .sort((a, b) => a.title!.localeCompare(b.title!));
    expect(restored).toEqual(expected);
  } finally {
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
