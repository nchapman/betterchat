import { expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startMcpOAuthFixture } from './mcp-oauth.js';

test('OAuth fixture binds PKCE, clients and resources, rotates refresh tokens and serves real MCP', async () => {
  const fixture = await startMcpOAuthFixture(0);
  const post = (path: string, body: Record<string, string>) =>
    fetch(fixture.issuer + path, {
      method: 'POST',
      body: new URLSearchParams(body),
    });
  try {
    const registration = await fetch(fixture.issuer + '/register', {
      method: 'POST',
      body: JSON.stringify({
        redirect_uris: ['http://localhost:4173/?keep=yes'],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    });
    const { client_id } = await registration.json();
    expect(client_id).toBeTruthy();
    const verifier = 'v'.repeat(43);
    const auth = new URL(fixture.issuer + '/authorize');
    auth.search = new URLSearchParams({
      client_id,
      redirect_uri: 'http://localhost:4173/?keep=yes',
      resource: fixture.url,
      scope: 'mcp:read',
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      state: 'fixture-state',
    }).toString();
    const { code, state } = await fixture.authorize({
      authorizationUrl: auth.href,
      subject: 'alice',
    });
    expect(state).toBe('fixture-state');
    const exchange = {
      grant_type: 'authorization_code',
      code,
      client_id,
      redirect_uri: 'http://localhost:4173/?keep=yes',
      resource: fixture.url,
      code_verifier: verifier,
    };
    expect(
      (await post('/token', { ...exchange, resource: fixture.issuer })).status,
    ).toBe(400);
    expect(
      (await post('/token', { ...exchange, code_verifier: 'x'.repeat(43) }))
        .status,
    ).toBe(400);
    const token = await (await post('/token', exchange)).json();
    expect((await post('/token', exchange)).status).toBe(400);
    const client = new Client({ name: 'fixture-test', version: '1' });
    try {
      await client.connect(
        new StreamableHTTPClientTransport(new URL(fixture.url), {
          requestInit: {
            headers: { Authorization: `Bearer ${token.access_token}` },
          },
        }) as Transport,
      );
      expect(
        await client.callTool({ name: 'oauth_identity', arguments: {} }),
      ).toMatchObject({
        content: [
          { text: 'OAuth fixture subject alice budget 149 code OAUTH_IRIS' },
        ],
      });
    } finally {
      await client.close();
    }
    const refresh = {
      grant_type: 'refresh_token',
      client_id,
      resource: fixture.url,
      refresh_token: token.refresh_token,
    };
    expect(
      (await post('/token', { ...refresh, client_id: 'another-client' }))
        .status,
    ).toBe(400);
    const rotated = await (await post('/token', refresh)).json();
    expect(rotated.refresh_token).not.toBe(token.refresh_token);
    expect((await post('/token', refresh)).status).toBe(400);
    await post('/revoke', { token: rotated.access_token, client_id });
    expect(
      (
        await fetch(fixture.url, {
          headers: { Authorization: `Bearer ${rotated.access_token}` },
        })
      ).status,
    ).toBe(401);
    expect(fixture.calls).toContainEqual({
      name: 'oauth_identity',
      subject: 'alice',
      clientId: client_id,
      resource: fixture.url,
    });
    await expect(
      fixture.authorize({ authorizationUrl: 'http://example.com/authorize' }),
    ).rejects.toThrow('Not a fixture');
  } finally {
    await fixture.close();
  }
});
