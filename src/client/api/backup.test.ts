import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAccountChatClient } from './chat';

beforeEach(() => {
  vi.useFakeTimers();
  // Native AbortSignal.timeout uses an internal clock. Model that platform boundary
  // with the test clock while keeping the same abort/timeout semantics.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
    const controller = new AbortController();
    setTimeout(
      () =>
        controller.abort(new DOMException('Request timed out', 'TimeoutError')),
      milliseconds,
    );
    return controller.signal;
  });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const receipt = { projectIds: [], conversationIds: [] };
const payload = {
  requestId: '29a1f508-2caf-4948-a4ab-18e09adcc640',
  backup: {
    format: 'betterchat.backup' as const,
    version: 1 as const,
    exportedAt: '2026-01-01T00:00:00.000Z',
    projects: [],
    conversations: [],
  },
};
function slowClient() {
  const fetcher: typeof fetch = (_input, init) =>
    new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(init?.signal?.reason);
      };
      const timer = setTimeout(() => {
        init?.signal?.removeEventListener('abort', abort);
        resolve(
          new Response(JSON.stringify(receipt), {
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }, 15_000);
      if (init?.signal?.aborted) abort();
      else init?.signal?.addEventListener('abort', abort, { once: true });
    });
  return createAccountChatClient(
    'http://localhost',
    { csrfToken: 'csrf' },
    fetcher,
  );
}
it.each(['download', 'import'] as const)(
  'allows a slow backup %s to finish beyond the ordinary JSON timeout',
  async (operation) => {
    const client = slowClient(),
      signal = new AbortController().signal;
    const result = (
      operation === 'download'
        ? client.backup(signal)
        : client.importBackup(payload, signal)
    ).then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error: String(error) }),
    );
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await result).toMatchObject({ ok: true });
  },
);
it('keeps the shorter timeout for ordinary JSON requests', async () => {
  const result = slowClient()
    .projects(new AbortController().signal)
    .catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(15_000);
  await expect(result).resolves.toMatchObject({ name: 'TimeoutError' });
});
it('still honors explicit cancellation of a backup transfer', async () => {
  const controller = new AbortController();
  const result = slowClient()
    .backup(controller.signal)
    .catch((error: unknown) => error);
  controller.abort(new Error('User cancelled backup'));
  await expect(result).resolves.toMatchObject({
    message: 'User cancelled backup',
  });
});
