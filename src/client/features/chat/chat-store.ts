import { ChatApiError, type createChatClient } from '../../api/chat';
import type { ChatCommand, Conversation } from '../../../shared/chat';

import type {
  DraftData,
  DraftEdit,
  DraftPersistence,
} from '../../platform/drafts';

type Client = ReturnType<typeof createChatClient>;
type State = {
  draft: string;
  edit: DraftEdit | null;
  draftError: string;
  conversation: Conversation;
  busy: boolean;
  disconnected: boolean;
  error: string;
  pending: ChatCommand | null;
};

// The server owns messages and run state; local storage owns unsent work.
export class ChatStore {
  private state: State;
  private listeners = new Set<() => void>();
  private lifetime = new AbortController();
  private stream: AbortController | undefined;

  constructor(
    private readonly client: Client,
    initial: Conversation,
    private readonly persistence?: DraftPersistence,
  ) {
    this.state = {
      draft: '',
      edit: null,
      draftError: '',
      conversation: initial,
      busy: false,
      disconnected: true,
      error: '',
      pending: null,
    };
    try {
      const saved = this.persistence?.read();
      if (saved) this.state = { ...this.state, ...saved };
    } catch {
      this.state.draftError =
        'Saved draft could not be loaded. Check browser storage access before continuing; saved work has not been removed.';
    }
  }

  private persist(data: DraftData): boolean {
    try {
      this.persistence?.write(data);
      this.update({ draftError: '' });
      return true;
    } catch {
      this.update({
        draftError:
          'Draft could not be saved. Free browser storage or allow storage access, then retry. Keep this page open to preserve your text.',
      });
      return false;
    }
  }

  private draftData(pending = this.state.pending): DraftData {
    return { draft: this.state.draft, edit: this.state.edit, pending };
  }

  setDraft = (draft: string) => {
    if (this.lifetime.signal.aborted) return;
    this.update({ draft });
    this.persist(this.draftData());
  };

  setEdit = (edit: DraftEdit | null) => {
    if (this.lifetime.signal.aborted) return;
    this.update({ edit: edit ? { ...edit } : null });
    this.persist(this.draftData());
  };

  private clearPending() {
    // Use the latest composer state, not a snapshot from dispatch time.
    // On failure retain the original command in memory as well as on disk.
    if (this.persist(this.draftData(null))) this.update({ pending: null });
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

  dismissSubmission = () => {
    if (this.state.busy || !this.state.pending) return;
    this.clearPending();
    if (!this.state.pending) this.update({ error: '' });
  };

  retrySubmission = async () => {
    if (!this.state.pending || this.state.busy || this.state.disconnected)
      return false;
    return this.execute(this.state.pending, true);
  };

  private async execute(command: ChatCommand, preservePending = false) {
    const signal = this.lifetime.signal;
    if (!this.persist(this.draftData(command))) return false;
    this.update({ busy: true, pending: command, error: '' });
    try {
      const snapshot = await this.client.command(
        this.state.conversation.id,
        command,
        signal,
      );
      if (signal.aborted) return false;
      this.accept(snapshot);
      this.clearPending();
      this.update({ busy: false });
      this.watch();
      return true;
    } catch (error) {
      if (!signal.aborted) {
        // A lost response may hide an accepted request. Keep the original ID and
        // payload until explicitly retried; never create a second generation.
        const rejected = error instanceof ChatApiError && error.status < 500;
        this.update({
          busy: false,
          pending: command,
          error: error instanceof Error ? error.message : 'Request failed.',
        });
        if (rejected && !preservePending) this.clearPending();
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
