import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import argon2 from 'argon2';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { mcpOAuthGrants, sessions, users, type UserRow } from '../db/schema.js';
import type { openDatabase } from '../db/database.js';
import {
  memberInputSchema,
  passwordSchema,
  profileInputSchema,
  type ManagedUser,
  type User,
} from '../../shared/auth.js';

type Db = ReturnType<typeof openDatabase>['db'];
const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,p=1,t=2$bTtpOQ0T9J/2ExD5YBLQng$bShIPuqiuoG+kMhwjMR+q1ASCK8saCEpdVa3BRyoq4Q';

export class AccountError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function constantTimeEqual(left: string, right: string) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role as User['role'],
    mustChangePassword: row.mustChangePassword,
  };
}

export class AccountService {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  hasUsers() {
    return (
      this.db.select({ id: users.id }).from(users).limit(1).all().length > 0
    );
  }

  async createOwner(
    setupToken: string,
    expectedSetupToken: string,
    input: { username: string; displayName: string; password: string },
  ) {
    if (!constantTimeEqual(setupToken, expectedSetupToken))
      throw new AccountError(401, 'Setup token is invalid.');
    if (this.hasUsers())
      throw new AccountError(
        409,
        'Initial owner setup has already been completed.',
      );

    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    const user = this.db.transaction((transaction) => {
      if (
        transaction.select({ id: users.id }).from(users).limit(1).all().length
      )
        throw new AccountError(
          409,
          'Initial owner setup has already been completed.',
        );
      const row: UserRow = {
        id: randomUUID(),
        username: input.username.toLowerCase(),
        displayName: input.displayName,
        passwordHash,
        role: 'owner',
        disabledAt: null,
        mustChangePassword: false,
        createdAt: this.now(),
      };
      transaction.insert(users).values(row).run();
      return row;
    });
    return this.createSession(user);
  }

  async login(username: string, password: string) {
    const user = this.db
      .select()
      .from(users)
      .where(sql`lower(${users.username}) = ${username.toLowerCase()}`)
      .get();
    const passwordMatches = await argon2.verify(
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
      password,
    );
    if (!user || user.disabledAt !== null || !passwordMatches)
      throw new AccountError(401, 'Username or password is incorrect.');
    // Password hashing yields to the event loop. A reset/disable may have
    // revoked this login while verification was in flight.
    const latest = this.db
      .select()
      .from(users)
      .where(eq(users.id, user.id))
      .get();
    if (
      !latest ||
      latest.disabledAt !== null ||
      latest.passwordHash !== user.passwordHash
    )
      throw new AccountError(401, 'Username or password is incorrect.');
    return this.createSession(latest);
  }

  private createSession(user: UserRow) {
    const token = randomBytes(32).toString('base64url');
    const csrfToken = randomBytes(32).toString('base64url');
    const now = this.now();
    this.db.delete(sessions).where(lte(sessions.expiresAt, now)).run();
    this.db
      .insert(sessions)
      .values({
        tokenHash: tokenHash(token),
        userId: user.id,
        csrfToken,
        createdAt: now,
        expiresAt: now + SESSION_LIFETIME_MS,
      })
      .run();
    return { token, csrfToken, user: toUser(user) };
  }

