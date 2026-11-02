import {
  OptionsMenu,
  OptionsGroup,
  LauncherButton,
} from '../../components/options-menu';
import { ImageAccounting } from './vision-images';
import { UiIcon } from '../../components/ui-icon';
import { ResponseDetails } from './response-details';
import {
  createContext,
  useContext,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useId,
  useSyncExternalStore,
  type SubmitEvent,
} from 'react';
import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  ComposerPrimitive,
  MessagePrimitive,
  MessageNotSentError,
  ThreadPrimitive,
  useExternalStoreRuntime,
  useAuiState,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import { ChatApiError, createChatClient } from '../../api/chat';
import { ChatStore } from './chat-store';
import { chatViewProtection, type ChatViewState } from './chat-view-cache';
import {
  useChatViewRetention,
  type RegisterChatView,
} from './use-chat-view-retention';
import { createDraftPersistence } from '../../platform/drafts';
import {
  readSpikeConversation,
  saveSpikeConversation,
} from '../../platform/spike-session';
import type { ChatMessage, Conversation } from '../../../shared/chat';
import type { ModelCatalog } from '../../../shared/models';
import type { ProviderSummary } from '../../../shared/providers';
import './chat.css';
import './workspace-dialogs.css';
import './workspace-layout.css';
import { ModelPicker } from './model-picker';
import { ModelInfo } from './model-info';
import { ModelTools, type ModelToolsClient } from './model-tools';
import { isToolModelReady } from './model-tools-ready';
import { modelPreferenceKey } from '../../platform/model-preferences';
import { ProviderReasoning } from './provider-reasoning';
import { AnswerSources } from './answer-sources';
import type { MessageEvidence } from '../../../shared/evidence';
import { useAppearance } from '../appearance/appearance-store';

export function SpikeChat({
  serverUrl,
  serverId,
}: {
  serverUrl: string;
  serverId: string;
}) {
  const [token, setToken] = useState('');
  const [session, setSession] = useState<{
    client: ReturnType<typeof createChatClient>;
    initial: Conversation;
  } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function unlock(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !lifetime.current) return;
    const signal = lifetime.current.signal;
    setBusy(true);
    setError('');
    const client = createChatClient(serverUrl, token.trim());
    try {
      const previous = readSpikeConversation(serverUrl, serverId);
      let initial: Conversation;
      try {
        initial = previous
          ? await client.get(previous, signal)
          : await client.create(signal);
      } catch (error) {
        if (!(error instanceof ChatApiError) || error.status !== 404)
          throw error;
        initial = await client.create(signal);
      }
      if (signal.aborted) return;
      saveSpikeConversation(serverUrl, serverId, initial.id);
      setSession({ client, initial });
      setToken('');
    } catch (error) {
      if (!signal.aborted)
        setError(error instanceof Error ? error.message : 'Connection failed.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function startNew() {
    if (!session || busy || !lifetime.current) return;
    const signal = lifetime.current.signal;
    setBusy(true);
    setError('');
    try {
      const initial = await session.client.create(signal);
      if (signal.aborted) return;
      saveSpikeConversation(serverUrl, serverId, initial.id);
      setSession({ client: session.client, initial });
      setConfirmNew(false);
    } catch (error) {
      if (!signal.aborted)
        setError(
          error instanceof Error
            ? error.message
            : 'Could not start a new chat.',
        );
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <section className="spike-chat" aria-label="Streaming spike">
      <h2>Streaming spike</h2>
      <p className="field-help">
        Text-only, single-operator test. Conversations live in server memory and
        are lost on restart. This is not the account system.
      </p>
      {session ? (
        <>
          <ChatSession
            key={session.initial.id}
            client={session.client}
            initial={session.initial}
          />
          {confirmNew ? (
            <div>
              <p className="field-help">
                Leave this chat and any unsent draft? A running response may
                continue on the server. This spike has no history browser.
              </p>
              <div className="chat-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void startNew();
                  }}
                >
                  Start new chat
                </button>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => setConfirmNew(false)}
                >
                  Keep this chat
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="text-button"
              onClick={() => setConfirmNew(true)}
            >
              New chat
            </button>
          )}
        </>
      ) : (
        <form onSubmit={unlock}>
          {new URL(serverUrl).protocol === 'http:' && (
            <p className="field-help">
              HTTP sends the access token and chat unencrypted to this server.
              Use it only on a trusted local connection; use HTTPS for remote
              access.
            </p>
          )}
          <label htmlFor="spike-token">Spike access token</label>
          <div className="connection-controls">
            <input
              id="spike-token"
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              required
            />
            <button disabled={busy || !token.trim()} type="submit">
              {busy ? 'Connecting…' : 'Open chat'}
            </button>
          </div>
          <p className="field-help">
            Use CHAT_SPIKE_TOKEN from your server configuration. It stays in
            memory; provider credentials never enter the browser.
          </p>
        </form>
      )}
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </section>
  );
}

