import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { ImageAccounting } from './vision-images';
import { useRef, useState } from 'react';
import type { createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import type {
  ContextUpdate,
  GenerationParameters,
  Preferences,
} from '../../../shared/context';
import { GenerationFields } from './generation-fields';
import { WebSources } from './web-search';
import { DocumentSources } from './documents';
import { McpEvidence } from './mcp';
type Client = ReturnType<typeof createAccountChatClient>;

export function GlobalDefaults({
  client,
  value,
  error,
  onReload,
  onSaved,
}: {
  client: Client;
  value: Preferences | undefined;
  error: string;
  onReload: () => void;
  onSaved: (value: Preferences) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState('');
  async function save(input: Preferences) {
    setBusy(true);
    setFailure('');
    try {
      onSaved(
        await client.savePreferences(input, new AbortController().signal),
      );
      dialog.current?.close();
    } catch (cause) {
      setFailure(
        cause instanceof Error ? cause.message : 'Could not save defaults.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <LauncherButton
        type="button"
        className="text-button"
        onClick={() => dialog.current?.showModal()}
      >
        Default chat settings
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Global defaults"
      >
        <header>
          <h2>Global defaults</h2>
          <button
            aria-label="Close global defaults"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <p>
          Private to your account. Conversation overrides take priority over
          project defaults, then these global defaults. Instructions replace,
          not concatenate. Running responses keep their recorded settings.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setFailure('');
            onReload();
          }}
        >
          Reload defaults
        </button>
        {error && <p role="alert">{error}</p>}
        {value ? (
          <GlobalForm
            key={value.revision}
            value={value}
            busy={busy}
            onSave={(input) => void save(input)}
          />
        ) : (
          <p>Global defaults are not loaded.</p>
        )}
        {failure && (
          <p role="alert" className="error-message">
            {failure}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
function GlobalForm({
  value,
  busy,
  onSave,
}: {
  value: Preferences;
  busy: boolean;
  onSave: (value: Preferences) => void;
}) {
  const [instructions, setInstructions] = useState(value.instructions),
    [model, setModel] = useState(value.model);
  const [parameters, setParameters] = useState(value.parameters);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ ...value, instructions, model, parameters });
      }}
    >
      <fieldset disabled={busy}>
        <legend>Account-wide defaults</legend>
        <label>
          Global instructions
          <textarea
            rows={5}
            maxLength={8000}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </label>
        <label>
          Global model ID
          <input
            maxLength={200}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
        </label>
        <GenerationFields value={parameters} onChange={setParameters} />
        <button type="submit">Save global defaults</button>
      </fieldset>
    </form>
  );
}

export function ContextControls({
  client,
  conversation,
  onChange,
}: {
  client: Client;
  conversation: Conversation;
  onChange: (state: Conversation) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<Conversation>();
  const [preview, setPreview] =
    useState<Awaited<ReturnType<Client['context']>>>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function load() {
    setBusy(true);
    setError('');
    setState(undefined);
    setPreview(undefined);
    try {
      const [latest, context] = await Promise.all([
        client.get(conversation.id, new AbortController().signal),
        client.context(conversation.id, new AbortController().signal),
      ]);
      setState(latest);
      setPreview(context);
      onChange(latest);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Context unavailable.');
    } finally {
      setBusy(false);
    }
  }
  async function update(changes: Omit<ContextUpdate, 'revision'>) {
    if (!state) return;
    setBusy(true);
    setError('');
    try {
      const saved = await client.updateContext(
        state.id,
        { revision: state.revision, ...changes },
        new AbortController().signal,
      );
      setState(saved);
      onChange(saved);
      setPreview(undefined);
      try {
        setPreview(
          await client.context(state.id, new AbortController().signal),
        );
      } catch {
        setError(
          'Saved, but the context preview could not reload. Reload context to inspect the current settings.',
        );
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Context update failed. Reload context before retrying.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <LauncherButton
        aria-label="Instructions & context"
        type="button"
        className="text-button"
        onClick={() => {
          dialog.current?.showModal();
          void load();
        }}
      >
        Instructions & context
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Context and instructions"
      >
        <header>
          <h2>Context and instructions</h2>
          <button
            aria-label="Close context"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <button type="button" disabled={busy} onClick={() => void load()}>
          Reload context
        </button>
        <p>
          Current server context, before the composer draft. Instructions:
          conversation override → nonempty project instructions → global
          instructions. Empty conversation overrides intentionally clear
          inherited instructions. Model picker selections take priority over
          saved defaults.
        </p>
        {preview && (
          <section
            aria-label="Active context preview"
            className="project-context"
          >
            <p>Instruction source: {preview.context.instructionSource}</p>
            <pre>{preview.instructions || 'No custom instructions.'}</pre>
            <p>
              Estimated input: {preview.context.estimatedInputTokens} tokens.
              Total includes the image reserve; the UTF-8 byte heuristic
              estimates text only. Output budget:{' '}
              {preview.parameters.maxOutputTokens ?? 2048}. Context limit:{' '}
              {preview.parameters.contextWindow ?? 'unknown'}.
            </p>
            <ImageAccounting
              sources={preview.context.imageSources}
              reserve={preview.context.estimatedImageTokens}
            />
            <p>
              UTF-8 bytes ÷ 4 plus message overhead is an estimate, not measured
              usage. Unknown model limits are never guessed.
            </p>
            {preview.parameters.contextWindow &&
              preview.context.estimatedInputTokens +
                (preview.parameters.maxOutputTokens ?? 2048) >
                preview.parameters.contextWindow && (
                <p role="alert">
                  Estimated context exceeds the configured limit. Compact or
                  adjust the budget before sending.
                </p>
              )}
            {preview.context.mcpContext && (
              <McpEvidence value={preview.context.mcpContext} />
            )}
            {preview.context.documentSources && (
              <DocumentSources value={preview.context.documentSources} />
            )}
            {preview.context.webSources && (
              <WebSources value={preview.context.webSources} />
            )}
            <details>
              <summary>
                Included messages ({preview.context.messageIds.length})
              </summary>
              {preview.context.compaction && (
                <pre>Earlier summary: {preview.context.compaction.summary}</pre>
              )}
              {preview.context.messageIds.map((id) => {
                const message = state?.messages.find((item) => item.id === id);
                return (
                  <pre key={id}>
                    {message?.role}: {message?.text}
                  </pre>
                );
              })}
            </details>
          </section>
        )}
        {state && (
          <ContextForm
            key={state.revision}
            state={state}
            busy={busy || conversation.run?.status === 'running'}
            onSave={(changes) => void update(changes)}
          />
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
function ContextForm({
  state,
  busy,
  onSave,
}: {
  state: Conversation;
  busy: boolean;
  onSave: (changes: Omit<ContextUpdate, 'revision'>) => void;
}) {
  const [override, setOverride] = useState(
    state.settings?.instructions !== undefined,
  );
  const [instructions, setInstructions] = useState(
    state.settings?.instructions ?? '',
  );
  const [model, setModel] = useState(state.settings?.model ?? '');
  const [parameters, setParameters] = useState<GenerationParameters>(
    state.settings?.parameters ?? {},
  );
  const retained = state.messages
    .filter((message) => message.role === 'user' && !message.outdated)
    .slice(1);
  const [boundary, setBoundary] = useState(
    state.compaction?.fromMessageId ?? retained.at(-1)?.id ?? '',
  );
  const [summary, setSummary] = useState(state.compaction?.summary ?? '');
  const [confirmed, setConfirmed] = useState(false);
  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave({
            settings: {
              ...(override ? { instructions } : {}),
              model,
              parameters,
            },
          });
        }}
      >
        <fieldset disabled={busy}>
          <legend>Conversation overrides</legend>
          <label>
            <input
              type="checkbox"
              checked={override}
              onChange={(event) => setOverride(event.target.checked)}
            />
            Override inherited instructions
          </label>
          <label>
            Conversation instructions
            <textarea
              rows={4}
              maxLength={8000}
              disabled={!override}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
          <label>
            Conversation model default
            <input
              maxLength={200}
              value={model}
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
          <GenerationFields value={parameters} onChange={setParameters} />
          <button type="submit">Save conversation settings</button>
        </fieldset>
      </form>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave({ compaction: { fromMessageId: boundary, summary } });
        }}
      >
        <fieldset disabled={busy}>
          <legend>Explicit context compaction</legend>
          <p>
            Write a summary of earlier messages to replace them in future model
            requests. This never changes the visible transcript. Summaries can
            lose detail; review them before approving. The latest user message
            remains editable.
          </p>
          <label>
            Retain context from
            <select
              value={boundary}
              onChange={(event) => setBoundary(event.target.value)}
            >
              <option value="">Choose a later user message</option>
              {retained.map((message) => (
                <option key={message.id} value={message.id}>
                  {message.text.slice(0, 80)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Earlier context summary
            <textarea
              rows={5}
              maxLength={8000}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            Replace earlier model context with this summary; keep the
            transcript.
          </label>
          <button
            type="submit"
            disabled={!boundary || !summary.trim() || !confirmed}
          >
            Apply compaction
          </button>
          {state.compaction && (
            <button type="button" onClick={() => onSave({ compaction: null })}>
              Restore full context
            </button>
          )}
        </fieldset>
      </form>
    </>
  );
}
