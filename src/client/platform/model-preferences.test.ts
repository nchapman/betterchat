import { describe, expect, it } from 'vitest';
import {
  createModelPreferences,
  emptyModelPreferences,
  modelPreferenceKey,
  updateModelPreferences,
} from './model-preferences';
const scope = {
  serverUrl: 'https://example.com/',
  serverId: 'backend',
  accountId: 'account',
  providerId: 'connection',
};
describe('model preferences', () => {
  it('normalizes URL and isolates backend, account, connection and server', () => {
    expect(modelPreferenceKey(scope)).toBe(
      modelPreferenceKey({ ...scope, serverUrl: 'https://example.com' }),
    );
    for (const field of [
      'serverUrl',
      'serverId',
      'accountId',
      'providerId',
    ] as const) {
      expect(
        modelPreferenceKey({
          ...scope,
          [field]: field === 'serverUrl' ? 'https://other.com' : 'other',
        }),
      ).not.toBe(modelPreferenceKey(scope));
    }
  });
  it('bounds, orders, deduplicates and retains exact IDs', () => {
    let value = emptyModelPreferences();
    for (let n = 0; n < 30; n++) {
      value = updateModelPreferences(value, 'favorite', `org/model:${n}`);
      value = updateModelPreferences(value, 'recent', `org/model:${n}`);
    }
    expect(value.favorites).toHaveLength(20);
    expect(value.recents).toHaveLength(10);
    value = updateModelPreferences(value, 'recent', 'org/model:25');
    expect(value.recents[0]).toBe('org/model:25');
    expect(new Set(value.recents).size).toBe(10);
    expect(
      updateModelPreferences(value, 'favorite', 'org/model:0').favorites,
    ).not.toContain('org/model:0');
  });
  it.each([
    '{',
    'x'.repeat(16385),
    JSON.stringify({ version: 2, favorites: [], recents: [] }),
    JSON.stringify({ version: 1, favorites: ['same', 'same'], recents: [] }),
  ])('rejects invalid records', (raw) => {
    const prefs = createModelPreferences(
      { ...scope, accountId: raw.slice(0, 30) },
      () => ({ getItem: () => raw, setItem: () => {} }),
    );
    expect(prefs.read().warning).toBeTruthy();
    expect(prefs.read().value.favorites).toEqual([]);
  });
  it('keeps failed-storage changes usable and shared within the scope', () => {
    const storage = () => {
      throw new Error('blocked');
    };
    const a = createModelPreferences(
      { ...scope, accountId: 'blocked' },
      storage,
    );
    a.change('favorite', 'manual/Exact:ID');
    const b = createModelPreferences(
      { ...scope, accountId: 'blocked' },
      storage,
    );
    expect(b.read().value.favorites).toEqual(['manual/Exact:ID']);
    expect(b.read().warning).toContain('tab only');
  });
  it('uses the same canonical ID as chat submission and rejects control characters', () => {
    expect(
      updateModelPreferences(
        emptyModelPreferences(),
        'favorite',
        '  org/Exact:ID  ',
      ).favorites,
    ).toEqual(['org/Exact:ID']);
    expect(() =>
      updateModelPreferences(emptyModelPreferences(), 'favorite', 'bad\tmodel'),
    ).toThrow();
  });
  it('shares unsaved changes when reads work but writes fail, then recovers persistence', () => {
    let raw: string | null = null;
    let blocked = true;
    const storage = () => ({
      getItem: () => raw,
      setItem: (_key: string, value: string) => {
        if (blocked) throw new Error('quota');
        raw = value;
      },
    });
    const isolated = { ...scope, accountId: 'write-failure' };
    const a = createModelPreferences(isolated, storage);
    const b = createModelPreferences(isolated, storage);
    a.change('favorite', 'first');
    expect(b.read().value.favorites).toEqual(['first']);
    b.change('favorite', 'second');
    expect(a.read().value.favorites).toEqual(['first', 'second']);
    blocked = false;
    expect(a.change('recent', 'second').warning).toBe('');
    expect(b.read().warning).toBe('');
    expect(JSON.parse(raw!).favorites).toEqual(['first', 'second']);
  });
  it('allows saving after a transient read failure is followed by a valid read', () => {
    let blocked = true;
    let raw: string | null = null;
    const prefs = createModelPreferences(
      { ...scope, accountId: 'read-recovery' },
      () => ({
        getItem: () => {
          if (blocked) throw new Error('temporary denial');
          return raw;
        },
        setItem: (_key, value) => {
          raw = value;
        },
      }),
    );
    expect(prefs.read().warning).toBeTruthy();
    blocked = false;
    expect(prefs.read().warning).toBe('');
    expect(prefs.change('favorite', 'recovered').warning).toBe('');
    expect(JSON.parse(raw!).favorites).toEqual(['recovered']);
  });
  it('does not overwrite unreadable or newer-version saved preferences', () => {
    let raw = JSON.stringify({
      version: 2,
      favorites: ['future-model'],
      recents: [],
    });
    const original = raw;
    const prefs = createModelPreferences(
      { ...scope, accountId: 'newer-version' },
      () => ({
        getItem: () => raw,
        setItem: (_key, value) => {
          raw = value;
        },
      }),
    );
    const result = prefs.change('favorite', 'local-model');
    expect(result.value.favorites).toEqual(['local-model']);
    expect(result.warning).toContain('tab only');
    expect(raw).toBe(original);
  });
  it('keeps local fallback without overwriting another tab after a write failure', () => {
    let raw: string | null = null;
    let blocked = true;
    const prefs = createModelPreferences(
      { ...scope, accountId: 'conflicting-tab' },
      () => ({
        getItem: () => raw,
        setItem: (_key, value) => {
          if (blocked) throw new Error('quota');
          raw = value;
        },
      }),
    );
    prefs.change('favorite', 'local-one');
    raw = JSON.stringify({ version: 1, favorites: ['other-tab'], recents: [] });
    const remote = raw;
    blocked = false;
    const result = prefs.change('favorite', 'local-two');
    expect(result.value.favorites).toEqual(['local-one', 'local-two']);
    expect(result.warning).toContain('another tab');
    expect(raw).toBe(remote);
  });
  it('persists only validated versioned preferences and reloads them', () => {
    let raw: string | null = null;
    const storage = () => ({
      getItem: () => raw,
      setItem: (_key: string, value: string) => {
        raw = value;
      },
    });
    createModelPreferences(scope, storage).change('recent', 'exact/ID');
    expect(createModelPreferences(scope, storage).read().value.recents).toEqual(
      ['exact/ID'],
    );
    expect(Object.keys(JSON.parse(raw!))).toEqual([
      'version',
      'favorites',
      'recents',
    ]);
  });
});
