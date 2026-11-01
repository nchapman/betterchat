import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { ChatMessage, Conversation } from '../../shared/chat.js';
import { assembleContext } from '../../shared/context.js';
import { exportConversation } from '../../shared/history.js';
import { openDatabase } from '../db/database.js';
import { users } from '../db/schema.js';
import { PortabilityService } from '../services/portability.js';
import { ConversationService } from '../spike/conversations.js';
import type { Generate, ModelEvent } from '../spike/provider.js';
import { SqliteConversationPersistence } from './persistence.js';

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn()),
);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'reasoning-recovery-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(() => database.close());
  const owner = randomUUID(),
    other = randomUUID();
  for (const id of [owner, other])
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: 'Reasoning owner',
        role: 'member',
        passwordHash: 'unused',
        createdAt: Date.now(),
      })
      .run();
  const persistence = new SqliteConversationPersistence(database.db);
  const contexts: ChatMessage[][] = [];
  let gate = deferred<ModelEvent | null>();
  let exited = deferred<void>();
  const generate: Generate = async function* (messages) {
    contexts.push(structuredClone(messages));
    exited = deferred<void>();
    try {
      while (true) {
        const event = await gate.promise;
        gate = deferred<ModelEvent | null>();
        if (!event) return;
        yield event;
        if (event.type === 'finish') return;
      }
    } finally {
      exited.resolve();
    }
  };
  const service = new ConversationService(generate, 60_000, persistence);
  cleanup.push(() => {
    service.close();
    gate.resolve(null);
  });
  const state = service.create(owner);
  const snapshot = () => service.snapshot(state.id, owner);
  const durable = () => persistence.load(owner, state.id)!;
  function changed(predicate: (state: Conversation) => boolean) {
    return new Promise<Conversation>((resolve) => {
      const off = service.subscribe(
        state.id,
        () => {
          const next = snapshot();
          if (predicate(next)) {
            off();
            resolve(next);
          }
        },
        owner,
      );
    });
  }
  async function emit(event: ModelEvent | null) {
    const revision = snapshot().revision;
    const ack = changed((next) => next.revision > revision);
    gate.resolve(event);
    return ack;
  }
  function command(action: 'send' | 'edit' | 'retry', text = 'question') {
    return service.command(
      state.id,
      {
        action,
        ...(action === 'retry' ? {} : { text }),
        revision: snapshot().revision,
        requestId: randomUUID(),
      } as Parameters<ConversationService['command']>[1],
      owner,
    );
  }
  async function answer() {
    command('send');
    await emit({ type: 'reasoning', text: 'original reasoning' });
    await emit({ type: 'text', text: 'original answer' });
    await emit({ type: 'finish', reason: 'stop' });
    expect(snapshot().run?.status).toBe('completed');
    return snapshot().messages.at(-1)!;
  }
  return {
    database,
    owner,
    other,
    persistence,
    service,
    state,
    snapshot,
    durable,
    contexts,
    changed,
    emit,
    command,
    answer,
    release: async () => {
      const finished = exited.promise;
      gate.resolve(null);
      await finished;
    },
    portability: new PortabilityService(database.db),
  };
}

