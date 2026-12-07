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

/** Re-renders when the color scheme changes, from Settings or the OS. */
export function useColorScheme(): ColorScheme {
  return useSyncExternalStore(
    subscribe,
    colorScheme,
    () => 'light' satisfies ColorScheme,
  );
}
