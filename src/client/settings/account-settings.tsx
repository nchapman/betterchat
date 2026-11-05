import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import type { User } from '../../shared/api';
import { api } from '../api/client';
import { keys, useApiMutation, useUser } from '../api/queries';
import { applyTheme, readTheme, type Theme } from '../lib/storage';
import { Field, FormStatus, TextAreaField } from '../ui/form';
import { formValues } from '../lib/form-values';

export function AccountSettings() {
  return (
    <>
      <ProfileForm />
      <PasswordForm />
      <AppearanceForm />
    </>
  );
}

function ProfileForm() {
  const user = useUser();
  const queryClient = useQueryClient();
  const save = useApiMutation((input: Record<string, string>) =>
    api<User>('/me', { method: 'PATCH', json: input }),
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(formValues(event.currentTarget), {
      onSuccess: (updated) =>
        queryClient.setQueryData(keys.session, {
          user: updated,
          setupRequired: false,
        }),
    });
  }

  return (
    <form className="settings-section settings-form" onSubmit={onSubmit}>
      <h2>Profile</h2>
      <p className="muted">Signed in as {user.username}.</p>
      <Field
        label="Display name"
        name="displayName"
        defaultValue={user.displayName}
        required
        maxLength={80}
      />
      <TextAreaField
        label="Custom instructions"
        name="instructions"
        defaultValue={user.instructions}
        hint="Added to every chat. Tell the assistant about you or how to respond."
      />
      <FormStatus error={save.error} success={save.isSuccess && 'Saved.'} />
      <div>
        <button
          type="submit"
          className="button primary"
          disabled={save.isPending}
        >
          Save
        </button>
      </div>
    </form>
  );
}

function PasswordForm() {
  const change = useApiMutation((input: Record<string, string>) =>
    api('/me/password', { method: 'POST', json: input }),
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    change.mutate(formValues(form), { onSuccess: () => form.reset() });
  }

  return (
    <form className="settings-section settings-form" onSubmit={onSubmit}>
      <h2>Password</h2>
      <p className="muted">
        Changing your password signs out your other sessions.
      </p>
      <Field
        label="Current password"
        name="currentPassword"
        type="password"
        autoComplete="current-password"
        required
      />
      <Field
        label="New password"
        name="newPassword"
        type="password"
        autoComplete="new-password"
        minLength={8}
        required
      />
      <FormStatus
        error={change.error}
        success={change.isSuccess && 'Password changed.'}
      />
      <div>
        <button
          type="submit"
          className="button primary"
          disabled={change.isPending}
        >
          Change password
        </button>
      </div>
    </form>
  );
}

function AppearanceForm() {
  const [theme, setTheme] = useState(readTheme);
  const options: [Theme, string][] = [
    ['system', 'System'],
    ['light', 'Light'],
    ['dark', 'Dark'],
  ];
  return (
    <section className="settings-section">
      <h2>Appearance</h2>
      <div className="segmented" role="radiogroup" aria-label="Theme">
        {options.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={theme === value}
            onClick={() => {
              applyTheme(value);
              setTheme(value);
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
