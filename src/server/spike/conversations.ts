import type { CommandResources } from './provider.js';
import {
  MAX_ACCOUNT_CONVERSATIONS,
  type HistoryPage,
  type HistoryQuery,
} from '../../shared/history.js';
import { createHash, randomUUID } from 'node:crypto';
import type {
  ChatCommand,
  ChatMessage,
  Conversation,
} from '../../shared/chat.js';
import type { Generate } from './provider.js';
import type {
  HistoryUpdate,
  HistorySearchResult,
} from '../../shared/history.js';

import {
  assembleContext,
  type ContextUpdate,
  type Defaults,
} from '../../shared/context.js';

import { copyMessageEvidence } from '../../shared/evidence.js';

export class ChatError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 429,
    message: string,
  ) {
    super(message);
  }
}
class ConversationPersistenceError extends Error {
  constructor(options: { cause: unknown }) {
    super('Conversation checkpoint could not be saved.', options);
  }
}

export interface ConversationPersistence {
  historyPage?(ownerId: string, input: HistoryQuery): HistoryPage;
  count(ownerId: string): number;
  list(ownerId: string): Conversation[];
  search?(ownerId: string, text: string): HistorySearchResult[];
  delete(ownerId: string, id: string): boolean;
  load(ownerId: string, id: string): Conversation | undefined;
  save(ownerId: string, state: Conversation): void;
  create(ownerId: string, state: Conversation): void;
  commandHash(
    ownerId: string,
    id: string,
    requestId: string,
  ): string | undefined;
  saveCommand(
    ownerId: string,
    id: string,
    requestId: string,
    hash: string,
    state: Conversation,
  ): void;
  commandCount(ownerId: string, id: string): number;
  recoverInterrupted(): void;
}

type Entry = {
  state: Conversation;
  ownerId?: string;
  commands: Map<string, string>;
  listeners: Set<() => void>;
  lastAccess: number;
};

// Bounded in-memory spike storage unless account persistence is supplied.
export class ConversationService {
  private entries = new Map<string, Entry>();
  private active = new Map<string, AbortController>();
  private activeOwners = new Map<string, string | undefined>();

  constructor(
    private readonly generate: Generate,
    private readonly timeoutMs = 120_000,
    private readonly persistence?: ConversationPersistence,
  ) {
    persistence?.recoverInterrupted();
  }

  create(ownerId?: string, projectId?: string): Conversation {
    for (const [id, entry] of this.entries) {
      if (
        Date.now() - entry.lastAccess > 3_600_000 &&
        entry.state.run?.status !== 'running' &&
        entry.listeners.size === 0
      )
        this.entries.delete(id);
    }
    if (!ownerId && this.entries.size >= 20)
      throw new ChatError(
        429,
        'The in-memory conversation limit has been reached.',
      );
    if (
      ownerId &&
      (this.persistence?.count(ownerId) ?? 0) >= MAX_ACCOUNT_CONVERSATIONS
    )
      throw new ChatError(
        409,
        'This account has reached its 1000-conversation limit.',
      );
    const state: Conversation = {
      id: randomUUID(),
      revision: 0,
      ...(projectId ? { projectId } : {}),
      messages: [],
      run: null,
    };
    const entry: Entry = {
      state,
      ...(ownerId ? { ownerId } : {}),
      commands: new Map(),
      listeners: new Set(),
      lastAccess: Date.now(),
    };
    if (ownerId) this.persistence?.create(ownerId, state);
    this.entries.set(state.id, entry);
    this.prune(entry);
    return structuredClone(state);
  }

  private entry(id: string, ownerId?: string) {
    let entry = this.entries.get(id);
    if (entry && ownerId !== entry.ownerId) entry = undefined;
    if (!entry && ownerId && this.persistence) {
      const state = this.persistence.load(ownerId, id);
      if (state) {
        entry = {
          state,
          ownerId,
          commands: new Map(),
          listeners: new Set(),
          lastAccess: Date.now(),
        };
        this.entries.set(id, entry);
      }
    }
    if (!entry)
      throw new ChatError(
        404,
        ownerId
          ? 'Conversation not found.'
          : 'Conversation not found. Spike conversations are lost when the server restarts.',
      );
    entry.lastAccess = Date.now();
    this.entries.delete(id);
    this.entries.set(id, entry);
    this.prune(entry);
    return entry;
  }

  snapshot(id: string, ownerId?: string): Conversation {
    return structuredClone(this.entry(id, ownerId).state);
  }