it('freezes evidence at first answer, retains it on blank replacement and survives removal, restart and import', async () => {
  const f = fixture();
  const sources = {
    query: '',
    limited: false,
    sources: [
      {
        documentId: randomUUID(),
        name: 'deleted.txt',
        sha256: 'a'.repeat(64),
        startLine: 1,
        endLine: 1,
        text: 'copied fact',
      },
    ],
  };
  f.service.updateDocumentSources(
    f.state.id,
    f.owner,
    f.snapshot().revision,
    sources,
  );
  const old = await f.answer();
  expect(old.evidence?.documentSources).toEqual(sources);
  f.service.updateDocumentSources(
    f.state.id,
    f.owner,
    f.snapshot().revision,
    null,
  );
  f.command('edit');
  await f.emit({ type: 'text', text: ' ' });
  await f.emit({ type: 'reasoning', text: 'no answer' });
  await f.emit({ type: 'finish', reason: 'stop' });
  expect(f.durable().messages.at(-1)?.evidence).toEqual(old.evidence);
  const restored = new ConversationService(
    // Restoring a snapshot must never call the provider, even for a first token.
    // eslint-disable-next-line require-yield
    async function* () {
      throw new Error('no replay');
    },
    60_000,
    f.persistence,
  );
  cleanup.push(() => restored.close());
  expect(
    restored.snapshot(f.state.id, f.owner).messages.at(-1)?.evidence,
  ).toEqual(old.evidence);
  const markdown = exportConversation(f.snapshot(), 'markdown');
  expect(markdown).toContain('Copied source evidence');
  expect(markdown).toContain(String.raw`source\-document\-1`);
  expect(markdown).toContain('copied fact');
  const plainText = exportConversation(f.snapshot(), 'text');
  expect(plainText).toContain('Copied source evidence');
  expect(plainText).toContain('#source-document-1');
  expect(plainText).toContain('deleted.txt');
  expect(plainText).toContain('copied fact');
  expect(plainText).toContain('previous answer, excluded from context');
  expect(plainText).toContain('no answer');
  const backup = f.portability.export(f.owner);
  const imported = f.portability.import(f.other, {
    requestId: randomUUID(),
    backup,
  });
  expect(
    f.persistence.load(f.other, imported.conversationIds[0]!)!.messages.at(-1)
      ?.evidence,
  ).toEqual(old.evidence);
  f.command('retry');
  await f.emit({ type: 'text', text: 'replacement without sources' });
  expect(f.durable().messages.at(-1)).not.toHaveProperty('evidence');
  await f.emit({ type: 'finish', reason: 'stop' });
  f.service.updateDocumentSources(
    f.state.id,
    f.owner,
    f.snapshot().revision,
    sources,
  );
  f.command('send');
  await f.emit({ type: 'text', text: '[fact](#source-document-1)' });
  expect(f.durable().messages.at(-1)?.evidence?.documentSources).toEqual(
    sources,
  );
  f.service.stop(f.state.id, f.snapshot().run!.id, f.owner);
  await f.release();
  f.service.updateDocumentSources(
    f.state.id,
    f.owner,
    f.snapshot().revision,
    null,
  );
  expect(f.durable().messages.at(-1)?.evidence?.documentSources).toEqual(
    sources,
  );
  f.command('send');
  expect(f.contexts.at(-1)?.every((message) => !message.evidence)).toBe(true);
  expect(
    f.contexts.at(-1)?.some((message) => message.text.includes('copied fact')),
  ).toBe(false);
  await f.emit(null);
  expect(f.durable().messages.at(-2)?.evidence?.documentSources).toEqual(
    sources,
  );
});

it('checkpoints first reasoning after whitespace and the first answer after reasoning', async () => {
  const f = fixture();
  f.command('send');
  await f.emit({ type: 'text', text: ' ' });
  await f.emit({ type: 'reasoning', text: 'first reasoning' });
  expect(f.durable().run?.reasoning).toBe('first reasoning');
  await f.emit({ type: 'text', text: 'answer' });
  expect(f.durable().messages.at(-1)).toMatchObject({
    role: 'assistant',
    text: ' answer',
    reasoning: 'first reasoning',
  });
  expect(f.durable().run?.reasoning).toBeUndefined();
});

it('checkpoints reasoning before any answer and denies cross-owner reads', async () => {
  const f = fixture();
  f.command('send');
  await f.emit({ type: 'reasoning', text: 'durable pending thought' });
  expect(f.durable()).toEqual(f.snapshot());
  expect(f.durable().messages).toHaveLength(1);
  expect(f.durable().run).toMatchObject({
    status: 'running',
    awaitingFirstToken: true,
    reasoning: 'durable pending thought',
  });
  expect(f.persistence.load(f.other, f.state.id)).toBeUndefined();
  expect(() => f.service.snapshot(f.state.id, f.other)).toThrow();
  expect(() => f.service.subscribe(f.state.id, () => {}, f.other)).toThrow();
  await f.emit(null);
});

