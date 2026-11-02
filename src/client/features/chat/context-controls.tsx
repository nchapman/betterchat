import { DialogSections } from '../../components/dialog-sections';
import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { ImageAccounting } from './vision-images';
import { useRef, useState, type ReactNode } from 'react';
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
          <h2>Default chat settings</h2>
          <button
            aria-label="Close global defaults"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <p className="settings-meta">Private to your account.</p>
        <p className="settings-notice">
          Chat overrides project; project overrides account defaults. Running
          responses keep their recorded settings.
        </p>
        <div className="settings-toolbar">
          <button
            className="text-button"
            type="button"
            disabled={busy}
            onClick={() => {
              setFailure('');
              onReload();
            }}
          >
            Reload defaults
          </button>
        </div>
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
        <legend className="sr-only">Account-wide defaults</legend>
        <section className="settings-section">
          <h3>Instructions</h3>
          <label>
            Global instructions
            <textarea
              rows={5}
              maxLength={8000}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
          <p className="field-help">
            Chat and project instructions replace these defaults rather than
            adding to them.
          </p>
        </section>
        <details className="settings-disclosure">
          <summary>Model &amp; generation</summary>
          <label>
            Global model ID
            <input
              maxLength={200}
              value={model}
              onChange={(event) => setModel(event.target.value)}
            />
          </label>
          <p className="field-help">
            Optional. Model picker selections take priority over saved defaults.
          </p>
          <GenerationFields value={parameters} onChange={setParameters} />
        </details>
        <div className="settings-form-actions">
          <button type="submit">Save global defaults</button>
        </div>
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
  const [section, setSection] = useState('instructions');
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
          setSection('instructions');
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
          <h2>Instructions &amp; context</h2>
          <button
            aria-label="Close context"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        {state && (
          <ContextForm
            key={state.revision}
            state={state}
            section={section}
            onSection={setSection}
            preview={
              <>
                <div className="settings-toolbar">
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => void load()}
                  >
                    Reload context
                  </button>
                </div>
                {preview && (
                  <section
                    aria-label="Active context preview"
                    className="project-context settings-section"
                  >
                    <h3>Active context preview</h3>
                    <p className="settings-meta">
                      Current server context, before the composer draft.
                    </p>
                    <p>
                      Instruction source: {preview.context.instructionSource}
                    </p>
                    <pre>
                      {preview.instructions || 'No custom instructions.'}
                    </pre>
                    <dl className="settings-meta">
                      <dt>Estimated input</dt>
                      <dd>
                        {preview.context.estimatedInputTokens} tokens, including
                        image reserve
                      </dd>
                      <dt>Output budget</dt>
                      <dd>
                        {preview.parameters.maxOutputTokens ?? 2048} tokens
                      </dd>
                      <dt>Configured context limit</dt>
                      <dd>{preview.parameters.contextWindow ?? 'unknown'}</dd>
                    </dl>
                    <ImageAccounting
                      sources={preview.context.imageSources}
                      reserve={preview.context.estimatedImageTokens}
                    />
                    <p className="field-help">
                      The UTF-8 byte heuristic estimates text only. UTF-8 bytes
                      ÷ 4 plus message overhead is an estimate, not measured
                      usage. Unknown model limits are never guessed.
                    </p>
                    {preview.parameters.contextWindow &&
                      preview.context.estimatedInputTokens +
                        (preview.parameters.maxOutputTokens ?? 2048) >
                        preview.parameters.contextWindow && (
                        <p role="alert">
                          Estimated context exceeds the configured limit.
                          Compact or adjust the budget before sending.
                        </p>
                      )}
                    {preview.context.mcpContext && (
                      <McpEvidence value={preview.context.mcpContext} />
                    )}
                    {preview.context.documentSources && (
                      <DocumentSources
                        value={preview.context.documentSources}
                      />
                    )}
                    {preview.context.webSources && (
                      <WebSources value={preview.context.webSources} />
                    )}
                    <details className="settings-disclosure">
                      <summary>
                        Included messages ({preview.context.messageIds.length})
                      </summary>
                      {preview.context.compaction && (
                        <pre>
                          Earlier summary: {preview.context.compaction.summary}
                        </pre>
                      )}
                      {preview.context.messageIds.map((id) => {
                        const message = state?.messages.find(
                          (item) => item.id === id,
                        );
                        return (
                          <pre key={id}>
                            {message?.role}: {message?.text}
                          </pre>
                        );
                      })}
                    </details>
                  </section>
                )}
                {!preview && (
                  <p>
                    Context preview is unavailable. Reload context to try again.
                  </p>
                )}
              </>
            }
            busy={busy || conversation.run?.status === 'running'}
            onSave={(changes) => void update(changes)}
          />
        )}
        {!state && (
          <div className="settings-toolbar">
            {busy ? (
              <p role="status">Loading context…</p>
            ) : (
              <button type="button" onClick={() => void load()}>
                Reload context
              </button>
            )}
          </div>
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
  section,
  onSection,
  preview,
  busy,
  onSave,
}: {
  state: Conversation;
  section: string;
  onSection: (section: string) => void;
  preview: ReactNode;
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
    <DialogSections
      label="Instructions and context tasks"
      value={section}
      onChange={onSection}
      sections={[
        {
          id: 'instructions',
          label: 'Instructions',
          content: (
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
                <section className="settings-section">
                  <h3>Instructions</h3>
                  <p className="settings-notice">
                    Conversation override → nonempty project instructions →
                    global instructions. Instructions replace, not concatenate.
                  </p>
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
                  <p className="field-help">
                    An empty conversation override intentionally clears
                    inherited instructions. Turn off the override to inherit
                    them again.
                  </p>
                </section>
                <details className="settings-disclosure">
                  <summary>Model &amp; generation</summary>
                  <label>
                    Conversation model default
                    <input
                      maxLength={200}
                      value={model}
                      onChange={(event) => setModel(event.target.value)}
                    />
                  </label>
                  <p className="field-help">
                    Blank fields inherit defaults. Model picker selections take
                    priority over saved defaults.
                  </p>
                  <GenerationFields
                    value={parameters}
                    onChange={setParameters}
                  />
                </details>
                <div className="settings-form-actions">
                  <button type="submit">Save conversation settings</button>
                </div>
              </fieldset>
            </form>
          ),
        },
        { id: 'preview', label: 'Context preview', content: preview },
        {
          id: 'compaction',
          label: 'Compaction',
          content: (
            <form
              className="settings-section"
              onSubmit={(event) => {
                event.preventDefault();
                onSave({ compaction: { fromMessageId: boundary, summary } });
              }}
            >
              <fieldset disabled={busy}>
                <legend>Explicit context compaction</legend>
                <p className="field-help">
                  Choose where to retain messages and write a summary of the
                  earlier context.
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
                <p className="settings-notice">
                  Write a summary of earlier messages to replace them in future
                  model requests. This never changes the visible transcript.
                  Summaries can lose detail; review them before approving. The
                  latest user message remains editable.
                </p>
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
                  <button
                    type="button"
                    onClick={() => onSave({ compaction: null })}
                  >
                    Restore full context
                  </button>
                )}
              </fieldset>
            </form>
          ),
        },
      ]}
    />
  );
}
