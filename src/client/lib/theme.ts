import { useSyncExternalStore } from 'react';
import { THEME_CHANGED, readTheme } from './storage';

export type ColorScheme = 'light' | 'dark';

/**
 * The scheme actually in effect. An explicit preference wins; otherwise the
 * operating system decides. Components that cannot follow CSS variables —
 * Mermaid bakes colors into its SVG — need this to match the page.
 */
export function colorScheme(): ColorScheme {
  const theme = readTheme();
  if (theme !== 'system') return theme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', onChange);
  window.addEventListener(THEME_CHANGED, onChange);
  return () => {
    media.removeEventListener('change', onChange);
    window.removeEventListener(THEME_CHANGED, onChange);
  };
}

/**
 * Keeps the browser chrome's theme-color equal to --sidebar, which light-dark()
 * already resolves for the scheme in effect. An explicit preference would
 * otherwise leave the chrome on the OS scheme's color.
 */
export function startThemeColorSync() {
  const sync = () => {
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (!meta) return;
    // --sidebar is a light-dark() pair, so reading it off the root yields the
    // literal function. A throwaway element resolves it against the scheme
    // applyTheme has just set.
    const probe = document.createElement('div');
    probe.style.cssText =
      'position:absolute;visibility:hidden;background:var(--sidebar)';
    document.body.append(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    if (color) meta.content = color;
  };
  sync();
  return subscribe(sync);
}

/** Re-renders when the color scheme changes, from Settings or the OS. */
export function useColorScheme(): ColorScheme {
  return useSyncExternalStore(
    subscribe,
    colorScheme,
    () => 'light' satisfies ColorScheme,
  );
}
