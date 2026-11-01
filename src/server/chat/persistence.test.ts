import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatCommand, Conversation } from '../../shared/chat.js';
import type { Generate } from '../spike/provider.js';
import type { ConversationPersistence } from '../spike/conversations.js';
import { openDatabase } from '../db/database.js';
import { conversations, users } from '../db/schema.js';
import { eq } from 'drizzle-orm';
import { ConversationService } from '../spike/conversations.js';
import { SqliteConversationPersistence } from './persistence.js';

const directories: string[] = [];
afterEach(() =>
  directories
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true })),
);
function directory() {
  const path = mkdtempSync(join(tmpdir(), 'betterchat-chat-'));
  directories.push(path);
  return path;
}
function addUser(db: ReturnType<typeof openDatabase>['db']) {
  const id = randomUUID();
  db.insert(users)
    .values({
      id,
      username: id.replaceAll('-', ''),
      displayName: 'Chat owner',
      passwordHash: 'unused-test-hash',
      role: 'owner',
      disabledAt: null,
      mustChangePassword: false,
      createdAt: Date.now(),
    })
    .run();
  return id;
}
function sendCommand(
  state: Conversation,
  requestId = randomUUID(),
): ChatCommand {
  return { action: 'send', text: 'hello', revision: state.revision, requestId };
}
async function untilDone(
  service: ConversationService,
  id: string,
  ownerId: string,
) {
  const current = service.snapshot(id, ownerId);
  if (current.run?.status !== 'running') return current;
  return new Promise<Conversation>((resolve) => {
    const unsubscribe = service.subscribe(
      id,
      () => {
        const next = service.snapshot(id, ownerId);
        if (next.run?.status !== 'running') {
          unsubscribe();
          resolve(next);
        }
      },
      ownerId,
    );
  });
}

const complete: Generate = async function* (messages) {
  yield { type: 'text', text: `Reply to ${messages.at(-1)?.text}` };
  yield { type: 'finish', reason: 'stop' };
};

