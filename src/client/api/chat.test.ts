import { describe, expect, it, vi } from 'vitest';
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
  it.each(['PDF', 'vision'] as const)(
    'preserves %s server timeout guidance after the worker deadline',
    async (kind) => {
      const message =
        kind === 'PDF'
          ? 'PDF export timed out (10 seconds). Use Markdown/JSON for oversized exports.'
          : 'Image normalization timed out (10 seconds).';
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
        kind === 'PDF'
          ? client.export(conversation.id, 'pdf', new AbortController().signal)
          : client.command(
              conversation.id,
              {
                action: 'send',
                text: 'Describe this image',
                requestId: crypto.randomUUID(),
                revision: 0,
              },
              new AbortController().signal,
            ),
      ).rejects.toMatchObject({ status: 503, message });
    },
    15_000,
  );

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

it('validates image consent, uniqueness and limit before posting; validates snapshots', async () => {
  const calls: RequestInit[] = [];
  let malformed = false;
  const client = createAccountChatClient(
    'http://localhost:3000',
    { csrfToken: 'csrf' },
    async (url, init) => {
      expect(String(url)).toBe(
        `http://localhost:3000/api/v1/chat/conversations/${conversation.id}/images`,
      );
      calls.push(init!);
      return response(
        malformed
          ? { ...conversation, imageSources: [{ bytes: 'bad' }] }
          : conversation,
      );
    },
  );
  const signal = new AbortController().signal;
  const input = { revision: 0, documentIds: [conversation.id], consent: true };
  expect(() =>
    client.setImages(conversation.id, { ...input, consent: false }, signal),
  ).toThrow();
  expect(() =>
    client.setImages(
      conversation.id,
      { ...input, documentIds: [conversation.id, conversation.id] },
      signal,
    ),
  ).toThrow();
  expect(() =>
    client.setImages(
      conversation.id,
      { ...input, documentIds: Array(5).fill(conversation.id) },
      signal,
    ),
  ).toThrow();
  expect(() =>
    client.setImages(conversation.id, { ...input, revision: -1 }, signal),
  ).toThrow();
  expect(calls).toHaveLength(0);
  await client.setImages(conversation.id, input, signal);
  expect(calls[0]).toMatchObject({
    method: 'POST',
    body: JSON.stringify(input),
    headers: { 'X-CSRF-Token': 'csrf' },
  });
  await client.setImages(
    conversation.id,
    { revision: 0, documentIds: [], consent: false },
    signal,
  );
  malformed = true;
  await expect(
    client.setImages(conversation.id, input, signal),
  ).rejects.toThrow();
});

it('posts validated URL extraction with a 45 second deadline and validates evidence', async () => {
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  const context = {
    id: conversation.id,
    provider: 'parallel',
    query: 'URL extraction',
    searchedAt: '2026-01-01T00:00:00.000Z',
    sources: [],
    limited: false,
    extraction: {
      requestedUrl: 'https://example.com/',
      checkedUrls: ['https://example.com/'],
    },
  };
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(context));
  const client = createAccountChatClient(
    'https://chat.example',
    { csrfToken: 'csrf' },
    fetcher,
  );
  try {
    expect(
      await client.webExtract(
        'https://example.com/',
        new AbortController().signal,
      ),
    ).toEqual(context);
    expect(fetcher).toHaveBeenCalledWith(
      'https://chat.example/api/v1/chat/web/extract',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ url: 'https://example.com/' }),
      }),
    );
    expect(timeout).toHaveBeenCalledWith(45_000);
    for (const url of [
      'file:///secret',
      'https://user:pass@example.com',
      'https://example.com/' + 'a'.repeat(2000),
    ]) {
      await expect(
        client.webExtract(url, new AbortController().signal),
      ).rejects.toThrow('Enter an absolute HTTP(S) URL without credentials');
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(
      response({
        ...context,
        extraction: { requestedUrl: 'bad', checkedUrls: [] },
      }),
    );
    await expect(
      client.webExtract('https://example.com/', new AbortController().signal),
    ).rejects.toThrow();
    for (const payload of [
      response({ wrong: true }),
      new Response('<html>not JSON</html>'),
    ]) {
      fetcher.mockResolvedValueOnce(payload);
      await expect(
        client.webExtract('https://example.com/', new AbortController().signal),
      ).rejects.toThrow(
        'Unexpected URL reading response. No sources were attached.',
      );
    }
    fetcher.mockResolvedValueOnce(
      response(
        {
          error: {
            code: 'WEB_EXTRACT_FAILED',
            message: 'URL reading timed out.',
          },
        },
        504,
      ),
    );
    await expect(
      client.webExtract('https://example.com/', new AbortController().signal),
    ).rejects.toThrow('URL reading timed out.');
  } finally {
    timeout.mockRestore();
  }
});
