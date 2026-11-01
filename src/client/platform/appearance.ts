export const THEME_KEY = 'betterchat.theme.v1';
export type Theme = 'system' | 'light' | 'dark';
export const parseTheme = (value: unknown): Theme =>
  value === 'light' || value === 'dark' ? value : 'system';

export function readTheme(getStorage: () => Pick<Storage, 'getItem'>): {
  theme: Theme;
  error: string;
} {
  try {
    return { theme: parseTheme(getStorage().getItem(THEME_KEY)), error: '' };
  } catch {
    return {
      theme: 'system',
      error:
        'Appearance preferences could not be loaded. Changes still apply to this tab.',
    };
  }
}
export function saveTheme(
  theme: Theme,
  getStorage: () => Pick<Storage, 'setItem'>,
): string {
  try {
    getStorage().setItem(THEME_KEY, theme);
    return '';
  } catch {
    return 'Appearance changed for this tab but could not be saved. Browser storage may be unavailable.';
  }
}