const LatestEditContext = createContext<{
  id?: string | undefined;
  disabled: boolean;
  start: () => void;
} | null>(null);
function MessageCopy() {
  const id = useAuiState((state) => state.message.id);
  const latest = useContext(LatestEditContext);
  const text = useAuiState((state) =>
    state.message.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n'),
  );
  return (
    <ActionBarPrimitive.Root className="message-actions">
      <CopyText text={text} label="Copy message" iconOnly />
      {latest?.id === id && (
        <button
          type="button"
          className="icon-button"
          aria-label="Edit last message"
          title="Edit last message"
          disabled={latest.disabled}
          onClick={latest.start}
        >
          <UiIcon name="edit" size={16} />
        </button>
      )}
    </ActionBarPrimitive.Root>
  );
}

function UserMessage() {
  const id = useAuiState((state) => state.message.id);
  return (
    <MessagePrimitive.Root
      id={`message-${id}`}
      tabIndex={-1}
      className="chat-message user-message"
    >
      <span className="message-label sr-only">You</span>
      <div className="user-message-content">
        <MessagePrimitive.Parts />
      </div>
      <MessageCopy />
    </MessagePrimitive.Root>
  );
}
function AssistantMessage() {
  const id = useAuiState((state) => state.message.id);
  const evidence = useAuiState(
    (state) => state.message.metadata.custom.evidence,
  ) as MessageEvidence | undefined;
  return (
    <MessagePrimitive.Root
      id={`message-${id}`}
      tabIndex={-1}
      className="chat-message assistant-message"
    >
      <span className="message-label sr-only">Assistant</span>
      <AnswerSources evidence={evidence}>
        <MessagePrimitive.Parts
          components={{ Text: RichText, Reasoning: ProviderReasoning }}
        />
      </AnswerSources>
      <MessageCopy />
    </MessagePrimitive.Root>
  );
}

import type { Project } from '../../../shared/projects';
import { resolveDefaults, type Preferences } from '../../../shared/context';
import { RichText, CopyText } from './rich-text';

