import { useState, type FormEvent } from 'react';
import { getServerUrl, setServer } from '../api/connection';
import { Button } from '../ui/button';
import { Field, FormStatus } from '../ui/form';

/**
 * Shown by the desktop app until it knows which BetterChat server to talk to.
 * Probes the address so a typo fails here instead of mid-session.
 */
export function ServerPicker({ onConnected }: { onConnected: () => void }) {
  const [url, setUrl] = useState(getServerUrl());
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const base = url.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/\S+$/i.test(base)) {
      setError('Enter a full address, like http://nas.local:3000.');
      return;
    }
    setPending(true);
    try {
      const response = await fetch(`${base}/api/session`);
      if (!response.ok) throw new Error(`Server replied ${response.status}.`);
      setServer(base);
      onConnected();
    } catch (err) {
      setError(
        err instanceof TypeError
          ? new Error('Could not reach that server. Check the address.')
          : err,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="sign-in">
      <form className="card" onSubmit={onSubmit}>
        <h1>BetterChat</h1>
        <p className="muted">Connect to your BetterChat server.</p>
        <Field
          label="Server address"
          name="serverUrl"
          type="url"
          inputMode="url"
          placeholder="http://nas.local:3000"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          required
          autoFocus
        />
        <FormStatus error={error} />
        <Button type="submit" disabled={pending}>
          Connect
        </Button>
      </form>
    </main>
  );
}
