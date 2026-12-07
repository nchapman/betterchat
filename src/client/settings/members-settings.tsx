import { useState, type FormEvent } from 'react';
import type { Member } from '../../shared/api';
import { api } from '../api/client';
import { keys, useApiMutation, useMembers } from '../api/queries';
import { Button } from '../ui/button';
import { Field, FormStatus } from '../ui/form';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { PromptDialog } from '../ui/prompt-dialog';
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

  const [resetting, setResetting] = useState<Member | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);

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
                  <Button
                    variant="secondary"
                    aria-label={`Reset password for ${member.displayName} (${member.username})`}
                    onClick={() => setResetting(member)}
                  >
                    Reset password
                  </Button>
                  <Button
                    variant="destructive"
                    aria-label={`Delete ${member.displayName} (${member.username})`}
                    onClick={() => setRemoving(member)}
                  >
                    Delete
                  </Button>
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
      <PromptDialog
        open={resetting !== null}
        onClose={() => setResetting(null)}
        onSubmit={(password) => {
          if (resetting) reset.mutate({ id: resetting.id, password });
          setResetting(null);
        }}
        title={`Reset password for ${resetting?.displayName ?? ''}`}
        label="New password (at least 8 characters)"
        type="password"
        confirmLabel="Reset"
        busy={reset.isPending}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
          setRemoving(null);
        }}
        title={`Delete ${removing?.displayName ?? ''}?`}
        description="All their chats and files are deleted too."
      />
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
        <Button type="submit" disabled={add.isPending}>
          Add member
        </Button>
      </div>
    </form>
  );
}
