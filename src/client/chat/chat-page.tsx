import { AssistantRuntimeProvider } from '@assistant-ui/react';
import { useAISDKRuntime } from '@assistant-ui/ai-sdk';
import { useChat } from '@ai-sdk/react';
import { useQuery } from '@tanstack/react-query';
import { Globe } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import type { ModelRef, Project } from '../../shared/api';
import { ApiError, errorMessage } from '../api/client';
import {
  fetchChat,
  keys,
  useModels,
  useProjects,
  useWebSearchSettings,
} from '../api/queries';
import { ProjectIntro } from '../projects/project-page';
import { recordRecentModel } from '../lib/storage';
import { attachmentAdapter } from './attachments';
import {
  createNewChat,
  getActiveChat,
  onceAccepted,
  openSavedChat,
  type ChatEntry,
} from './chat-store';
import { ModelPicker } from './model-picker';
import { preloadRichMarkdown } from './markdown-loader';
import { defaultModel, findModel } from './models';
import { Thread } from './thread';

/** `/` and `/p/:projectId`: a fresh chat each time the route is visited. */
export function NewChatPage() {
  const { projectId = null } = useParams();
  const { key } = useLocation();
  return <NewChat key={`${key}:${projectId}`} projectId={projectId} />;
}

function NewChat({ projectId }: { projectId: string | null }) {
  const navigate = useNavigate();
  const project = useProjects().data?.find((p) => p.id === projectId);
  const [entry] = useState(() =>
    createNewChat({ model: null, projectId, webSearch: false }),
  );
  // Move to the chat's address once it exists, unless the user has moved on.
  useEffect(
    () => onceAccepted(entry, () => void navigate(`/c/${entry.chat.id}`)),
    [entry, navigate],
  );
  return (
    <ChatView
      entry={entry}
      project={project}
      draftKey={`new:${projectId ?? ''}`}
      empty={
        project ? (
          <ProjectIntro project={project} />
        ) : (
          <h1 className="greeting">How can I help?</h1>
        )
      }
    />
  );
}

/** `/c/:chatId`: an existing chat, possibly with a reply still streaming. */
export function ChatPage() {
  const { chatId = '' } = useParams();
  return <SavedChat key={chatId} chatId={chatId} />;
}

function SavedChat({ chatId }: { chatId: string }) {
  const [active] = useState(() => getActiveChat(chatId));
  // Download the renderer alongside the history so replies paint formatted.
  useEffect(() => preloadRichMarkdown(), []);
  const modelList = useModels().data;
  const saved = useQuery({
    queryKey: keys.chat(chatId),
    queryFn: ({ signal }) => fetchChat(chatId, signal),
    enabled: !active,
    // Render cached history immediately and check for changes on each visit.
    // openSavedChat keeps a live stream authoritative over background results.
    staleTime: 0,
  });
  const project = useProjects().data?.find(
    (p) => p.id === saved.data?.projectId,
  );

  if (
    saved.error &&
    (!saved.data ||
      (saved.error instanceof ApiError && saved.error.status === 404))
  )
    return <div className="page-message">{errorMessage(saved.error)}</div>;
  const entry =
    active ??
    (saved.data && modelList
      ? openSavedChat(
          saved.data,
          defaultModel(modelList, project),
          saved.isFetchedAfterMount,
        )
      : undefined);
  if (!entry) return <div className="page-message muted">Loading…</div>;
  return (
    <ChatView entry={entry} project={project} draftKey={chatId} empty={null} />
  );
}

function ChatView({
  entry,
  project,
  draftKey,
  empty,
}: {
  entry: ChatEntry;
  project: Project | undefined;
  draftKey: string;
  empty: ReactNode;
}) {
  const modelList = useModels().data;
  const models = modelList?.models ?? [];
  const webSearchSettings = useWebSearchSettings().data;
  const [model, setModelState] = useState(entry.options.model);
  const [webSearch, setWebSearchState] = useState(entry.options.webSearch);

  // Pick a default once models load, for chats without a usable model (new
  // chats, or ones whose model has since been removed).
  useEffect(() => {
    if (modelList?.models.length && !findModel(models, model))
      setModel(defaultModel(modelList, project));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [models.length, project]);

  function setModel(next: ModelRef | null) {
    entry.options.model = next;
    setModelState(next);
  }
  function pickModel(next: ModelRef) {
    setModel(next);
    recordRecentModel(next);
  }
  function setWebSearch(next: boolean) {
    entry.options.webSearch = next;
    setWebSearchState(next);
  }

  const chat = useChat({ chat: entry.chat, experimental_throttle: 50 });
  const runtime = useAISDKRuntime(chat, {
    adapters: { attachments: attachmentAdapter },
  });

  const selected = findModel(models, model);
  const canSearch =
    !!webSearchSettings?.provider &&
    webSearchSettings.hasApiKey &&
    selected?.tools !== false;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {/* Errors during a reply show on the reply; this covers failed sends. */}
      {chat.error && chat.messages.at(-1)?.role !== 'assistant' && (
        <div className="chat-banner" role="alert">
          {chat.error.message}
          <button
            type="button"
            className="button"
            onClick={() => chat.clearError()}
          >
            Dismiss
          </button>
        </div>
      )}
      <Thread
        draftKey={draftKey}
        restoredText={chat.error ? entry.rejected : undefined}
        empty={empty}
        composerTools={
          <>
            <ModelPicker value={model} onChange={pickModel} />
            {canSearch && (
              <button
                type="button"
                className={`toggle-button${webSearch ? ' active' : ''}`}
                aria-pressed={webSearch}
                onClick={() => setWebSearch(!webSearch)}
              >
                <Globe size={15} /> Search
              </button>
            )}
          </>
        }
      />
    </AssistantRuntimeProvider>
  );
}