it('retains the prior answer and reasoning until first text, then replaces once and preserves interleaved reasoning', async () => {
  const f = fixture();
  const old = await f.answer();
  f.command('edit', 'edited question');
  for (const text of ['new thought', 'r'.repeat(256)]) {
    await f.emit({ type: 'reasoning', text });
    expect(f.snapshot().messages.at(-1)).toEqual({ ...old, outdated: true });
    expect(f.durable().messages.at(-1)).toEqual({ ...old, outdated: true });
  }
  await f.emit({ type: 'text', text: 'a'.repeat(256) });
  const replacement = f.snapshot().messages.at(-1)!;
  expect(replacement.id).not.toBe(old.id);
  expect(replacement.reasoning).toBe('new thought' + 'r'.repeat(256));
  expect(f.durable().run).not.toHaveProperty('reasoning');
  await f.emit({ type: 'reasoning', text: 'interleaved' });
  await f.emit({ type: 'text', text: ' ending' });
  await f.emit({ type: 'finish', reason: 'stop' });
  expect(f.durable().messages).toHaveLength(2);
  expect(f.durable().messages.at(-1)).toEqual({
    ...replacement,
    text: replacement.text + ' ending',
    reasoning: replacement.reasoning + 'interleaved',
  });
});

it('Stop retains pending reasoning and the old answer and ignores late provider chunks', async () => {
  const f = fixture();
  const old = await f.answer();
  f.command('edit');
  await f.emit({ type: 'reasoning', text: 'pending at stop' });
  f.service.stop(f.state.id, f.snapshot().run!.id, f.owner);
  const stopped = f.durable();
  expect(stopped.run).toMatchObject({
    status: 'cancelled',
    reasoning: 'pending at stop',
  });
  expect(stopped.messages.at(-1)).toEqual({ ...old, outdated: true });
  await f.emit({ type: 'text', text: 'late answer' });
  expect(f.snapshot().messages).toEqual(stopped.messages);
  expect(f.durable().run).toMatchObject({
    status: 'cancelled',
    reasoning: 'pending at stop',
  });
});

it('retry clears failed pending reasoning while preserving the old answer until new text', async () => {
  const f = fixture();
  const old = await f.answer();
  f.command('edit');
  await f.emit({ type: 'reasoning', text: 'failed thought' });
  await f.emit(null);
  expect(f.durable().run).toMatchObject({
    status: 'failed',
    reasoning: 'failed thought',
  });
  f.command('retry');
  expect(f.durable().run).not.toHaveProperty('reasoning');
  expect(f.durable().messages.at(-1)).toEqual({ ...old, outdated: true });
  await f.emit({ type: 'reasoning', text: 'fresh thought' });
  expect(f.durable().messages.at(-1)).toEqual({ ...old, outdated: true });
  await f.emit({ type: 'text', text: 'fresh answer' });
  await f.emit({ type: 'finish', reason: 'stop' });
  expect(f.durable().messages.at(-1)).toMatchObject({
    text: 'fresh answer',
    reasoning: 'fresh thought',
  });
});

it('recovers a durable running checkpoint without replaying generation', async () => {
  const f = fixture();
  await f.answer();
  f.command('edit');
  await f.emit({ type: 'reasoning', text: 'interrupted thought' });
  const checkpoint = f.durable();
  const terminal = f.changed((next) => next.run?.status !== 'running');
  f.service.close();
  await f.release();
  await terminal;
  f.persistence.save(f.owner, checkpoint);
  let calls = 0;
  const recovered = new ConversationService(
    async function* () {
      calls++;
      yield { type: 'text', text: 'must not replay' };
    },
    60_000,
    new SqliteConversationPersistence(f.database.db),
  );
  cleanup.push(() => recovered.close());
  const restored = recovered.snapshot(f.state.id, f.owner);
  expect(restored.messages).toEqual(checkpoint.messages);
  expect(restored.run).toMatchObject({
    status: 'failed',
    awaitingFirstToken: true,
    reasoning: 'interrupted thought',
  });
  expect(f.durable()).toEqual(restored);
  expect(calls).toBe(0);
});

