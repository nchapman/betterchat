import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  type ComponentProps,
} from 'react';
import { UiIcon } from '../../components/ui-icon';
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
  type HistorySearchResult,
  type HistorySummary,
} from '../../../shared/history';
import { ChatSession } from './spike-chat';
import { summarize, overlayHistory } from './history-page';
import { CommandPalette } from './command-palette';
import { createDraftPersistence } from '../../platform/drafts';
import { AppearanceSettings } from '../appearance/appearance-settings';
import { SidebarResize } from './sidebar-resize';
import {
  readSidebarWidth,
  saveSidebarWidth,
  SIDEBAR_DEFAULT,
} from './sidebar-width';
import { restoreDialogFocus } from '../../platform/dialog';
import './chat.css';
import './workspace-dialogs.css';
import './workspace-layout.css';

// Icons sit beside existing component triggers so their names and dialog behavior
// remain owned by those components.
function WorkspaceControl({
  icon,
  children,
}: {
  icon: ComponentProps<typeof UiIcon>['name'];
  children: ReactNode;
}) {
  return (
    <div className="workspace-control">
      <UiIcon name={icon} size={16} className="workspace-control-icon" />
      {children}
    </div>
  );
}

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
  const openIds = useRef(new Set<string>());
  const creating = useRef(false);
  const openChatsDialog = useRef<HTMLDialogElement>(null);
  const openChatsTrigger = useRef<HTMLButtonElement>(null);
  const [protection, setProtection] = useState<Record<string, boolean>>({});
  const onSessionProtectionChange = useCallback(
    (id: string, value: boolean) => {
      if (!openIds.current.has(id)) return;
      setProtection((previous) =>
        previous[id] === value ? previous : { ...previous, [id]: value },
      );
    },
    [],
  );
  const capacityError =
    '20 chats are open. Close a chat in Open chats before opening another.';
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [summaries, setSummaries] = useState<HistorySummary[]>([]);
  const [cursors, setCursors] = useState<string[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);
  const openRequest = useRef<AbortController | null>(null);
  const openGeneration = useRef(0);
  const [activeId, setActiveId] = useState<string | null>(null);
  useEffect(() => {
    activeRef.current = activeId;
  }, [activeId]);
  const [visitedIds, setVisitedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [historyFailed, setHistoryFailed] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyToggle = useRef<HTMLButtonElement>(null);
  const dismissHistory = useCallback(() => {
    setHistoryOpen(false);
    historyToggle.current?.focus();
  }, []);
  useEffect(() => {
    if (!historyOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        window.matchMedia('(max-width: 759px)').matches &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault();
        dismissHistory();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [historyOpen, dismissHistory]);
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

  const updateConversation = useCallback((conversation: Conversation) => {
    if (!openIds.current.has(conversation.id)) return;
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
  const refreshHistory = useCallback(() => {
    setCursors([]);
    setHistoryAttempt((value) => value + 1);
  }, []);
  useEffect(() => () => openRequest.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const generation = openGeneration.current;
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setLoading(true);
      setHistoryFailed(false);
    });
    void client
      .history(controller.signal, {
        archived: showArchived,
        ...(projectFilter !== 'all' ? { projectId: projectFilter } : {}),
        ...(cursors.length ? { cursor: cursors[cursors.length - 1]! } : {}),
      })
      .then(async (page) => {
        if (controller.signal.aborted) return;
        setSummaries(page.items);
        setNextCursor(page.nextCursor);
        const latestId = page.latestId ?? page.items[0]?.id;
        if (
          !activeRef.current &&
          openIds.current.size < 20 &&
          !creating.current &&
          latestId &&
          generation === openGeneration.current
        ) {
          const snapshot = await client
            .get(latestId, controller.signal)
            .catch((cause: unknown) => {
              if (
                !controller.signal.aborted &&
                generation === openGeneration.current
              )
                setError(
                  cause instanceof Error
                    ? cause.message
                    : 'Could not open the first chat. Select another chat or retry.',
                );
              return null;
            });
          if (
            !snapshot ||
            controller.signal.aborted ||
            generation !== openGeneration.current ||
            activeRef.current
          )
            return;
          if (openIds.current.size >= 20) return;
          openIds.current.add(snapshot.id);
          activeRef.current = snapshot.id;
          updateConversation(snapshot);
          setActiveId(snapshot.id);
          setVisitedIds((ids) => new Set(ids).add(snapshot.id));
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setHistoryError(
            cause instanceof Error ? cause.message : 'Could not load chats.',
          );
          setHistoryFailed(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    client,
    historyAttempt,
    showArchived,
    projectFilter,
    cursors,
    updateConversation,
  ]);

  async function createConversation() {
    if (creating.current) return;
    if (openIds.current.size >= 20) {
      setError(capacityError);
      return;
    }
    creating.current = true;
    openRequest.current?.abort();
    openGeneration.current += 1;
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
      openIds.current.add(created.id);
      activeRef.current = created.id;
      updateConversation(created);
      setVisitedIds((ids) => new Set(ids).add(created.id));
      setActiveId(created.id);
      setShowArchived(false);
      refreshHistory();
      setHistoryOpen(false);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not start a chat.',
      );
    } finally {
      creating.current = false;
      setBusy(false);
    }
  }

  async function deleteConversation(id: string) {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    try {
      await client.delete(id, controller.signal);
      openRequest.current?.abort();
      openGeneration.current += 1;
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
      openIds.current.delete(id);
      setProtection((previous) => {
        const next = { ...previous };
        delete next[id];
        return next;
      });
      const nextId = conversations.find((item) => item.id !== id)?.id ?? null;
      setConversations((items) => items.filter((item) => item.id !== id));
      setVisitedIds((ids) => {
        const next = new Set(ids);
        next.delete(id);

        return next;
      });
      setActiveId((current) => (current === id ? nextId : current));
      setConfirmDelete(null);
      refreshHistory();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not delete chat.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function openSearchResult(
    result: HistorySearchResult,
    fromSearch = true,
  ) {
    if (creating.current) return;
    if (
      !openIds.current.has(result.conversationId) &&
      openIds.current.size >= 20
    ) {
      setError(capacityError);
      return;
    }
    openRequest.current?.abort();
    const controller = new AbortController();
    openRequest.current = controller;
    const generation = ++openGeneration.current;
    setBusy(true);
    setError('');
    try {
      const snapshot =
        conversations.find((item) => item.id === result.conversationId) ??
        (await client.get(result.conversationId, controller.signal));
      if (controller.signal.aborted || generation !== openGeneration.current)
        return;
      openIds.current.add(snapshot.id);
      activeRef.current = snapshot.id;
      updateConversation(snapshot);
      setVisitedIds((ids) => new Set(ids).add(snapshot.id));
      setActiveId(snapshot.id);
      if (fromSearch) {
        setShowArchived(Boolean(snapshot.archived));
        setProjectFilter('all');
        refreshHistory();
      }
      setHistoryOpen(false);
      setConfirmDelete(null);
      setFocusMessage(
        result.messageId
          ? { id: result.messageId, request: Date.now() }
          : undefined,
      );
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : 'Could not open chat.',
        );
    } finally {
      if (generation === openGeneration.current) setBusy(false);
    }
  }
  function sessionProtected(conversation: Conversation) {
    return (
      busy ||
      protection[conversation.id] !== false ||
      conversation.run?.status === 'running'
    );
  }
  function closeSession(conversation: Conversation) {
    if (sessionProtected(conversation)) return;
    const id = conversation.id;
    openIds.current.delete(id);
    setConversations((items) => items.filter((item) => item.id !== id));
    setVisitedIds((ids) => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
    setProtection((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
    if (activeRef.current === id) {
      const nextId = conversations.find((item) => item.id !== id)?.id ?? null;
      activeRef.current = nextId;
      setActiveId(nextId);
      setFocusMessage(undefined);
    }
  }
  // Snapshots can be newer than a page fetched before a stream completed.
  const visibleConversations = overlayHistory(summaries, conversations);
  const paletteSummaries = [
    ...visibleConversations,
    ...conversations
      .filter((item) => !summaries.some((summary) => summary.id === item.id))
      .map((item) => summarize(item)),
  ];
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
            <UiIcon name="plus" size={18} />
            New chat
          </button>
        </div>
        <div className="workspace-tools" role="group" aria-label="Workspace">
          <span className="workspace-group-label">Workspace</span>
          <WorkspaceControl icon="sliders">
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
          </WorkspaceControl>
          <WorkspaceControl icon="folder">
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
                refreshHistory();
                setProjectsRevision((value) => value + 1);
              }}
            />
          </WorkspaceControl>
          <WorkspaceControl icon="layers">
            <BackupSettings
              client={client}
              onImported={async () => {
                refreshHistory();
                setProjectsRevision((value) => value + 1);
                setProjectFilter('all');
              }}
            />
          </WorkspaceControl>
        </div>
        <label className="sidebar-project-filter">
          <span>Project view</span>
          <select
            value={projectFilter}
            onChange={(event) => {
              setCursors([]);
              setProjectFilter(event.target.value);
            }}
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
        <div className="sidebar-search">
          <UiIcon name="search" size={16} className="sidebar-search-icon" />
          <HistorySearch
            client={client}
            onOpen={(result) => void openSearchResult(result)}
          />
        </div>
        <div className="history-section-heading">
          <h2 className="history-heading">
            {showArchived ? 'Archived chats' : 'Your chats'}
          </h2>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setCursors([]);
              setShowArchived((value) => !value);
            }}
          >
            {showArchived ? 'Show active chats' : 'Show archived chats'}
          </button>
        </div>
        {loading ? (
          <p className="field-help">Loading conversation history…</p>
        ) : historyFailed ? (
          <div role="alert" className="error-message">
            <p>{historyError}</p>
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
                  onClick={() =>
                    void openSearchResult(
                      {
                        conversationId: conversation.id,
                        messageId: null,
                        title: conversation.title,
                        excerpt: '',
                        archived: conversation.archived,
                      },
                      false,
                    )
                  }
                >
                  {conversation.pinned && <span aria-hidden="true">★ </span>}
                  {conversation.title}
                </button>
                {confirmDelete === conversation.id ? (
                  <div className="chat-actions">
                    <span className="field-help">Delete this chat?</span>
                    <button
                      type="button"
                      className="text-button"
                      disabled={busy || conversation.runStatus === 'running'}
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
                    aria-label={`Delete ${conversation.title}`}
                    title={`Delete ${conversation.title}`}
                    disabled={busy || conversation.runStatus === 'running'}
                    onClick={() => setConfirmDelete(conversation.id)}
                  >
                    <UiIcon name="trash" size={15} />
                  </button>
                )}
              </div>
            ))}
          </nav>
        ) : (
          <p className="field-help">No conversations yet.</p>
        )}
        <div
          className="history-pagination"
          role="group"
          aria-label="History pages"
        >
          <button
            type="button"
            disabled={loading || !cursors.length}
            onClick={() => setCursors((values) => values.slice(0, -1))}
          >
            <UiIcon name="chevron-left" size={14} />
            Previous
          </button>
          <button
            type="button"
            disabled={loading || historyFailed || !nextCursor}
            onClick={() => {
              if (nextCursor) setCursors((values) => [...values, nextCursor]);
            }}
          >
            Next
            <UiIcon name="chevron-right" size={14} />
          </button>
          <button
            type="button"
            onClick={refreshHistory}
            aria-label="Refresh history"
            title="Refresh history"
          >
            <UiIcon name="refresh" size={14} />
          </button>
        </div>
        <div className="sidebar-account">{accountControls}</div>
      </aside>
      {historyOpen && (
        <button
          type="button"
          className="history-backdrop"
          aria-label="Dismiss history"
          onClick={dismissHistory}
        />
      )}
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
              ref={historyToggle}
              className="text-button history-toggle"
              aria-label={historyOpen ? 'Close history' : 'Open history'}
              title={historyOpen ? 'Close history' : 'Open history'}
              type="button"
              aria-controls="chat-sidebar"
              aria-expanded={historyOpen}
              onClick={() => setHistoryOpen((open) => !open)}
            >
              <UiIcon name={historyOpen ? 'close' : 'panel'} size={20} />
            </button>
            <span className="workspace-title">BetterChat</span>
            <div
              className="workspace-header-actions"
              role="group"
              aria-label="Workspace actions"
            >
              <CommandPalette
                client={client}
                conversations={paletteSummaries}
                disabled={busy || loading || historyFailed}
                onNew={() => void createConversation()}
                onOpen={(result) => void openSearchResult(result)}
              />
              <button
                ref={openChatsTrigger}
                title="Open chats"
                type="button"
                className="text-button"
                onClick={() => openChatsDialog.current?.showModal()}
              >
                <UiIcon name="layers" size={16} />
                <span className="workspace-trigger-label">Open chats</span>
              </button>
              <dialog
                ref={openChatsDialog}
                className="provider-dialog"
                aria-label="Open chats"
                onClose={() =>
                  restoreDialogFocus(
                    openChatsDialog.current,
                    openChatsTrigger.current,
                  )
                }
              >
                <header>
                  <h2>Open chats ({conversations.length}/20)</h2>
                  <button
                    type="button"
                    aria-label="Close Open chats"
                    onClick={() => openChatsDialog.current?.close()}
                  >
                    Close
                  </button>
                </header>
                <p>
                  Closing a session frees its view, not the stored chat.
                  Browser-saved composer and edit drafts return when you reopen
                  it. Scroll position and unsent model and connection choices
                  reset.
                </p>
                <p>
                  Busy, pending, running, disconnected, or unsaved-draft
                  sessions cannot be closed. No chats are closed automatically.
                </p>
                <ul>
                  {conversations.map((conversation) => (
                    <li key={conversation.id}>
                      <span>{summarize(conversation).title}</span>{' '}
                      <button
                        type="button"
                        aria-label={`Close session: ${summarize(conversation).title}`}
                        disabled={sessionProtected(conversation)}
                        onClick={() => closeSession(conversation)}
                      >
                        Close session
                      </button>
                    </li>
                  ))}
                </ul>
                {!conversations.length && <p>No chats are open.</p>}
              </dialog>
              <WorkspaceControl icon="sun">
                <AppearanceSettings />
              </WorkspaceControl>
              <WorkspaceControl icon="plug">
                <ProviderSettings
                  client={client}
                  providers={providers}
                  error={providersError}
                  canManage={canManageProviders}
                  onReload={() => setProvidersRevision((value) => value + 1)}
                  onSaved={(provider) => {
                    setProviders((items) => [
                      ...(items ?? []).filter(
                        (item) => item.id !== provider.id,
                      ),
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
              </WorkspaceControl>
            </div>
          </header>
          <div className="this-chat-tools" role="group" aria-label="This chat">
            <span className="workspace-group-label">This chat</span>
            {activeConversation && (
              <WorkspaceControl icon="message">
                <HistoryActions
                  key={`history-${activeConversation.id}`}
                  client={client}
                  conversation={activeConversation}
                  onChange={(snapshot) => {
                    updateConversation(snapshot);
                    refreshHistory();
                  }}
                  projects={projectList}
                />
              </WorkspaceControl>
            )}
            {activeConversation && (
              <WorkspaceControl icon="sliders">
                <ContextControls
                  key={`context-${activeConversation.id}`}
                  client={client}
                  conversation={activeConversation}
                  onChange={updateConversation}
                />
              </WorkspaceControl>
            )}
            {activeConversation && (
              <WorkspaceControl icon="globe">
                <WebSearch
                  key={`web-search-${activeConversation.id}`}
                  client={client}
                  conversation={activeConversation}
                  onChange={updateConversation}
                />
              </WorkspaceControl>
            )}
            {activeConversation && (
              <WorkspaceControl icon="file">
                <Documents
                  key={`documents-${activeConversation.id}`}
                  client={client}
                  conversation={activeConversation}
                  onChange={updateConversation}
                />
              </WorkspaceControl>
            )}
            {activeConversation && (
              <WorkspaceControl icon="plug">
                <McpPanel
                  key={`mcp-${activeConversation.id}`}
                  client={client}
                  conversation={activeConversation}
                  onChange={updateConversation}
                  canManage={canManageProviders}
                />
              </WorkspaceControl>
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
                  onSessionProtectionChange={onSessionProtectionChange}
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
        {error && (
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
