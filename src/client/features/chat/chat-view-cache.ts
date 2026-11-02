import type { ChatStore } from './chat-store';

/** Persisted text is safe to restore; unresolved work and persistence failures are not. */
export function chatViewProtection(
  state: ReturnType<ChatStore['getSnapshot']>,
  toolsNeedAttention = false,
): string | undefined {
  if (state.draftError) return 'Draft could not be saved';
  if (state.pending) return 'Send needs confirmation';
  if (state.disconnected) return 'Connection needs recovery';
  if (state.busy) return 'Chat is working';
  if (toolsNeedAttention) return 'Tools need attention';
  if (state.conversation.run?.status === 'running')
    return state.conversation.run.toolCalls?.some(
      (call) => call.status === 'awaiting-approval',
    )
      ? 'Needs tool approval'
      : 'Generating a response';
  if (state.error) return 'Chat needs recovery';
  return undefined;
}

export type ChatViewState = {
  modelOverride: string | null;
  providerOverride: string | null;
  scrollTop?: number;
};
export type ChatViewSnapshot = {
  protected: boolean;
  reason?: string;
  view: ChatViewState;
};
export type ReadChatView = () => ChatViewSnapshot;
type Admission = { accepted: false } | { accepted: true; retired?: string };

/** Mounted views are bounded; server history and persisted drafts are not views.
 * Read safety synchronously at admission, after any navigation request finishes.
 * Lightweight choices stay in this account workspace, never in another account.
 */
export class ChatViewCache {
  private readonly mounted = new Map<string, ReadChatView | undefined>();
  private readonly retained = new Map<string, ChatViewState>();

  constructor(private readonly limit = 20) {}

  get size() {
    return this.mounted.size;
  }

  has(id: string) {
    return this.mounted.has(id);
  }

  saved(id: string) {
    const value = this.retained.get(id);
    return value ? { ...value } : undefined;
  }

  register(id: string, read: ReadChatView) {
    if (this.mounted.has(id)) this.mounted.set(id, read);
    return () => {
      if (this.mounted.get(id) === read) this.mounted.set(id, undefined);
    };
  }

  canAdmit(id: string, activeId: string | null) {
    return (
      this.has(id) ||
      this.size < this.limit ||
      this.candidate(activeId) !== undefined
    );
  }

  admit(id: string, activeId: string | null): Admission {
    if (this.mounted.has(id)) {
      const reader = this.mounted.get(id);
      this.mounted.delete(id);
      this.mounted.set(id, reader);
      return { accepted: true };
    }
    let retired: string | undefined;
    if (this.size >= this.limit) {
      const candidate = this.candidate(activeId);
      if (!candidate) return { accepted: false };
      retired = candidate.id;
      this.retained.set(retired, { ...candidate.snapshot.view });
      this.mounted.delete(retired);
    }
    this.mounted.set(id, undefined);
    return { accepted: true, ...(retired ? { retired } : {}) };
  }

  attention() {
    const items: { id: string; reason: string }[] = [];
    for (const [id, read] of this.mounted) {
      try {
        const snapshot = read?.();
        if (!snapshot || snapshot.protected)
          items.push({
            id,
            reason: snapshot?.reason ?? 'Loading or recovering this chat',
          });
      } catch {
        items.push({ id, reason: 'Chat needs attention' });
      }
    }
    return items;
  }

  remove(id: string) {
    this.mounted.delete(id);
    this.retained.delete(id);
  }

  private candidate(activeId: string | null) {
    for (const [id, read] of this.mounted) {
      if (id === activeId || !read) continue;
      try {
        const snapshot = read();
        if (!snapshot.protected) return { id, snapshot };
      } catch {
        // A failed safety read cannot authorize discarding local work.
      }
    }
    return undefined;
  }
}
