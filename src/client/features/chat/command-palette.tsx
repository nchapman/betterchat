import { LauncherDialog } from '../../components/options-menu';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import type { createAccountChatClient } from '../../api/chat';
import {
  type HistorySummary,
  type HistorySearchResult,
} from '../../../shared/history';
import './command-palette.css';

type Props = {
  client: ReturnType<typeof createAccountChatClient>;
  conversations: HistorySummary[];
  disabled: boolean;
  onNew: () => void;
  onOpen: (result: HistorySearchResult) => void;
};

export function CommandPalette({
  client,
  conversations,
  disabled,
  onNew,
  onOpen,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const request = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HistorySearchResult[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const invalidate = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setResults(null);
    setError('');
    setBusy(false);
  }, []);
  const close = useCallback(() => {
    invalidate();
    dialog.current?.close();
    if (invoker.current?.isConnected) invoker.current.focus();
  }, [invalidate]);
  const toggle = useCallback(() => {
    const element = dialog.current;
    if (!element) return;
    if (
      Array.from(
        document.querySelectorAll(
          'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
        ),
      ).some((modal) => modal !== element)
    )
      return;
    if (element.open) {
      close();
      return;
    }
    invoker.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    invalidate();
    setQuery('');
    element.showModal();
    input.current?.focus();
  }, [close, invalidate]);
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'k'
      )
        return;
      if (
        Array.from(
          document.querySelectorAll(
            'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
          ),
        ).some((modal) => modal !== dialog.current)
      )
        return;
      event.preventDefault();
      toggle();
    }
    document.addEventListener('keydown', shortcut);
    return () => {
      document.removeEventListener('keydown', shortcut);
      request.current?.abort();
    };
  }, [toggle]);

  async function search() {
    if (!query.trim()) return;
    invalidate();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const found = await client.search(query, controller.signal);
      if (!controller.signal.aborted) setResults(found.slice(0, 50));
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error
            ? cause.message
            : 'Search failed. Please try again.',
        );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function buttons() {
    return Array.from(
      actions.current?.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      ) ?? [],
    ).filter((button) => button.getClientRects().length > 0);
  }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.nativeEvent.isComposing
    )
      return;
    const list = buttons();
    const index = list.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % list.length;
        break;
      case 'ArrowUp':
        next = (index - 1 + list.length) % list.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = list.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    list[next]?.focus();
  }
  const filter = query.trim().toLowerCase();
  // The history client supplies conversations in recent order; preserve that order.
  const local = conversations
    .filter((chat) => chat.title.toLowerCase().includes(filter))
    .slice(0, filter ? 20 : 8);
  function open(result: HistorySearchResult) {
    close();
    onOpen(result);
  }

  return (
    <>
      <button
        type="button"
        aria-label="Search chats"
        title="Search chats (Ctrl/Cmd+K)"
        className="command-palette-trigger"
        aria-keyshortcuts="Control+k Meta+k"
        onClick={toggle}
      >
        <span>Search chats</span>
        <kbd aria-hidden="true">⌘K</kbd>
      </button>
      <LauncherDialog
        ref={dialog}
        // close() restores focus before navigation; a later native close event
        // must not steal focus back from the selected search result.
        restoreFocus={false}
        className="command-palette"
        aria-label="Command palette"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onClose={() => {
          invalidate();
        }}
      >
        <header className="dialog-header">
          <h2>Search chats</h2>
          <button
            type="button"
            aria-label="Close command palette"
            onClick={close}
          >
            Close
          </button>
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <label>
            Find chats or commands
            <input
              ref={input}
              type="search"
              maxLength={200}
              value={query}
              onChange={(event) => {
                invalidate();
                setQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'ArrowDown' &&
                  !event.nativeEvent.isComposing &&
                  !event.altKey &&
                  !event.ctrlKey &&
                  !event.metaKey
                ) {
                  event.preventDefault();
                  buttons()[0]?.focus();
                }
              }}
            />
          </label>
          <button type="submit" disabled={busy || !filter}>
            Search all messages
          </button>
        </form>
        <div ref={actions} onKeyDown={navigate}>
          <section aria-label="Commands">
            <h3>Commands</h3>
            {(!filter ||
              'new chat'.includes(filter) ||
              'create'.includes(filter) ||
              'create a new chat'.includes(filter)) && (
              <button
                type="button"
                aria-label="Create a new chat"
                disabled={disabled}
                onClick={() => {
                  close();
                  onNew();
                }}
              >
                New chat
              </button>
            )}
          </section>
          <section
            aria-label="Local title matches"
            hidden={results !== null || busy}
          >
            <h3>{filter ? 'Matching titles' : 'Recent chats'}</h3>
            <p>
              Loaded chats · up to{' '}
              {filter ? '20 title matches' : '8 recent chats'}
            </p>
            {local.length === 0 && <p>No matching chat titles.</p>}
            <ul>
              {local.map((chat) => {
                const title = chat.title;
                return (
                  <li key={chat.id}>
                    <button
                      type="button"
                      aria-label={`Open ${title}${chat.archived ? ' · archived' : ''}`}
                      onClick={() =>
                        open({
                          conversationId: chat.id,
                          messageId: null,
                          title,
                          excerpt: '',
                          archived: !!chat.archived,
                        })
                      }
                    >
                      {title}
                      {chat.archived && ' · archived'}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
          <section
            aria-label="All-message search results"
            hidden={!busy && results === null && !error}
          >
            <h3>All-message search</h3>
            <p role="status">
              {busy
                ? 'Searching all messages…'
                : results
                  ? results.length
                    ? `${results.length} results (up to 50, including archived chats).`
                    : 'No message search results.'
                  : 'Submit Search all messages to search chat history.'}
            </p>
            {error && <p role="alert">{error}</p>}
            <ul>
              {results?.map((result, index) => (
                <li
                  key={`${result.conversationId}-${result.messageId}-${index}`}
                >
                  <button type="button" onClick={() => open(result)}>
                    <strong>
                      {result.title}
                      {result.archived && ' · archived'}
                    </strong>
                    <span>{result.excerpt}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </LauncherDialog>
    </>
  );
}
