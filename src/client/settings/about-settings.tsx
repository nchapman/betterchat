import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import {
  checkForUpdate,
  installUpdate,
  type UpdateProgress,
} from '../api/updater';
import { Button } from '../ui/button';

/** Desktop-only "About" panel: shows the app version and drives the updater. */
export function AboutSettings() {
  const check = useQuery({
    queryKey: ['desktop-update'],
    queryFn: checkForUpdate,
    retry: false,
  });
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  const result = check.data;
  const update = result?.update ?? null;

  async function handleInstall() {
    setInstallError(null);
    setProgress(null);
    setInstalling(true);
    try {
      await installUpdate(setProgress);
      // The app restarts itself once the update is applied, so the lines below
      // rarely run; they only surface a failed install.
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
      setInstalling(false);
      setProgress(null);
    }
  }

  const percent =
    progress && progress.total
      ? Math.round((progress.downloaded / progress.total) * 100)
      : null;

  return (
    <section className="settings-section">
      <h2>About</h2>
      <p className="muted">
        BetterChat Desktop
        {result ? ` version ${result.currentVersion}` : ''}.
      </p>

      {!result?.configured && check.isSuccess && (
        <p className="muted">
          Automatic updates are not configured for this build.
        </p>
      )}

      {result?.configured && !update && !check.isError && (
        <p className="muted">You&apos;re on the latest version.</p>
      )}

      {update && (
        <div className="settings-update">
          <p>
            Version <strong>{update.version}</strong> is available.
          </p>
          {update.body && (
            <p className="muted settings-update-notes">{update.body}</p>
          )}
          {installing && (
            <p className="muted">
              {percent === null
                ? 'Downloading update…'
                : `Downloading update… ${percent}%`}
            </p>
          )}
          {installError && <p className="settings-error">{installError}</p>}
          <Button onClick={handleInstall} disabled={installing}>
            {installing ? 'Installing…' : 'Install and restart'}
          </Button>
        </div>
      )}

      {check.isError && (
        <p className="settings-error">
          {check.error instanceof Error
            ? check.error.message
            : 'Update check failed.'}
        </p>
      )}

      <div>
        <Button
          variant="secondary"
          onClick={() => void check.refetch()}
          disabled={check.isFetching || installing}
        >
          {check.isFetching ? 'Checking…' : 'Check for updates'}
        </Button>
      </div>
    </section>
  );
}
