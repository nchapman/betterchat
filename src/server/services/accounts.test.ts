import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountError, AccountService } from './accounts.js';
import { sessions } from '../db/schema.js';
import { openDatabase } from '../db/database.js';

const directories: string[] = [];
afterEach(() =>
  directories
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true })),
);
function accounts() {
  const path = mkdtempSync(join(tmpdir(), 'betterchat-accounts-'));
  directories.push(path);
  const database = openDatabase(path);
  return {
    database,
    service: new AccountService(database.db, () => 1_800_000_000_000),
  };
}
const ownerInput = {
  username: 'Owner_Name',
  displayName: 'Workspace Owner',
  password: 'correct horse battery staple',
};

describe('account and session service', () => {
  it('creates one owner, stores only an Argon2id hash, and authenticates case-insensitively', async () => {
    const { database, service } = accounts();
    try {
      expect(service.hasUsers()).toBe(false);
      const session = await service.createOwner(
        'setup-secret',
        'setup-secret',
        ownerInput,
      );
      expect(service.hasUsers()).toBe(true);
      expect(session.user).toMatchObject({
        username: 'owner_name',
        role: 'owner',
        displayName: 'Workspace Owner',
      });
      expect(session.token).not.toBe(session.csrfToken);
      expect(service.authenticate(session.token)).toMatchObject({
        user: session.user,
        csrfToken: session.csrfToken,
      });
      expect(
        database.db.$client.prepare('SELECT password_hash FROM users').get(),
      ).toMatchObject({
        password_hash: expect.stringMatching(/^\$argon2id\$/),
      });
      const login = await service.login('OWNER_NAME', ownerInput.password);
      expect(login.user.id).toBe(session.user.id);
    } finally {
      database.close();
    }
  });

  it('rejects invalid setup tokens, duplicate owners, and invalid credentials', async () => {
    const { database, service } = accounts();
    try {
      await expect(
        service.createOwner('wrong-secret', 'setup-secret', ownerInput),
      ).rejects.toMatchObject({ status: 401 });
      await service.createOwner('setup-secret', 'setup-secret', ownerInput);
      await expect(
        service.createOwner('setup-secret', 'setup-secret', ownerInput),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.login(ownerInput.username, 'incorrect password'),
      ).rejects.toMatchObject({ status: 401 });
      await expect(
        service.login('missing_user', ownerInput.password),
      ).rejects.toMatchObject({ status: 401 });
    } finally {
      database.close();
    }
  });

  it('expires sessions and prunes them when a new session is created', async () => {
    const path = mkdtempSync(join(tmpdir(), 'betterchat-accounts-expiry-'));
    directories.push(path);
    const database = openDatabase(path);
    let now = 1_800_000_000_000;
    const service = new AccountService(database.db, () => now);
    try {
      const initial = await service.createOwner(
        'setup-secret',
        'setup-secret',
        ownerInput,
      );
      now += 31 * 24 * 60 * 60 * 1000;
      expect(service.authenticate(initial.token)).toBeUndefined();
      const renewed = await service.login(
        ownerInput.username,
        ownerInput.password,
      );
      expect(service.authenticate(renewed.token)).toBeDefined();
      expect(database.db.select().from(sessions).all()).toHaveLength(1);
    } finally {
      database.close();
    }
  });

  it('requires the session CSRF token for cookie logout and revokes sessions', async () => {
    const { database, service } = accounts();
    try {
      const session = await service.createOwner(
        'setup-secret',
        'setup-secret',
        ownerInput,
      );
      expect(() => service.logout(session.token, 'wrong-csrf-token')).toThrow(
        AccountError,
      );
      expect(service.authenticate(session.token)).toBeDefined();
      service.logout(session.token, session.csrfToken);
      expect(service.authenticate(session.token)).toBeUndefined();
      expect(() => service.logout(session.token, undefined)).not.toThrow();
    } finally {
      database.close();
    }
  });
});
