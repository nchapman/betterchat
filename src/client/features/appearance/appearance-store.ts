import { useSyncExternalStore } from 'react';
import {
  readTheme,
  saveTheme,
  THEME_KEY,
  type Theme,
} from '../../platform/appearance';

let state = { theme: 'system' as Theme, error: '', reducedMotion: false };
const listeners = new Set<() => void>();
const getSnapshot = () => state;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function publish() {
  for (const listener of listeners) listener();
}
function applyTheme() {
  const dark =
    state.theme === 'dark' ||
    (state.theme === 'system' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  // Resolve system once so native controls, content, and browser chrome agree.
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? '#181d19' : '#f7f6f2');
}

/** Called before mounting React; subscriptions live for the application lifetime. */
export function initializeAppearance() {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const color = window.matchMedia('(prefers-color-scheme: dark)');
  state = {
    ...readTheme(() => window.localStorage),
    reducedMotion: motion.matches,
  };
  applyTheme();
  const syncMotion = () => {
    state = { ...state, reducedMotion: motion.matches };
    publish();
  };
  const syncStorage = (event: StorageEvent) => {
    if (event.key !== THEME_KEY && event.key !== null) return;
    // Reread localStorage rather than trusting values from synthetic events.
    state = { ...state, ...readTheme(() => window.localStorage) };
    applyTheme();
    publish();
  };
  motion.addEventListener('change', syncMotion);
  color.addEventListener('change', applyTheme);
  window.addEventListener('storage', syncStorage);
  return () => {
    motion.removeEventListener('change', syncMotion);
    color.removeEventListener('change', applyTheme);
    window.removeEventListener('storage', syncStorage);
  };
}
export function chooseTheme(theme: Theme) {
  state = {
    ...state,
    theme,
    error: saveTheme(theme, () => window.localStorage),
  };
  applyTheme();
  publish();
}
export function useAppearance() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
