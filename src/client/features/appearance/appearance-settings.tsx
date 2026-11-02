import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { useId, useRef } from 'react';
import { restoreDialogFocus } from '../../platform/dialog';
import { parseTheme } from '../../platform/appearance';
import { chooseTheme, useAppearance } from './appearance-store';

export function AppearanceSettings() {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { theme, error, reducedMotion } = useAppearance();
  return (
    <>
      <LauncherButton
        type="button"
        className="text-button"
        ref={trigger}
        title="Appearance"
        onClick={() => dialog.current?.showModal()}
      >
        <span className="workspace-trigger-label">Appearance</span>
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="settings-dialog"
        aria-label="Appearance"
        onClose={() => restoreDialogFocus(dialog.current, trigger.current)}
      >
        <header className="dialog-header">
          <h2>Appearance</h2>
          <button
            type="button"
            aria-label="Close appearance"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <p className="field-help">
          Applies only to this browser, across accounts and servers. No
          conversation data is stored with these preferences.
        </p>
        <label htmlFor={id}>Theme</label>
        <select
          id={id}
          value={theme}
          onChange={(event) =>
            chooseTheme(parseTheme(event.currentTarget.value))
          }
        >
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
        <p className="field-help">
          System follows your device’s light or dark appearance, including
          changes while this tab is open.
        </p>
        <section className="settings-section">
          <h3>Reduced motion: {reducedMotion ? 'On' : 'Off'}</h3>
          <p className="field-help">
            Follows your device. When enabled, animated transitions and smooth
            scrolling are disabled.
          </p>
        </section>
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
