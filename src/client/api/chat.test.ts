import { describe, expect, it } from 'vitest';
import { createAccountChatClient } from './chat';

const conversation = {
  id: '29a1f508-2caf-4948-a4ab-18e09adcc640',
  revision: 0,
  messages: [],
  run: null,
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('account chat client', () => {
  it('preserves PDF server timeout guidance after the worker deadline', async () => {
    const message =
      'PDF export timed out (10 seconds). Use Markdown/JSON for oversized exports.';
    // Real timers exercise the native AbortSignal deadline at the fetch boundary.
    const fetcher: typeof fetch = (_input, init) =>
      new Promise((resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          clearTimeout(timer);
          reject(signal?.reason);
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', abort);
          resolve(
            response({ error: { code: 'PDF_EXPORT_FAILED', message } }, 503),
          );
        }, 10_200);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
      });
    const client = createAccountChatClient(
      'http://127.0.0.1:3000',
      { csrfToken: 'unused' },
      fetcher,
    );
    await expect(
      client.export(conversation.id, 'pdf', new AbortController().signal),
    ).rejects.toMatchObject({ status: 503, message });
  }, 15_000);

  it('uses same-origin cookies and attaches CSRF to account mutations', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return response(conversation, 201);
    };
    const client = createAccountChatClient(
      'http://127.0.0.1:3000',
      { csrfToken: 'csrf-secret' },
      fetcher,
    );

    await client.create(new AbortController().signal);
    expect(calls[0]?.url).toBe(
      'http://127.0.0.1:3000/api/v1/chat/conversations',
    );
    expect(calls[0]?.init).toMatchObject({
      credentials: 'same-origin',
      method: 'POST',
      headers: {
        'X-CSRF-Token': 'csrf-secret',
        Accept: 'application/json',
      },
    });
  });

  it('uses remote bearer sessions without cookies or CSRF headers', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return response({ deleted: true });
    };
    const client = createAccountChatClient(
      'https://chat.example.test/base/',
      { csrfToken: 'unused', sessionToken: 'bearer-secret' },
      fetcher,
    );

    await client.delete(conversation.id, new AbortController().signal);
    expect(calls[0]?.url).toBe(
      'https://chat.example.test/base/api/v1/chat/conversations/29a1f508-2caf-4948-a4ab-18e09adcc640',
    );
    expect(calls[0]?.init).toMatchObject({
      credentials: 'omit',
      method: 'DELETE',
      headers: { Authorization: 'Bearer bearer-secret' },
    });
    expect(calls[0]?.init?.headers).not.toHaveProperty('X-CSRF-Token');
  });
});

describe('paged account history', () => {
  const summary = {
    id: conversation.id,
    revision: 0,
    title: 'Computed title',
    pinned: false,
    archived: false,
    projectId: null,
    runStatus: null,
    updatedAt: 123,
  };
  it('uses the normalized server path and encodes filters/cursors as query values', async () => {
    const calls: string[] = [];
    const client = createAccountChatClient(
      'https://example.com/prefix/',
      { csrfToken: 'csrf' },
      async (input) => {
        calls.push(String(input));
        return response({ items: [summary], nextCursor: 'next_cursor' });
      },
    );
    const signal = new AbortController().signal;
    await expect(client.history(signal)).resolves.toEqual({
      items: [summary],
      nextCursor: 'next_cursor',
    });
    await client.history(signal, {
      archived: true,
      projectId: 'unassigned',
      cursor: 'a/b?c=1&d',
    });
    expect(calls).toEqual([
      'https://example.com/prefix/api/v1/chat/history?archived=false',
      'https://example.com/prefix/api/v1/chat/history?archived=true&projectId=unassigned&cursor=a%2Fb%3Fc%3D1%26d',
    ]);
    await client.history(signal, { projectId: conversation.id });
    expect(calls[2]).toContain(`projectId=${conversation.id}`);
  });
  it.each([
    { items: [], nextCursor: 12 },
    { items: Array.from({ length: 51 }, () => summary), nextCursor: null },
    { items: [{ ...summary, title: undefined }], nextCursor: null },
    { items: [{ ...summary, runStatus: 'unknown' }], nextCursor: null },
    { items: [{ ...summary, projectId: 'invalid' }], nextCursor: null },
    { items: [conversation], nextCursor: null },
    { items: [] },
  ])('rejects malformed history pages %#', async (page) => {
    const client = createAccountChatClient(
      'https://example.com',
      { csrfToken: 'csrf' },
      async () => response(page),
    );
    await expect(
      client.history(new AbortController().signal),
    ).rejects.toThrow();
  });
});
