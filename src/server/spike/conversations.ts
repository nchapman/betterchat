import { createHash, randomUUID } from 'node:crypto';
import type {
  ChatCommand,
  ChatMessage,
  Conversation,
} from '../../shared/chat.js';
import type { Generate } from './provider.js';

export class ChatError extends Error {
  constructor(
    public readonly status: 404 | 409 | 429,
    message: string,
  ) {
    super(message);
  }
}
type Entry = {
  state: Conversation;
  commands: Map<string, string>;
  listeners: Set<() => void>;
  lastAccess: number;
};

// Bounded, explicitly ephemeral spike storage. Production chat will use SQLite.
export class ConversationService {
  private entries = new Map<string, Entry>();
  private active = new Map<string, AbortController>();

  constructor(
    private readonly generate: Generate,
    private readonly timeoutMs = 120_000,
  ) {}

  create(): Conversation {
    for (const [id, entry] of this.entries) {
      if (
        Date.now() - entry.lastAccess > 3_600_000 &&
        entry.state.run?.status !== 'running' &&
        entry.listeners.size === 0
      )
        this.entries.delete(id);
    }
    if (this.entries.size >= 20)
      throw new ChatError(
        429,
        'Spike conversation limit reached. Restart the spike server to clear it.',
      );
    const state: Conversation = {
      id: randomUUID(),
      revision: 0,
      messages: [],
      run: null,
    };
    this.entries.set(state.id, {
      state,
      commands: new Map(),
      listeners: new Set(),
      lastAccess: Date.now(),
    });
    return structuredClone(state);
  }

  private entry(id: string) {
    const entry = this.entries.get(id);
    if (!entry)
      throw new ChatError(
        404,
        'Conversation not found. Spike conversations are lost when the server restarts.',
      );
    entry.lastAccess = Date.now();
    return entry;
  }

  snapshot(id: string): Conversation {
    return structuredClone(this.entry(id).state);
  }

  subscribe(id: string, listener: () => void) {
    const entry = this.entry(id);
    if (entry.listeners.size >= 10)
      throw new ChatError(429, 'Too many open streams for this conversation.');
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  private publish(entry: Entry) {
    entry.state.revision++;
    entry.lastAccess = Date.now();
    for (const listener of entry.listeners) listener();
  }

  command(id: string, command: ChatCommand): Conversation {
    const entry = this.entry(id);
    const hash = createHash('sha256')
      .update(JSON.stringify(command))
      .digest('hex');
    const previous = entry.commands.get(command.requestId);
    if (previous) {
      if (previous !== hash)
        throw new ChatError(
          409,
          'Request ID was already used for another command.',
        );
      return this.snapshot(id);
    }
    const state = entry.state;
    if (state.revision !== command.revision)
      throw new ChatError(
        409,
        'Conversation changed. Reconnect before trying again.',
      );
    if (state.run?.status === 'running')
      throw new ChatError(409, 'A response is already running.');
    if (this.active.size >= 2)
      throw new ChatError(
        429,
        'Spike generation limit reached. Try again after another response finishes.',
      );
    if (entry.commands.size >= 100)
      throw new ChatError(
        429,
        'Spike command limit reached. Start a new conversation.',
      );
    if (command.action === 'send') {
      if (state.messages.length >= 40)
        throw new ChatError(
          429,
          'Spike conversation length limit reached. Start a new conversation.',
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
    const modelMessages = structuredClone(
      state.messages.filter((message) => !message.outdated),
    );
    const run: NonNullable<Conversation['run']> = {
      id: randomUUID(),
      status: 'running',
      awaitingFirstToken: true,
      replacesResponse,
    };
    state.run = run;
    entry.commands.set(command.requestId, hash);
    const controller = new AbortController();
    this.active.set(run.id, controller);
    this.publish(entry);
    // Generation lifetime belongs to the service, not the requesting HTTP client.
    void this.run(entry, run, modelMessages, controller);
    return this.snapshot(id);
  }

  stop(id: string, runId: string): Conversation {
    const entry = this.entry(id);
    if (entry.state.run?.id !== runId)
      throw new ChatError(409, 'That generation is no longer current.');
    if (entry.state.run.status === 'running') {
      entry.state.run.status = 'cancelled';
      this.active.get(runId)?.abort();
      this.publish(entry);
    }
    return this.snapshot(id);
  }

  close() {
    for (const controller of this.active.values()) controller.abort();
  }

  private async run(
    entry: Entry,
    run: NonNullable<Conversation['run']>,
    messages: ChatMessage[],
    controller: AbortController,
  ) {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    timer.unref();
    let output: ChatMessage | undefined;
    let finishReason: string | undefined;
    try {
      for await (const event of this.generate(messages, controller.signal)) {
        if (controller.signal.aborted || entry.state.run !== run) break;
        if (event.type === 'finish') {
          finishReason = event.reason;
          continue;
        }
        if (!event.text) continue;
        if (!output) {
          if (run.replacesResponse) entry.state.messages.pop();
          output = { id: randomUUID(), role: 'assistant', text: '' };
          entry.state.messages.push(output);
          run.awaitingFirstToken = false;
        }
        if (output.text.length + event.text.length > 32_000)
          throw new Error('Output limit');
        output.text += event.text;
        this.publish(entry);
      }
      if (controller.signal.aborted) {
        if (timedOut) throw new Error('Timeout');
        if (run.status === 'running') run.status = 'cancelled';
      } else {
        if (
          !output ||
          !finishReason ||
          !['stop', 'length'].includes(finishReason)
        )
          throw new Error('Incomplete provider response');
        run.status = 'completed';
        run.finishReason = finishReason;
      }
    } catch {
      if (run.status !== 'cancelled') {
        run.status = 'failed';
        run.error = timedOut
          ? 'The model request timed out. You can retry.'
          : 'The model request failed or returned an incomplete response. Check the server provider configuration, then retry.';
      }
      controller.abort();
    } finally {
      clearTimeout(timer);
      this.active.delete(run.id);
      if (entry.state.run === run) this.publish(entry);
    }
  }
}
