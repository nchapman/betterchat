import { ChatApiError, type createChatClient } from '../../api/chat';
import type { ChatCommand, Conversation } from '../../../shared/chat';

type Client = ReturnType<typeof createChatClient>;
type State = {
  conversation: Conversation;
  busy: boolean;
  disconnected: boolean;
  error: string;
  pending: ChatCommand | null;
};

// This adapter owns transport state only. The server owns messages and run state.
export class ChatStore {
  private state: State;
  private listeners = new Set<() => void>();
  private lifetime = new AbortController();
  private stream: AbortController | undefined;

  constructor(
    private readonly client: Client,
    initial: Conversation,
  ) {
    this.state = {
      conversation: initial,
      busy: false,
      disconnected: true,
      error: '',
      pending: null,
    };
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private accept(conversation: Conversation) {
    if (conversation.id !== this.state.conversation.id)
      throw new Error('Server returned a different conversation.');
    if (conversation.revision >= this.state.conversation.revision)
      this.update({ conversation });
  }

  adoptSnapshot = (conversation: Conversation) => {
    if (conversation.revision > this.state.conversation.revision)
      this.accept(conversation);
  };

  connect = async () => {
    this.close();
    const lifetime = new AbortController();
    this.lifetime = lifetime;
    this.update({ busy: true, error: '' });
    try {
      const snapshot = await this.client.get(
        this.state.conversation.id,
        lifetime.signal,
      );
      if (lifetime.signal.aborted) return;
      this.accept(snapshot);
      this.update({ busy: false, disconnected: false });
      this.watch();
    } catch (error) {
      if (!lifetime.signal.aborted)
        this.update({
          busy: false,
          disconnected: true,
          error: error instanceof Error ? error.message : 'Connection failed.',
        });
    }
  };

  close = () => {
    this.lifetime.abort();
    this.stream?.abort();
  };

  private watch() {
    this.stream?.abort();
    if (this.state.conversation.run?.status !== 'running') return;
    const stream = new AbortController();
    this.stream = stream;
    const signal = AbortSignal.any([this.lifetime.signal, stream.signal]);
    void this.client
      .watch(this.state.conversation.id, signal, (snapshot) =>
        this.accept(snapshot),
      )
      .then(
        () => {
          if (
            !signal.aborted &&
            this.state.conversation.run?.status === 'running'
          )
            this.update({
              disconnected: true,
              error:
                'The stream disconnected. Reconnect to recover the server’s response; do not resend the message.',
            });
        },
        () => {
          if (!signal.aborted)
            this.update({
              disconnected: true,
              error:
                'The stream disconnected. Reconnect to recover the server’s response.',
            });
        },
      );
  }

  submit = async (
    action: 'send' | 'edit' | 'retry',
    text?: string,
    model?: string,
    providerId?: string,
  ) => {
    if (this.state.busy || this.state.pending || this.state.disconnected)
      return false;
    const base = {
      ...(model?.trim() ? { model: model.trim() } : {}),
      ...(providerId ? { providerId } : {}),
      requestId: crypto.randomUUID(),
      revision: this.state.conversation.revision,
    };
    const command: ChatCommand =
      action === 'retry'
        ? { ...base, action }
        : { ...base, action, text: text ?? '' };
    return this.execute(command);
  };

  retrySubmission = async () => {
    if (!this.state.pending || this.state.busy || this.state.disconnected)
      return false;
    return this.execute(this.state.pending, true);
  };

  private async execute(command: ChatCommand, preservePending = false) {
    const signal = this.lifetime.signal;
    this.update({ busy: true, pending: command, error: '' });
    try {
      const snapshot = await this.client.command(
        this.state.conversation.id,
        command,
        signal,
      );
      if (signal.aborted) return false;
      this.accept(snapshot);
      this.update({ busy: false, pending: null });
      this.watch();
      return true;
    } catch (error) {
      if (!signal.aborted) {
        // A lost response may hide an accepted request. Keep the original ID and
        // payload until explicitly retried; never create a second generation.
        const rejected = error instanceof ChatApiError && error.status < 500;
        this.update({
          busy: false,
          pending: rejected && !preservePending ? null : command,
          error: error instanceof Error ? error.message : 'Request failed.',
        });
      }
      return false;
    }
  }

  stop = async () => {
    const run = this.state.conversation.run;
    if (!run || this.state.busy) return;
    const signal = this.lifetime.signal;
    this.update({ busy: true, error: '' });
    try {
      const snapshot = await this.client.stop(
        this.state.conversation.id,
        run.id,
        signal,
      );
      if (!signal.aborted) {
        this.accept(snapshot);
        this.update({ busy: false });
        this.watch();
      }
    } catch {
      if (!signal.aborted)
        this.update({
          busy: false,
          error:
            'Stop could not be confirmed. Reconnect to check the generation state.',
        });
    }
  };
}
