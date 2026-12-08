import { dehydrate, hydrate, QueryClient } from '@tanstack/react-query';
import { ApiError, setUnauthorizedHandler } from './client';
import { clearToken } from './connection';
import type { SessionInfo } from '../../shared/api';

export const CACHE_KEY = 'betterchat:queries:v1';
const DAY = 24 * 60 * 60 * 1000;

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: DAY,
        retry: (count, error) =>
          !(error instanceof ApiError && error.status === 401) && count < 1,
      },
    },
  });
}

/** Restore before rendering; disk is a best-effort copy of the query cache. */
export function persistQueries(
  client: QueryClient,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
) {
  try {
    const saved = JSON.parse(storage.getItem(CACHE_KEY) ?? 'null');
    if (saved && Date.now() - saved.savedAt < DAY) hydrate(client, saved.state);
  } catch {
    // Disabled storage or an old/corrupt cache must never prevent startup.
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = () => {
    timer = undefined;
    try {
      storage.setItem(
        CACHE_KEY,
        JSON.stringify({
          savedAt: Date.now(),
          state: dehydrate(client, { shouldDehydrateMutation: () => false }),
        }),
      );
    } catch {
      // Full or unavailable storage: keep using the in-memory cache.
    }
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (
      event.type !== 'removed' &&
      !(event.type === 'updated' && event.action.type === 'success')
    )
      return;
    if (timer === undefined) timer = setTimeout(save, 250);
  });
  return {
    flush() {
      clearTimeout(timer);
      save();
    },
    clear() {
      unsubscribe();
      clearTimeout(timer);
      try {
        storage.removeItem(CACHE_KEY);
      } catch {
        /* Storage may be disabled. */
      }
    },
  };
}

export const queryClient = createQueryClient();
let persistence: ReturnType<typeof persistQueries> | undefined;
let endingSession = false;

export function startQueryPersistence() {
  try {
    persistence = persistQueries(queryClient, window.localStorage);
  } catch {
    /* Storage may be disabled. */
  }
  window.addEventListener('pagehide', () => {
    if (!endingSession) persistence?.flush();
  });
  window.addEventListener('storage', (event) => {
    if (
      (event.key === CACHE_KEY || event.key === null) &&
      event.newValue === null &&
      queryClient.getQueryData<SessionInfo>(['session'])?.user
    )
      endSession();
  });
  setUnauthorizedHandler(() => {
    if (queryClient.getQueryData<SessionInfo>(['session'])?.user) endSession();
  });
}

/** A reload also drops chat runtimes and any in-flight work from this account. */
export function endSession() {
  if (endingSession) return;
  endingSession = true;
  // Drop the desktop/mobile bearer token but keep the server address, so the
  // next sign-in returns to the same server.
  clearToken();
  persistence?.clear();
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('betterchat:draft:') || key === 'betterchat:models')
        localStorage.removeItem(key);
    }
  } catch {
    /* Storage may be disabled. */
  }
  queryClient.clear();
  window.location.replace('/');
}
