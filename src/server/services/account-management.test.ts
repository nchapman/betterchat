import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import argon2 from 'argon2';
import { openDatabase } from '../db/database.js';
import { AccountService } from './accounts.js';
import { createApp } from '../app.js';
import { ConversationService } from '../spike/conversations.js';

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
});
const password = 'an original secure password';
const changed = 'a different secure password';
async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'betterchat-members-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const database = openDatabase(dir);
  cleanup.push(database.close);
  const accounts = new AccountService(database.db);
  const owner = await accounts.createOwner('setup', 'setup', {
    username: 'owner',
    displayName: 'Owner',
    password,
  });
  const member = await accounts.createMember(owner.user.id, {
    username: 'member',
    displayName: 'Member',
    password,
  });
  return { dir, database, accounts, owner, member };
}

describe('account lifecycle', () => {
  it('creates only members, redacts hashes, and rejects non-owner administration', async () => {
    const { accounts, owner, member } = await fixture();
    expect(member).toMatchObject({
      role: 'member',
      mustChangePassword: true,
      disabled: false,
    });
    expect(JSON.stringify(accounts.listUsers(owner.user.id))).not.toContain(
      'passwordHash',
    );
    expect(() => accounts.listUsers(member.id)).toThrow(
      'Only the active instance owner',
    );
    await expect(
      accounts.createMember(owner.user.id, {
        username: 'MEMBER',
        displayName: 'Duplicate',
        password,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      accounts.manageMember(owner.user.id, owner.user.id, {
        action: 'disable',
        disabled: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it('requires current password, clears temporary status and revokes every session after change', async () => {
    const { accounts } = await fixture();
    const first = await accounts.login('member', password),
      second = await accounts.login('member', password);
    await expect(
      accounts.changeOwnPassword(first.token, 'wrong password', changed),
    ).rejects.toMatchObject({ status: 401 });
    expect(accounts.authenticate(first.token)).toBeDefined();
    await accounts.changeOwnPassword(first.token, password, changed);
    expect(accounts.authenticate(first.token)).toBeUndefined();
    expect(accounts.authenticate(second.token)).toBeUndefined();
    expect(
      (await accounts.login('member', changed)).user.mustChangePassword,
    ).toBe(false);
    await expect(accounts.login('member', password)).rejects.toMatchObject({
      status: 401,
    });
  });
  it('revokes sessions on disable and reset, and requires a fresh login after re-enable', async () => {
    const { accounts, owner, member } = await fixture();
    const first = await accounts.login('member', password);
    await accounts.manageMember(owner.user.id, member.id, {
      action: 'disable',
      disabled: true,
    });
    expect(accounts.authenticate(first.token)).toBeUndefined();
    await expect(accounts.login('member', password)).rejects.toMatchObject({
      status: 401,
    });
    await accounts.manageMember(owner.user.id, member.id, {
      action: 'disable',
      disabled: false,
    });
    expect(accounts.authenticate(first.token)).toBeUndefined();
    const second = await accounts.login('member', password);
    await accounts.manageMember(owner.user.id, member.id, {
      action: 'resetPassword',
      password: changed,
    });
    expect(accounts.authenticate(second.token)).toBeUndefined();
    expect(
      (await accounts.login('member', changed)).user.mustChangePassword,
    ).toBe(true);
  });
  it('does not resurrect a login that was disabled while Argon2 verification yielded', async () => {
    const { accounts, owner, member } = await fixture();
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    vi.spyOn(argon2, 'verify').mockImplementationOnce(async () => {
      await gate;
      return true;
    });
    const login = accounts.login('member', password);
    await accounts.manageMember(owner.user.id, member.id, {
      action: 'disable',
      disabled: true,
    });
    resume();
    await expect(login).rejects.toMatchObject({ status: 401 });
  });
  it('recovers only the owner, revokes prior sessions, and forces a password change', async () => {
    const { accounts, owner } = await fixture();
    await expect(
      accounts.recoverOwner('member', changed),
    ).rejects.toMatchObject({ status: 404 });
    await accounts.recoverOwner('OWNER', changed);
    expect(accounts.authenticate(owner.token)).toBeUndefined();
    const recovery = await accounts.login('owner', changed);
    expect(recovery.user.mustChangePassword).toBe(true);
    expect(() => accounts.listUsers(recovery.user.id)).toThrow(
      'Only the active instance owner',
    );
  });
  it('runs the documented recovery command without exposing the password in output', async () => {
    const { dir, accounts, owner } = await fixture();
    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'src/server/recover-owner.ts', 'owner'],
      {
        env: { ...process.env, DATA_DIR: dir },
        input: changed,
        encoding: 'utf8',
      },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Owner recovered');
    expect(result.stdout + result.stderr).not.toContain(changed);
    expect(accounts.authenticate(owner.token)).toBeUndefined();
    expect(
      (await accounts.login('owner', changed)).user.mustChangePassword,
    ).toBe(true);
  });
  it('guards management and chat routes, then allows only the password-change path for temporary sessions', async () => {
    const { database, accounts, owner } = await fixture();
    const chat = new ConversationService(async function* () {
      yield { type: 'finish', reason: 'stop' };
    });
    cleanup.push(() => chat.close());
    const app = createApp({
      serverId: database.serverId,
      accounts: { service: accounts, setupToken: 'unused' },
      chat,
    });
    const member = await accounts.login('member', password);
    const headers = {
      Authorization: `Bearer ${member.token}`,
      'Content-Type': 'application/json',
    };
    expect(
      (await app.request('/api/v1/chat/conversations', { headers })).status,
    ).toBe(403);
    expect(
      (await app.request('/api/v1/auth/account/users', { headers })).status,
    ).toBe(403);
    const noCsrf = await app.request('/api/v1/auth/account/profile', {
      method: 'POST',
      headers: {
        Cookie: `betterchat_session=${owner.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ displayName: 'Changed' }),
    });
    expect(noCsrf.status).toBe(401);
    const updated = await app.request('/api/v1/auth/account/profile', {
      method: 'POST',
      headers: {
        Cookie: `betterchat_session=${owner.token}`,
        'X-CSRF-Token': owner.csrfToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ displayName: 'Changed' }),
    });
    expect(updated.status).toBe(200);
    expect((await updated.json()).displayName).toBe('Changed');
    const result = await app.request('/api/v1/auth/account/password', {
      method: 'POST',
      headers,
      body: JSON.stringify({ currentPassword: password, password: changed }),
    });
    expect(result.status).toBe(200);
    expect((await app.request('/api/v1/auth/me', { headers })).status).toBe(
      401,
    );
    const fresh = await accounts.login('member', changed);
    const freshHeaders = { Authorization: `Bearer ${fresh.token}` };
    expect(
      (
        await app.request('/api/v1/chat/conversations', {
          headers: freshHeaders,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/api/v1/auth/account/users', {
          headers: freshHeaders,
        })
      ).status,
    ).toBe(403);
    const other = await accounts.login('member', changed);
    expect(
      (
        await app.request('/api/v1/auth/account/logout-all', {
          method: 'POST',
          headers: freshHeaders,
        })
      ).status,
    ).toBe(200);
    expect(accounts.authenticate(other.token)).toBeUndefined();
  });
});
