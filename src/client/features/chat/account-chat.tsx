import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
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
import { HistoryActions } from './history-controls';
import {
  type HistorySearchResult,
  type HistorySummary,
} from '../../../shared/history';
import { ChatSession } from './spike-chat';
import { ChatViewCache, type ReadChatView } from './chat-view-cache';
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
import { OptionsMenu, OptionsGroup } from '../../components/options-menu';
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
  serverControls,
  accountName,
  canManageProviders = false,
}: {
  serverUrl: string;
  serverId: string;
  accountId: string;
  auth: Auth;
  accountControls: ReactNode;
  serverControls?: ReactNode;
  accountName?: string;
  canManageProviders?: boolean;
}) {
  const accountRoot = useRef<HTMLElement>(null);
  const providerSettings = useRef<{ open: () => void }>(null);
  const mcpPanels = useRef(new Map<string, { open: () => void }>());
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
  const [views] = useState(() => new ChatViewCache());
  const creating = useRef(false);
  const [, refreshAttention] = useState(0);
  const onSessionProtectionChange = useCallback(
    (id: string) => {
      if (views.has(id)) refreshAttention((value) => value + 1);
    },
    [views],
  );
  const registerView = useCallback(
    (id: string, read: ReadChatView) => views.register(id, read),
    [views],
  );
  const [blockedNavigation, setBlockedNavigation] = useState<
    'new' | { result: HistorySearchResult; fromSearch: boolean } | null
  >(null);
  const capacityError =
    'Can’t open another chat right now. Other chats are still working or need attention. Finish or resolve one, then try again.';
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [summaries, setSummaries] = useState<HistorySummary[]>([]);
  const historyNav = useRef<HTMLElement>(null);
  const historySentinel = useRef<HTMLDivElement>(null);
  const historyGeneration = useRef(0);
  const historyRequest = useRef<AbortController | null>(null);
  const moreRequest = useRef<AbortController | null>(null);
  const requestedCursor = useRef<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState('');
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
  const focusHistoryToggle = useCallback(
    () => historyToggle.current?.focus(),
    [],
  );
  const sidebar = useRef<HTMLElement>(null);
  const main = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!historyOpen) return;
    const mainElement = main.current;
    const media = window.matchMedia('(max-width: 759px)');
    const update = () => {
      if (mainElement) mainElement.inert = media.matches;
      if (media.matches)
        sidebar.current?.querySelector<HTMLElement>('button, a')?.focus();
    };
    update();
    media.addEventListener('change', update);
    const trap = (event: KeyboardEvent) => {
      if (
        !media.matches ||
        event.key !== 'Tab' ||
        document.querySelector('dialog[open]')
      )
        return;
      const menu = document.querySelector<HTMLElement>(
        '.options-panel:not([hidden])',
      );
      const surface = menu ?? sidebar.current;
      const controls = [
        ...(surface?.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex="0"]',
        ) ?? []),
      ].filter((node) => node.getClientRects().length);
      const first = controls[0],
        last = controls.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          !surface?.contains(document.activeElement))
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !surface?.contains(document.activeElement))
      ) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', trap);
    return () => {
      if (mainElement) mainElement.inert = false;
      media.removeEventListener('change', update);
      document.removeEventListener('keydown', trap);
      if (media.matches) focusHistoryToggle();
    };
  }, [historyOpen, focusHistoryToggle]);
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
        !document.querySelector('dialog[open], .options-panel:not([hidden])')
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

  const updateConversation = useCallback(
    (conversation: Conversation) => {
      if (!views.has(conversation.id)) return;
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
    },
    [views],
  );
  const admitConversation = useCallback(
    (snapshot: Conversation) => {
      const admission = views.admit(snapshot.id, activeRef.current);
      if (!admission.accepted) {
        setError(capacityError);
        return false;
      }
      if (admission.retired) {
        setConversations((items) =>
          items.filter((item) => item.id !== admission.retired),
        );
        setVisitedIds((ids) => {
          const next = new Set(ids);
          next.delete(admission.retired!);
          return next;
        });
      }
      activeRef.current = snapshot.id;
      updateConversation(snapshot);
      setVisitedIds((ids) => new Set(ids).add(snapshot.id));
      setActiveId(snapshot.id);
      return true;
    },
    [
      views,
      updateConversation,
      setError,
      setConversations,
      setVisitedIds,
      setActiveId,
    ],
  );
  const refreshHistory = useCallback(() => {
    setHistoryAttempt((value) => value + 1);
  }, []);
  useEffect(() => () => openRequest.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const generation = openGeneration.current;
    const historyVersion = ++historyGeneration.current;
    historyRequest.current = controller;
    moreRequest.current?.abort();
    moreRequest.current = null;
    requestedCursor.current = null;
    if (historyNav.current) historyNav.current.scrollTop = 0;
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setLoading(true);
      setHistoryFailed(false);
      setSummaries([]);
      setNextCursor(null);
      setLoadingMore(false);
      setMoreError('');
    });
    void client
      .history(controller.signal, {
        archived: showArchived,
        ...(projectFilter !== 'all' ? { projectId: projectFilter } : {}),
      })
      .then(async (page) => {
        if (
          controller.signal.aborted ||
          historyVersion !== historyGeneration.current
        )
          return;
        setSummaries(page.items);
        setNextCursor(page.nextCursor);
        const latestId = page.latestId ?? page.items[0]?.id;
        if (
          !activeRef.current &&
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
          admitConversation(snapshot);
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
        if (!controller.signal.aborted) {
          historyRequest.current = null;
          setLoading(false);
        }
      });
    return () => {
      controller.abort();
      moreRequest.current?.abort();
      historyGeneration.current += 1;
    };
  }, [
    client,
    accountId,
    serverId,
    historyAttempt,
    showArchived,
    projectFilter,
    admitConversation,
  ]);

  const loadMoreHistory = useCallback(
    (retry = false) => {
      if (
        loading ||
        historyFailed ||
        !nextCursor ||
        historyRequest.current ||
        moreRequest.current ||
        (moreError && !retry) ||
        (requestedCursor.current === nextCursor && !retry) ||
        summaries.length >= 1000 ||
        !historyNav.current?.getClientRects().length ||
        (window.matchMedia('(max-width: 759px)').matches && !historyOpen)
      )
        return;
      const controller = new AbortController();
      const generation = historyGeneration.current;
      const cursor = nextCursor;
      moreRequest.current = controller;
      requestedCursor.current = cursor;
      setLoadingMore(true);
      setMoreError('');
      void client
        .history(controller.signal, {
          archived: showArchived,
          ...(projectFilter !== 'all' ? { projectId: projectFilter } : {}),
          cursor,
        })
        .then((page) => {
          if (
            controller.signal.aborted ||
            generation !== historyGeneration.current
          )
            return;
          // History retains lightweight summaries only; opening a row owns transcripts.
          setSummaries((items) => {
            const ids = new Set(items.map((item) => item.id));
            return [
              ...items,
              ...page.items.filter((item) => {
                if (ids.has(item.id)) return false;
                ids.add(item.id);
                return true;
              }),
            ].slice(0, 1000);
          });
          setNextCursor(page.nextCursor === cursor ? null : page.nextCursor);
        })
        .catch((cause: unknown) => {
          if (
            controller.signal.aborted ||
            generation !== historyGeneration.current
          )
            return;
          setMoreError(
            cause instanceof Error
              ? cause.message
              : 'Could not load more chats.',
          );
        })
        .finally(() => {
          if (
            controller.signal.aborted ||
            generation !== historyGeneration.current
          )
            return;
          moreRequest.current = null;
          setLoadingMore(false);
        });
    },
    [
      client,
      loading,
      historyFailed,
      nextCursor,
      moreError,
      summaries.length,
      showArchived,
      projectFilter,
      historyOpen,
    ],
  );

  useEffect(() => {
    const root = historyNav.current;
    const sentinel = historySentinel.current;
    if (
      !root ||
      !sentinel ||
      loading ||
      loadingMore ||
      historyFailed ||
      moreError ||
      !nextCursor ||
      summaries.length >= 1000 ||
      typeof IntersectionObserver === 'undefined'
    )
      return;
    const media = window.matchMedia('(max-width: 759px)');
    let observer: IntersectionObserver | undefined;
    let disposed = false;
    const observe = () => {
      observer?.disconnect();
      if (media.matches && !historyOpen) return;
      observer = new IntersectionObserver(
        (entries) => {
          if (!disposed && entries.some((entry) => entry.isIntersecting))
            loadMoreHistory();
        },
        { root, rootMargin: '0px 0px 200px 0px' },
      );
      observer.observe(sentinel);
    };
    observe();
    media.addEventListener('change', observe);
    return () => {
      disposed = true;
      observer?.disconnect();
      media.removeEventListener('change', observe);
    };
  }, [
    loading,
    loadingMore,
    historyFailed,
    moreError,
    nextCursor,
    summaries.length,
    historyOpen,
    loadMoreHistory,
  ]);

  async function createConversation() {
    if (creating.current) return;
    if (!views.canAdmit('new', activeRef.current)) {
      setBlockedNavigation('new');
      setError(capacityError);
      return;
    }
    creating.current = true;
    setBlockedNavigation(null);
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
      if (!admitConversation(created)) {
        // Retry opening the accepted chat, never create it twice.
        setBlockedNavigation({
          result: {
            conversationId: created.id,
            messageId: null,
            title: summarize(created).title,
            excerpt: '',
            archived: false,
          },
          fromSearch: false,
        });
        refreshHistory();
        return;
      }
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
    setBlockedNavigation(null);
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
      views.remove(id);
      const nextId = conversations.find((item) => item.id !== id)?.id ?? null;
      setConversations((items) => items.filter((item) => item.id !== id));
      setVisitedIds((ids) => {
        const next = new Set(ids);
        next.delete(id);

        return next;
      });
      if (activeRef.current === id) {
        setFocusMessage(undefined);
        activeRef.current = nextId;
        setActiveId(nextId);
        if (nextId) views.admit(nextId, null);
      }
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
    if (!views.canAdmit(result.conversationId, activeRef.current)) {
      setBlockedNavigation({ result, fromSearch });
      setError(capacityError);
      return;
    }
    setBlockedNavigation(null);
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
      if (!admitConversation(snapshot)) {
        setBlockedNavigation({ result, fromSearch });
        return;
      }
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
  // Snapshots can be newer than a page fetched before a stream completed.
  const visibleConversations = overlayHistory(summaries, conversations);
  const paletteSummaries = [
    ...visibleConversations,
    ...conversations
      .filter((item) => !summaries.some((summary) => summary.id === item.id))
      .map((item) => summarize(item)),
  ];

  const historyButton = (
    <button
      ref={historyToggle}
      className="text-button history-toggle"
      aria-label="Open chats sidebar"
      title="Open chats sidebar"
      type="button"
      aria-controls="chat-sidebar"
      aria-expanded={historyOpen}
      onClick={() => setHistoryOpen(true)}
    >
      <UiIcon name="panel" size={20} />
    </button>
  );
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
        ref={sidebar}
        className="workspace-sidebar"
        id="chat-sidebar"
        aria-label="Chat sidebar"
      >
        <button
          className="history-drawer-close text-button"
          type="button"
          onClick={dismissHistory}
          aria-label="Close chats sidebar"
        >
          <UiIcon name="close" />
        </button>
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
            {projectFilter !== 'all' && projectFilter !== 'unassigned'
              ? `New chat in ${projectList?.find((project) => project.id === projectFilter)?.name ?? 'selected project'}`
              : 'New chat'}
          </button>
        </div>
        <CommandPalette
          client={client}
          conversations={paletteSummaries}
          disabled={busy || loading || historyFailed}
          onNew={() => void createConversation()}
          onOpen={(result) => void openSearchResult(result)}
        />
        <div className="history-section-heading">
          <h2 className="history-heading">Chats</h2>
          <OptionsMenu label="History options">
            <label>
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(event) => {
                  setShowArchived(event.target.checked);
                }}
              />
              Archived chats
            </label>
            <label>
              Filter by project
              <select
                value={projectFilter}
                onChange={(event) => {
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
            <button type="button" onClick={refreshHistory}>
              Refresh history
            </button>
          </OptionsMenu>
        </div>
        {showArchived && (
          <button
            className="history-filter-chip"
            type="button"
            onClick={() => {
              setShowArchived(false);
            }}
          >
            Archived chats ×
          </button>
        )}
        {projectFilter !== 'all' && (
          <button
            className="history-filter-chip"
            type="button"
            onClick={() => {
              setProjectFilter('all');
            }}
          >
            Project:{' '}
            {projectFilter === 'unassigned'
              ? 'No project'
              : (projectList?.find((project) => project.id === projectFilter)
                  ?.name ?? 'Selected project')}{' '}
            ×
          </button>
        )}
        {projectsError && <p role="alert">{projectsError}</p>}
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
        ) : (
          <nav
            ref={historyNav}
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
                  {conversations
                    .find((item) => item.id === conversation.id)
                    ?.run?.toolCalls?.some(
                      (call) => call.status === 'awaiting-approval',
                    ) && (
                    <small className="approval-badge">Needs approval</small>
                  )}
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
                  <OptionsMenu
                    label={`Chat actions: ${conversation.title}`}
                    className="history-row-options"
                  >
                    <button
                      type="button"
                      disabled={busy || conversation.runStatus === 'running'}
                      onClick={() => setConfirmDelete(conversation.id)}
                    >
                      Delete chat…
                    </button>
                  </OptionsMenu>
                )}
              </div>
            ))}
            {visibleConversations.length === 0 && (
              <p className="field-help">No conversations yet.</p>
            )}
            {moreError && (
              <div className="history-load-status" role="alert">
                <p>{moreError}</p>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => loadMoreHistory(true)}
                >
                  Retry loading chats
                </button>
              </div>
            )}
            {loadingMore && (
              <p className="history-load-status field-help" role="status">
                Loading more chats…
              </p>
            )}
            {nextCursor && summaries.length < 1000 && (
              <div
                ref={historySentinel}
                className="history-sentinel"
                aria-hidden="true"
              />
            )}
          </nav>
        )}
        <div className="sidebar-account">
          <OptionsMenu
            label="Settings"
            icon="settings"
            text={<>Settings{accountName && <small>{accountName}</small>}</>}
          >
            <OptionsGroup label="Preferences">
              <AppearanceSettings />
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
            </OptionsGroup>
            <OptionsGroup label="Connections">
              <ProviderSettings
                ref={providerSettings}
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
              {serverControls}
            </OptionsGroup>
            <OptionsGroup label="Organization & data">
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
              <BackupSettings
                client={client}
                onImported={async () => {
                  refreshHistory();
                  setProjectsRevision((value) => value + 1);
                  setProjectFilter('all');
                }}
              />
            </OptionsGroup>
            <OptionsGroup label="Account">{accountControls}</OptionsGroup>
          </OptionsMenu>
        </div>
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
      <div className="workspace-main" ref={main}>
        {conversations
          .filter(
            (item) =>
              item.id !== activeId &&
              item.run?.toolCalls?.some(
                (call) => call.status === 'awaiting-approval',
              ),
          )
          .map((item) => (
            <div key={item.id} className="approval-notice" role="status">
              A chat needs tool approval ·{' '}
              <button
                type="button"
                onClick={() =>
                  void openSearchResult(
                    {
                      conversationId: item.id,
                      messageId: null,
                      title: summarize(item).title,
                      excerpt: '',
                      archived: Boolean(item.archived),
                    },
                    false,
                  )
                }
              >
                Review {summarize(item).title}
              </button>
            </div>
          ))}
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
                  registerView={registerView}
                  active={activeId === conversation.id}
                  initialView={views.saved(conversation.id)}
                  onConversationChange={updateConversation}
                  focusMessage={
                    activeId === conversation.id ? focusMessage : undefined
                  }
                  providers={providers}
                  preferences={preferences}
                  providersRevision={providersRevision}
                  allowModelSelection
                  headerStart={
                    activeId === conversation.id ? historyButton : undefined
                  }
                  manageProviders={
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => providerSettings.current?.open()}
                    >
                      Manage AI providers
                    </button>
                  }
                  onManageConnectedTools={() =>
                    mcpPanels.current.get(conversation.id)?.open()
                  }
                  chatOptions={(toolTrigger, responseDetails) => (
                    <>
                      <OptionsGroup label="Conversation">
                        <HistoryActions
                          key={`history-${conversation.id}`}
                          client={client}
                          conversation={conversation}
                          onChange={(snapshot) => {
                            updateConversation(snapshot);
                            refreshHistory();
                          }}
                          projects={projectList}
                        />
                        <ContextControls
                          key={`context-${conversation.id}`}
                          client={client}
                          conversation={conversation}
                          onChange={updateConversation}
                        />
                        {responseDetails}
                      </OptionsGroup>
                      <OptionsGroup label="Sources & tools">
                        <WebSearch
                          key={`web-search-${conversation.id}`}
                          client={client}
                          conversation={conversation}
                          onChange={updateConversation}
                        />
                        <Documents
                          key={`documents-${conversation.id}`}
                          client={client}
                          conversation={conversation}
                          onChange={updateConversation}
                        />
                        {toolTrigger}
                        <McpPanel
                          ref={(handle) => {
                            if (handle)
                              mcpPanels.current.set(conversation.id, handle);
                            else mcpPanels.current.delete(conversation.id);
                          }}
                          key={`mcp-${conversation.id}`}
                          client={client}
                          conversation={conversation}
                          onChange={updateConversation}
                          canManage={canManageProviders}
                        />
                      </OptionsGroup>
                    </>
                  )}
                  project={projectList?.find(
                    (project) => project.id === conversation.projectId,
                  )}
                />
              </div>
            ))}
          {!activeId && (
            <>
              <header className="chat-toolbar">{historyButton}</header>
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
            </>
          )}
        </div>
        {error && (
          <div role="alert" className="error-message">
            <p>{error}</p>
            {error === capacityError && blockedNavigation && (
              <>
                <details>
                  <summary>Review activity</summary>
                  <ul>
                    {views.attention().map(({ id, reason }) => {
                      const conversation = conversations.find(
                        (item) => item.id === id,
                      );
                      const title = conversation
                        ? summarize(conversation).title
                        : 'Chat';
                      return (
                        <li key={id}>
                          <button
                            type="button"
                            onClick={() =>
                              void openSearchResult(
                                {
                                  conversationId: id,
                                  messageId: null,
                                  title,
                                  excerpt: '',
                                  archived: Boolean(conversation?.archived),
                                },
                                false,
                              )
                            }
                          >
                            {title} · {reason}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </details>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (blockedNavigation === 'new') void createConversation();
                    else
                      void openSearchResult(
                        blockedNavigation.result,
                        blockedNavigation.fromSearch,
                      );
                  }}
                >
                  Try again
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBlockedNavigation(null);
                    setError('');
                  }}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        )}
        <p className="chat-disclaimer">
          AI can make mistakes. Check important information.
        </p>
      </div>
    </section>
  );
}
