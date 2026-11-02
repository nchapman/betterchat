import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversationSchema, type Conversation } from '../../shared/chat.js';
import { assembleContext } from '../../shared/context.js';
import type { MessageEvidence } from '../../shared/evidence.js';
import type {
  ModelToolRuntime,
  ProviderToolCall,
} from '../../shared/model-tools.js';
import { openDatabase } from '../db/database.js';
import { users } from '../db/schema.js';
import { ConversationService } from '../spike/conversations.js';
import type { Generate } from '../spike/provider.js';
import { SqliteConversationPersistence } from './persistence.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups
    .splice(0)
    .reverse()
    .forEach((cleanup) => cleanup());
});
const definition = {
  id: 'connection:operation',
  name: 'selected_tool',
  title: 'Selected operation',
  description: 'An explicitly selected remote operation',
  inputSchema: { type: 'object' },
};
const proposal = (id = 'native-call-1'): ProviderToolCall => ({
  id,
  name: definition.name,
  arguments: { query: 'server-owned' },
});
const defaults = {
  instructions: '',
  model: 'fixture',
  parameters: { contextWindow: 200_000, maxOutputTokens: 64 },
};
const oneTool: Generate = async function* (
  _messages,
  _signal,
  _model,
  context,
) {
  if (!context?.toolTurns?.length) {
    yield { type: 'tool-call', call: proposal() };
    yield {
      type: 'finish',
      reason: 'tool-calls',
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    };
  } else {
    yield { type: 'text', text: 'Grounded answer' };
    yield {
      type: 'finish',
      reason: 'stop',
      usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23 },
    };
  }
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function harness(
  generate: Generate = oneTool,
  execute: ModelToolRuntime['execute'] = async () => ({
    text: 'UNTRUSTED remote result',
    evidence: {},
  }),
) {
  const path = mkdtempSync(join(tmpdir(), 'betterchat-tool-domain-'));
  const database = openDatabase(path);
  const ownerId = randomUUID();
  database.db
    .insert(users)
    .values({
      id: ownerId,
      username: ownerId.replaceAll('-', ''),
      displayName: 'Tool owner',
      passwordHash: 'unused',
      role: 'owner',
      disabledAt: null,
      mustChangePassword: false,
      createdAt: Date.now(),
    })
    .run();
  const persistence = new SqliteConversationPersistence(database.db);
  const runtime: ModelToolRuntime = {
    definitions: [definition],
    validate: vi.fn(),
    execute: vi.fn(execute),
  };
  const service = new ConversationService(generate, 120_000, persistence);
  cleanups.push(() => {
    service.close();
    database.close();
    rmSync(path, { recursive: true, force: true });
  });
  const created = service.create(ownerId);
  const state = service.setToolPolicy(created.id, ownerId, created.revision, {
    enabled: true,
    toolIds: [definition.id],
  });
  return {
    database,
    persistence,
    runtime,
    service,
    ownerId,
    state,
    start: () =>
      service.command(
        state.id,
        {
          action: 'send',
          text: 'Use the selected operation',
          revision: state.revision,
          requestId: randomUUID(),
        },
        ownerId,
        defaults,
        { tools: runtime },
      ),
  };
}
type Harness = ReturnType<typeof harness>;
function reload(
  h: Harness,
  state: Conversation,
  generate: Generate = oneTool,
): Harness {
  expect(conversationSchema.safeParse(state).success).toBe(true);
  h.persistence.save(h.ownerId, state);
  const service = new ConversationService(generate, 120_000, h.persistence);
  cleanups.push(() => service.close());
  return { ...h, state, service };
}
function startWithWindow(
  h: Harness,
  contextWindow = 8192,
  maxOutputTokens = 64,
) {
  return h.service.command(
    h.state.id,
    {
      action: 'send',
      text: 'Use tool',
      revision: h.state.revision,
      requestId: randomUUID(),
    },
    h.ownerId,
    { ...defaults, parameters: { contextWindow, maxOutputTokens } },
    { tools: h.runtime },
  );
}
function largeEvidence(length = 9000): MessageEvidence {
  return {
    mcpContext: {
      executionId: randomUUID(),
      connectionName: 'Prior connection',
      kind: 'tool',
      name: 'prior_operation',
      text: '\u0000'.repeat(length),
      limited: false,
    },
  };
}
function historicalCall(evidence = largeEvidence()) {
  return {
    runId: randomUUID(),
    call: {
      id: randomUUID(),
      modelCallId: 'old-native',
      name: definition.name,
      toolId: definition.id,
      title: definition.title,
      arguments: {},
      status: 'completed' as const,
      result: 'Prior completed result',
      evidence,
    },
  };
}
function until(
  h: Harness,
  predicate: (state: Conversation) => boolean,
): Promise<Conversation> {
  const current = h.service.snapshot(h.state.id, h.ownerId);
  if (predicate(current)) return Promise.resolve(current);
  return new Promise((resolve) => {
    const unsubscribe = h.service.subscribe(
      h.state.id,
      () => {
        const next = h.service.snapshot(h.state.id, h.ownerId);
        if (predicate(next)) {
          unsubscribe();
          resolve(next);
        }
      },
      h.ownerId,
    );
  });
}
const pending = (h: Harness) =>
  until(
    h,
    (state) => state.run?.toolCalls?.at(-1)?.status === 'awaiting-approval',
  );
