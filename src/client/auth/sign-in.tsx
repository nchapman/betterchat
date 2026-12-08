import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { api } from '../api/client';
import { isDesktop, setToken } from '../api/connection';
import { keys } from '../api/queries';
import type { AuthResult } from '../../shared/api';
import { Button } from '../ui/button';
import { Field, FormStatus } from '../ui/form';
import { formValues } from '../lib/form-values';

/** First-run owner setup, or sign-in for existing accounts. */
export function SignIn({ setup }: { setup: boolean }) {
  const queryClient = useQueryClient();
  const submit = useMutation({
    mutationFn: async (values: Record<string, string>) => {
      const result = await api<AuthResult>(setup ? '/setup' : '/login', {
        method: 'POST',
        json: values,
      });
      // Desktop/mobile clients keep the bearer token; the web client uses the
      // session cookie the server just set.
      if (isDesktop() && result.token) setToken(result.token);
      return result;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.session }),
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit.mutate(formValues(event.currentTarget));
  }

  return (
    <main className="sign-in">
      <form className="card" onSubmit={onSubmit}>
        <h1>BetterChat</h1>
        <p className="muted">
          {setup
            ? 'Create the owner account to get started.'
            : 'Sign in to continue.'}
        </p>
        <Field
          label="Username"
          name="username"
          autoComplete="username"
          required
          autoFocus
        />
        {setup && (
          <Field
            label="Display name"
            name="displayName"
            autoComplete="name"
            required
          />
        )}
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete={setup ? 'new-password' : 'current-password'}
          minLength={setup ? 8 : undefined}
          required
        />
        <FormStatus error={submit.error} />
        <Button type="submit" disabled={submit.isPending}>
          {setup ? 'Create account' : 'Sign in'}
        </Button>
      </form>
    </main>
  );
}