it('exports and imports answer reasoning and pending failure with remapped IDs and stable receipt replay', async () => {
  const f = fixture();
  await f.answer();
  f.command('edit');
  await f.emit({ type: 'reasoning', text: 'pending failure' });
  await f.emit(null);
  const backup = f.portability.export(f.owner);
  const request = { requestId: randomUUID(), backup };
  const result = f.portability.import(f.other, request);
  expect(f.portability.import(f.other, request)).toEqual(result);
  const imported = f.persistence.load(f.other, result.conversationIds[0]!)!;
  const original = backup.conversations[0]!;
  expect(imported.id).not.toBe(original.id);
  expect(imported.run!.id).not.toBe(original.run!.id);
  expect(imported.run).toMatchObject({
    status: 'failed',
    reasoning: 'pending failure',
  });
  imported.messages.forEach((message, index) => {
    expect(message.id).not.toBe(original.messages[index]!.id);
    expect(message).toMatchObject({
      text: original.messages[index]!.text,
      role: original.messages[index]!.role,
    });
  });
  expect(imported.messages.at(-1)?.reasoning).toBe('original reasoning');
  expect(f.portability.export(f.other).conversations).toHaveLength(1);
  const legacy = structuredClone(backup);
  for (const message of legacy.conversations[0]!.messages)
    delete message.reasoning;
  delete legacy.conversations[0]!.run!.reasoning;
  expect(
    f.portability.import(f.other, { requestId: randomUUID(), backup: legacy })
      .conversationIds,
  ).toHaveLength(1);
  for (const field of ['assistant', 'pending', 'user']) {
    const invalid = structuredClone(backup);
    const state = invalid.conversations[0]!;
    if (field === 'pending') state.run!.reasoning = 'r'.repeat(32_001);
    else
      state.messages[field === 'user' ? 0 : 1]!.reasoning =
        field === 'user' ? 'forbidden' : 'r'.repeat(32_001);
    expect(() =>
      f.portability.import(f.other, {
        requestId: randomUUID(),
        backup: invalid,
      }),
    ).toThrow('Invalid version-1');
  }
  expect(f.portability.export(f.other).conversations).toHaveLength(2);
});

it('passes only current answer text to Generate and reasoning does not change token estimates', async () => {
  const f = fixture();
  await f.answer();
  const withReasoning = f.snapshot();
  const withoutReasoning = structuredClone(withReasoning);
  delete withoutReasoning.messages.at(-1)!.reasoning;
  const defaults = { instructions: '', model: '' };
  expect(
    assembleContext(withReasoning, defaults).snapshot.estimatedInputTokens,
  ).toBe(
    assembleContext(withoutReasoning, defaults).snapshot.estimatedInputTokens,
  );
  f.command('edit', 'edited question');
  expect(f.contexts.at(-1)).toEqual([
    { id: f.snapshot().messages[0]!.id, role: 'user', text: 'edited question' },
  ]);
  await f.emit({ type: 'reasoning', text: 'replacement reasoning' });
  await f.emit({ type: 'text', text: 'replacement answer' });
  await f.emit({ type: 'finish', reason: 'stop' });
  f.command('send', 'follow-up');
  expect(f.contexts.at(-1)?.map(({ text }) => text)).toEqual([
    'edited question',
    'replacement answer',
    'follow-up',
  ]);
  expect(f.contexts.at(-1)?.every((message) => !('reasoning' in message))).toBe(
    true,
  );
  await f.emit(null);
  f.command('edit', 'replacement question');
  expect(f.contexts.at(-1)?.every((message) => !('reasoning' in message))).toBe(
    true,
  );
  await f.emit(null);
  f.command('retry');
  expect(f.contexts.at(-1)).toEqual(
    assembleContext(f.snapshot(), defaults).messages,
  );
  await f.emit(null);
});