describe('durable account conversations', () => {
  it('survives database reopen and retains command idempotency', async () => {
    const path = directory();
    let database = openDatabase(path);
    const ownerId = addUser(database.db);
    let generated = 0;
    const usedModels: (string | undefined)[] = [];
    const generate: Generate = async function* (messages, signal, model) {
      generated++;
      usedModels.push(model);
      yield* complete(messages, signal);
    };
    let service = new ConversationService(
      generate,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    const created = service.create(ownerId);
    const command = { ...sendCommand(created), model: 'manual/gguf-model' };
    service.command(created.id, command, ownerId);
    const completed = await untilDone(service, created.id, ownerId);
    expect(completed.messages.map((message) => message.text)).toEqual([
      'hello',
      'Reply to hello',
    ]);
    service.close();
    database.close();

    database = openDatabase(path);
    service = new ConversationService(
      generate,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    expect(service.snapshot(created.id, ownerId)).toEqual(completed);
    expect(service.command(created.id, command, ownerId)).toEqual(completed);
    expect(generated).toBe(1);
    expect(usedModels).toEqual(['manual/gguf-model']);
    expect(completed.run?.model).toBe('manual/gguf-model');
    service.close();
    database.close();
  });

  it('rolls back a command when its durable commit fails, allowing a safe retry', async () => {
    const ownerId = randomUUID();
    let state: Conversation | undefined;
    const hashes = new Map<string, string>();
    let failOnce = true;
    const persistence: ConversationPersistence = {
      count: () => 0,
      list: () => (state ? [state] : []),
      delete: () => false,
      load: () => state,
      create: (_ownerId, value) => {
        state = structuredClone(value);
      },
      save: (_ownerId, value) => {
        state = structuredClone(value);
      },
      commandHash: (_ownerId, _id, requestId) => hashes.get(requestId),
      saveCommand: (_ownerId, _id, requestId, hash, value) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('disk full');
        }
        hashes.set(requestId, hash);
        state = structuredClone(value);
      },
      commandCount: () => hashes.size,
      recoverInterrupted: () => {},
    };
    const service = new ConversationService(complete, 2_000, persistence);
    const created = service.create(ownerId);
    const command = sendCommand(created);

    expect(() => service.command(created.id, command, ownerId)).toThrow(
      'checkpoint could not be saved',
    );
    expect(service.snapshot(created.id, ownerId)).toEqual(created);
    service.command(created.id, command, ownerId);
    expect((await untilDone(service, created.id, ownerId)).run?.status).toBe(
      'completed',
    );
    service.close();
  });

  it('persists generation checkpoints in bounded batches', async () => {
    const database = openDatabase(directory());
    const ownerId = addUser(database.db);
    const manyChunks: Generate = async function* () {
      for (let index = 0; index < 500; index++)
        yield { type: 'text', text: '0123456789' };
      yield { type: 'finish', reason: 'stop' };
    };
    let persistenceWrites = 0;
    const service = new ConversationService(
      manyChunks,
      2_000,
      new SqliteConversationPersistence(database.db, () => ++persistenceWrites),
    );
    const created = service.create(ownerId);
    service.command(created.id, sendCommand(created), ownerId);
    const completed = await untilDone(service, created.id, ownerId);

    expect(completed.messages.at(-1)?.text).toHaveLength(5_000);
    expect(completed.revision).toBeGreaterThan(500);
    expect(persistenceWrites).toBeLessThan(50);
    service.close();
    database.close();
  });

  it('hides conversations from other accounts for reads, writes, and stops', () => {
    const database = openDatabase(directory());
    const ownerId = addUser(database.db);
    const otherId = addUser(database.db);
    const service = new ConversationService(
      complete,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    const created = service.create(ownerId);
    expect(() => service.snapshot(created.id, otherId)).toThrow(
      'Conversation not found',
    );
    expect(() =>
      service.command(created.id, sendCommand(created), otherId),
    ).toThrow('Conversation not found');
    expect(() => service.stop(created.id, randomUUID(), otherId)).toThrow(
      'Conversation not found',
    );
    service.close();
    database.close();
  });

  it('continues startup when a damaged conversation row cannot be recovered', () => {
    const database = openDatabase(directory());
    const ownerId = addUser(database.db);
    const service = new ConversationService(
      complete,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    const created = service.create(ownerId);
    database.db
      .update(conversations)
      .set({ state: '{invalid json' })
      .where(eq(conversations.id, created.id))
      .run();
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(() =>
      new SqliteConversationPersistence(database.db).recoverInterrupted(),
    ).not.toThrow();
    expect(warning).toHaveBeenCalledWith(
      `Skipping recovery for invalid conversation ${created.id}.`,
    );
    expect(() =>
      new SqliteConversationPersistence(database.db).load(ownerId, created.id),
    ).toThrow();
    service.close();
    database.close();
  });

  it('enforces conversation limits per account rather than globally', () => {
    const database = openDatabase(directory());
    const ownerId = addUser(database.db);
    const otherId = addUser(database.db);
    const service = new ConversationService(
      complete,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    const remove = service.create(ownerId);
    const persistence = new SqliteConversationPersistence(database.db);
    for (let index = 1; index < 1000; index++)
      persistence.create(ownerId, {
        id: randomUUID(),
        revision: 0,
        messages: [],
        run: null,
      });
    expect(() => service.create(ownerId)).toThrow('1000-conversation limit');
    service.delete(remove.id, ownerId);
    expect(persistence.count(ownerId)).toBe(999);
    expect(service.create(ownerId).revision).toBe(0);
    expect(service.create(otherId).revision).toBe(0);
    service.close();
    database.close();
  });

  it('enforces the persisted command limit without accepting an extra request', async () => {
    const database = openDatabase(directory());
    const ownerId = addUser(database.db);
    const unavailable: Generate = async function* () {
      yield { type: 'text', text: '' };
      throw new Error('provider unavailable');
    };
    const service = new ConversationService(
      unavailable,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    const created = service.create(ownerId);
    let state = service.command(created.id, sendCommand(created), ownerId);
    state = await untilDone(service, created.id, ownerId);
    for (let index = 1; index < 100; index++) {
      const command: ChatCommand = {
        action: 'edit',
        text: `message ${index}`,
        revision: state.revision,
        requestId: randomUUID(),
      };
      service.command(created.id, command, ownerId);
      state = await untilDone(service, created.id, ownerId);
    }
    expect(() =>
      service.command(
        created.id,
        {
          action: 'edit',
          text: 'over limit',
          revision: state.revision,
          requestId: randomUUID(),
        },
        ownerId,
      ),
    ).toThrow('Conversation command limit');
    service.close();
    database.close();
  });

  it('marks an active generation failed on restart while keeping its transcript', () => {
    const path = directory();
    let database = openDatabase(path);
    const ownerId = addUser(database.db);
    const neverFinish: Generate = async function* () {
      await new Promise<void>(() => {});
      yield { type: 'finish', reason: 'stop' };
    };
    let service = new ConversationService(
      neverFinish,
      60_000,
      new SqliteConversationPersistence(database.db),
    );
    const created = service.create(ownerId);
    service.command(created.id, sendCommand(created), ownerId);
    expect(service.snapshot(created.id, ownerId).run?.status).toBe('running');
    service.close();
    database.close();

    database = openDatabase(path);
    service = new ConversationService(
      complete,
      2_000,
      new SqliteConversationPersistence(database.db),
    );
    const recovered = service.snapshot(created.id, ownerId);
    expect(recovered.run).toMatchObject({
      status: 'failed',
      awaitingFirstToken: true,
      error: 'The server restarted during generation. You can retry.',
    });
    expect(recovered.messages.map((message) => message.text)).toEqual([
      'hello',
    ]);
    service.close();
    database.close();
  });
});
