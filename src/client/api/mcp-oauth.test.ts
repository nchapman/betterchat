import { expect, it, vi } from 'vitest';
import { createAccountChatClient } from './chat';

const id = '29a1f508-2caf-4948-a4ab-18e09adcc640';
const status = { authorized: true, scopes: ['mcp:read'] };
const json = (value: unknown) => Response.json(value);

it('uses the retained remote session for each OAuth operation without receiving provider tokens', async () => {
  const fetcher = vi.fn<typeof fetch>();
  const client = createAccountChatClient(
    'https://backend.example/prefix/',
    { sessionToken: 'memory-only-session', csrfToken: 'csrf' },
    fetcher,
  );
  const signal = new AbortController().signal;
  const timeout = vi.spyOn(AbortSignal, 'timeout');
  try {
    fetcher.mockResolvedValueOnce(json(status));
    expect(await client.mcpOAuthStatus(id, signal)).toEqual(status);
    const started = {
      state: 'random-flow-state',
      authorizationUrl:
        'https://issuer.example/authorize?state=random-flow-state',
      expiresAt: '2030-01-01T00:00:00.000Z',
    };
    fetcher.mockResolvedValueOnce(json(started));
    const redirectUri = 'https://frontend.example/?mcp_oauth_callback=1';
    expect(await client.startMcpOAuth(id, redirectUri, signal)).toEqual(
      started,
    );
    fetcher.mockResolvedValueOnce(json(status));
    await client.completeMcpOAuth(id, started.state, 'one-use-code', signal);
    fetcher.mockResolvedValueOnce(json({ authorized: false, scopes: [] }));
    await client.disconnectMcpOAuth(id, signal);
    expect(
      fetcher.mock.calls.map(([url, init]) => ({
        url,
        method: init?.method ?? 'GET',
        body: init?.body,
        authorization: new Headers(init?.headers).get('Authorization'),
      })),
    ).toEqual([
      {
        url: `https://backend.example/prefix/api/v1/chat/mcp/connections/${id}/oauth/status`,
        method: 'GET',
        body: undefined,
        authorization: 'Bearer memory-only-session',
      },
      {
        url: `https://backend.example/prefix/api/v1/chat/mcp/connections/${id}/oauth/start`,
        method: 'POST',
        body: JSON.stringify({ redirectUri }),
        authorization: 'Bearer memory-only-session',
      },
      {
        url: `https://backend.example/prefix/api/v1/chat/mcp/connections/${id}/oauth/complete`,
        method: 'POST',
        body: JSON.stringify({ state: started.state, code: 'one-use-code' }),
        authorization: 'Bearer memory-only-session',
      },
      {
        url: `https://backend.example/prefix/api/v1/chat/mcp/connections/${id}/oauth`,
        method: 'DELETE',
        body: undefined,
        authorization: 'Bearer memory-only-session',
      },
    ]);
    expect(timeout).toHaveBeenCalledTimes(4);
    expect(
      timeout.mock.calls.every(([milliseconds]) => milliseconds === 25_000),
    ).toBe(true);
  } finally {
    timeout.mockRestore();
  }
});

it.each([
  { authorized: true, scopes: [], access_token: 'must-not-accept-token' },
  { authorized: true, scopes: [], expiresAt: 'not-a-date' },
  { authorized: true, scopes: Array.from({ length: 21 }, () => 'scope') },
  { authorized: 'yes', scopes: [] },
])(
  'fails closed with a readable message for malformed OAuth status %#',
  async (body) => {
    const client = createAccountChatClient(
      'https://backend.example',
      { csrfToken: 'csrf' },
      async () => json(body),
    );
    await expect(
      client.mcpOAuthStatus(id, new AbortController().signal),
    ).rejects.toThrow(
      'Unexpected MCP authorization response. Reload authorization status before trying again.',
    );
  },
);

it.each([
  'javascript:alert(1)',
  'https://user:password@issuer.example/authorize',
])('rejects unsafe authorization navigation %s', async (authorizationUrl) => {
  const client = createAccountChatClient(
    'https://backend.example',
    { csrfToken: 'csrf' },
    async () =>
      json({
        state: 'state',
        authorizationUrl,
        expiresAt: '2030-01-01T00:00:00.000Z',
      }),
  );
  await expect(
    client.startMcpOAuth(
      id,
      'https://frontend.example/?mcp_oauth_callback=1',
      new AbortController().signal,
    ),
  ).rejects.toThrow('Unexpected MCP authorization response.');
});
