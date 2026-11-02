import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { useMemo, useRef, useState, type SubmitEvent } from 'react';
import { createAccountClient } from '../../api/accounts';
import type { ManagedUser, User } from '../../../shared/auth';

export function PasswordChange({
  client,
  csrfToken,
  onChanged,
}: {
  client: ReturnType<typeof createAccountClient>;
  csrfToken: string;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget,
      fields = new FormData(form);
    setError('');
    if (fields.get('password') !== fields.get('confirm')) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await client.changePassword(
        {
          currentPassword: String(fields.get('currentPassword')),
          password: String(fields.get('password')),
        },
        csrfToken,
      );
      form.reset();
      onChanged();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not change password.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="account-form" onSubmit={(event) => void submit(event)}>
      <h3>Change password</h3>
      <p className="field-help">
        Changing your password signs out every device, including this one. Sign
        in again with your new password.
      </p>
      <label>
        Current password
        <input
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          required
          maxLength={256}
        />
      </label>
      <label>
        New password
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={256}
        />
      </label>
      <label>
        Confirm new password
        <input
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={256}
        />
      </label>
      <button disabled={busy} type="submit">
        {busy ? 'Changing password…' : 'Change password'}
      </button>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </form>
  );
}

export function AccountSettings({
  serverUrl,
  sessionToken,
  csrfToken,
  user,
  onUser,
  onSignedOut,
}: {
  serverUrl: string;
  sessionToken?: string | undefined;
  csrfToken: string;
  user: User;
  onUser: (user: User) => void;
  onSignedOut: () => void;
}) {
  const client = useMemo(
    () => createAccountClient(serverUrl, sessionToken),
    [serverUrl, sessionToken],
  );
  const dialog = useRef<HTMLDialogElement>(null);
  const [members, setMembers] = useState<ManagedUser[]>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reset, setReset] = useState<string>();
  const [disable, setDisable] = useState<string>();
  async function load() {
    setError('');
    try {
      setMembers(await client.users());
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not load accounts.',
      );
    }
  }
  async function operation(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await work();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Account change failed.',
      );
    } finally {
      setBusy(false);
    }
  }
  const update = (member: ManagedUser) =>
    setMembers((items) => [
      ...(items ?? []).filter((item) => item.id !== member.id),
      member,
    ]);
  return (
    <>
      <LauncherButton
        className="text-button"
        type="button"
        onClick={() => {
          dialog.current?.showModal();
          if (user.role === 'owner') void load();
        }}
      >
        Account & security
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Account settings"
        onClose={() => {
          dialog.current
            ?.querySelectorAll('input[type="password"]')
            .forEach((input) => {
              (input as HTMLInputElement).value = '';
            });
        }}
        onCancel={() => {
          setReset(undefined);
          setDisable(undefined);
        }}
      >
        <header>
          <h2>Account settings</h2>
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              setReset(undefined);
              setDisable(undefined);
              dialog.current
                ?.querySelectorAll('input[type="password"]')
                .forEach((input) => {
                  (input as HTMLInputElement).value = '';
                });
              dialog.current?.close();
            }}
          >
            Close account settings
          </button>
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const name = String(
              new FormData(event.currentTarget).get('displayName'),
            );
            void operation(async () => {
              onUser(await client.updateProfile(name, csrfToken));
              setNotice('Display name saved.');
            });
          }}
        >
          <label>
            Display name
            <input
              name="displayName"
              defaultValue={user.displayName}
              required
              maxLength={80}
            />
          </label>
          <button type="submit" disabled={busy}>
            Save display name
          </button>
        </form>
        <PasswordChange
          client={client}
          csrfToken={csrfToken}
          onChanged={onSignedOut}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void operation(async () => {
              await client.logoutAll(csrfToken);
              onSignedOut();
            })
          }
        >
          Sign out all devices
        </button>
        {user.role === 'owner' && (
          <section aria-label="Member administration">
            <h3>Members</h3>
            <p className="field-help">
              Temporary passwords must be changed before using chat. Disabling
              or resetting an account signs it out everywhere. This panel does
              not expose members’ conversations.
            </p>
            <button
              type="button"
              className="text-button"
              onClick={() => void load()}
            >
              Refresh accounts
            </button>
            <ul className="provider-list">
              {members?.map((member) => (
                <li key={member.id}>
                  <strong>{member.displayName}</strong>{' '}
                  <span>
                    @{member.username} · {member.role}
                    {member.disabled ? ' · disabled' : ''}
                    {member.mustChangePassword
                      ? ' · password change required'
                      : ''}
                  </span>
                  {member.role === 'member' && (
                    <div className="chat-actions">
                      {disable === member.id ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void operation(async () => {
                                update(
                                  await client.manageMember(
                                    member.id,
                                    { action: 'disable', disabled: true },
                                    csrfToken,
                                  ),
                                );
                                setDisable(undefined);
                              })
                            }
                          >
                            Confirm disable {member.username}
                          </button>
                          <button
                            type="button"
                            className="text-button"
                            onClick={() => setDisable(undefined)}
                          >
                            Keep account enabled
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="text-button"
                          disabled={busy}
                          onClick={() => {
                            if (!member.disabled) setDisable(member.id);
                            else
                              void operation(async () => {
                                update(
                                  await client.manageMember(
                                    member.id,
                                    { action: 'disable', disabled: false },
                                    csrfToken,
                                  ),
                                );
                              });
                          }}
                        >
                          {member.disabled ? 'Enable' : 'Disable'}{' '}
                          {member.username}
                        </button>
                      )}
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy}
                        onClick={() => setReset(member.id)}
                      >
                        Reset password for {member.username}
                      </button>
                      {reset === member.id && (
                        <form
                          onSubmit={(event) => {
                            event.preventDefault();
                            const form = event.currentTarget;
                            const password = String(
                              new FormData(form).get('temporaryPassword'),
                            );
                            void operation(async () => {
                              update(
                                await client.manageMember(
                                  member.id,
                                  { action: 'resetPassword', password },
                                  csrfToken,
                                ),
                              );
                              form.reset();
                              setReset(undefined);
                              setNotice(
                                'Temporary password reset. Share it securely with this member.',
                              );
                            });
                          }}
                        >
                          <label>
                            Replacement temporary password
                            <input
                              name="temporaryPassword"
                              type="password"
                              required
                              minLength={12}
                              maxLength={256}
                              autoComplete="new-password"
                            />
                          </label>
                          <button disabled={busy} type="submit">
                            Reset temporary password
                          </button>
                        </form>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget,
                  fields = new FormData(form);
                void operation(async () => {
                  update(
                    await client.createMember(
                      {
                        username: String(fields.get('username')),
                        displayName: String(fields.get('displayName')),
                        password: String(fields.get('password')),
                      },
                      csrfToken,
                    ),
                  );
                  form.reset();
                  setNotice(
                    'Member created. Share the temporary password securely.',
                  );
                });
              }}
            >
              <h3>Create member</h3>
              <label>
                Member username
                <input
                  name="username"
                  required
                  minLength={3}
                  maxLength={32}
                  autoComplete="off"
                />
              </label>
              <label>
                Member display name
                <input name="displayName" required maxLength={80} />
              </label>
              <label>
                Temporary password
                <input
                  name="password"
                  type="password"
                  required
                  minLength={12}
                  maxLength={256}
                  autoComplete="new-password"
                />
              </label>
              <button type="submit" disabled={busy}>
                Create member
              </button>
            </form>
          </section>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </LauncherDialog>
    </>
  );
}
