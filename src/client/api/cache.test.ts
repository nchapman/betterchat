import { afterEach, describe, expect, it, vi } from 'vitest';
import { CACHE_KEY, createQueryClient, persistQueries } from './cache';
import { ApiError, errorFromResponse, setUnauthorizedHandler } from './client';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  setUnauthorizedHandler(() => {});
});

describe('persistent query cache', () => {
  it('restores successful data synchronously and refreshes it in the background', async () => {
    const storage = memoryStorage();
    const first = createQueryClient();
    const disk = persistQueries(first, storage);
    first.setQueryData(['projects'], [{ id: 'one', name: 'Old title' }]);
    disk.flush();
    const next = createQueryClient();
    const nextDisk = persistQueries(next, storage);
    expect(next.getQueryData(['projects'])).toEqual([
      { id: 'one', name: 'Old title' },
    ]);
    const response = Promise.withResolvers<{ id: string; name: string }[]>();
    const refreshing = next.fetchQuery({
      queryKey: ['projects'],
      queryFn: () => response.promise,
      staleTime: 0,
    });
    expect(next.getQueryData(['projects'])).toEqual([
      { id: 'one', name: 'Old title' },
    ]);
    response.resolve([{ id: 'one', name: 'New title' }]);
    await refreshing;
    expect(next.getQueryData(['projects'])).toEqual([
      { id: 'one', name: 'New title' },
    ]);
    disk.clear();
    nextDisk.clear();
    first.clear();
    next.clear();
  });

  it('cancels queued persistence and ignores late responses after clearing', async () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const client = createQueryClient();
    const disk = persistQueries(client, storage);
    client.setQueryData(['chats'], ['private']);
    disk.clear();
    client.clear();
    client.setQueryData(['chats'], ['late response']);
    await vi.runAllTimersAsync();
    expect(storage.getItem(CACHE_KEY)).toBeNull();
    client.clear();
  });

  it('ignores corrupt or expired disk data and tolerates disabled storage', () => {
    const storage = memoryStorage();
    const client = createQueryClient();
    for (const value of [
      'not json',
      JSON.stringify({ savedAt: 0, state: {} }),
    ]) {
      storage.setItem(CACHE_KEY, value);
      const disk = persistQueries(client, storage);
      expect(client.getQueryCache().getAll()).toHaveLength(0);
      disk.clear();
    }
    const denied = () => {
      throw new Error('Storage disabled');
    };
    const disk = persistQueries(client, {
      getItem: denied,
      setItem: denied,
      removeItem: denied,
    });
    client.setQueryData(['models'], []);
    expect(() => disk.flush()).not.toThrow();
    expect(() => disk.clear()).not.toThrow();
    client.clear();
  });

  it('only treats 401 as an expired session, not permission or network failures', async () => {
    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    const forbidden = await errorFromResponse(
      Response.json({ error: 'Not allowed' }, { status: 403 }),
    );
    expect(forbidden).toBeInstanceOf(ApiError);
    expect(unauthorized).not.toHaveBeenCalled();
    await errorFromResponse(
      Response.json({ error: 'Sign in' }, { status: 401 }),
    );
    expect(unauthorized).toHaveBeenCalledOnce();
  });
});
