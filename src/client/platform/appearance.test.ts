import { expect, it } from 'vitest';
import { parseTheme, readTheme, saveTheme, THEME_KEY } from './appearance';

it('accepts only supported themes and defaults missing or corrupt preferences to system', () => {
  for (const value of [null, undefined, '', 'auto', 'DARK', '<script>', {}])
    expect(parseTheme(value)).toBe('system');
  for (const value of ['light', 'dark', 'system'])
    expect(parseTheme(value)).toBe(value);
});
it('roundtrips only the nonsecret browser theme preference', () => {
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
  };
  expect(readTheme(() => storage)).toEqual({ theme: 'system', error: '' });
  expect(saveTheme('dark', () => storage)).toBe('');
  expect([...items]).toEqual([[THEME_KEY, 'dark']]);
  expect(readTheme(() => storage)).toEqual({ theme: 'dark', error: '' });
});
it('reports storage read and write failures without preventing tab-local preferences', () => {
  const denied = () => {
    throw new Error('Denied');
  };
  expect(readTheme(denied)).toMatchObject({
    theme: 'system',
    error: expect.stringContaining('could not be loaded'),
  });
  expect(saveTheme('light', denied)).toContain('could not be saved');
});