  private prune(current: Entry) {
    const persistent = [...this.entries.values()].filter((e) => e.ownerId);
    let size = persistent.length;
    for (const entry of persistent) {
      if (size <= 32) break;
      if (
        entry !== current &&
        entry.state.run?.status !== 'running' &&
        !entry.listeners.size
      ) {
        this.entries.delete(entry.state.id);
        size--;
      }
    }
  }

  historyPage(ownerId: string, input: HistoryQuery): HistoryPage {
    return (
      this.persistence?.historyPage?.(ownerId, input) ?? {
        items: [],
        nextCursor: null,
      }
    );
  }

  list(ownerId: string) {
    if ((this.persistence?.count(ownerId) ?? 0) > 50)
      throw new ChatError(
        400,
        'Use paginated history for accounts with more than 50 conversations.',
      );
    return (this.persistence?.list(ownerId) ?? []).map((state) =>
      structuredClone(state),
    );
  }

  search(ownerId: string, text: string) {
    return this.persistence?.search?.(ownerId, text) ?? [];
  }

  updateHistory(id: string, ownerId: string, input: HistoryUpdate) {
    const entry = this.entry(id, ownerId);
    if (entry.state.revision !== input.revision)
      throw new ChatError(
        409,
        'Conversation changed. Refresh before editing history.',
      );
    if (entry.state.run?.status === 'running')
      throw new ChatError(
        409,
        'Wait for the response or stop it before editing history.',
      );
    const original = structuredClone(entry.state);
    entry.state = {
      ...entry.state,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
      ...(input.archived !== undefined ? { archived: input.archived } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    };
    try {
      this.publish(entry);
    } catch (error) {
      entry.state = original;
      throw error;
    }
    return this.snapshot(id, ownerId);
  }

  updateContext(id: string, ownerId: string, input: ContextUpdate) {
    const entry = this.entry(id, ownerId);
    if (entry.state.revision !== input.revision)
      throw new ChatError(
        409,
        'Conversation changed. Reload before changing context.',
      );
    if (entry.state.run?.status === 'running')
      throw new ChatError(
        409,
        'Stop or finish the response before changing context.',
      );
    const previous = entry.state;
    const state = {
      ...previous,
      ...(input.settings !== undefined ? { settings: input.settings } : {}),
      ...(input.compaction !== undefined
        ? { compaction: input.compaction }
        : {}),
    };
    try {
      assembleContext(state, { instructions: '', model: '' });
    } catch {
      throw new ChatError(
        409,
        'Choose a retained user message after the first message for compaction.',
      );
    }
    entry.state = state;
    try {
      this.publish(entry);
    } catch (cause) {
      entry.state = previous;
      throw cause;
    }
    return this.snapshot(id, ownerId);
  }

  updateWebSources(
    id: string,
    ownerId: string,
    revision: number,
    webSources: Conversation['webSources'],
  ) {
    const entry = this.entry(id, ownerId);
    if (
      entry.state.revision !== revision ||
      entry.state.run?.status === 'running'
    )
      throw new ChatError(
        409,
        'Conversation changed or is running. Reload before changing web context.',
      );
    const previous = entry.state;
    entry.state = { ...previous, webSources: structuredClone(webSources) };
    try {
      this.publish(entry);
    } catch (cause) {
      entry.state = previous;
      throw cause;
    }
    return this.snapshot(id, ownerId);
  }

  updateDocumentSources(
    id: string,
    ownerId: string,
    revision: number,
    documentSources: Conversation['documentSources'],
  ) {
    const entry = this.entry(id, ownerId);
    if (
      entry.state.revision !== revision ||
      entry.state.run?.status === 'running'
    )
      throw new ChatError(
        409,
        'Conversation changed or is running. Reload before changing document context.',
      );
    const previous = entry.state;
    entry.state = {
      ...previous,
      documentSources: structuredClone(documentSources),
    };
    try {
      this.publish(entry);
    } catch (cause) {
      entry.state = previous;
      throw cause;
    }
    return this.snapshot(id, ownerId);
  }

  updateImageSources(
    id: string,
    ownerId: string,
    revision: number,
    imageSources: Conversation['imageSources'],
  ) {
    const entry = this.entry(id, ownerId);
    if (
      entry.state.revision !== revision ||
      entry.state.run?.status === 'running'
    )
      throw new ChatError(
        409,
        'Conversation changed or is running. Reload before changing image context.',
      );
    const previous = entry.state;
    entry.state = {
      ...previous,
      imageSources: structuredClone(imageSources),
    };
    try {
      this.publish(entry);
    } catch (cause) {
      entry.state = previous;
      throw cause;
    }
    return this.snapshot(id, ownerId);
  }

  updateMcpContext(
    id: string,
    ownerId: string,
    revision: number,
    mcpContext: Conversation['mcpContext'],
  ) {
    const entry = this.entry(id, ownerId);
    if (
      entry.state.revision !== revision ||
      entry.state.run?.status === 'running'
    )
      throw new ChatError(
        409,
        'Conversation changed or is running. Reload before changing MCP context.',
      );
    const previous = entry.state;
    entry.state = { ...previous, mcpContext: structuredClone(mcpContext) };
    try {
      this.publish(entry);
    } catch (cause) {
      entry.state = previous;
      throw cause;
    }
    return this.snapshot(id, ownerId);
  }

  delete(id: string, ownerId: string) {
    const cached = this.entries.get(id);
    if (cached && cached.ownerId !== ownerId)
      throw new ChatError(404, 'Conversation not found.');
    if (cached?.state.run?.status === 'running')
      throw new ChatError(409, 'Stop the active response before deleting.');
    if (!this.persistence?.delete(ownerId, id))
      throw new ChatError(404, 'Conversation not found.');
    this.entries.delete(id);
  }

  subscribe(id: string, listener: () => void, ownerId?: string) {
    const entry = this.entry(id, ownerId);
    if (entry.listeners.size >= 10)
      throw new ChatError(429, 'Too many open streams for this conversation.');
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  private publish(
    entry: Entry,
    command?: { requestId: string; hash: string },
    persist = true,
  ) {
    const previousRevision = entry.state.revision;
    const previousAccess = entry.lastAccess;
    entry.state.revision++;
    entry.lastAccess = Date.now();
    try {
      if (persist && entry.ownerId) {
        if (command)
          this.persistence?.saveCommand(
            entry.ownerId,
            entry.state.id,
            command.requestId,
            command.hash,
            entry.state,
          );
        else this.persistence?.save(entry.ownerId, entry.state);
      }
    } catch (cause) {
      entry.state.revision = previousRevision;
      entry.lastAccess = previousAccess;
      throw new ConversationPersistenceError({ cause });
    }
    this.notify(entry);
  }

  private notify(entry: Entry) {
    for (const listener of entry.listeners) listener();
  }

  commandResult(
    id: string,
    command: ChatCommand,
    ownerId?: string,
  ): Conversation | undefined {
    const entry = this.entry(id, ownerId);
    const hash = createHash('sha256')
      .update(JSON.stringify(command))
      .digest('hex');
    const previous =
      entry.commands.get(command.requestId) ??
      (entry.ownerId
        ? this.persistence?.commandHash(entry.ownerId, id, command.requestId)
        : undefined);
    if (previous) {
      if (previous !== hash)
        throw new ChatError(
          409,
          'Request ID was already used for another command.',
        );
      return this.snapshot(id, ownerId);
    }
    return undefined;
  }

  /** Nonmutating preflight; command repeats this after asynchronous preparation. */
  commandReadiness(id: string, command: ChatCommand, ownerId?: string): void {
    const entry = this.entry(id, ownerId);
    const state = entry.state;
    if (state.revision !== command.revision)
      throw new ChatError(
        409,
        'Conversation changed. Reconnect before trying again.',
      );
    if (state.run?.status === 'running')
      throw new ChatError(409, 'A response is already running.');
    const activeForOwner = ownerId
      ? [...this.activeOwners.values()].filter(
          (activeOwner) => activeOwner === ownerId,
        ).length
      : this.active.size;
    if (this.active.size >= (ownerId ? 4 : 2) || activeForOwner >= 2)
      throw new ChatError(
        429,
        'Generation limit reached. Try again after another response finishes.',
      );
    if (
      entry.commands.size >= 100 ||
      (entry.ownerId &&
        (this.persistence?.commandCount(entry.ownerId, id) ?? 0) >= 100)
    )
      throw new ChatError(
        429,
        'Conversation command limit reached. Start a new conversation.',
      );
    if (command.action === 'send' && state.messages.length >= 40)
      throw new ChatError(
        429,
        'Conversation length limit reached. Start a new conversation.',
      );
    if (command.action !== 'send') {
      if (!state.messages.some((message) => message.role === 'user'))
        throw new ChatError(409, 'There is no user message to retry or edit.');
      if (command.action === 'retry' && state.run?.status !== 'failed')
        throw new ChatError(409, 'Only failed generations can be retried.');
    }
  }

  command(
    id: string,
    command: ChatCommand,
    ownerId?: string,
    defaults?: Defaults,
    resources?: CommandResources,
  ): Conversation {
    const replay = this.commandResult(id, command, ownerId);
    if (replay) return replay;
    const entry = this.entry(id, ownerId);
    const hash = createHash('sha256')
      .update(JSON.stringify(command))
      .digest('hex');
    const originalState = entry.state;
    const state = structuredClone(originalState);
    this.commandReadiness(id, command, ownerId);
    if (command.action === 'send') {
      if (state.messages.length >= 40)
        throw new ChatError(
          429,
          'Conversation length limit reached. Start a new conversation.',
        );
      state.messages.push({
        id: randomUUID(),
        role: 'user',
        text: command.text,
      });
    } else {
      const user = state.messages.findLast(
        (message) => message.role === 'user',
      );
      if (!user)
        throw new ChatError(409, 'There is no user message to retry or edit.');
      if (command.action === 'retry' && state.run?.status !== 'failed')
        throw new ChatError(409, 'Only failed generations can be retried.');
      if (command.action === 'edit') user.text = command.text;
    }
    const replacesResponse = state.messages.at(-1)?.role === 'assistant';
    if (replacesResponse) state.messages.at(-1)!.outdated = true;
    const effective = defaults ?? { instructions: '', model: '' };
    const parameters = {
      ...effective.parameters,
      maxOutputTokens: effective.parameters?.maxOutputTokens ?? 2048,
    };
    const selected = state.imageSources ?? [];
    const prepared = resources?.images ?? [];
    if (
      selected.length !== prepared.length ||
      selected.some((source, index) => {
        const image = prepared[index];
        return (
          !image ||
          !image.source.normalized ||
          (
            ['documentId', 'name', 'sha256', 'bytes', 'mediaType'] as const
          ).some((key) => source[key] !== image.source[key]) ||
          image.data.byteLength !== image.source.normalized.bytes ||
          createHash('sha256').update(image.data).digest('hex') !==
            image.source.normalized.sha256
        );
      }) ||
      (selected.length && !command.providerId)
    )
      throw new ChatError(
        409,
        'Selected images require matching prepared images and an explicit provider.',
      );
    const context = assembleContext(
      { ...state, imageSources: prepared.map((image) => image.source) },
      effective,
    );
    if (
      parameters.contextWindow &&
      context.snapshot.estimatedInputTokens + parameters.maxOutputTokens >
        parameters.contextWindow
    )
      throw new ChatError(
        409,
        'Estimated context exceeds the configured limit. Compact history, lower the output budget, or correct the context limit.',
      );
    const modelMessages = context.messages;
    const model = command.model ?? (defaults?.model || undefined);
    const run: NonNullable<Conversation['run']> = {
      ...(model ? { model } : {}),
      parameters,
      context: context.snapshot,
      ...(defaults?.instructions
        ? { instructions: defaults.instructions }
        : {}),
      ...(command.providerId ? { providerId: command.providerId } : {}),
      id: randomUUID(),
      status: 'running',
      awaitingFirstToken: true,
      replacesResponse,
    };
    state.run = run;
    entry.state = state;
    entry.commands.set(command.requestId, hash);
    try {
      this.publish(entry, { requestId: command.requestId, hash });
    } catch (error) {
      entry.state = originalState;
      entry.commands.delete(command.requestId);
      throw error;
    }
    const controller = new AbortController();
    this.active.set(run.id, controller);
    this.activeOwners.set(run.id, entry.ownerId);
    // Generation lifetime belongs to the service, not the requesting HTTP client.
    void this.run(entry, run, modelMessages, controller, resources).catch(
      () => {},
    );
    return this.snapshot(id, ownerId);
  }

  stop(id: string, runId: string, ownerId?: string): Conversation {
    const entry = this.entry(id, ownerId);
    if (entry.state.run?.id !== runId)
      throw new ChatError(409, 'That generation is no longer current.');
    if (entry.state.run.status === 'running') {
      entry.state.run.status = 'cancelled';
      this.active.get(runId)?.abort();
      this.publish(entry);
    }
    return this.snapshot(id, ownerId);
  }

  close() {
    for (const controller of this.active.values()) controller.abort();
  }

  private async run(
    entry: Entry,
    run: NonNullable<Conversation['run']>,
    messages: ChatMessage[],
    controller: AbortController,
    resources?: CommandResources,
  ) {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    timer.unref();
    let output: ChatMessage | undefined;
    let generatedLength = 0;
    let pendingText = '';
    let reasoningWithoutAnswer = false;
    let outputLimitExceeded = false;
    let checkpointLength = 0;
    let checkpointAt = 0;
    let finishReason: string | undefined;
    try {
      for await (const event of this.generate(
        messages,
        controller.signal,
        run.model,
        {
          ...(resources?.images?.length ? { images: resources.images } : {}),
          ...(entry.ownerId ? { ownerId: entry.ownerId } : {}),
          ...(run.providerId ? { providerId: run.providerId } : {}),
          ...(run.instructions ? { instructions: run.instructions } : {}),
          ...(run.parameters ? { parameters: run.parameters } : {}),
        },
      )) {
        if (controller.signal.aborted || entry.state.run !== run) break;
        if (event.type === 'finish') {
          finishReason = event.reason;
          if (event.usage) run.usage = event.usage;
          continue;
        }
        if (!event.text) continue;
        if (generatedLength + event.text.length > 32_000) {
          outputLimitExceeded = true;
          throw new Error('Output limit');
        }
        generatedLength += event.text.length;
        const firstReasoning =
          event.type === 'reasoning' && !output?.reasoning && !run.reasoning;
        let firstAnswer = false;
        if (event.type === 'reasoning') {
          if (output) output.reasoning = (output.reasoning ?? '') + event.text;
          else run.reasoning = (run.reasoning ?? '') + event.text;
        } else {
          if (!output) {
            pendingText += event.text;
            if (pendingText.trim()) {
              if (run.replacesResponse) entry.state.messages.pop();
              const evidence = copyMessageEvidence(run.context);
              output = {
                ...(evidence ? { evidence } : {}),
                id: randomUUID(),
                role: 'assistant',
                text: pendingText,
                ...(run.reasoning !== undefined
                  ? { reasoning: run.reasoning }
                  : {}),
              };
              delete run.reasoning;
              firstAnswer = true;
              entry.state.messages.push(output);
              run.awaitingFirstToken = false;
            }
          } else output.text += event.text;
        }
        if (
          firstReasoning ||
          firstAnswer ||
          checkpointLength === 0 ||
          generatedLength - checkpointLength >= 256 ||
          Date.now() - checkpointAt >= 400
        ) {
          this.publish(entry);
          checkpointLength = generatedLength;
          checkpointAt = Date.now();
        } else {
          // Keep the in-memory spike's token-level stream responsiveness while
          // bounding SQLite checkpoint frequency for durable conversations.
          this.publish(entry, undefined, false);
        }
      }
      if (controller.signal.aborted) {
        if (timedOut) throw new Error('Timeout');
        if (run.status === 'running') run.status = 'cancelled';
      } else {
        reasoningWithoutAnswer =
          !output &&
          !!run.reasoning &&
          !!finishReason &&
          ['stop', 'length'].includes(finishReason);
        if (
          !output ||
          !finishReason ||
          !['stop', 'length'].includes(finishReason)
        )
          throw new Error('Incomplete provider response');
        run.status = 'completed';
        run.finishReason = finishReason;
      }
    } catch (cause) {
      if (run.status !== 'cancelled') {
        run.status = 'failed';
        run.error = outputLimitExceeded
          ? 'The response exceeded the combined reasoning and answer limit. Request a shorter response or lower the output budget, then retry.'
          : reasoningWithoutAnswer
            ? 'The model returned reasoning but no answer. Increase the output budget, then retry.'
            : timedOut
              ? 'The model request timed out. You can retry.'
              : cause instanceof ConversationPersistenceError
                ? 'The conversation could not be saved. Reconnect before retrying.'
                : 'The model request failed or returned an incomplete response. Check the server provider configuration, then retry.';
      }
      controller.abort();
    } finally {
      clearTimeout(timer);
      this.active.delete(run.id);
      this.activeOwners.delete(run.id);
      if (entry.state.run === run) {
        try {
          this.publish(entry);
        } catch {
          // Keep this process alive and wake observers even when durable storage
          // is temporarily unavailable. A later restart will recover the last
          // checkpoint as interrupted.
          entry.state.revision++;
          this.notify(entry);
        }
      }
    }
  }
}
