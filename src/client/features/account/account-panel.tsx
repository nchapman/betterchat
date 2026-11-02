import { LauncherButton } from '../../components/options-menu';
import { lazy, Suspense, useEffect, useState, type SubmitEvent } from 'react';
const AccountChat = lazy(() =>
  import('../chat/account-chat').then((module) => ({
    default: module.AccountChat,
  })),
);
import { FeatureBoundary } from '../../components/feature-boundary';
import { AccountApiError, createAccountClient } from '../../api/accounts';
import type { AuthResponse, User } from '../../../shared/auth';
import { AccountSettings, PasswordChange } from './account-settings';

type AccountState =
  | { status: 'loading' }
  | { status: 'setup' }
  | { status: 'login' }
  | {
      status: 'authenticated';
      user: User;
      csrfToken: string;
      sessionToken?: string;
    }
  | { status: 'error'; message: string };

export function AccountPanel({
  serverUrl,
  serverId,
  chatEnabled,
  onAuthenticatedChange,
  onOpenSettings,
}: {
  serverUrl: string;
  serverId: string;
  chatEnabled: boolean;
  onAuthenticatedChange: (authenticated: boolean) => void;
  onOpenSettings: () => void;
}) {
  const [state, setState] = useState<AccountState>({ status: 'loading' });
  const [setupToken, setSetupToken] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checkAttempt, setCheckAttempt] = useState(0);

  const workspaceAuthenticated =
    state.status === 'authenticated' && !state.user.mustChangePassword;
  useEffect(() => {
    onAuthenticatedChange(workspaceAuthenticated);
  }, [workspaceAuthenticated, onAuthenticatedChange]);

  useEffect(() => {
    const controller = new AbortController();
    const client = createAccountClient(serverUrl);
    void client
      .status(controller.signal)
      .then(async (result) => {
        if (result.setupRequired) {
          setState({ status: 'setup' });
          return;
        }
        try {
          const session = await client.current(controller.signal);
          setState({ status: 'authenticated', ...session });
        } catch (cause) {
          if (cause instanceof AccountApiError && cause.status === 401) {
            setState({ status: 'login' });
            return;
          }
          throw cause;
        }
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setState({
            status: 'error',
            message:
              cause instanceof Error
                ? cause.message
                : 'Could not check the account session.',
          });
      });
    return () => controller.abort();
  }, [serverUrl, checkAttempt]);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const client = createAccountClient(serverUrl);
    try {
      const session: AuthResponse =
        state.status === 'setup'
          ? await client.setup({ setupToken, username, displayName, password })
          : await client.login({ username, password });
      setState({
        status: 'authenticated',
        user: session.user,
        csrfToken: session.csrfToken,
        ...(session.sessionToken ? { sessionToken: session.sessionToken } : {}),
      });
      setPassword('');
      setSetupToken('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    if (state.status !== 'authenticated') return;
    setBusy(true);
    setError('');
    try {
      await createAccountClient(serverUrl, state.sessionToken).logout(
        state.sessionToken ? undefined : state.csrfToken,
      );
      setState({ status: 'login' });
    } catch (cause) {
      if (cause instanceof AccountApiError && cause.status === 401) {
        setState({ status: 'login' });
      } else {
        setError(
          cause instanceof Error ? cause.message : 'Could not sign out.',
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const accountControls = state.status === 'authenticated' && (
    <div className="account-controls">
      <p className="account-name">{state.user.displayName}</p>
      <p className="field-help">
        @{state.user.username} · {state.user.role}
      </p>
      <div className="chat-actions">
        <AccountSettings
          serverUrl={serverUrl}
          sessionToken={state.sessionToken}
          csrfToken={state.csrfToken}
          user={state.user}
          onUser={(user) =>
            setState((current) =>
              current.status === 'authenticated'
                ? { ...current, user }
                : current,
            )
          }
          onSignedOut={() => {
            setState({ status: 'login' });
            setError('');
          }}
        />
        <LauncherButton
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => void logout()}
        >
          Sign out
        </LauncherButton>
      </div>
      {error && !chatEnabled && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </div>
  );
  if (state.status === 'authenticated' && state.user.mustChangePassword) {
    return (
      <section className="account-panel" aria-label="Account">
        <h2>Password change required</h2>
        <p>Change your temporary password before accessing your workspace.</p>
        <PasswordChange
          client={createAccountClient(serverUrl, state.sessionToken)}
          csrfToken={state.csrfToken}
          onChanged={() => {
            setState({ status: 'login' });
            setError('');
          }}
        />
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => void logout()}
        >
          Sign out
        </button>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  }
  if (state.status === 'authenticated' && chatEnabled) {
    return (
      <section className="workspace-account" aria-label="Account">
        <FeatureBoundary recoveryControls={accountControls}>
          <Suspense
            fallback={
              <div>
                <p className="field-help">Loading chat…</p>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => void logout()}
                >
                  Sign out
                </button>
              </div>
            }
          >
            <AccountChat
              key={`${serverId}:${state.user.id}`}
              serverId={serverId}
              accountId={state.user.id}
              canManageProviders={state.user.role === 'owner'}
              serverUrl={serverUrl}
              auth={{
                csrfToken: state.csrfToken,
                ...(state.sessionToken
                  ? { sessionToken: state.sessionToken }
                  : {}),
              }}
              accountName={state.user.displayName}
              serverControls={
                <LauncherButton type="button" onClick={onOpenSettings}>
                  Server connection
                </LauncherButton>
              }
              accountControls={accountControls}
            />
          </Suspense>
        </FeatureBoundary>
        {error && (
          <div role="alert" className="workspace-account-error">
            <p>{error}</p>
            <button type="button" onClick={() => setError('')}>
              Dismiss
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="account-panel" aria-label="Account">
      <div className="card-heading">
        <h2 id="account-heading">
          {state.status === 'login'
            ? 'Sign in'
            : state.status === 'setup'
              ? 'Create your owner account'
              : 'Account'}
        </h2>
        {state.status === 'authenticated' && (
          <span className="status-pill">Signed in</span>
        )}
      </div>
      {state.status === 'loading' && (
        <p className="field-help">Checking account session…</p>
      )}
      {state.status === 'error' && (
        <>
          <p className="error-message" role="alert">
            {state.message}
          </p>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              setState({ status: 'loading' });
              setCheckAttempt((attempt) => attempt + 1);
            }}
          >
            Try again
          </button>
        </>
      )}
      {(state.status === 'setup' || state.status === 'login') && (
        <>
          <p className="field-help">
            {state.status === 'setup'
              ? 'Create the first owner account. Find the one-time setup token in the server startup log.'
              : 'Sign in to this BetterChat server.'}
          </p>
          <form
            className="account-form"
            onSubmit={(event) => {
              void submit(event);
            }}
          >
            {state.status === 'setup' && (
              <>
                <label htmlFor="setup-token">One-time setup token</label>
                <input
                  id="setup-token"
                  type="password"
                  autoComplete="off"
                  required
                  minLength={32}
                  value={setupToken}
                  onChange={(event) => setSetupToken(event.target.value)}
                />
                <label htmlFor="display-name">Display name</label>
                <input
                  id="display-name"
                  autoComplete="name"
                  required
                  maxLength={80}
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </>
            )}
            <label htmlFor="account-username">Username</label>
            <input
              id="account-username"
              autoComplete="username"
              required
              minLength={3}
              maxLength={32}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
            <label htmlFor="account-password">Password</label>
            <input
              id="account-password"
              type="password"
              autoComplete={
                state.status === 'setup' ? 'new-password' : 'current-password'
              }
              required
              minLength={state.status === 'setup' ? 12 : 1}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <button type="submit" disabled={busy}>
              {busy
                ? 'Please wait…'
                : state.status === 'setup'
                  ? 'Create owner account'
                  : 'Sign in'}
            </button>
          </form>
        </>
      )}
      {accountControls}
      {error && state.status !== 'authenticated' && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </section>
  );
}
