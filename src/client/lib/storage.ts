import type { ModelRef } from '../../shared/api';

/** Small typed wrappers over localStorage for per-browser preferences. */

function read<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : (JSON.parse(value) as T);
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or disabled; preferences are best effort.
  }
}

// Drafts -------------------------------------------------------------------

const draftKey = (key: string) => `betterchat:draft:${key}`;

export const readDraft = (key: string) => read(draftKey(key), '');

export function writeDraft(key: string, text: string) {
  write(draftKey(key), text.trim() ? text : undefined);
}

// Models -------------------------------------------------------------------

const MODEL_PREFS = 'betterchat:models';
const MAX_RECENTS = 5;

export const modelKey = (model: ModelRef) =>
  `${model.providerId}/${model.modelId}`;

interface ModelPreferences {
  favorites: ModelRef[];
  recents: ModelRef[];
}

export const readModelPreferences = () =>
  read<ModelPreferences>(MODEL_PREFS, { favorites: [], recents: [] });

export function toggleFavorite(model: ModelRef) {
  const prefs = readModelPreferences();
  const key = modelKey(model);
  const favorites = prefs.favorites.some((entry) => modelKey(entry) === key)
    ? prefs.favorites.filter((entry) => modelKey(entry) !== key)
    : [...prefs.favorites, model];
  write(MODEL_PREFS, { ...prefs, favorites });
}

/** Records a model as most recently used; it becomes the default for new chats. */
export function recordRecentModel(model: ModelRef) {
  const prefs = readModelPreferences();
  const recents = [
    model,
    ...prefs.recents.filter((entry) => modelKey(entry) !== modelKey(model)),
  ];
  write(MODEL_PREFS, { ...prefs, recents: recents.slice(0, MAX_RECENTS) });
}

// Appearance ---------------------------------------------------------------

export type Theme = 'system' | 'light' | 'dark';
const THEME = 'betterchat:theme';

/** Fired after applyTheme so listeners can follow an explicit override. */
export const THEME_CHANGED = 'betterchat:theme-changed';

export const readTheme = () => read<Theme>(THEME, 'system');

export function applyTheme(theme: Theme) {
  write(THEME, theme);
  document.documentElement.style.colorScheme =
    theme === 'system' ? 'light dark' : theme;
  window.dispatchEvent(new Event(THEME_CHANGED));
}
