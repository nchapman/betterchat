/**
 * Desktop-only auto-update bridge. The packaged app exposes two Tauri commands
 * (`desktop_check_update` / `desktop_install_update`) implemented in
 * `desktop/src-tauri`; this module is the web-facing side of that bridge. The
 * Tauri APIs are imported lazily so the web build never loads them.
 */
import { isDesktop } from './connection';

export interface UpdateInfo {
  version: string;
  currentVersion: string;
  body: string | null;
  date: string | null;
}

export interface UpdateCheckResult {
  /** False when the build has no updater configured (e.g. a dev build). */
  configured: boolean;
  currentVersion: string;
  update: UpdateInfo | null;
}

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

function assertDesktop() {
  if (!isDesktop())
    throw new Error('Updates are only available in the desktop app.');
}

/** Asks the running app whether a newer version is available. */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  assertDesktop();
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<UpdateCheckResult>('desktop_check_update');
}

/**
 * Downloads and installs the pending update, reporting progress. The app
 * restarts itself once the update is applied, so this promise may never
 * resolve.
 */
export async function installUpdate(
  onProgress?: (progress: UpdateProgress) => void,
): Promise<void> {
  assertDesktop();
  const [{ invoke }, { listen }] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
  ]);
  let unlisten: (() => void) | undefined;
  if (onProgress) {
    unlisten = await listen<UpdateProgress>(
      'desktop:update-progress',
      (event) => onProgress(event.payload),
    );
  }
  try {
    await invoke('desktop_install_update');
  } finally {
    unlisten?.();
  }
}
