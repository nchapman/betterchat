import { AssistantRuntimeProvider } from '@assistant-ui/react';
import { useAISDKRuntime } from '@assistant-ui/ai-sdk';
import { useChat } from '@ai-sdk/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from 'react-router';
import type { ModelRef, Project } from '../../shared/api';
import { ApiError, errorMessage } from '../api/client';
import { fetchChat, keys, useModels, useProjects } from '../api/queries';
import { recordRecentModel } from '../lib/storage';
import { Button } from '../ui/button';
import { attachmentAdapter } from './attachments';
import {
  createNewChat,
  getActiveChat,
  onceAccepted,
  openSavedChat,
  type ChatEntry,
} from './chat-store';
import { ModelPicker } from './model-picker';
import { defaultModel, findModel } from './models';
import { Thread } from './thread';

export function NewChatPage() {
  const { key } = useLocation();
  return <NewChat key={key} />;
}

export function NewProjectChatPage() {
  const { key } = useLocation();
  const project = useOutletContext<Project>();
  return <NewChat key={`${key}:${project.id}`} project={project} />;
}

function NewChat({ project }: { project?: Project }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const projectId = project?.id ?? null;
  const [entry] = useState(() => createNewChat({ model: null, projectId }));
  // Move to the chat's address once it exists, unless the user has moved on.
  useEffect(
    () =>
      onceAccepted(entry, () => {
        void client.invalidateQueries({ queryKey: keys.chats() });
        void navigate(`/c/${entry.chat.id}`);
      }),
    [entry, client, navigate],
  );
  return (
    <ChatView
      entry={entry}
      project={project}
      draftKey={`new:${projectId ?? ''}`}
      empty={
        project ? (
          <div className="project-chat-intro">
            <Button asChild variant="ghost" size="sm">
              <Link to={`/p/${project.id}`}>
                <ArrowLeft size={15} aria-hidden="true" /> Back to project
              </Link>
            </Button>
            <h1 className="greeting">New chat in {project.name}</h1>
          </div>
        ) : (
          <h1 className="greeting">What’s on the agenda today?</h1>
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
  const [model, setModelState] = useState(entry.options.model);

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

  const chat = useChat({ chat: entry.chat, throttle: 50 });
  const runtime = useAISDKRuntime(chat, {
    adapters: { attachments: attachmentAdapter },
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {/* Errors during a reply show on the reply; this covers failed sends. */}
      {chat.error && chat.messages.at(-1)?.role !== 'assistant' && (
        <div className="chat-banner" role="alert">
          {chat.error.message}
          <Button variant="secondary" onClick={() => chat.clearError()}>
            Dismiss
          </Button>
        </div>
      )}
      <Thread
        canSend={!!findModel(models, model)}
        draftKey={draftKey}
        restoredText={chat.error ? entry.rejected : undefined}
        empty={empty}
        composerTools={<ModelPicker value={model} onChange={pickModel} />}
      />
    </AssistantRuntimeProvider>
  );
}
