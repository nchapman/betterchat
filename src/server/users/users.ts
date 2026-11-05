import { createHash, randomBytes, randomUUID } from 'node:crypto';
import argon2 from 'argon2';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { Member, User } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { sessions, users, type UserRow } from '../db/schema.js';
import { HttpError, notFound } from '../http.js';

const SESSION_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const hashPassword = (password: string) =>
  argon2.hash(password, { type: argon2.argon2id });

function toUser(row: UserRow): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    instructions: row.instructions,
  };
}

function toMember(row: UserRow): Member {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    createdAt: row.createdAt.getTime(),
  };
}

interface NewUser {
  username: string;
  displayName: string;
  password: string;
}

export class UserService {
  constructor(private readonly db: Db) {}

  hasUsers() {
    return Boolean(this.db.select({ id: users.id }).from(users).get());
  }

  /** Creates the owner account. Only allowed while there are no users. */
  async createOwner(input: NewUser) {
    if (this.hasUsers()) throw new HttpError(409, 'Setup is already complete.');
    return this.insert(input, 'owner');
  }

  createMember(input: NewUser) {
    return this.insert(input, 'member').then(toMember);
  }

  private async insert(input: NewUser, role: UserRow['role']) {
    const existing = this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, input.username))
      .get();
    if (existing) throw new HttpError(409, 'That username is taken.');
    const row = this.db
      .insert(users)
      .values({
        id: randomUUID(),
        username: input.username,
        displayName: input.displayName,
        passwordHash: await hashPassword(input.password),
        role,
      })
      .returning()
      .get();
    return row;
  }

  async login(username: string, password: string) {
    const row = this.db
      .select()
      .from(users)
      .where(eq(users.username, username))
      .get();
    if (!row || !(await argon2.verify(row.passwordHash, password)))
      throw new HttpError(401, 'Incorrect username or password.');
    return row;
  }

  /** Starts a session and returns its secret token for the cookie. */
  createSession(userId: string) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db
      .delete(sessions)
      .where(lte(sessions.expiresAt, new Date(now)))
      .run();
    this.db
      .insert(sessions)
      .values({
        tokenHash: hashToken(token),
        userId,
        expiresAt: new Date(now + SESSION_LIFETIME_MS),
      })
      .run();
    return token;
  }

  authenticate(token: string | undefined): User | undefined {
    if (!token) return undefined;
    const row = this.db
      .select({ user: users })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(
        and(
          eq(sessions.tokenHash, hashToken(token)),
          gt(sessions.expiresAt, new Date()),
        ),
      )
      .get();
    return row ? toUser(row.user) : undefined;
  }

  endSession(token: string) {
    this.db
      .delete(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)))
      .run();
  }

  get(userId: string) {
    const row = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!row) throw notFound('Account not found.');
    return toUser(row);
  }

  updateProfile(
    userId: string,
    changes: {
      displayName?: string | undefined;
      instructions?: string | undefined;
    },
  ) {
    const values = Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(values).length)
      this.db.update(users).set(values).where(eq(users.id, userId)).run();
    return this.get(userId);
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    const row = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!row || !(await argon2.verify(row.passwordHash, currentPassword)))
      throw new HttpError(400, 'Current password is incorrect.');
    await this.setPassword(userId, newPassword);
  }

  /** Sets a password and signs the account out everywhere. */
  async setPassword(userId: string, password: string) {
    const passwordHash = await hashPassword(password);
    this.db.transaction((tx) => {
      tx.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
      tx.delete(sessions).where(eq(sessions.userId, userId)).run();
    });
  }

  listMembers() {
    return this.db
      .select()
      .from(users)
      .orderBy(users.createdAt)
      .all()
      .map(toMember);
  }

  getMember(userId: string) {
    const row = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!row) throw notFound('Account not found.');
    return row;
  }

  deleteMember(userId: string) {
    if (this.getMember(userId).role === 'owner')
      throw new HttpError(400, 'The owner account cannot be deleted.');
    this.db.delete(users).where(eq(users.id, userId)).run();
  }
}
