import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startMcpOAuthFixture } from '../../../tests/fixtures/mcp-oauth';
import { openDatabase } from '../db/database';
import { users } from '../db/schema';
import { AccountService } from './accounts';
import { McpService } from './mcp';
import { SecretBox } from './secret-box';

it('cannot resume a revoked member operation after disable and re-enable during refresh', async () => {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fixture = await startMcpOAuthFixture(0, {
    tokenLifetimeSeconds: 1,
    holdRefresh: { started: entered, release: barrier },
  });
  const dir = mkdtempSync(join(tmpdir(), 'oauth-account-revocation-'));
  const database = openDatabase(dir);
  const service = new McpService(database.db, new SecretBox(randomBytes(32)));
  try {
    const owner = randomUUID();
    const member = randomUUID();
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
    const accounts = new AccountService(database.db);
    const connection = service.save(owner, {
      name: 'Shared OAuth',
      url: fixture.url,
      scope: 'shared',
      enabled: true,
      enabledTools: ['oauth_identity'],
      headerName: 'Authorization',
      authType: 'oauth',
      oauthIssuer: fixture.issuer,
      oauthScopes: ['mcp:read'],
    });
    const signal = new AbortController().signal;
    const flow = await service.oauthStart(
      member,
      'original-session',
      connection.id,
      'http://localhost/?mcp_oauth_callback=1',
      signal,
      () => {},
    );
    const authorization = await fixture.authorize({
      authorizationUrl: flow.authorizationUrl,
      subject: 'member',
    });
    await service.oauthComplete(
      member,
      'original-session',
      connection.id,
      authorization.state,
      authorization.code,
      signal,
      () => {},
    );
    const pending = service.execute(member, {
      requestId: randomUUID(),
      connectionId: connection.id,
      kind: 'tool',
      name: 'oauth_identity',
      arguments: {},
      approved: true,
    });
    await started;
    await accounts.manageMember(owner, member, {
      action: 'disable',
      disabled: true,
    });
    await accounts.manageMember(owner, member, {
      action: 'disable',
      disabled: false,
    });
    release();
    const result = await pending;
    expect(result.status).toBe('failed');
    expect(service.oauthStatus(member, connection.id).authorized).toBe(false);
    expect(
      fixture.calls.filter((call) => call.name === 'oauth_identity'),
    ).toHaveLength(0);
  } finally {
    release();
    service.close();
    await fixture.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
