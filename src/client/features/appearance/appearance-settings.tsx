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
        <button
          type="button"
          className="text-button close-settings"
          onClick={() => dialog.current?.close()}
        >
          Close appearance
        </button>
        <h2>Appearance</h2>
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
        <p className="field-help">
          Reduced motion follows your device setting:{' '}
          {reducedMotion ? 'on' : 'off'}. With reduced motion enabled, animated
          transitions and smooth scrolling are disabled.
        </p>
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
