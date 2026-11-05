import type { FormEvent } from 'react';
import type { Member } from '../../shared/api';
import { api } from '../api/client';
import { keys, useApiMutation, useMembers } from '../api/queries';
import { Field, FormStatus } from '../ui/form';
import { formValues } from '../lib/form-values';

export function MembersSettings() {
  const members = useMembers().data ?? [];
  const remove = useApiMutation(
    (id: string) => api(`/members/${id}`, { method: 'DELETE' }),
    [keys.members],
  );
  const reset = useApiMutation(
    ({ id, password }: { id: string; password: string }) =>
      api(`/members/${id}/password`, { method: 'POST', json: { password } }),
  );

  function resetPassword(member: Member) {
    const password = window.prompt(
      `New password for ${member.displayName} (at least 8 characters)`,
    );
    if (password) reset.mutate({ id: member.id, password });
  }

  return (
    <>
      <section className="settings-section">
        <h2>Members</h2>
        <p className="muted">
          Everyone shares the providers; each member’s chats and files are
          private.
        </p>
        <ul className="item-list">
          {members.map((member) => (
            <li key={member.id}>
              <span className="truncate">
                <strong>{member.displayName}</strong>{' '}
                <span className="muted">{member.username}</span>
              </span>
              {member.role === 'owner' ? (
                <span className="muted">Owner</span>
              ) : (
                <>
                  <button
                    type="button"
                    className="button"
                    onClick={() => resetPassword(member)}
                  >
                    Reset password
                  </button>
                  <button
                    type="button"
                    className="button danger"
                    onClick={() =>
                      window.confirm(
                        `Delete ${member.displayName} and all their chats and files?`,
                      ) && remove.mutate(member.id)
                    }
                  >
                    Delete
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
        <FormStatus
          error={remove.error ?? reset.error}
          success={reset.isSuccess && 'Password reset.'}
        />
      </section>
      <AddMember />
    </>
  );
}

function AddMember() {
  const add = useApiMutation(
    (input: Record<string, string>) =>
      api('/members', { method: 'POST', json: input }),
    [keys.members],
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    add.mutate(formValues(form), { onSuccess: () => form.reset() });
  }

  return (
    <form className="settings-section settings-form" onSubmit={onSubmit}>
      <h2>Add member</h2>
      <Field label="Username" name="username" autoComplete="off" required />
      <Field
        label="Display name"
        name="displayName"
        autoComplete="off"
        required
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={8}
        required
      />
      <FormStatus
        error={add.error}
        success={add.isSuccess && 'Member added.'}
      />
      <div>
        <button
          type="submit"
          className="button primary"
          disabled={add.isPending}
        >
          Add member
        </button>
      </div>
    </form>
  );
}
