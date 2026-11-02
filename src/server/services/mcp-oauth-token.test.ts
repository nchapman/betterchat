import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { startMcpOAuthFixture } from '../../../tests/fixtures/mcp-oauth.js';
import { openDatabase } from '../db/database.js';
import { mcpOAuthGrants, users } from '../db/schema.js';
import { McpService } from './mcp.js';
import { SecretBox } from './secret-box.js';
const cleanup: (() => unknown | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function setup(mutate: (body: Record<string, unknown>) => void) {
  const fixture = await startMcpOAuthFixture(0, { tokenLifetimeSeconds: 1 });
  cleanup.push(() => fixture.close());
  const dir = mkdtempSync(join(tmpdir(), 'oauth-test-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(() => database.close());
  const owner = randomUUID(),
    member = randomUUID();
  for (const id of [owner, member])
    database.db
      .insert(users)
      .values({
        id,
        username: id,
        displayName: id,
        passwordHash: 'unused',
        role: id === owner ? 'owner' : 'member',
        createdAt: Date.now(),
      })
      .run();
  const box = new SecretBox(randomBytes(32));
  const service = new McpService(database.db, box, async (input, init) => {
    const response = await fetch(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== '/token') return response;
    const body = (await response.json()) as Record<string, unknown>;
    mutate(body);
    return Response.json(body, { status: response.status });
  });
  cleanup.push(() => service.close());
  const input = {
    name: 'OAuth',
    url: fixture.url,
    scope: 'shared' as const,
    enabled: true,
    enabledTools: ['oauth_identity'],
    headerName: 'Authorization' as const,
    authType: 'oauth' as const,
    oauthIssuer: fixture.issuer,
    oauthScopes: ['mcp:read'],
  };
  const connection = service.save(owner, input);
  const signal = new AbortController().signal;
  const start = (actor = owner, token = 'session-one') =>
    service.oauthStart(
      actor,
      token,
      connection.id,
      'http://localhost/?mcp_oauth_callback=1',
      signal,
      () => {},
    );
  const complete = (
    state: string,
    code: string,
    actor = owner,
    token = 'session-one',
    validate = () => {},
  ) =>
    service.oauthComplete(
      actor,
      token,
      connection.id,
      state,
      code,
      signal,
      validate,
    );
  return {
    fixture,
    database,
    service,
    owner,
    member,
    connection,
    input,
    signal,
    start,
    complete,
    box,
  };
}

const invalid = [
  { access_token: '' },
  { token_type: 'Basic' },
  { access_token: 'secret\r\nInjected: value' },
  { expires_in: 0 },
  { expires_in: -1 },
  { expires_in: 1e100 },
  { access_token: 'a'.repeat(8001) },
  { refresh_token: '' },
  { refresh_token: 'secret\nvalue' },
  { scope: Array(21).fill('read').join(' ') },
];
for (const phase of ['exchange', 'refresh']) {
  it.each(invalid)(
    `rejects invalid ${phase} token response %j`,
    async (patch) => {
      let enabled = phase === 'exchange';
      const f = await setup((body) => {
        if (enabled) Object.assign(body, patch);
      });
      const start = await f.start();
      const auth = await f.fixture.authorize({
        authorizationUrl: start.authorizationUrl,
      });
      if (phase === 'exchange') {
        await expect(f.complete(auth.state, auth.code)).rejects.toThrow();
      } else {
        await f.complete(auth.state, auth.code);
        enabled = true;
        await expect(
          f.service.execute(f.owner, {
            requestId: randomUUID(),
            connectionId: f.connection.id,
            kind: 'tool',
            name: 'oauth_identity',
            arguments: {},
            approved: true,
          }),
        ).resolves.toMatchObject({ status: 'failed' });
      }
      expect(f.database.db.select().from(mcpOAuthGrants).get()?.sealed).toBe(
        '',
      );
      expect(f.service.oauthStatus(f.owner, f.connection.id).authorized).toBe(
        false,
      );
      expect(
        f.fixture.calls.filter((call) => call.name === 'oauth_identity'),
      ).toEqual([]);
    },
  );
}
