import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from 'react';
import { createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import type { ProviderSummary } from '../../../shared/providers';
import { ProviderSettings } from './provider-settings';
import { ProjectSettings } from './project-settings';
import { BackupSettings } from './backup-settings';
import { WebSearch } from './web-search';
import { Documents } from './documents';
import { McpPanel } from './mcp';
import { GlobalDefaults, ContextControls } from './context-controls';
import type { Preferences } from '../../../shared/context';
import type { Project } from '../../../shared/projects';
import { HistoryActions, HistorySearch } from './history-controls';
import {
  conversationTitle as title,
  type HistorySearchResult,
} from '../../../shared/history';
import { ChatSession } from './spike-chat';
import { CommandPalette } from './command-palette';
import { createDraftPersistence } from '../../platform/drafts';
import { AppearanceSettings } from '../appearance/appearance-settings';
import { SidebarResize } from './sidebar-resize';
import {
  readSidebarWidth,
  saveSidebarWidth,
  SIDEBAR_DEFAULT,
} from './sidebar-width';
import './chat.css';
import './workspace-dialogs.css';
import './workspace-layout.css';

type Auth = { csrfToken: string; sessionToken?: string };

export function AccountChat({
  serverUrl,
  serverId,
  accountId,
  auth,
  accountControls,
  canManageProviders = false,
}: {
  serverUrl: string;
  serverId: string;
  accountId: string;
  auth: Auth;
  accountControls: ReactNode;
  canManageProviders?: boolean;
}) {
  const accountRoot = useRef<HTMLElement>(null);
  const workspaceControls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = accountRoot.current;
    const controls = workspaceControls.current;
    if (!root || !controls) return;
    const measure = () => {
      root.style.setProperty(
        '--workspace-controls-height',
        `${controls.getBoundingClientRect().height}px`,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(controls);
    return () => observer.disconnect();
  }, []);
  const [sidebarPreference, setSidebarPreference] = useState(() =>
    typeof window === 'undefined'
      ? { width: SIDEBAR_DEFAULT, failed: false }
      : readSidebarWidth(() => window.localStorage),
  );
  const [sidebarDragging, setSidebarDragging] = useState(false);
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
  const [historyOpen, setHistoryOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [focusMessage, setFocusMessage] = useState<{
    id: string;
    request: number;
  }>();
  const [preferences, setPreferences] = useState<Preferences>();
  const [preferencesError, setPreferencesError] = useState('');
  const [preferencesRevision, setPreferencesRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void client
      .preferences(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          setPreferences(value);
          setPreferencesError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setPreferencesError(
            'Global defaults could not load. Reload defaults to retry.',
          );
      });
    return () => controller.abort();
  }, [client, preferencesRevision]);
  const [projectList, setProjectList] = useState<Project[]>();
  const [projectsError, setProjectsError] = useState('');
  const [projectsRevision, setProjectsRevision] = useState(0);
  const [projectFilter, setProjectFilter] = useState('all');
  useEffect(() => {
    const controller = new AbortController();
    void client
      .projects(controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) {
          setProjectList(items);
          setProjectsError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setProjectsError(
            'Could not load projects. Open Projects and reload to retry.',
          );
      });
    return () => controller.abort();
  }, [client, projectsRevision]);
  const [providers, setProviders] = useState<ProviderSummary[]>();
  const [providersError, setProvidersError] = useState('');
  const [providersRevision, setProvidersRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void client
      .providers(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setProviders(result);
          setProvidersError('');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setProvidersError(
            'Could not load connections. Refresh connections to try again.',
          );
      });
    return () => controller.abort();
  }, [client, providersRevision]);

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
      const created = await client.create(
        controller.signal,
        projectFilter === 'all' || projectFilter === 'unassigned'
          ? undefined
          : projectFilter,
      );
      setConversations((items) => [created, ...items]);
      setVisitedIds((ids) => new Set(ids).add(created.id));
      setActiveId(created.id);
      setShowArchived(false);
      setHistoryOpen(false);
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
      try {
        createDraftPersistence({
          serverUrl,
          serverId,
          accountId,
          conversationId: id,
        }).clear();
      } catch {
        setError(
          'Chat deleted, but its local draft could not be removed. Clear site data in your browser to remove it.',
        );
      }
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
    setConversations((items) =>
      items.some((item) => item.id === conversation.id)
        ? items.map((item) =>
            item.id === conversation.id &&
            conversation.revision >= item.revision
              ? conversation
              : item,
          )
        : [conversation, ...items],
    );
  }, []);
  async function openSearchResult(result: HistorySearchResult) {
    setBusy(true);
    setError('');
    try {
      const snapshot = await client.get(
        result.conversationId,
        new AbortController().signal,
      );
      updateConversation(snapshot);
      setVisitedIds((ids) => new Set(ids).add(snapshot.id));
      setActiveId(snapshot.id);
      setShowArchived(Boolean(snapshot.archived));
      setProjectFilter('all');
      setHistoryOpen(false);
      setFocusMessage(
        result.messageId
          ? { id: result.messageId, request: Date.now() }
          : undefined,
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not open search result.',
      );
    } finally {
      setBusy(false);
    }
  }
  const visibleConversations = conversations
    .filter(
      (item) =>
        Boolean(item.archived) === showArchived &&
        (projectFilter === 'all' ||
          (projectFilter === 'unassigned'
            ? !item.projectId
            : item.projectId === projectFilter)),
    )
    .toSorted((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  const activeConversation = conversations.find((item) => item.id === activeId);
  return (
    <section
      ref={accountRoot}
      className={`account-chat ${historyOpen ? 'history-open' : ''} ${sidebarDragging ? 'sidebar-dragging' : ''}`}
      style={
        { '--sidebar-width': `${sidebarPreference.width}px` } as CSSProperties
      }
      aria-label="Your chats"
    >
      <aside
        className="workspace-sidebar"
        id="chat-sidebar"
        aria-label="Chat sidebar"
      >
        <a className="wordmark sidebar-brand" href="./">
          {' '}
          <span className="brand-mark" aria-hidden="true">
            b
          </span>
          BetterChat
        </a>
        <div className="account-chat-heading">
          <button
            type="button"
            onClick={() => void createConversation()}
            disabled={busy || loading || historyFailed}
          >
            New chat
          </button>
        </div>
        <div className="workspace-tools" role="group" aria-label="Workspace">
          <span className="workspace-group-label">Workspace</span>
          <GlobalDefaults
            client={client}
            value={preferences}
            error={preferencesError}
            onReload={() => {
              setPreferences(undefined);
              setPreferencesRevision((value) => value + 1);
            }}
            onSaved={setPreferences}
          />
          <ProjectSettings
            client={client}
            projects={projectList}
            error={projectsError}
            onReload={() => setProjectsRevision((value) => value + 1)}
            onSaved={(project) => {
              setProjectList((items) => [
                ...(items ?? []).filter((item) => item.id !== project.id),
                project,
              ]);
              setProjectsRevision((value) => value + 1);
            }}
            onDeleted={(id) => {
              setProjectList((items) =>
                items?.filter((item) => item.id !== id),
              );
              setProjectFilter((value) => (value === id ? 'all' : value));
              setProjectsRevision((value) => value + 1);
            }}
          />
          <BackupSettings
            client={client}
            onImported={async () => {
              const items = await client.list(new AbortController().signal);
              setHistoryFailed(false);
              setError('');
              // Keep mounted sessions and newer streaming snapshots so import never discards drafts.
              setConversations((current) =>
                items.map((item) => {
                  const previous = current.find(
                    (candidate) => candidate.id === item.id,
                  );
                  return previous && previous.revision > item.revision
                    ? previous
                    : item;
                }),
              );
              if (!activeId && items[0]) {
                setActiveId(items[0].id);
                setVisitedIds((ids) => new Set(ids).add(items[0]!.id));
              }
              setProjectsRevision((value) => value + 1);
              setProjectFilter('all');
            }}
          />
        </div>
        <label>
          Project view
          <select
            value={projectFilter}
            onChange={(event) => setProjectFilter(event.target.value)}
          >
            <option value="all">All projects</option>
            <option value="unassigned">No project</option>
            {projectList?.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
        </label>
        {projectsError && <p role="alert">{projectsError}</p>}
        <HistorySearch
          client={client}
          onOpen={(result) => void openSearchResult(result)}
        />
        <h2 className="history-heading">
          {showArchived ? 'Archived chats' : 'Your chats'}
        </h2>
        <button
          type="button"
          className="text-button"
          onClick={() => setShowArchived((value) => !value)}
        >
          {showArchived ? 'Show active chats' : 'Show archived chats'}
        </button>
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
        ) : visibleConversations.length > 0 ? (
          <nav
            className="account-chat-history"
            aria-label="Conversation history"
          >
            {visibleConversations.map((conversation) => (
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
                    setHistoryOpen(false);
                  }}
                >
                  {conversation.pinned && <span aria-hidden="true">★ </span>}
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
                    className="text-button history-delete"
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
        ) : (
          <p className="field-help">No conversations yet.</p>
        )}
        <div className="sidebar-account">{accountControls}</div>
      </aside>
      <SidebarResize
        width={sidebarPreference.width}
        onChange={(width) =>
          setSidebarPreference((previous) =>
            previous.width === width ? previous : { ...previous, width },
          )
        }
        onCommit={(width) =>
          setSidebarPreference(
            saveSidebarWidth(() => window.localStorage, width),
          )
        }
        onDragging={setSidebarDragging}
      />
      <div className="workspace-main">
        <div className="workspace-controls" ref={workspaceControls}>
          <header className="workspace-header">
            <button
              className="text-button history-toggle"
              type="button"
              aria-controls="chat-sidebar"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              {historyOpen ? 'Close history' : 'Open history'}
            </button>
            <span>
              BetterChat <span className="model-label">OpenAI-compatible</span>
            </span>
            <CommandPalette
              client={client}
              conversations={conversations}
              disabled={busy || loading || historyFailed}
              onNew={() => void createConversation()}
              onOpen={(result) => void openSearchResult(result)}
            />
            <AppearanceSettings />
            <ProviderSettings
              client={client}
              providers={providers}
              error={providersError}
              canManage={canManageProviders}
              onReload={() => setProvidersRevision((value) => value + 1)}
              onSaved={(provider) => {
                setProviders((items) => [
                  ...(items ?? []).filter((item) => item.id !== provider.id),
                  provider,
                ]);
                setProvidersRevision((value) => value + 1);
              }}
              onDeleted={(id) => {
                setProviders((items) =>
                  items?.filter((item) => item.id !== id),
                );
                setProvidersRevision((value) => value + 1);
              }}
            />
          </header>
          <div className="this-chat-tools" role="group" aria-label="This chat">
            <span className="workspace-group-label">This chat</span>
            {activeConversation && (
              <HistoryActions
                key={`history-${activeConversation.id}`}
                client={client}
                conversation={activeConversation}
                onChange={updateConversation}
                projects={projectList}
              />
            )}
            {activeConversation && (
              <ContextControls
                key={`context-${activeConversation.id}`}
                client={client}
                conversation={activeConversation}
                onChange={updateConversation}
              />
            )}
            {activeConversation && (
              <WebSearch
                key={`web-search-${activeConversation.id}`}
                client={client}
                conversation={activeConversation}
                onChange={updateConversation}
              />
            )}
            {activeConversation && (
              <Documents
                key={`documents-${activeConversation.id}`}
                client={client}
                conversation={activeConversation}
                onChange={updateConversation}
              />
            )}
            {activeConversation && (
              <McpPanel
                key={`mcp-${activeConversation.id}`}
                client={client}
                conversation={activeConversation}
                onChange={updateConversation}
                canManage={canManageProviders}
              />
            )}
          </div>
        </div>
        {sidebarPreference.failed && (
          <p role="status" className="sidebar-width-warning">
            Sidebar width could not be loaded or saved in this browser. It may
            reset on reload.
          </p>
        )}
        <div className="account-chat-sessions">
          {conversations
            .filter((conversation) => visitedIds.has(conversation.id))
            .map((conversation) => (
              <div key={conversation.id} hidden={activeId !== conversation.id}>
                <ChatSession
                  client={client}
                  initial={conversation}
                  draftScope={{
                    serverUrl,
                    serverId,
                    accountId,
                    conversationId: conversation.id,
                  }}
                  onConversationChange={updateConversation}
                  focusMessage={
                    activeId === conversation.id ? focusMessage : undefined
                  }
                  providers={providers}
                  preferences={preferences}
                  providersRevision={providersRevision}
                  allowModelSelection
                  project={projectList?.find(
                    (project) => project.id === conversation.projectId,
                  )}
                />
              </div>
            ))}
          {!activeId && (
            <div className="chat-welcome">
              <h1>What can I help with?</h1>
              <p>Start a conversation with your model.</p>
              <button
                type="button"
                disabled={busy || loading || historyFailed}
                onClick={() => void createConversation()}
              >
                Start a conversation
              </button>
            </div>
          )}
        </div>
        {error && !historyFailed && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        <p className="chat-disclaimer">
          AI can make mistakes. Check important information.
        </p>
      </div>
    </section>
  );
}
