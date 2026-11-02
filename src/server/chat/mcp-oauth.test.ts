import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDatabase } from '../db/database.js';
import { users, sessions } from '../db/schema.js';
import { AccountService } from '../services/accounts.js';
import { McpService } from '../services/mcp.js';
import { SecretBox } from '../services/secret-box.js';
import { ConversationService } from '../spike/conversations.js';
import { createApp } from '../app.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import { startMcpOAuthFixture } from '../../../tests/fixtures/mcp-oauth.js';
it('authenticates OAuth HTTP routes, validates trusted callback origins and cookie CSRF, and completes with the initiating bearer', async () => {
  const remote = await startMcpOAuthFixture();
  const dir = mkdtempSync(join(tmpdir(), 'oauth-http-'));
  const database = openDatabase(dir);
  const id = randomUUID();
  const token = randomUUID();
  database.db
    .insert(users)
    .values({
      id,
      username: id,
      displayName: id,
      role: 'owner',
      passwordHash: 'unused',
      createdAt: Date.now(),
    })
    .run();
  database.db
    .insert(sessions)
    .values({
      userId: id,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      csrfToken: 'csrf',
      createdAt: Date.now(),
      expiresAt: Date.now() + 60000,
    })
    .run();
  const service = new McpService(database.db, new SecretBox(randomBytes(32)));
  const chat = new ConversationService(async function* () {
    yield { type: 'finish', reason: 'stop' };
  }, 2000);
  const app = createApp({
    serverId: database.serverId,
    chat,
    mcp: service,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'unused',
    },
    allowedOrigins: ['https://frontend.example'],
  });
  const connection = service.save(id, {
    name: 'OAuth',
    url: remote.url,
    scope: 'shared',
    enabled: true,
    enabledTools: ['oauth_identity'],
    headerName: 'Authorization',
    authType: 'oauth',
    oauthIssuer: remote.issuer,
    oauthScopes: ['mcp:read'],
  });
  const path = `http://localhost/api/v1/chat/mcp/connections/${connection.id}/oauth`;
  const request = (
    suffix: string,
    body: unknown,
    headers: Record<string, string> = { Authorization: `Bearer ${token}` },
  ) =>
    app.request(path + suffix, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    expect(
      (
        await request('/start', {
          redirectUri: 'https://evil.example/?mcp_oauth_callback=1',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          '/start',
          { redirectUri: 'http://localhost/?mcp_oauth_callback=1' },
          { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
        )
      ).status,
    ).toBe(401);
    const response = await request('/start', {
      redirectUri: 'http://localhost/?mcp_oauth_callback=1',
    });
    expect(response.status).toBe(200);
    const started = await response.json();
    const approved = await remote.authorize({
      authorizationUrl: started.authorizationUrl,
    });
    const completed = await request('/complete', approved);
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({
      authorized: true,
      scopes: ['mcp:read'],
    });
    expect(
      await (
        await app.request(path + '/status', {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).json(),
    ).toMatchObject({ authorized: true });
  } finally {
    service.close();
    chat.close();
    database.close();
    await remote.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
