import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type SubmitEvent,
} from 'react';
import { createApiClient, normalizeServerUrl } from '../../api/client';
import {
  defaultServerUrl,
  readServerPreference,
  saveServerPreference,
} from '../../platform/preferences';
import type { ServerInfo } from '../../../shared/api';
import { FeatureBoundary } from '../../components/feature-boundary';
import { AccountPanel } from '../account/account-panel';
const SpikeChat = lazy(() =>
  import('../chat/spike-chat').then((module) => ({
    default: module.SpikeChat,
  })),
);

type ConnectionState =
  | { status: 'connecting' }
  | { status: 'connected'; info: ServerInfo }
  | { status: 'error'; message: string };

function initialServerUrl() {
  try {
    return normalizeServerUrl(readServerPreference() ?? defaultServerUrl());
  } catch {
    return normalizeServerUrl(defaultServerUrl());
  }
}

export function ServerConnection() {
  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [input, setInput] = useState(serverUrl);
  const [attempt, setAttempt] = useState(0);
  const [validationError, setValidationError] = useState('');
  const [accountAuthenticated, setAccountAuthenticated] = useState(false);
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const onAuthenticatedChange = useCallback(
    (authenticated: boolean) => setAccountAuthenticated(authenticated),
    [],
  );
  const [connection, setConnection] = useState<ConnectionState>({
    status: 'connecting',
  });

  useEffect(() => {
    const controller = new AbortController();
    const client = createApiClient(serverUrl);
    client.getServerInfo(controller.signal).then(
      (info) => {
        if (!controller.signal.aborted)
          setConnection({ status: 'connected', info });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setConnection({
            status: 'error',
            message:
              error instanceof Error
                ? error.message
                : 'Unable to reach the server.',
          });
        }
      },
    );
    return () => controller.abort();
  }, [serverUrl, attempt]);

  function connect(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const normalized = normalizeServerUrl(input);
      setValidationError('');
      setConnection({ status: 'connecting' });
      setServerUrl(normalized);
      setInput(normalized);
      setAttempt((value) => value + 1);
      saveServerPreference(normalized);
    } catch (error) {
      setValidationError(
        error instanceof Error ? error.message : 'Invalid server URL.',
      );
    }
  }

  function useThisServer() {
    const url = normalizeServerUrl(defaultServerUrl());
    saveServerPreference(null);
    setServerUrl(url);
    setInput(url);
    setValidationError('');
    setConnection({ status: 'connecting' });
    setAttempt((value) => value + 1);
  }

  const workspace =
    accountAuthenticated &&
    connection.status === 'connected' &&
    connection.info.capabilities.chat;
  const settings = (
    <>
      <header className={workspace ? 'dialog-header' : 'card-heading'}>
        <h2 id="connection-heading">
          {workspace ? 'Server connection' : 'Your server'}
        </h2>
        <span className={`status-pill ${connection.status}`} role="status">
          <span className="status-dot" aria-hidden="true" />
          {connection.status === 'connected'
            ? 'Connected'
            : connection.status === 'connecting'
              ? 'Connecting'
              : 'Unavailable'}
        </span>
        {workspace && (
          <button
            type="button"
            aria-label="Close settings"
            onClick={() => settingsDialog.current?.close()}
          >
            Close
          </button>
        )}
      </header>
      <p className="muted">
        Use this instance or connect to another BetterChat server.
      </p>
      <form onSubmit={connect} noValidate>
        <label htmlFor="server-url">Server URL</label>
        <div className="connection-controls">
          <input
            id="server-url"
            type="url"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            spellCheck={false}
            autoComplete="url"
            aria-invalid={Boolean(validationError)}
            aria-describedby={validationError ? 'url-error' : 'url-help'}
          />
          <button type="submit">Connect</button>
        </div>
        <p id="url-help" className="field-help">
          Include any deployment path, but not /api/v1. Remote servers must
          allow this frontend’s origin.
        </p>
        {validationError && (
          <p id="url-error" className="error-message" role="alert">
            {validationError}
          </p>
        )}
      </form>
      {connection.status === 'error' && (
        <p className="error-message" role="alert">
          {connection.message} Check that the server is running and allows
          connections from this app.
        </p>
      )}
      {connection.status === 'connected' && (
        <p className="connection-detail">
          API v{connection.info.apiVersion} · Connection verified.{' '}
          {connection.info.capabilities.chat
            ? 'Streaming chat is enabled.'
            : connection.info.capabilities.authentication
              ? 'Account access is enabled.'
              : 'Accounts and chat are coming next.'}
        </p>
      )}
      <button type="button" className="text-button" onClick={useThisServer}>
        Use this app’s default server
      </button>
    </>
  );

  return (
    <section
      className={workspace ? 'workspace-connection' : 'connection-card'}
      aria-label={workspace ? 'Chat workspace' : 'Your server'}
    >
      {workspace ? (
        <dialog
          className="settings-dialog"
          ref={settingsDialog}
          aria-label="Server settings"
        >
          {settings}
        </dialog>
      ) : connection.status === 'connected' &&
        connection.info.capabilities.authentication ? (
        <details className="connection-summary">
          <summary>
            Server connection <span>{new URL(serverUrl).host}</span>
          </summary>
          {settings}
        </details>
      ) : (
        settings
      )}
      {connection.status === 'connected' &&
        connection.info.capabilities.authentication && (
          <AccountPanel
            key={`${serverUrl}:${connection.info.serverId}`}
            serverUrl={serverUrl}
            serverId={connection.info.serverId}
            chatEnabled={connection.info.capabilities.chat}
            onAuthenticatedChange={onAuthenticatedChange}
            onOpenSettings={() => settingsDialog.current?.showModal()}
          />
        )}
      {connection.status === 'connected' &&
        connection.info.capabilities.chat &&
        !accountAuthenticated && (
          <details
            className="developer-access"
            open={!connection.info.capabilities.authentication}
          >
            <summary>Developer access</summary>
            <FeatureBoundary>
              <Suspense fallback={<p className="field-help">Loading chat…</p>}>
                <SpikeChat
                  key={serverUrl}
                  serverUrl={serverUrl}
                  serverId={connection.info.serverId}
                />
              </Suspense>
            </FeatureBoundary>
          </details>
        )}
    </section>
  );
}
