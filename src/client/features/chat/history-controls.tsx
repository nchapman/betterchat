import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { useRef, useState, type SubmitEvent } from 'react';
import type { createAccountChatClient } from '../../api/chat';
import { ChatApiError } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import {
  conversationTitle,
  type HistorySearchResult,
  type HistoryUpdate,
} from '../../../shared/history';

import type { Project } from '../../../shared/projects';
type Client = ReturnType<typeof createAccountChatClient>;
export function HistorySearch({
  client,
  onOpen,
}: {
  client: Client;
  onOpen: (result: HistorySearchResult) => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<HistorySearchResult[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  async function search(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const found = await client.search(query, controller.signal);
      if (!controller.signal.aborted) setResults(found);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(cause instanceof Error ? cause.message : 'Search failed.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <section className="history-search" aria-label="Search history">
      <form onSubmit={(event) => void search(event)}>
        <label htmlFor="history-query">Search chats</label>
        <input
          id="history-query"
          type="search"
          value={query}
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="submit" disabled={busy || !query.trim()}>
          {busy ? 'Searching…' : 'Search'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {results && (
        <>
          <p className="field-help">
            {results.length} matches (up to 50, including archived chats).
          </p>
          <ul>
            {results.map((result) => (
              <li
                key={`${result.conversationId}-${result.messageId ?? 'title'}`}
              >
                <button
                  type="button"
                  className="text-button"
                  onClick={() => onOpen(result)}
                >
                  <strong>{result.title}</strong>
                  {result.archived && ' · archived'}
                  <span>{result.excerpt}</span>
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              request.current?.abort();
              setBusy(false);
              setResults(undefined);
              setError('');
            }}
          >
            Clear results
          </button>
        </>
      )}
    </section>
  );
}

export function HistoryActions({
  client,
  conversation,
  onChange,
  projects,
}: {
  client: Client;
  conversation: Conversation;
  projects?: Project[] | undefined;
  onChange: (conversation: Conversation) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [name, setName] = useState('');
  async function update(changes: Omit<HistoryUpdate, 'revision'>) {
    setBusy(true);
    setError('');
    try {
      onChange(
        await client.updateHistory(
          conversation.id,
          { revision: conversation.revision, ...changes },
          new AbortController().signal,
        ),
      );
      dialog.current?.close();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'History update failed.',
      );
      if (cause instanceof ChatApiError && cause.status === 409) {
        try {
          onChange(
            await client.get(conversation.id, new AbortController().signal),
          );
        } catch {
          /* Keep the original conflict visible. */
        }
      }
    } finally {
      setBusy(false);
    }
  }
  async function download(format: 'markdown' | 'json' | 'pdf') {
    setBusy(true);
    setError('');
    try {
      const blob = await client.export(
        conversation.id,
        format,
        new AbortController().signal,
      );
      const url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = `conversation-${conversation.id}.${format === 'markdown' ? 'md' : format}`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Export failed.');
    } finally {
      setBusy(false);
    }
  }
  const blocked = busy || conversation.run?.status === 'running';
  return (
    <>
      <LauncherButton
        aria-label="Chat details"
        type="button"
        className="text-button"
        onClick={() => {
          setName(conversationTitle(conversation));
          setError('');
          dialog.current?.showModal();
        }}
      >
        Chat details
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Chat details"
      >
        <header>
          <h2>Chat details</h2>
          <button
            aria-label="Close chat details"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void update({ title: name });
          }}
        >
          <label>
            Chat title
            <input
              value={name}
              required
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button type="submit" disabled={blocked || !name.trim()}>
            Save title
          </button>
        </form>
        <label>
          Chat project
          <select
            value={conversation.projectId ?? ''}
            disabled={blocked || !projects}
            onChange={(event) =>
              void update({ projectId: event.target.value || null })
            }
          >
            <option value="">No project</option>
            {conversation.projectId &&
              !projects?.some(
                (project) => project.id === conversation.projectId,
              ) && (
                <option value={conversation.projectId}>
                  Unavailable project
                </option>
              )}
            {projects?.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        <div className="chat-actions">
          <button
            type="button"
            disabled={blocked}
            onClick={() => void update({ pinned: !conversation.pinned })}
          >
            {conversation.pinned ? 'Unpin chat' : 'Pin chat'}
          </button>
          <button
            type="button"
            disabled={blocked}
            onClick={() => void update({ archived: !conversation.archived })}
          >
            {conversation.archived ? 'Restore chat' : 'Archive chat'}
          </button>
        </div>
        <p className="field-help">
          Archiving hides a chat from the active list without deleting its
          transcript. Search includes archived chats. History changes wait until
          generation finishes.
        </p>
        <div className="chat-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => void download('markdown')}
          >
            Export Markdown
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void download('json')}
          >
            Export JSON
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void download('pdf')}
          >
            Export PDF
          </button>
        </div>
        <p className="field-help">
          PDF is a paginated text transcript, including reasoning and copied
          evidence. Images and rich formatting are not rendered. Unsupported
          font characters are shown as Unicode escapes; Markdown/JSON preserve
          original text. Limited to 512 KB of transcript text and 200 pages.
        </p>
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
