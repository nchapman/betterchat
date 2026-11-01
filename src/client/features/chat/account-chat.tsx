import { useCallback, useEffect, useMemo, useState } from 'react';
import { createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import { ChatSession } from './spike-chat';
import './chat.css';

type Auth = { csrfToken: string; sessionToken?: string };

function title(conversation: Conversation) {
  return (
    conversation.messages.find((message) => message.role === 'user')?.text ??
    'New conversation'
  );
}

export function AccountChat({
  serverUrl,
  auth,
}: {
  serverUrl: string;
  auth: Auth;
}) {
  const { csrfToken, sessionToken } = auth;
  const client = useMemo(
    () =>
      createAccountChatClient(serverUrl, {
        csrfToken,
        ...(sessionToken ? { sessionToken } : {}),
      }),
    [serverUrl, csrfToken, sessionToken],
  );
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [visitedIds, setVisitedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void client
      .list(controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setConversations(items);
        setActiveId(items[0]?.id ?? null);
        setVisitedIds(new Set(items[0] ? [items[0].id] : []));
        setHistoryFailed(false);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error ? cause.message : 'Could not load chats.',
          );
          setHistoryFailed(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [client, historyAttempt]);

  async function createConversation() {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    try {
      const created = await client.create(controller.signal);
      setConversations((items) => [created, ...items]);
      setVisitedIds((ids) => new Set(ids).add(created.id));
      setActiveId(created.id);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not start a chat.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function deleteConversation(id: string) {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    try {
      await client.delete(id, controller.signal);
      const nextId = conversations.find((item) => item.id !== id)?.id ?? null;
      setConversations((items) => items.filter((item) => item.id !== id));
      setVisitedIds((ids) => {
        const next = new Set(ids);
        next.delete(id);
        if (nextId) next.add(nextId);
        return next;
      });
      setActiveId((current) => (current === id ? nextId : current));
      setConfirmDelete(null);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not delete chat.',
      );
    } finally {
      setBusy(false);
    }
  }

  const updateConversation = useCallback((conversation: Conversation) => {
    setConversations((items) => [
      conversation,
      ...items.filter((item) => item.id !== conversation.id),
    ]);
  }, []);
  return (
    <section className="account-chat" aria-label="Your chats">
      <div className="account-chat-heading">
        <h3>Your chats</h3>
        <button
          type="button"
          onClick={() => void createConversation()}
          disabled={busy || loading || historyFailed}
        >
          New chat
        </button>
      </div>
      {loading ? (
        <p className="field-help">Loading conversation history…</p>
      ) : historyFailed ? (
        <div role="alert" className="error-message">
          <p>{error}</p>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setError('');
              setHistoryFailed(false);
              setLoading(true);
              setHistoryAttempt((attempt) => attempt + 1);
            }}
          >
            Retry history
          </button>
        </div>
      ) : conversations.length > 0 ? (
        <div className="account-chat-layout">
          <nav
            className="account-chat-history"
            aria-label="Conversation history"
          >
            {conversations.map((conversation) => (
              <div className="account-chat-history-item" key={conversation.id}>
                <button
                  type="button"
                  className="text-button"
                  aria-current={
                    activeId === conversation.id ? 'page' : undefined
                  }
                  onClick={() => {
                    setConfirmDelete(null);
                    setVisitedIds((ids) => new Set(ids).add(conversation.id));
                    setActiveId(conversation.id);
                  }}
                >
                  {title(conversation)}
                </button>
                {confirmDelete === conversation.id ? (
                  <div className="chat-actions">
                    <span className="field-help">Delete this chat?</span>
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy || conversation.run?.status === 'running'}
                      onClick={() => void deleteConversation(conversation.id)}
                    >
                      Confirm delete
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setConfirmDelete(null)}
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="text-button"
                    aria-label={`Delete ${title(conversation)}`}
                    disabled={busy || conversation.run?.status === 'running'}
                    onClick={() => setConfirmDelete(conversation.id)}
                  >
                    Delete
                  </button>
                )}
              </div>
            ))}
          </nav>
          <div className="account-chat-sessions">
            {conversations
              .filter((conversation) => visitedIds.has(conversation.id))
              .map((conversation) => (
                <div
                  key={conversation.id}
                  hidden={activeId !== conversation.id}
                >
                  <ChatSession
                    client={client}
                    initial={conversation}
                    onConversationChange={updateConversation}
                  />
                </div>
              ))}
          </div>
        </div>
      ) : (
        <p className="field-help">No conversations yet. Start a new chat.</p>
      )}
      {error && !historyFailed && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </section>
  );
}
