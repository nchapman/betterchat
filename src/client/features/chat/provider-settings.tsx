import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import {
  useRef,
  useState,
  useImperativeHandle,
  type Ref,
  type SubmitEvent,
} from 'react';
import type { createAccountChatClient } from '../../api/chat';
import { ModelOverridesFields } from './model-overrides-fields';
import {
  providerInputSchema,
  type ProviderSummary,
} from '../../../shared/providers';

type Props = {
  ref?: Ref<{ open: () => void }>;
  client: ReturnType<typeof createAccountChatClient>;
  providers: ProviderSummary[] | undefined;
  error: string;
  canManage: boolean;
  onSaved: (provider: ProviderSummary) => void;
  onDeleted: (id: string) => void;
  onReload: () => void;
};
export function ProviderSettings({
  ref,
  client,
  providers,
  error: loadError,
  canManage,
  onSaved,
  onDeleted,
  onReload,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useImperativeHandle(ref, () => ({ open: () => dialog.current?.showModal() }));
  const [editing, setEditing] = useState<ProviderSummary | null | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [testResult, setTestResult] = useState('');
  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setError('');
    try {
      const apiKey = String(fields.get('apiKey') ?? '');
      const headerText = String(fields.get('headers') ?? '').trim();
      const input = providerInputSchema.parse({
        name: fields.get('name'),
        baseURL: fields.get('baseURL'),
        model: fields.get('model'),
        scope: fields.get('scope'),
        modelOverrides: JSON.parse(
          String(fields.get('modelOverrides') ?? '[]'),
        ) as unknown,
        ...(fields.has('clearSecrets')
          ? { apiKey: '', headers: {} }
          : {
              ...(apiKey ? { apiKey } : {}),
              ...(headerText
                ? { headers: JSON.parse(headerText) as unknown }
                : {}),
            }),
      });
      setBusy(true);
      const saved = await client.saveProvider(
        input,
        new AbortController().signal,
        editing?.id,
      );
      form.reset();
      setEditing(undefined);
      onSaved(saved);
      setTestResult(
        'Connection saved. Use Test discovery to check the endpoint.',
      );
    } catch (cause) {
      setError(
        cause instanceof SyntaxError
          ? 'Custom headers must be a JSON object of header names and string values.'
          : cause instanceof Error && cause.name !== 'ZodError'
            ? cause.message
            : 'Check the connection fields, URL, headers, and unique model override IDs.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    setBusy(true);
    setError('');
    try {
      await client.deleteProvider(id, new AbortController().signal);
      onDeleted(id);
      setConfirmDelete(undefined);
      setTestResult('Connection deleted. Existing transcripts are kept.');
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not delete connection.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function test(provider: ProviderSummary) {
    setBusy(true);
    setError('');
    setTestResult('');
    try {
      const catalog = await client.models(
        new AbortController().signal,
        provider.id,
      );
      setTestResult(
        catalog.discoveryWarning
          ? `${provider.name}: ${catalog.discoveryWarning}`
          : `${provider.name}: ${catalog.models.length} model IDs available. Metadata ${catalog.metadataStatus}. Discovery does not verify generation or capabilities.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Discovery failed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <LauncherButton
        type="button"
        className="text-button"
        title="Connections"
        onClick={() => dialog.current?.showModal()}
      >
        <span className="workspace-trigger-label">AI providers</span>
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Provider connections"
        onCancel={(event) => {
          if (busy) event.preventDefault();
          else {
            setEditing(undefined);
            setError('');
          }
        }}
      >
        <header>
          <h2>Provider connections</h2>
          <button
            aria-label="Close connections"
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              setEditing(undefined);
              setError('');
              dialog.current?.close();
            }}
          >
            Close
          </button>
        </header>
        <p className="field-help">
          OpenAI-compatible endpoints. Credentials are encrypted on your server
          and never returned.{' '}
          {canManage
            ? 'Configure only endpoints you trust.'
            : 'Only the instance owner can configure endpoints. Shared connections are available to you.'}
        </p>
        {loadError && <p role="alert">{loadError}</p>}
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={onReload}
        >
          Refresh connections
        </button>
        {!providers && !loadError && <p>Loading connections…</p>}
        {providers?.length === 0 && (
          <p>
            No saved connections. The server default, if configured, remains
            available.
          </p>
        )}
        <ul className="provider-list">
          {providers?.map((provider) => (
            <li key={provider.id}>
              <strong>{provider.name}</strong>{' '}
              <span className="field-help">
                {provider.scope} ·{' '}
                {provider.hasCredentials
                  ? 'credentials saved'
                  : 'no credentials'}
              </span>
              <div className="chat-actions">
                <button
                  type="button"
                  disabled={busy}
                  className="text-button"
                  onClick={() => void test(provider)}
                >
                  Test discovery {provider.name}
                </button>
                {provider.canManage && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      className="text-button"
                      onClick={() => {
                        setEditing(provider);
                        setError('');
                        setTestResult('');
                      }}
                    >
                      Edit {provider.name}
                    </button>
                    {confirmDelete === provider.id ? (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void remove(provider.id)}
                        >
                          Confirm delete connection
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          className="text-button"
                          onClick={() => setConfirmDelete(undefined)}
                        >
                          Keep connection
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        className="text-button"
                        onClick={() => setConfirmDelete(provider.id)}
                      >
                        Delete {provider.name}
                      </button>
                    )}
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
        {canManage && editing === undefined && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing(null);
              setError('');
            }}
          >
            Add connection
          </button>
        )}
        {canManage && editing !== undefined && (
          <form
            key={editing?.id ?? 'new'}
            onSubmit={(event) => void save(event)}
          >
            <h3>{editing ? 'Edit connection' : 'New connection'}</h3>
            <fieldset disabled={busy}>
              <label>
                Connection name
                <input
                  name="name"
                  required
                  maxLength={80}
                  defaultValue={editing?.name ?? ''}
                />
              </label>
              <label>
                API base URL
                <input
                  name="baseURL"
                  type="url"
                  required
                  placeholder="http://localhost:11313/v1"
                  defaultValue={editing?.baseURL ?? ''}
                />
              </label>
              <label>
                Default model ID
                <input
                  name="model"
                  required
                  maxLength={200}
                  defaultValue={editing?.model ?? ''}
                />
              </label>
              <label>
                Visibility
                <select
                  name="scope"
                  defaultValue={editing?.scope ?? 'personal'}
                >
                  <option value="personal">Personal — only me</option>
                  <option value="shared">Shared — all accounts</option>
                </select>
              </label>
              <label>
                API key
                <input
                  name="apiKey"
                  type="password"
                  maxLength={4000}
                  autoComplete="new-password"
                  placeholder={
                    editing
                      ? 'Leave blank to keep existing key'
                      : 'Optional for local endpoints'
                  }
                />
              </label>
              <details>
                <summary>Advanced headers</summary>
                <label>
                  Custom headers (JSON)
                  <textarea
                    name="headers"
                    rows={3}
                    placeholder={'{"X-Provider-Token":"value"}'}
                  />
                </label>
                <p className="field-help">
                  Blank retains saved headers. Enter an empty object to clear
                  headers. Values are secret; they are never displayed again.
                </p>
              </details>
              <ModelOverridesFields initial={editing?.modelOverrides} />
              {editing && (
                <label>
                  <input type="checkbox" name="clearSecrets" /> Clear saved API
                  key and all custom headers
                </label>
              )}
              <div className="chat-actions">
                <button type="submit">
                  {busy ? 'Saving…' : 'Save connection'}
                </button>
                <button
                  type="button"
                  className="text-button"
                  onClick={() => {
                    setEditing(undefined);
                    setError('');
                  }}
                >
                  Cancel editing
                </button>
              </div>
            </fieldset>
          </form>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        {testResult && <p role="status">{testResult}</p>}
      </LauncherDialog>
    </>
  );
}