const terminal = (h: Harness) =>
  until(h, (state) => state.run?.status !== 'running');
function approval(state: Conversation, approved = true) {
  return {
    runId: state.run!.id,
    callId: state.run!.toolCalls!.at(-1)!.id,
    approved,
  };
}
function approve(h: Harness, state: Conversation, approved = true) {
  return h.service.approveTool(
    h.state.id,
    h.ownerId,
    approval(state, approved),
  );
}

describe('durable model tool domain loop (SQLite and mocked external boundary)', () => {
  it('accepts a tiny enabled tool in an 8192-token window without reducing the output budget', async () => {
    const generate = vi.fn(oneTool);
    const h = harness(generate, async () => ({ text: 'tiny result' }));
    const accepted = h.service.command(
      h.state.id,
      {
        action: 'send',
        text: 'Use tool',
        revision: h.state.revision,
        requestId: randomUUID(),
      },
      h.ownerId,
      {
        ...defaults,
        parameters: { contextWindow: 8192, maxOutputTokens: 2048 },
      },
      { tools: h.runtime },
    );
    expect(accepted.run?.context?.estimatedInputTokens).toBeLessThan(1000);
    approve(h, await pending(h));
    const done = await terminal(h);
    expect(done.run?.status).toBe('completed');
    expect(done.run?.toolCalls?.[0]?.result).toBe('tiny result');
    expect(generate).toHaveBeenCalledTimes(2);
    for (const invocation of generate.mock.calls)
      expect(invocation[3]?.parameters?.maxOutputTokens).toBe(2048);
  });

  it('publishes and durably saves a proposal, performs no RPC before approval, and passes native turns/results on the next pass', async () => {
    const contexts: Parameters<Generate>[3][] = [];
    const generate: Generate = async function* (...args) {
      contexts.push(structuredClone(args[3]));
      yield* oneTool(...args);
    };
    const h = harness(generate);
    const statuses: string[] = [];
    h.service.subscribe(
      h.state.id,
      () => {
        const call = h.service.snapshot(h.state.id, h.ownerId).run
          ?.toolCalls?.[0];
        if (call) statuses.push(call.status);
      },
      h.ownerId,
    );
    h.start();
    const waiting = await pending(h);
    const call = waiting.run!.toolCalls![0]!;
    expect(h.runtime.execute).not.toHaveBeenCalled();
    expect(call.id).not.toBe(call.modelCallId);
    expect(h.persistence.load(h.ownerId, h.state.id)?.toolHistory).toEqual([
      { runId: waiting.run!.id, call },
    ]);
    const decision = approval(waiting);
    approve(h, waiting);
    h.service.approveTool(h.state.id, h.ownerId, decision);
    expect(() => approve(h, waiting, false)).toThrow('cannot be changed');
    const done = await terminal(h);
    expect(h.runtime.execute).toHaveBeenCalledExactlyOnceWith(
      proposal(),
      expect.any(AbortSignal),
      call.id,
    );
    expect(statuses).toEqual(
      expect.arrayContaining([
        'awaiting-approval',
        'approved',
        'running',
        'completed',
      ]),
    );
    expect(contexts[1]?.toolTurns).toEqual([
      { call: proposal(), result: 'UNTRUSTED remote result' },
    ]);
    expect(contexts[1]?.instructions).toContain('UNTRUSTED');
    expect(done.run).toMatchObject({
      status: 'completed',
      usage: { inputTokens: 30, outputTokens: 5, totalTokens: 35 },
    });
    expect(done.messages.at(-1)?.toolCalls).toEqual(done.run?.toolCalls);
    expect(done.run?.toolCalls?.[0]).toMatchObject({
      status: 'completed',
      result: 'UNTRUSTED remote result',
      evidence: {},
    });
    expect(done.toolHistory?.[0]?.call).toEqual(done.run?.toolCalls?.[0]);
    expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(done);
  });

  it('denies without execution or automatic re-proposal and is idempotent for the same decision', async () => {
    const h = harness();
    h.start();
    const waiting = await pending(h);
    approve(h, waiting, false);
    const done = await terminal(h);
    expect(done.run).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('denied'),
      toolCalls: [expect.objectContaining({ status: 'denied' })],
    });
    expect(done.messages).toHaveLength(1);
    expect(h.runtime.execute).not.toHaveBeenCalled();
    expect(() => approve(h, waiting, false)).not.toThrow();
    expect(() => approve(h, waiting, true)).toThrow('cannot be changed');
  });

  it.each(['unknown alias', 'multiple proposals', 'invalid arguments'])(
    'rejects %s before any effects',
    async (scenario) => {
      const generate: Generate = async function* () {
        yield {
          type: 'tool-call',
          call:
            scenario === 'unknown alias'
              ? { ...proposal(), name: 'unknown_alias' }
              : scenario === 'invalid arguments'
                ? { ...proposal(), arguments: { oversized: 'x'.repeat(8001) } }
                : proposal(),
        };
        if (scenario === 'multiple proposals')
          yield { type: 'tool-call', call: proposal('native-call-2') };
        yield { type: 'finish', reason: 'tool-calls' };
      };
      const h = harness(generate);
      h.start();
      const done = await terminal(h);
      expect(done.run?.status).toBe('failed');
      expect(done.run?.error).toMatch(
        /unknown tool alias|multiple parallel|invalid tool call/,
      );
      expect(h.runtime.execute).not.toHaveBeenCalled();
      expect(done.toolHistory).toBeUndefined();
    },
  );

  it.each([false, true])(
    'allows three calls and a tool-free fourth pass (illegal final proposal: %s)',
    async (illegalFinalProposal) => {
      const contexts: Parameters<Generate>[3][] = [];
      const generate: Generate = async function* (
        _messages,
        _signal,
        _model,
        context,
      ) {
        contexts.push(structuredClone(context));
        const count = context?.toolTurns?.length ?? 0;
        if (count < 3 || illegalFinalProposal) {
          yield { type: 'tool-call', call: proposal(`native-${count}`) };
          yield { type: 'finish', reason: 'tool-calls' };
        } else {
          yield { type: 'text', text: 'Final answer' };
          yield { type: 'finish', reason: 'stop' };
        }
      };
      const h = harness(generate);
      h.start();
      for (let index = 0; index < 3; index++) {
        const waiting = await until(
          h,
          (state) =>
            state.run?.toolCalls?.length === index + 1 &&
            state.run.toolCalls[index]?.status === 'awaiting-approval',
        );
        approve(h, waiting);
      }
      const done = await terminal(h);
      expect(contexts).toHaveLength(4);
      expect(contexts[3]?.tools).toBeUndefined();
      expect(contexts[3]?.toolTurns).toHaveLength(3);
      expect(h.runtime.execute).toHaveBeenCalledTimes(3);
      expect(done.toolHistory).toHaveLength(3);
      expect(done.run?.status).toBe(
        illegalFinalProposal ? 'failed' : 'completed',
      );
      if (illegalFinalProposal) expect(done.run?.error).toContain('three-call');
    },
  );

  it.each(['pending', 'running'])(
    'Stop aborts a %s call and records cancellation in run and history',
    async (phase) => {
      const entered = deferred<AbortSignal>();
      const h = harness(oneTool, async (_call, signal) => {
        entered.resolve(signal);
        return new Promise(() => {});
      });
      h.start();
      const waiting = await pending(h);
      let signal: AbortSignal | undefined;
      if (phase === 'running') {
        approve(h, waiting);
        signal = await entered.promise;
      }
      h.service.stop(h.state.id, waiting.run!.id, h.ownerId);
      const done = await terminal(h);
      expect(done.run?.status).toBe('cancelled');
      expect(done.run?.toolCalls?.[0]?.status).toBe('cancelled');
      expect(done.toolHistory?.[0]?.call.status).toBe('cancelled');
      if (signal) expect(signal.aborted).toBe(true);
      expect(h.runtime.execute).toHaveBeenCalledTimes(
        phase === 'running' ? 1 : 0,
      );
      if (phase === 'running') {
        expect(() => approve(h, waiting)).not.toThrow();
        expect(() => approve(h, waiting, false)).toThrow('cannot be changed');
      } else expect(() => approve(h, waiting)).toThrow('no longer awaiting');
    },
  );

  it.each([
    { status: 'awaiting-approval', runStatus: 'running' },
    { status: 'running', runStatus: 'running' },
    { status: 'running', runStatus: 'failed' },
  ] as const)(
    'restart recovers $status in a $runStatus run as interrupted without resuming execution',
    async ({ status, runStatus }) => {
      const h = harness();
      // Seed a crash checkpoint directly: no live service/wait exists in the restarted process.
      const runId = randomUUID();
      const call = {
        id: randomUUID(),
        modelCallId: 'native-crash',
        name: definition.name,
        toolId: definition.id,
        title: definition.title,
        arguments: {},
        status,
      };
      const crashed: Conversation = {
        ...h.state,
        run: {
          id: runId,
          status: runStatus,
          awaitingFirstToken: true,
          replacesResponse: false,
          toolCalls: [call],
        },
        toolHistory: [{ runId, call }],
      };
      h.persistence.save(h.ownerId, crashed);
      const restarted = new ConversationService(
        oneTool,
        120_000,
        h.persistence,
      );
      cleanups.push(() => restarted.close());
      const recovered = restarted.snapshot(h.state.id, h.ownerId);
      expect(recovered.run).toMatchObject({
        status: 'failed',
        toolCalls: [expect.objectContaining({ status: 'interrupted' })],
      });
      expect(recovered.toolHistory?.[0]?.call.status).toBe('interrupted');
      expect(h.runtime.execute).not.toHaveBeenCalled();
      expect(recovered.revision).toBe(crashed.revision + 1);
      expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(recovered);
      expect(() =>
        restarted.approveTool(h.state.id, h.ownerId, {
          runId,
          callId: call.id,
          approved: true,
        }),
      ).toThrow('no longer awaiting');
    },
  );

  it('enforces ownership, current run/call, strict approval input, and policy revision/not-running checks', async () => {
    const h = harness();
    expect(() =>
      h.service.setToolPolicy(h.state.id, randomUUID(), h.state.revision, {
        enabled: false,
        toolIds: [],
      }),
    ).toThrow('not found');
    expect(() =>
      h.service.setToolPolicy(h.state.id, h.ownerId, 0, {
        enabled: false,
        toolIds: [],
      }),
    ).toThrow('changed');
    expect(() =>
      h.service.setToolPolicy(h.state.id, h.ownerId, h.state.revision, {
        enabled: true,
        toolIds: [],
      }),
    ).toThrow('Select at least');
    h.start();
    const waiting = await pending(h);
    expect(() =>
      h.service.approveTool(h.state.id, randomUUID(), approval(waiting)),
    ).toThrow('not found');
    expect(() =>
      h.service.approveTool(h.state.id, h.ownerId, {
        ...approval(waiting),
        runId: randomUUID(),
      }),
    ).toThrow('no longer current');
    expect(() =>
      h.service.approveTool(h.state.id, h.ownerId, {
        ...approval(waiting),
        callId: randomUUID(),
      }),
    ).toThrow('no longer current');
    const injected = { ...approval(waiting), arguments: { query: 'injected' } };
    expect(() =>
      h.service.approveTool(h.state.id, h.ownerId, injected),
    ).toThrow('Invalid tool approval');
    expect(() =>
      h.service.setToolPolicy(h.state.id, h.ownerId, waiting.revision, {
        enabled: false,
        toolIds: [],
      }),
    ).toThrow('running');
    approve(h, waiting, false);
    await terminal(h);
    expect(h.runtime.execute).not.toHaveBeenCalled();
  });

  it('does not release approval or execute when the approval checkpoint fails, and permits a safe approval retry', async () => {
    const h = harness();
    h.start();
    const waiting = await pending(h);
    const save = vi.spyOn(h.persistence, 'save').mockImplementationOnce(() => {
      throw new Error('disk full: private');
    });
    expect(() => approve(h, waiting)).toThrow('could not be saved');
    expect(
      h.service.snapshot(h.state.id, h.ownerId).run?.toolCalls?.[0]?.status,
    ).toBe('awaiting-approval');
    expect(
      h.persistence.load(h.ownerId, h.state.id)?.run?.toolCalls?.[0]?.status,
    ).toBe('awaiting-approval');
    expect(h.runtime.execute).not.toHaveBeenCalled();
    save.mockRestore();
    approve(h, waiting);
    await terminal(h);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
  });

  it('does not execute when saving the running checkpoint fails', async () => {
    const h = harness();
    h.start();
    const waiting = await pending(h);
    const save = h.persistence.save.bind(h.persistence);
    vi.spyOn(h.persistence, 'save').mockImplementation((ownerId, state) => {
      if (state.run?.toolCalls?.[0]?.status === 'running')
        throw new Error('disk full');
      save(ownerId, state);
    });
    approve(h, waiting);
    const done = await terminal(h);
    expect(done.run?.status).toBe('failed');
    expect(done.run?.error).toContain('could not be saved');
    expect(h.runtime.execute).not.toHaveBeenCalled();
  });

  it('retains uncertain running state after post-execution DB failure and recovery never replays it', async () => {
    const h = harness();
    h.start();
    const waiting = await pending(h);
    const save = h.persistence.save.bind(h.persistence);
    let effectStarted = false;
    h.runtime.execute = vi.fn(async () => {
      effectStarted = true;
      return { text: 'effect happened' };
    });
    vi.spyOn(h.persistence, 'save').mockImplementation((ownerId, state) => {
      if (effectStarted) throw new Error('unavailable');
      save(ownerId, state);
    });
    approve(h, waiting);
    await terminal(h);
    expect(h.persistence.load(h.ownerId, h.state.id)?.run).toMatchObject({
      status: 'running',
      toolCalls: [expect.objectContaining({ status: 'running' })],
    });
    const restarted = new ConversationService(oneTool, 120_000, h.persistence);
    cleanups.push(() => restarted.close());
    expect(
      restarted.snapshot(h.state.id, h.ownerId).toolHistory?.[0]?.call.status,
    ).toBe('interrupted');
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 0, -1, NaN, Infinity, 8192])(
    'rejects missing/overflowing context limit (%s) before starting a provider pass',
    (contextWindow) => {
      const generate = vi.fn(oneTool);
      const h = harness(generate);
      const revision = h.state.revision;
      // Overflow comes from real retained model input, not a future-results
      // constant. This also proves old conversation text remains accounted for.
      const prior = {
        ...h.state,
        messages: [
          { id: randomUUID(), role: 'user' as const, text: 'Earlier request' },
          {
            id: randomUUID(),
            role: 'assistant' as const,
            text: 'x'.repeat(32000),
          },
        ],
      };
      h.persistence.save(h.ownerId, prior);
      const service = new ConversationService(generate, 120_000, h.persistence);
      cleanups.push(() => service.close());
      expect(() =>
        service.command(
          h.state.id,
          { action: 'send', text: 'hello', revision, requestId: randomUUID() },
          h.ownerId,
          {
            ...defaults,
            parameters: {
              maxOutputTokens: 64,
              ...(contextWindow ? { contextWindow } : {}),
            },
          },
          { tools: h.runtime },
        ),
      ).toThrow(/context limit|context exceeds/);
      expect(service.snapshot(h.state.id, h.ownerId)).toEqual(prior);
      expect(generate).not.toHaveBeenCalled();
      expect(h.runtime.execute).not.toHaveBeenCalled();
    },
  );

  it('estimates only definitions/instruction framing in the initial durable context snapshot', async () => {
    const h = harness();
    const accepted = h.start();
    const base = assembleContext(accepted, defaults).snapshot
      .estimatedInputTokens;
    const definitionTokens = Math.ceil(
      Buffer.byteLength(JSON.stringify([definition]), 'utf8') / 4,
    );
    expect(accepted.run?.context?.estimateMethod).toBe(
      'utf8-bytes/4-plus-overhead',
    );
    expect(accepted.run?.context?.estimatedInputTokens).toBeGreaterThan(
      base + definitionTokens,
    );
    expect(accepted.run?.context?.estimatedInputTokens).toBeLessThan(
      base + definitionTokens + 400,
    );
    const waiting = await pending(h);
    approve(h, waiting, false);
    await terminal(h);
  });

  it.each(['text', 'reasoning'] as const)(
    'budgets prior round %s correctly before proposal approval',
    async (type) => {
      const generate: Generate = async function* (...args) {
        if (!args[3]?.toolTurns?.length)
          yield { type, text: 'x'.repeat(16000) };
        yield* oneTool(...args);
      };
      const h = harness(generate);
      startWithWindow(h);
      if (type === 'text') {
        const done = await terminal(h);
        expect(done.run?.error).toContain('next result reserve');
        expect(done.toolHistory).toBeUndefined();
        expect(h.runtime.execute).not.toHaveBeenCalled();
      } else {
        approve(h, await pending(h));
        expect((await terminal(h)).run?.status).toBe('completed');
        expect(h.runtime.execute).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('retains an actual UTF-8-overflowing completed result and evidence, makes no next request, and requires fresh retry approval', async () => {
    const generate = vi.fn<Generate>(async function* (...args) {
      if (!args[3]?.toolTurns?.length)
        yield { type: 'text', text: 'Checking: ' };
      yield* oneTool(...args);
    });
    const text = '\u0800'.repeat(16000);
    const evidence = largeEvidence();
    const h = harness(generate, async () => ({ text, evidence }));
    startWithWindow(h);
    const first = await pending(h);
    approve(h, first);
    const done = await terminal(h);
    expect(done.run?.status).toBe('failed');
    expect(done.run?.error).toMatch(
      /completed tool result cannot fit.*Inspect history; do not replay/,
    );
    expect(done.toolHistory?.[0]?.call).toMatchObject({
      status: 'completed',
      result: text,
      evidence,
    });
    expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(done);
    expect(done.messages.at(-1)?.toolCalls).toEqual(done.run?.toolCalls);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
    h.service.command(
      h.state.id,
      { action: 'retry', revision: done.revision, requestId: randomUUID() },
      h.ownerId,
      { ...defaults, parameters: { contextWindow: 8192, maxOutputTokens: 64 } },
      { tools: h.runtime },
    );
    const next = await pending(h);
    expect(next.toolHistory?.[0]).toEqual(done.toolHistory?.[0]);
    expect(generate.mock.calls[1]?.[3]?.toolTurns).toEqual([]);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
    expect(() => approve(h, first)).toThrow('no longer current');
    approve(h, next, false);
    await terminal(h);
  });

  it('checks actual native arguments plus the next result reserve before approval', async () => {
    const generate = vi.fn<Generate>(async function* () {
      yield {
        type: 'tool-call',
        call: { ...proposal(), arguments: { query: '\u0800'.repeat(7900) } },
      };
      yield { type: 'finish', reason: 'tool-calls' };
    });
    const h = harness(generate);
    startWithWindow(h);
    const done = await terminal(h);
    expect(done.run?.error).toContain('next result reserve');
    expect(done.toolHistory).toBeUndefined();
    expect(h.runtime.execute).not.toHaveBeenCalled();
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('uses actual prior native turns when reserving room for the next proposal', async () => {
    const generate = vi.fn<Generate>(
      async function* (_messages, _signal, _model, context) {
        yield {
          type: 'tool-call',
          call: proposal(`native-${context?.toolTurns?.length ?? 0}`),
        };
        yield { type: 'finish', reason: 'tool-calls' };
      },
    );
    const h = harness(generate, async () => ({ text: 'x'.repeat(16000) }));
    startWithWindow(h);
    approve(h, await pending(h));
    const done = await terminal(h);
    expect(done.run?.error).toContain('next result reserve');
    expect(done.toolHistory).toHaveLength(1);
    expect(done.toolHistory?.[0]?.call.status).toBe('completed');
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('allows a full 16k ASCII result with per-round reservation instead of reserving three rounds', async () => {
    const generate = vi.fn(oneTool);
    const h = harness(generate, async () => ({ text: 'x'.repeat(16000) }));
    startWithWindow(h);
    approve(h, await pending(h));
    const done = await terminal(h);
    expect(done.run?.status).toBe('completed');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(done.run?.context?.estimatedInputTokens).toBeGreaterThan(4000);
  });

  it('revalidates current connection configuration after approval, before any external effect', async () => {
    const h = harness();
    h.start();
    const waiting = await pending(h);
    h.runtime.validate = () => {
      throw new Error('secret connection details');
    };
    approve(h, waiting);
    const done = await terminal(h);
    expect(done.run?.error).toContain('configuration is no longer available');
    expect(done.run?.error).not.toContain('secret');
    expect(h.runtime.execute).not.toHaveBeenCalled();
  });

  it('preserves approved results with no answer across retry, requires fresh approval, and never replays native turns from an old run', async () => {
    const contexts: Parameters<Generate>[3][] = [];
    const generate: Generate = async function* (
      _messages,
      _signal,
      _model,
      context,
    ) {
      contexts.push(structuredClone(context));
      if (!context?.toolTurns?.length) {
        yield { type: 'tool-call', call: proposal() };
        yield { type: 'finish', reason: 'tool-calls' };
      } else yield { type: 'finish', reason: 'stop' };
    };
    const h = harness(generate);
    h.start();
    const firstPending = await pending(h);
    approve(h, firstPending);
    const failed = await terminal(h);
    expect(failed.run?.status).toBe('failed');
    expect(failed.messages).toHaveLength(1);
    const oldCall = failed.toolHistory![0]!;
    expect(oldCall.call.status).toBe('completed');
    h.service.command(
      h.state.id,
      { action: 'retry', revision: failed.revision, requestId: randomUUID() },
      h.ownerId,
      defaults,
      { tools: h.runtime },
    );
    const secondPending = await pending(h);
    expect(secondPending.run?.id).not.toBe(firstPending.run?.id);
    expect(secondPending.toolHistory?.[0]).toEqual(oldCall);
    expect(secondPending.toolHistory).toHaveLength(2);
    expect(secondPending.run?.toolCalls?.[0]?.id).not.toBe(oldCall.call.id);
    expect(contexts[2]?.toolTurns).toEqual([]);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
    expect(() => approve(h, firstPending)).toThrow('no longer current');
    approve(h, secondPending, false);
    const denied = await terminal(h);
    expect(denied.toolHistory?.[0]).toEqual(oldCall);
    expect(h.persistence.load(h.ownerId, h.state.id)?.toolHistory).toEqual(
      denied.toolHistory,
    );
  });

  it('keeps the original replacement answer until first text, while tool proposals/status/results publish independently', async () => {
    let firstAnswer = true;
    const generate: Generate = async function* (...args) {
      if (firstAnswer) {
        firstAnswer = false;
        yield { type: 'text', text: 'Original answer' };
        yield { type: 'finish', reason: 'stop' };
      } else yield* oneTool(...args);
    };
    const h = harness(generate);
    h.start();
    const original = await terminal(h);
    h.service.command(
      h.state.id,
      {
        action: 'edit',
        text: 'New request',
        revision: original.revision,
        requestId: randomUUID(),
      },
      h.ownerId,
      defaults,
      { tools: h.runtime },
    );
    const waiting = await pending(h);
    expect(waiting.messages.at(-1)).toMatchObject({
      text: 'Original answer',
      outdated: true,
    });
    expect(waiting.run?.awaitingFirstToken).toBe(true);
    approve(h, waiting);
    const done = await terminal(h);
    expect(done.messages.map((message) => message.text)).toEqual([
      'New request',
      'Grounded answer',
    ]);
    expect(done.messages.at(-1)?.toolCalls?.[0]?.status).toBe('completed');
  });

  it('copies call status onto an assistant message already streaming before a tool proposal', async () => {
    const generate: Generate = async function* (
      _messages,
      _signal,
      _model,
      context,
    ) {
      if (!context?.toolTurns?.length) {
        yield { type: 'text', text: 'Checking: ' };
        yield { type: 'tool-call', call: proposal() };
        yield { type: 'finish', reason: 'tool-calls' };
      } else {
        yield { type: 'text', text: 'finished' };
        yield { type: 'finish', reason: 'stop' };
      }
    };
    const h = harness(generate);
    h.start();
    const waiting = await pending(h);
    expect(waiting.messages.at(-1)?.toolCalls?.[0]?.status).toBe(
      'awaiting-approval',
    );
    approve(h, waiting);
    const done = await terminal(h);
    expect(done.messages.at(-1)).toMatchObject({
      text: 'Checking: finished',
      toolCalls: [expect.objectContaining({ status: 'completed' })],
    });
    expect(h.persistence.load(h.ownerId, h.state.id)?.messages.at(-1)).toEqual(
      done.messages.at(-1),
    );
  });

  it('rejects call 101 before execution without silently evicting any prior results', async () => {
    const generate: Generate = async function* (
      _messages,
      _signal,
      _model,
      context,
    ) {
      yield {
        type: 'tool-call',
        call: proposal(`native-${context?.toolTurns?.length ?? 0}`),
      };
      yield { type: 'finish', reason: 'tool-calls' };
    };
    const h = harness(generate);
    const history = Array.from({ length: 99 }, () => ({
      runId: randomUUID(),
      call: {
        id: randomUUID(),
        modelCallId: 'old-native',
        name: definition.name,
        toolId: definition.id,
        title: definition.title,
        arguments: {},
        status: 'completed' as const,
        result: 'Prior result',
      },
    }));
    h.persistence.save(h.ownerId, { ...h.state, toolHistory: history });
    const service = new ConversationService(generate, 120_000, h.persistence);
    cleanups.push(() => service.close());
    const runHarness = { ...h, service };
    service.command(
      h.state.id,
      {
        action: 'send',
        text: 'request',
        revision: h.state.revision,
        requestId: randomUUID(),
      },
      h.ownerId,
      defaults,
      { tools: h.runtime },
    );
    const waiting = await pending(runHarness);
    approve(runHarness, waiting);
    const done = await terminal(runHarness);
    expect(done.run?.error).toContain('100-call tool history limit');
    expect(done.toolHistory).toHaveLength(100);
    expect(done.toolHistory?.slice(0, 99)).toEqual(history);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
    expect(() =>
      service.command(
        h.state.id,
        { action: 'retry', revision: done.revision, requestId: randomUUID() },
        h.ownerId,
        defaults,
        { tools: h.runtime },
      ),
    ).toThrow('100-call tool history limit');
  });

  it('refuses a new enabled command near the serialized history cap without accepting text or losing prior evidence', () => {
    const generate = vi.fn(oneTool);
    const h = harness(generate);
    const prior = {
      ...h.state,
      toolHistory: Array.from({ length: 5 }, () => historicalCall()),
    };
    expect(JSON.stringify(prior.toolHistory).length).toBeGreaterThan(250000);
    const loaded = reload(h, prior, generate);
    expect(() => startWithWindow(loaded)).toThrow(
      /serialized tool history limit.*Inspect prior tool history/,
    );
    expect(loaded.service.snapshot(h.state.id, h.ownerId)).toEqual(prior);
    expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(prior);
    expect(generate).not.toHaveBeenCalled();
    expect(h.runtime.execute).not.toHaveBeenCalled();
  });

  it('retains an executed result before refusing the next proposal at the serialized history cap', async () => {
    const generate = vi.fn<Generate>(
      async function* (_messages, _signal, _model, context) {
        yield {
          type: 'tool-call',
          call: proposal(`native-${context?.toolTurns?.length ?? 0}`),
        };
        yield { type: 'finish', reason: 'tool-calls' };
      },
    );
    const evidence = largeEvidence();
    const h = harness(generate, async () => ({ text: 'result', evidence }));
    const prior = {
      ...h.state,
      toolHistory: Array.from({ length: 4 }, () =>
        historicalCall(largeEvidence(8700)),
      ),
    };
    const loaded = reload(h, prior, generate);
    startWithWindow(loaded);
    approve(loaded, await pending(loaded));
    const done = await terminal(loaded);
    expect(done.run?.error).toContain('serialized tool history limit');
    expect(done.toolHistory?.slice(0, 4)).toEqual(prior.toolHistory);
    expect(done.toolHistory?.[4]?.call).toMatchObject({
      status: 'completed',
      result: 'result',
      evidence,
    });
    expect(JSON.stringify(done.toolHistory).length).toBeLessThanOrEqual(400000);
    expect(JSON.stringify(done).length).toBeLessThan(1800000);
    expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(done);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('reserves escaped output/result/evidence duplicates, saves the completed effect, then refuses the next proposal before RPC', async () => {
    const generate = vi.fn<Generate>(
      async function* (_messages, _signal, _model, context) {
        if (!context?.toolTurns?.length)
          yield { type: 'text', text: '\u0000'.repeat(16000) };
        yield {
          type: 'tool-call',
          call: proposal(`native-${context?.toolTurns?.length ?? 0}`),
        };
        yield { type: 'finish', reason: 'tool-calls' };
      },
    );
    const text = '\u0000'.repeat(16000);
    const evidence = largeEvidence(10400);
    const h = harness(generate, async () => ({ text, evidence }));
    const prior: Conversation = {
      ...h.state,
      toolHistory: [historicalCall()],
      messages: [
        {
          id: randomUUID(),
          role: 'assistant',
          text: 'x'.repeat(900000),
          outdated: true,
        },
      ],
    };
    const loaded = reload(h, prior, generate);
    startWithWindow(loaded, 200000);
    approve(loaded, await pending(loaded));
    const done = await terminal(loaded);
    expect(done.run?.error).toContain('serialized conversation snapshot limit');
    expect(done.toolHistory?.[0]).toEqual(prior.toolHistory?.[0]);
    expect(done.toolHistory?.[1]?.call).toMatchObject({
      status: 'completed',
      result: text,
      evidence,
    });
    expect(done.messages.at(-1)?.toolCalls).toEqual(done.run?.toolCalls);
    expect(JSON.stringify(done.toolHistory).length).toBeLessThanOrEqual(400000);
    expect(JSON.stringify(done).length).toBeLessThanOrEqual(1800000);
    expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(done);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
  });

  it.each([1100000, 1450000, 1950000])(
    'refuses tool-only snapshot admission for a large legacy snapshot (%s chars)',
    (size) => {
      const generate = vi.fn(oneTool);
      const h = harness(generate);
      const history = [historicalCall()];
      const prior: Conversation = {
        ...h.state,
        toolHistory: history,
        messages: [
          {
            id: randomUUID(),
            role: 'assistant',
            text: 'Legacy answer',
            toolCalls: [history[0]!.call],
            evidence: largeEvidence(),
            // Retained/outdated text still occupies the serialized snapshot, even
            // though it is not sent to the model.
            outdated: true,
          },
          {
            id: randomUUID(),
            role: 'assistant',
            text: 'x'.repeat(size),
            outdated: true,
          },
        ],
      };
      const loaded = reload(h, prior, generate);
      expect(() => startWithWindow(loaded)).toThrow(
        /serialized conversation snapshot limit.*Inspect prior history/,
      );
      expect(loaded.service.snapshot(h.state.id, h.ownerId)).toEqual(prior);
      expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(prior);
      expect(generate).not.toHaveBeenCalled();
      expect(h.runtime.execute).not.toHaveBeenCalled();
      // This is not a new global text gate.
      const disabled = loaded.service.setToolPolicy(
        h.state.id,
        h.ownerId,
        prior.revision,
        { enabled: false, toolIds: [] },
      );
      expect(() =>
        loaded.service.command(
          h.state.id,
          {
            action: 'send',
            text: 'plain text',
            revision: disabled.revision,
            requestId: randomUUID(),
          },
          h.ownerId,
          defaults,
        ),
      ).not.toThrow();
    },
  );

  it('rejects evidence whose serialized JSON exceeds 64k before persistence or another provider pass', async () => {
    const generate = vi.fn(oneTool);
    const h = harness(generate, async () => ({
      text: 'Executed',
      evidence: largeEvidence(12000),
    }));
    h.start();
    approve(h, await pending(h));
    const done = await terminal(h);
    expect(done.run?.error).toContain('evidence JSON limit: 64000');
    expect(done.toolHistory?.[0]?.call).toMatchObject({
      status: 'completed',
      result: 'Executed',
      error: done.run?.error,
    });
    expect(done.toolHistory?.[0]?.call.evidence).toBeUndefined();
    expect(done.run?.error).toContain('Evidence was not retained');
    expect(done.run?.error).toContain('do not replay');
    expect(h.persistence.load(h.ownerId, h.state.id)).toEqual(done);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(h.runtime.execute).toHaveBeenCalledTimes(1);
  });

  it('gates the RPC after the running publish if Stop arrives at that exact boundary', async () => {
    const h = harness();
    h.service.subscribe(
      h.state.id,
      () => {
        const state = h.service.snapshot(h.state.id, h.ownerId);
        if (
          state.run?.status === 'running' &&
          state.run.toolCalls?.[0]?.status === 'running'
        )
          h.service.stop(h.state.id, state.run.id, h.ownerId);
      },
      h.ownerId,
    );
    h.start();
    const waiting = await pending(h);
    approve(h, waiting);
    const done = await terminal(h);
    expect(done.run?.status).toBe('cancelled');
    expect(done.toolHistory?.[0]?.call.status).toBe('cancelled');
    expect(h.runtime.execute).not.toHaveBeenCalled();
  });

  it('rejects oversized results and never feeds them into a subsequent provider pass', async () => {
    const generate = vi.fn(oneTool);
    const h = harness(generate, async () => ({ text: 'x'.repeat(16001) }));
    h.start();
    const waiting = await pending(h);
    approve(h, waiting);
    const done = await terminal(h);
    expect(done.run?.error).toContain('oversized result');
    expect(done.toolHistory?.[0]?.call.status).toBe('interrupted');
    expect(done.toolHistory?.[0]?.call.result).toBeUndefined();
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('uses the service-owned deadline while awaiting approval, without any external effect', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.start();
      await pending(h);
      await vi.advanceTimersByTimeAsync(120_000);
      const done = await terminal(h);
      expect(done.run?.status).toBe('failed');
      expect(done.run?.error).toContain('timed out');
      expect(done.toolHistory?.[0]?.call.status).toBe('failed');
      expect(h.runtime.execute).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not label a final pass-only provider token total as the overall run total', async () => {
    const generate: Generate = async function* (
      _messages,
      _signal,
      _model,
      context,
    ) {
      if (!context?.toolTurns?.length) {
        yield { type: 'tool-call', call: proposal() };
        yield {
          type: 'finish',
          reason: 'tool-calls',
          usage: { outputTokens: 2 },
        };
      } else {
        yield { type: 'text', text: 'Answer' };
        yield {
          type: 'finish',
          reason: 'stop',
          usage: { inputTokens: 20, outputTokens: 3, totalTokens: 23 },
        };
      }
    };
    const h = harness(generate);
    h.start();
    const waiting = await pending(h);
    approve(h, waiting);
    const done = await terminal(h);
    expect(done.run?.usage).toEqual({ outputTokens: 5 });
  });

  it('recovers an orphaned active history checkpoint even when no current run remains', () => {
    const h = harness();
    const runId = randomUUID();
    h.persistence.save(h.ownerId, {
      ...h.state,
      toolHistory: [
        {
          runId,
          call: {
            id: randomUUID(),
            modelCallId: 'orphan',
            name: definition.name,
            toolId: definition.id,
            title: definition.title,
            arguments: {},
            status: 'running',
          },
        },
      ],
    });
    const restarted = new ConversationService(oneTool, 120_000, h.persistence);
    cleanups.push(() => restarted.close());
    const recovered = restarted.snapshot(h.state.id, h.ownerId);
    expect(recovered.run).toBeNull();
    expect(recovered.toolHistory?.[0]?.call.status).toBe('interrupted');
    expect(h.runtime.execute).not.toHaveBeenCalled();
  });
});
