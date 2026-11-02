import { describe, expect, it, vi } from 'vitest';
import { createAccountChatClient, createChatClient } from './chat';

const id = '29a1f508-2caf-4948-a4ab-18e09adcc640';
const runId = '65c9b26b-9585-4331-a4cc-12ea898734c2';
const callId = '18f5f59d-a9b1-46f8-a279-f57ae5b8d490';
const snapshot = {
  id,
  revision: 2,
  messages: [],
  run: null,
  toolPolicy: { enabled: true, toolIds: ['web:read-url'] },
};
const tool = {
  id: 'web:read-url',
  name: 'read_url',
  title: 'Read URL',
  description: 'Untrusted tool description',
  inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
};
const call = {
  id: callId,
  modelCallId: 'provider-call-1',
  name: tool.name,
  title: tool.title,
  toolId: tool.id,
  arguments: { url: 'https://example.test/' },
  status: 'awaiting-approval',
};
const reply = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });

describe('bounded model tools API', () => {
  it.each([
    { csrfToken: 'csrf-secret' },
    { csrfToken: 'unused', sessionToken: 'bearer-secret' },
  ])(
    'retains account transport/auth for catalogs, policies and approvals (%j)',
    async (auth) => {
      const calls: { url: string; init?: RequestInit }[] = [];
      const fetcher: typeof fetch = async (input, init) => {
        calls.push({ url: String(input), ...(init ? { init } : {}) });
        return reply(
          String(input).includes('/catalog') ? { tools: [tool] } : snapshot,
        );
      };
      const client = createAccountChatClient(
        'https://chat.example.test/prefix/',
        auth,
        fetcher,
      );
      const signal = new AbortController().signal;
      await expect(client.getModelToolCatalog(signal)).resolves.toEqual({
        tools: [tool],
      });
      await client.getModelToolCatalog(signal, id);
      await expect(
        client.setToolPolicy(
          id,
          { revision: 1, policy: snapshot.toolPolicy },
          signal,
        ),
      ).resolves.toEqual(snapshot);
      await expect(
        client.approveToolCall(id, { runId, callId, approved: true }, signal),
      ).resolves.toEqual(snapshot);
      await client.approveToolCall(
        id,
        { runId, callId, approved: false },
        signal,
      );
      const base = 'https://chat.example.test/prefix/api/v1/chat';
      expect(calls.map((item) => item.url)).toEqual([
        `${base}/model-tools/catalog`,
        `${base}/model-tools/catalog?connectionId=${id}`,
        `${base}/conversations/${id}/tool-policy`,
        `${base}/conversations/${id}/tool-approvals`,
        `${base}/conversations/${id}/tool-approvals`,
      ]);
      expect(calls[2]?.init?.method).toBe('PUT');
      expect(JSON.parse(String(calls[2]?.init?.body))).toEqual({
        revision: 1,
        policy: snapshot.toolPolicy,
      });
      expect(calls[3]?.init?.method).toBe('POST');
      expect(JSON.parse(String(calls[3]?.init?.body))).toEqual({
        runId,
        callId,
        approved: true,
      });
      expect(JSON.parse(String(calls[4]?.init?.body))).toEqual({
        runId,
        callId,
        approved: false,
      });
      for (const [index, { init }] of calls.entries()) {
        expect(init?.redirect).toBe('error');
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        expect(init?.signal).not.toBe(signal);
        const headers = new Headers(init?.headers);
        expect(headers.get('Accept')).toBe('application/json');
        expect(init?.credentials).toBe(
          auth.sessionToken ? 'omit' : 'same-origin',
        );
        expect(headers.get('Authorization')).toBe(
          auth.sessionToken ? 'Bearer bearer-secret' : null,
        );
        expect(headers.get('X-CSRF-Token')).toBe(
          !auth.sessionToken && index >= 2 ? 'csrf-secret' : null,
        );
        expect(headers.get('Content-Type')).toBe(
          index >= 2 ? 'application/json' : null,
        );
      }
    },
  );

  it('keeps model-tool methods off the unauthenticated-account spike client', () => {
    expect(
      createChatClient('https://example.test', 'spike'),
    ).not.toHaveProperty('approveToolCall');
    expect(
      createChatClient('https://example.test', 'spike'),
    ).not.toHaveProperty('getModelToolCatalog');
  });

  it.each([
    { tools: [{ ...tool, name: 'invalid alias' }] },
    { tools: [{ ...tool, inputSchema: [] }] },
    { tools: [{ ...tool, credentials: 'not-a-tool-field' }] },
    { tools: [tool], extra: true },
    { tools: null },
  ])('rejects malformed/extra catalog data without retrying', async (body) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(body));
    const client = createAccountChatClient(
      'https://example.test',
      { csrfToken: 'csrf' },
      fetcher,
    );
    await expect(
      client.getModelToolCatalog(new AbortController().signal),
    ).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...snapshot, revision: -1 },
    { ...snapshot, toolPolicy: { enabled: 'yes', toolIds: [] } },
    {
      ...snapshot,
      toolHistory: [{ runId, call: { ...call, status: 'mystery' } }],
    },
    {
      ...snapshot,
      toolHistory: [{ runId, call: { ...call, id: 'not-a-server-uuid' } }],
    },
    {
      ...snapshot,
      toolHistory: Array.from({ length: 101 }, () => ({ runId, call })),
    },
    {
      ...snapshot,
      toolHistory: [{ runId, call: { ...call, injected: true } }],
    },
  ])('validates mutation snapshots with conversationSchema', async (body) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => reply(body));
    const client = createAccountChatClient(
      'https://example.test',
      { csrfToken: 'csrf' },
      fetcher,
    );
    const signal = new AbortController().signal;
    await expect(
      client.setToolPolicy(
        id,
        { revision: 1, policy: snapshot.toolPolicy },
        signal,
      ),
    ).rejects.toThrow();
    await expect(
      client.approveToolCall(id, { runId, callId, approved: true }, signal),
    ).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('uses bounded deadlines for discovery and each mutation', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const client = createAccountChatClient(
        'https://example.test',
        { csrfToken: 'csrf' },
        async (input) =>
          reply(String(input).includes('/catalog') ? { tools: [] } : snapshot),
      );
      const signal = new AbortController().signal;
      await client.getModelToolCatalog(signal);
      await client.setToolPolicy(
        id,
        { revision: 1, policy: snapshot.toolPolicy },
        signal,
      );
      await client.approveToolCall(
        id,
        { runId, callId, approved: true },
        signal,
      );
      expect(timeout.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([
        30_000, 10_000, 10_000,
      ]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('does not accept client arguments or extra approval properties', () => {
    const fetcher = vi.fn<typeof fetch>();
    const client = createAccountChatClient(
      'https://example.test',
      { csrfToken: 'csrf' },
      fetcher,
    );
    const input = {
      runId,
      callId,
      approved: true,
      arguments: { url: 'https://attacker.test' },
    };
    expect(() =>
      client.approveToolCall(id, input, new AbortController().signal),
    ).toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not retry ambiguous approvals and preserves caller aborts', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError('Connection lost'));
    const client = createAccountChatClient(
      'https://example.test',
      { csrfToken: 'csrf' },
      fetcher,
    );
    await expect(
      client.approveToolCall(
        id,
        { runId, callId, approved: true },
        new AbortController().signal,
      ),
    ).rejects.toThrow('Connection lost');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const controller = new AbortController();
    let combined: AbortSignal | null | undefined;
    const abortClient = createAccountChatClient(
      'https://example.test',
      { csrfToken: 'csrf' },
      async (_input, init) => {
        combined = init?.signal;
        return reply({ tools: [] });
      },
    );
    await abortClient.getModelToolCatalog(controller.signal);
    controller.abort();
    expect(combined?.aborted).toBe(true);
  });
});
