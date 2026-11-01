import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { openDatabase } from '../db/database.js';
import { AccountService } from '../services/accounts.js';

const directories: string[] = [];
afterEach(() =>
  directories
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true })),
);
function setup() {
  const path = mkdtempSync(join(tmpdir(), 'betterchat-auth-api-'));
  directories.push(path);
  const database = openDatabase(path);
  const app = createApp({
    serverId: database.serverId,
    accounts: {
      service: new AccountService(database.db),
      setupToken: 'one-time-setup-token-with-32-chars',
      secureCookies: true,
    },
    allowedOrigins: ['https://frontend.example'],
  });
  return { app, database };
}
const credentials = {
  username: 'first_owner',
  displayName: 'First Owner',
  password: 'a sufficiently long password',
};

describe('account HTTP API', () => {
  it('creates the first owner, authenticates via an HttpOnly cookie, checks CSRF, and logs out', async () => {
    const { app, database } = setup();
    try {
      expect(await (await app.request('/api/v1/auth/status')).json()).toEqual({
        setupRequired: true,
      });
      const setupResponse = await app.request('/api/v1/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupToken: 'one-time-setup-token-with-32-chars',
          ...credentials,
        }),
      });
      expect(setupResponse.status).toBe(200);
      const body = await setupResponse.json();
      expect(body.user).toMatchObject({
        username: 'first_owner',
        role: 'owner',
      });
      const cookie = setupResponse.headers.get('Set-Cookie')!;
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('Path=/');
      const sessionCookie = cookie.split(';')[0]!;

      expect(await (await app.request('/api/v1/auth/status')).json()).toEqual({
        setupRequired: false,
      });
      expect(
        (
          await app.request('/api/v1/auth/me', {
            headers: { Cookie: sessionCookie },
          })
        ).status,
      ).toBe(200);
      const rejectedLogout = await app.request('/api/v1/auth/logout', {
        method: 'POST',
        headers: { Cookie: sessionCookie },
      });
      expect(rejectedLogout.status).toBe(401);
      const logout = await app.request('/api/v1/auth/logout', {
        method: 'POST',
        headers: { Cookie: sessionCookie, 'X-CSRF-Token': body.csrfToken },
      });
      expect(logout.status).toBe(200);
      expect(
        (
          await app.request('/api/v1/auth/me', {
            headers: { Cookie: sessionCookie },
          })
        ).status,
      ).toBe(401);
      const login = await app.request('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'FIRST_OWNER',
          password: credentials.password,
        }),
      });
      expect(login.status).toBe(200);
      expect((await login.json()).user).toMatchObject({
        username: 'first_owner',
      });

      const info = await app.request('/api/v1/info');
      expect(await info.json()).toMatchObject({
        capabilities: { authentication: true },
      });
    } finally {
      database.close();
    }
  });

  it('bounds unauthenticated bodies and rejects non-JSON credentials', async () => {
    const { app, database } = setup();
    try {
      const wrongType = await app.request('/api/v1/auth/login', {
        method: 'POST',
        body: 'username=owner&password=secret',
      });
      expect(wrongType.status).toBe(415);
      const tooLarge = await app.request('/api/v1/auth/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setupToken: 'x'.repeat(20_000) }),
      });
      expect(tooLarge.status).toBe(413);
    } finally {
      database.close();
    }
  });

  it('returns a revocable bearer session to explicitly allowed remote frontends', async () => {
    const { app, database } = setup();
    try {
      const setupResponse = await app.request('/api/v1/auth/setup', {
        method: 'POST',
        headers: {
          Origin: 'https://frontend.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          setupToken: 'one-time-setup-token-with-32-chars',
          ...credentials,
        }),
      });
      const session = await setupResponse.json();
      expect(session.sessionToken).toEqual(expect.any(String));
      const headers = { Authorization: `Bearer ${session.sessionToken}` };
      expect((await app.request('/api/v1/auth/me', { headers })).status).toBe(
        200,
      );
      expect(
        (await app.request('/api/v1/auth/logout', { method: 'POST', headers }))
          .status,
      ).toBe(200);
      expect((await app.request('/api/v1/auth/me', { headers })).status).toBe(
        401,
      );
    } finally {
      database.close();
    }
  });
});
