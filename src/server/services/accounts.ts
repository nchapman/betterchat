import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import argon2 from 'argon2';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { sessions, users, type UserRow } from '../db/schema.js';
import type { openDatabase } from '../db/database.js';
import type { User } from '../../shared/auth.js';

type Db = ReturnType<typeof openDatabase>['db'];
const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,p=1,t=2$bTtpOQ0T9J/2ExD5YBLQng$bShIPuqiuoG+kMhwjMR+q1ASCK8saCEpdVa3BRyoq4Q';

export class AccountError extends Error {
  constructor(
    public readonly status: 401 | 409,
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
    if (!user || user.disabledAt || !passwordMatches)
      throw new AccountError(401, 'Username or password is incorrect.');
    return this.createSession(user);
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
    if (!session || session.user.disabledAt) return undefined;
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
    this.db.delete(sessions).where(eq(sessions.userId, userId)).run();
  }

  async changePassword(userId: string, password: string) {
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    this.db
      .update(users)
      .set({ passwordHash, mustChangePassword: false })
      .where(eq(users.id, userId))
      .run();
    this.revokeUserSessions(userId);
  }
}