export function ChatSession({
  client,
  initial,
  onConversationChange,
  onSessionProtectionChange,
  providers,
  providersRevision = 0,
  focusMessage,
  allowModelSelection = false,
  project,
  preferences,
  draftScope,
  headerStart,
  chatOptions,
  manageProviders,
  onManageConnectedTools,
  initialView,
  registerView,
  active = true,
}: {
  active?: boolean;
  initialView?: ChatViewState | undefined;
  registerView?: RegisterChatView | undefined;
  headerStart?: ReactNode;
  chatOptions?:
    ReactNode | ((tools: ReactNode, responseDetails: ReactNode) => ReactNode);
  manageProviders?: ReactNode;
  onManageConnectedTools?: (() => void) | undefined;
  draftScope?: Parameters<typeof createDraftPersistence>[0];
  client: ReturnType<typeof createChatClient> & Partial<ModelToolsClient>;
  initial: Conversation;
  onConversationChange?: (conversation: Conversation) => void;
  onSessionProtectionChange?: (id: string, protectedSession: boolean) => void;
  providers?: ProviderSummary[] | undefined;
  providersRevision?: number;
  focusMessage?: { id: string; request: number } | undefined;
  allowModelSelection?: boolean;
  project?: Project | undefined;
  preferences?: Preferences | undefined;
}) {
  const [store] = useState(
    () =>
      new ChatStore(
        client,
        initial,
        draftScope ? createDraftPersistence(draftScope) : undefined,
      ),
  );
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  useEffect(() => {
    store.adoptSnapshot(initial);
  }, [store, initial]);
  useEffect(() => {
    if (!focusMessage) return;
    const frame = requestAnimationFrame(() => {
      const element = document.getElementById(`message-${focusMessage.id}`);
      element?.scrollIntoView({ block: 'center' });
      element?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusMessage]);
  const { conversation, busy, disconnected, pending } = state;
  const [toolsBusy, setToolsBusy] = useState(false);
  const [toolsNeedAttention, setToolsNeedAttention] = useState(false);
  const edit = state.edit;
  const setEdit = store.setEdit;
  const [modelOverride, setModelOverride] = useState<string | null>(
    () => initialView?.modelOverride ?? null,
  );
  const [providerOverride, setProviderOverride] = useState<string | null>(
    () => initialView?.providerOverride ?? null,
  );
  const retainedViewport = useChatViewRetention({
    active,
    store,
    initialView,
    registerView,
    modelOverride,
    providerOverride,
    toolsNeedAttention: toolsBusy || toolsNeedAttention,
    hasSearchTarget: Boolean(focusMessage),
  });
  const providerId = providerOverride ?? conversation.run?.providerId ?? '';
  const provider = providers?.find((item) => item.id === providerId);
  const missingProvider = Boolean(providerId && providers && !provider);
  const [discovery, setDiscovery] = useState<{
    providerId: string;
    catalog?: ModelCatalog;
    error?: string;
  }>();
  const modelCatalog =
    discovery?.providerId === providerId ? discovery.catalog : undefined;
  const modelDiscoveryError =
    discovery?.providerId === providerId ? discovery.error : undefined;
  useEffect(() => {
    if (!allowModelSelection) return;
    const controller = new AbortController();
    void client
      .models(controller.signal, providerId || undefined)
      .then((catalog) => {
        if (!controller.signal.aborted) setDiscovery({ providerId, catalog });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setDiscovery({
            providerId,
            error:
              'Discovery unavailable. Configure a connection or enter a model ID. Blank uses the project model default, then the selected connection’s default.',
          });
      });
    return () => controller.abort();
  }, [client, providerId, providersRevision, allowModelSelection]);
  const model =
    modelOverride ??
    ((conversation.run?.providerId ?? '') === providerId
      ? conversation.run?.model
      : undefined) ??
    (conversation.settings?.model || undefined) ??
    (project?.model || undefined) ??
    (preferences?.model || undefined) ??
    provider?.model ??
    modelCatalog?.defaultModel ??
    '';
  const modelSwitcher = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function closeOnOutsidePointer(event: PointerEvent) {
      const details = modelSwitcher.current;
      if (!details?.open || document.querySelector('dialog:modal')) return;
      if (event.target instanceof Node && !details.contains(event.target)) {
        const restoreFocus = details.contains(document.activeElement);
        details.open = false;
        if (restoreFocus) details.querySelector('summary')?.focus();
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      const details = modelSwitcher.current;
      if (
        event.key !== 'Escape' ||
        !details?.open ||
        event.defaultPrevented ||
        document.querySelector('dialog:modal')
      )
        return;
      event.preventDefault();
      details.open = false;
      details.querySelector('summary')?.focus();
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, []);
  const modelOptionsId = useId();
  const modelMetadata = modelCatalog?.models.find((item) => item.id === model);
  // Leave provider fallback resolution to the server when defaults have not loaded.
  const selectedModel = allowModelSelection
    ? (modelOverride ??
      ((conversation.run?.providerId ?? '') === providerId
        ? conversation.run?.model
        : undefined) ??
      (conversation.settings?.model ||
        project?.model ||
        preferences?.model ||
        undefined))
    : undefined;
  useEffect(() => {
    void store.connect();
    return store.close;
  }, [store]);
  useEffect(() => {
    onConversationChange?.(conversation);
  }, [conversation, onConversationChange]);
  const running = conversation.run?.status === 'running';
  const protectedSession =
    chatViewProtection(state, toolsBusy || toolsNeedAttention) !== undefined;
  useEffect(() => {
    onSessionProtectionChange?.(conversation.id, protectedSession);
  }, [conversation.id, protectedSession, onSessionProtectionChange]);
  const blocked =
    busy || toolsBusy || disconnected || Boolean(pending) || missingProvider;
  const effectiveModelContextWindow = resolveDefaults(
    preferences ?? { instructions: '', model: '' },
    project,
    conversation.settings,
  ).parameters?.contextWindow;
  const toolModelReady = isToolModelReady(
    provider,
    model,
    modelMetadata,
    effectiveModelContextWindow,
  );
  const awaitingToolApproval = conversation.run?.toolCalls?.some(
    (call) => call.status === 'awaiting-approval',
  );
  const { reducedMotion } = useAppearance();
  const runtime = useExternalStoreRuntime<ChatMessage>({
    messages: conversation.messages,
    isRunning: running,
    isSendDisabled: blocked || edit !== null,
    convertMessage: (message): ThreadMessageLike => ({
      id: message.id,
      role: message.role,
      metadata: { custom: { evidence: message.evidence } },
      content: [
        ...(message.role === 'assistant' && message.reasoning
          ? [{ type: 'reasoning' as const, text: message.reasoning }]
          : []),
        {
          type: 'text',
          text: message.outdated
            ? `[Previous answer — excluded from model context]\n\n${message.text}`
            : message.text,
        },
      ],
    }),
    onNew: async (message) => {
      const text = message.content
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('\n');
      const sent = await store.submit(
        'send',
        text,
        selectedModel,
        providerId || undefined,
      );
      // Only confirmed rejections return to the composer. Ambiguous submissions
      // retain their payload/id in the explicit retry panel to prevent duplicates.
      if (!sent && !store.getSnapshot().pending)
        throw new MessageNotSentError();
    },
    onCancel: store.stop,
    // No setMessages/onReload: no client-owned history, branches, or regeneration.
  });
  useEffect(() => {
    const composer = runtime.thread.composer;
    composer.setText(store.getSnapshot().draft);
    return composer.subscribe(() => {
      const text = composer.getState().text;
      if (text !== store.getSnapshot().draft) store.setDraft(text);
    });
  }, [runtime, store]);
  const lastUser = conversation.messages.findLast(
    (message) => message.role === 'user',
  );
  const staleEdit = Boolean(
    edit &&
    (edit.messageId !== lastUser?.id || edit.originalText !== lastUser.text),
  );
  async function saveEdit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      edit !== null &&
      !staleEdit &&
      (await store.submit(
        'edit',
        edit.text,
        selectedModel,
        providerId || undefined,
      ))
    )
      setEdit(null);
  }

  const renderHeader = (toolTrigger?: ReactNode) => (
    <header className="chat-toolbar">
      {headerStart}
      {allowModelSelection && (
        <details className="model-switcher" ref={modelSwitcher}>
          <summary
            role="button"
            aria-label="Model and connection"
            title={model || 'Choose a model'}
          >
            <span>
              {modelMetadata?.name ??
                (model.split('/').at(-1) || 'Choose a model')}
            </span>
            <UiIcon name="chevron-down" size={16} />
          </summary>
          <div className="model-picker model-switcher-panel">
            <label htmlFor={`${modelOptionsId}-provider`}>Connection</label>
            <select
              id={`${modelOptionsId}-provider`}
              value={providerId}
              disabled={busy || running || Boolean(pending)}
              onChange={(event) => {
                setProviderOverride(event.target.value);
                setModelOverride(
                  event.target.value
                    ? (providers?.find((item) => item.id === event.target.value)
                        ?.model ?? '')
                    : null,
                );
              }}
            >
              <option value="">Server default (if configured)</option>
              {providerId && !provider && (
                <option value={providerId}>
                  {providers
                    ? 'Unavailable saved connection'
                    : 'Saved connection (details not loaded)'}
                </option>
              )}
              {providers?.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.scope}
                </option>
              ))}
            </select>
            <ModelPicker
              key={
                draftScope
                  ? modelPreferenceKey({ ...draftScope, providerId })
                  : providerId
              }
              scope={draftScope ? { ...draftScope, providerId } : undefined}
              model={model}
              onChange={setModelOverride}
              catalog={modelCatalog}
              disabled={busy || running || Boolean(pending)}
            />
            <ModelInfo model={modelMetadata} />
            {manageProviders}
            {(modelCatalog?.discoveryWarning || modelDiscoveryError) && (
              <p className="field-help">
                {modelCatalog?.discoveryWarning || modelDiscoveryError}
              </p>
            )}
          </div>
        </details>
      )}
      <OptionsMenu label="Chat options">
        {typeof chatOptions === 'function' ? (
          chatOptions(
            toolTrigger,
            <ResponseDetails conversation={conversation} project={project} />,
          )
        ) : (
          <>
            <OptionsGroup label="Conversation">
              {chatOptions}
              <ResponseDetails conversation={conversation} project={project} />
            </OptionsGroup>
            {toolTrigger && (
              <OptionsGroup label="Tools">{toolTrigger}</OptionsGroup>
            )}
          </>
        )}
        <OptionsGroup label="Draft">
          {state.draft && edit === null && (
            <LauncherButton
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    'Clear this saved draft? This cannot be undone.',
                  )
                )
                  runtime.thread.composer.setText('');
              }}
            >
              Clear draft…
            </LauncherButton>
          )}
          {draftScope && (
            <details>
              <summary>About drafts</summary>
              <p>
                Drafts stay on this browser, scoped to this server and account.
                They are not encrypted; use a private browser profile on shared
                devices.
              </p>
            </details>
          )}
        </OptionsGroup>
      </OptionsMenu>
    </header>
  );
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <LatestEditContext.Provider
        value={{
          id: !running && edit === null ? lastUser?.id : undefined,
          disabled: blocked,
          start: () => {
            if (!lastUser || running || blocked || edit !== null) return;
            setEdit({
              text: lastUser.text,
              messageId: lastUser.id,
              originalText: lastUser.text,
            });
          },
        }}
      >
        <ThreadPrimitive.Root
          className="chat-thread"
          data-conversation-id={conversation.id}
        >
          {client.getModelToolCatalog &&
          client.setToolPolicy &&
          client.approveToolCall ? (
            <ModelTools
              client={{
                get: client.get,
                mcpConnections: client.mcpConnections,
                getModelToolCatalog: client.getModelToolCatalog,
                setToolPolicy: client.setToolPolicy,
                approveToolCall: client.approveToolCall,
              }}
              state={conversation}
              onUpdate={store.adoptSnapshot}
              disabled={busy || disconnected || Boolean(pending)}
              modelReady={toolModelReady}
              modelLabel={`${provider?.name ?? 'No explicit saved connection'} · ${model || 'unknown model'}`}
              onBusyChange={setToolsBusy}
              onProtectionChange={setToolsNeedAttention}
              children={renderHeader}
              onManageConnectedTools={onManageConnectedTools}
            />
          ) : (
            renderHeader()
          )}

          <div
            className={
              disconnected || busy || running ? 'thread-status' : 'sr-only'
            }
          >
            <span role="status" aria-label="Generation status">
              {disconnected
                ? 'Disconnected'
                : busy
                  ? 'Working'
                  : running
                    ? awaitingToolApproval
                      ? 'Waiting for tool approval'
                      : conversation.run?.reasoning
                        ? 'Receiving reasoning'
                        : 'Generating'
                    : conversation.run?.status === 'failed'
                      ? 'Failed'
                      : conversation.run?.status === 'cancelled'
                        ? 'Stopped'
                        : 'Ready'}
            </span>
            {disconnected && (
              <button
                type="button"
                className="text-button"
                onClick={() => void store.connect()}
                disabled={busy}
              >
                Reconnect
              </button>
            )}
          </div>
          {missingProvider && (
            <p role="alert" className="error-message">
              This connection was removed or is no longer accessible. Choose
              another connection before sending.
            </p>
          )}
          {!!conversation.imageSources?.length && (
            <div className="field-help" aria-label="Selected vision images">
              <ImageAccounting sources={conversation.imageSources} />
              {(!providerId ||
                !provider ||
                modelMetadata?.capabilities?.imageInput !== true) && (
                <p role="alert">
                  Images require an explicit saved connection and declared image
                  support for the exact selected model. Choose a supported model
                  or clear selected images in Documents. Unknown or unsupported
                  image capability cannot send images; there is no text-only
                  fallback.
                </p>
              )}
            </div>
          )}
          {conversation.toolPolicy?.enabled && !toolModelReady && (
            <p role="alert" className="field-help">
              This chat’s tool policy is enabled, but this exact model’s tool
              calling support or context limit is unknown or unsupported. Choose
              a supported saved connection/model or disable tools before
              sending. The server will reject unsupported tool-enabled sends;
              there is no fallback.
            </p>
          )}
          <ThreadPrimitive.Viewport
            {...retainedViewport}
            className={`chat-viewport${conversation.messages.length === 0 ? ' chat-viewport-empty' : ''}`}
          >
            {conversation.messages.length === 0 && (
              <div className="chat-welcome">
                <h1>What can I help with?</h1>
                <p>
                  Ask a question, explore an idea, or work through a problem.
                </p>
              </div>
            )}
            <div className="thread-messages">
              <ThreadPrimitive.Messages
                components={{ UserMessage, AssistantMessage }}
              />
              {conversation.run?.reasoning && (
                <section aria-label="Pending provider reasoning">
                  <ProviderReasoning
                    text={conversation.run.reasoning}
                    label="Provider reasoning (no answer yet)"
                  />
                </section>
              )}
            </div>
            <ThreadPrimitive.ViewportFooter className="thread-viewport-footer">
              <ThreadPrimitive.ScrollToBottom
                className="icon-button thread-scroll-to-bottom"
                aria-label="Jump to latest"
                title="Jump to latest"
                behavior={reducedMotion ? 'instant' : 'auto'}
              >
                <UiIcon name="arrow-down" size={18} />
              </ThreadPrimitive.ScrollToBottom>
              <div className="thread-safety-controls">
                {conversation.run?.awaitingFirstToken &&
                  conversation.run.replacesResponse && (
                    <p className="field-help">
                      The previous answer is shown until replacement answer text
                      arrives. It does not answer the edited message.
                    </p>
                  )}
                {conversation.run?.error && (
                  <p role="alert" className="error-message">
                    {conversation.run.error}
                  </p>
                )}
                {conversation.run?.finishReason === 'length' && (
                  <p className="field-help">
                    The response reached the spike output limit.
                  </p>
                )}
                {state.error && (
                  <p role="alert" className="error-message">
                    {state.error}
                  </p>
                )}
                {pending && !busy && (
                  <div className="pending-command">
                    <p>
                      A submission is retained for safe retry and may already
                      have completed. Retrying uses the same request ID. Inspect
                      the transcript before dismissing it or sending again.
                    </p>
                    {'text' in pending && (
                      <>
                        <pre>{pending.text}</pre>
                        <CopyText
                          text={pending.text}
                          label="Copy retained submission"
                        />
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          window.confirm(
                            'The remote action may already have completed. Dismissing removes its retry ID from this browser, not its server result. Check the transcript before sending again.',
                          )
                        )
                          store.dismissSubmission();
                      }}
                    >
                      Dismiss retained submission
                    </button>
                    <button
                      disabled={disconnected}
                      onClick={() => {
                        void store.retrySubmission();
                      }}
                    >
                      Retry submission
                    </button>
                  </div>
                )}
                <div className="chat-actions">
                  {!running && conversation.run?.status === 'failed' && (
                    <button
                      type="button"
                      disabled={blocked}
                      onClick={() => {
                        void store.submit(
                          'retry',
                          undefined,
                          selectedModel,
                          providerId || undefined,
                        );
                      }}
                    >
                      Retry failed response
                    </button>
                  )}
                </div>
                {state.draftError && (
                  <p role="alert" className="error-message">
                    {state.draftError}
                  </p>
                )}
                {staleEdit && (
                  <p role="alert">
                    The message changed while this edit was saved. Copy your
                    draft before cancelling; start a new edit from the current
                    message.
                  </p>
                )}
              </div>
              {edit !== null ? (
                <form onSubmit={saveEdit} className="chat-composer">
                  <label htmlFor="edit-message">Edit last message</label>
                  <textarea
                    id="edit-message"
                    autoFocus
                    value={edit.text}
                    onChange={(event) =>
                      setEdit({ ...edit, text: event.target.value })
                    }
                    maxLength={8_000}
                    required
                  />
                  <div className="chat-actions">
                    <button
                      disabled={
                        blocked || running || staleEdit || !edit.text.trim()
                      }
                    >
                      Save and send
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setEdit(null)}
                    >
                      Cancel edit
                    </button>
                    {running && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void store.stop()}
                      >
                        Stop
                      </button>
                    )}
                  </div>
                </form>
              ) : (
                <ComposerPrimitive.Root className="chat-composer">
                  <ComposerPrimitive.Input
                    aria-label="Message"
                    placeholder="Ask anything…"
                    rows={1}
                    maxLength={8_000}
                  />
                  <div className="composer-actions">
                    {running ? (
                      <ComposerPrimitive.Cancel
                        className="icon-button composer-submit"
                        aria-label="Stop"
                        title="Stop generating"
                        disabled={busy}
                      >
                        <UiIcon name="stop" size={18} />
                      </ComposerPrimitive.Cancel>
                    ) : (
                      <ComposerPrimitive.Send
                        className="icon-button composer-submit"
                        aria-label="Send"
                        title="Send message"
                      >
                        <UiIcon name="arrow-up" size={20} />
                      </ComposerPrimitive.Send>
                    )}
                  </div>
                </ComposerPrimitive.Root>
              )}
            </ThreadPrimitive.ViewportFooter>
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
      </LatestEditContext.Provider>
    </AssistantRuntimeProvider>
  );
}