  authenticate(token: string | undefined) {
    if (!token) return undefined;
    const session = this.db
      .select({ user: users, session: sessions })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, tokenHash(token)),
          gt(sessions.expiresAt, this.now()),
        ),
      )
      .get();
    if (!session || session.user.disabledAt !== null) return undefined;
    return { user: toUser(session.user), csrfToken: session.session.csrfToken };
  }

  logout(token: string, csrfToken: string | undefined) {
    const hash = tokenHash(token);
    const session = this.db
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hash))
      .get();
    if (!session) return;
    if (!csrfToken || !constantTimeEqual(session.csrfToken, csrfToken))
      throw new AccountError(401, 'Session or CSRF token is invalid.');
    this.db.delete(sessions).where(eq(sessions.tokenHash, hash)).run();
  }

  verifyCsrf(token: string, suppliedCsrfToken: string | undefined) {
    if (!suppliedCsrfToken) return false;
    const session = this.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.tokenHash, tokenHash(token)),
          gt(sessions.expiresAt, this.now()),
        ),
      )
      .get();
    return Boolean(
      session && constantTimeEqual(session.csrfToken, suppliedCsrfToken),
    );
  }

  revokeToken(token: string) {
    this.db
      .delete(sessions)
      .where(eq(sessions.tokenHash, tokenHash(token)))
      .run();
  }

  revokeUserSessions(userId: string) {
    this.db.transaction((tx) => {
      tx.delete(sessions).where(eq(sessions.userId, userId)).run();
      // Security transitions must also invalidate in-flight OAuth refreshes.
      // Re-enabling an account cannot make a revoked grant's version valid again.
      tx.delete(mcpOAuthGrants).where(eq(mcpOAuthGrants.ownerId, userId)).run();
    });
  }

  private owner(actorId: string) {
    const actor = this.db
      .select()
      .from(users)
      .where(eq(users.id, actorId))
      .get();
    if (
      !actor ||
      actor.disabledAt !== null ||
      actor.mustChangePassword ||
      actor.role !== 'owner'
    )
      throw new AccountError(
        403,
        'Only the active instance owner can manage accounts.',
      );
    return actor;
  }

  listUsers(actorId: string): ManagedUser[] {
    this.owner(actorId);
    return this.db
      .select()
      .from(users)
      .all()
      .map((row) => ({ ...toUser(row), disabled: row.disabledAt !== null }));
  }

  async createMember(
    actorId: string,
    input: { username: string; displayName: string; password: string },
  ) {
    this.owner(actorId);
    const parsed = memberInputSchema.safeParse(input);
    if (!parsed.success)
      throw new AccountError(
        400,
        'Invalid member fields. Passwords require at least 12 characters.',
      );
    const passwordHash = await this.hashPassword(parsed.data.password);
    return this.db.transaction((tx) => {
      this.owner(actorId);
      if (tx.select({ id: users.id }).from(users).all().length >= 100)
        throw new AccountError(409, 'Account limit reached.');
      const username = parsed.data.username.toLowerCase();
      if (
        tx
          .select()
          .from(users)
          .where(sql`lower(${users.username}) = ${username}`)
          .get()
      )
        throw new AccountError(409, 'Username is already in use.');
      const row: UserRow = {
        id: randomUUID(),
        username,
        displayName: parsed.data.displayName,
        passwordHash,
        role: 'member',
        mustChangePassword: true,
        disabledAt: null,
        createdAt: this.now(),
      };
      tx.insert(users).values(row).run();
      return { ...toUser(row), disabled: false };
    });
  }

  async manageMember(
    actorId: string,
    userId: string,
    action:
      | { action: 'disable'; disabled: boolean }
      | { action: 'resetPassword'; password: string },
  ) {
    this.owner(actorId);
    const passwordHash =
      action.action === 'resetPassword'
        ? await this.hashPassword(action.password)
        : undefined;
    return this.db.transaction((tx) => {
      this.owner(actorId);
      const member = tx.select().from(users).where(eq(users.id, userId)).get();
      if (!member) throw new AccountError(404, 'Account not found.');
      if (member.role !== 'member')
        throw new AccountError(
          409,
          'Owner access cannot be changed through member administration.',
        );
      if (action.action === 'disable')
        tx.update(users)
          .set({ disabledAt: action.disabled ? this.now() : null })
          .where(eq(users.id, userId))
          .run();
      else
        tx.update(users)
          .set({ passwordHash: passwordHash!, mustChangePassword: true })
          .where(eq(users.id, userId))
          .run();
      this.revokeUserSessions(userId);
      const updated = tx
        .select()
        .from(users)
        .where(eq(users.id, userId))
        .get()!;
      return { ...toUser(updated), disabled: updated.disabledAt !== null };
    });
  }

  updateProfile(userId: string, input: { displayName: string }) {
    const parsed = profileInputSchema.safeParse(input);
    if (!parsed.success) throw new AccountError(400, 'Invalid display name.');
    this.db.update(users).set(parsed.data).where(eq(users.id, userId)).run();
    const row = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!row) throw new AccountError(404, 'Account not found.');
    return toUser(row);
  }

  async changeOwnPassword(
    token: string,
    currentPassword: string,
    password: string,
  ) {
    const session = this.authenticate(token);
    if (!session) throw new AccountError(401, 'Sign in to continue.');
    const before = this.db
      .select()
      .from(users)
      .where(eq(users.id, session.user.id))
      .get()!;
    if (!(await argon2.verify(before.passwordHash, currentPassword)))
      throw new AccountError(401, 'Current password is incorrect.');
    if (currentPassword === password)
      throw new AccountError(400, 'Choose a different password.');
    const passwordHash = await this.hashPassword(password);
    this.db.transaction((tx) => {
      const latest = tx
        .select()
        .from(users)
        .where(eq(users.id, before.id))
        .get();
      if (
        !this.authenticate(token) ||
        latest?.passwordHash !== before.passwordHash
      )
        throw new AccountError(401, 'Your session changed. Sign in again.');
      tx.update(users)
        .set({ passwordHash, mustChangePassword: false })
        .where(eq(users.id, before.id))
        .run();
      this.revokeUserSessions(before.id);
    });
  }

  private async hashPassword(password: string) {
    if (!passwordSchema.safeParse(password).success)
      throw new AccountError(400, 'Passwords require 12–256 characters.');
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  async recoverOwner(username: string, password: string) {
    const passwordHash = await this.hashPassword(password);
    this.db.transaction((tx) => {
      const owner = tx
        .select()
        .from(users)
        .where(
          and(
            sql`lower(${users.username}) = ${username.toLowerCase()}`,
            eq(users.role, 'owner'),
          ),
        )
        .get();
      if (!owner) throw new AccountError(404, 'Owner account not found.');
      tx.update(users)
        .set({ passwordHash, mustChangePassword: true, disabledAt: null })
        .where(eq(users.id, owner.id))
        .run();
      this.revokeUserSessions(owner.id);
    });
  }
}
