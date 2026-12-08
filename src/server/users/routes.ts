import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  changePasswordSchema,
  loginSchema,
  memberCreateSchema,
  memberPasswordSchema,
  profileSchema,
  signupSchema,
  type SessionInfo,
} from '../../shared/api.js';
import type { AppEnv } from '../http.js';
import { HttpError, readJson, requireOwner } from '../http.js';
import type { UserService } from './users.js';

export const SESSION_COOKIE = 'betterchat_session';

export function sessionCookie(context: Context) {
  return getCookie(context, SESSION_COOKIE);
}

/**
 * The session credential for a request: the session cookie for browser clients,
 * or an `Authorization: Bearer <token>` header for desktop and mobile clients
 * that cannot send a cross-site cookie.
 */
export function sessionToken(context: Context): string | undefined {
  const authorization = context.req.header('authorization');
  if (authorization) {
    const [scheme, token] = authorization.split(' ');
    if (scheme?.toLowerCase() === 'bearer' && token?.trim())
      return token.trim();
  }
  return sessionCookie(context);
}

/** Starts a session, sets the cookie, and returns the token. */
function startSession(
  context: Context,
  users: UserService,
  userId: string,
  secure: boolean,
): string {
  const token = users.createSession(userId);
  setCookie(context, SESSION_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
  });
  return token;
}

/** Routes available without signing in. */
export function sessionRoutes(users: UserService, secureCookies: boolean) {
  return new Hono()
    .get('/session', (c) => {
      const body: SessionInfo = {
        user: users.authenticate(sessionToken(c)) ?? null,
        setupRequired: !users.hasUsers(),
      };
      return c.json(body);
    })
    .post('/setup', async (c) => {
      const input = await readJson(c, signupSchema);
      const owner = await users.createOwner(input);
      const token = startSession(c, users, owner.id, secureCookies);
      return c.json({ user: users.get(owner.id), token });
    })
    .post('/login', async (c) => {
      const { username, password } = await readJson(c, loginSchema);
      const row = await users.login(username, password);
      const token = startSession(c, users, row.id, secureCookies);
      return c.json({ user: users.get(row.id), token });
    })
    .post('/logout', (c) => {
      const token = sessionToken(c);
      if (token) users.endSession(token);
      deleteCookie(c, SESSION_COOKIE, { path: '/' });
      return c.body(null, 204);
    });
}

/** Routes for the signed-in user's own account and, for the owner, members. */
export function accountRoutes(
  users: UserService,
  options: {
    secureCookies: boolean;
    beforeDeleteUser: (id: string) => Promise<void>;
  },
) {
  return new Hono<AppEnv>()
    .patch('/me', async (c) => {
      const changes = await readJson(c, profileSchema);
      return c.json(users.updateProfile(c.var.user.id, changes));
    })
    .post('/me/password', async (c) => {
      const { currentPassword, newPassword } = await readJson(
        c,
        changePasswordSchema,
      );
      await users.changePassword(c.var.user.id, currentPassword, newPassword);
      // Changing the password ends every session; start a fresh one here.
      startSession(c, users, c.var.user.id, options.secureCookies);
      return c.body(null, 204);
    })
    .get('/members', (c) => {
      requireOwner(c.var.user);
      return c.json(users.listMembers());
    })
    .post('/members', async (c) => {
      requireOwner(c.var.user);
      const input = await readJson(c, memberCreateSchema);
      return c.json(await users.createMember(input), 201);
    })
    .post('/members/:id/password', async (c) => {
      requireOwner(c.var.user);
      const { password } = await readJson(c, memberPasswordSchema);
      users.getMember(c.req.param('id'));
      await users.setPassword(c.req.param('id'), password);
      return c.body(null, 204);
    })
    .delete('/members/:id', async (c) => {
      requireOwner(c.var.user);
      const id = c.req.param('id');
      if (users.getMember(id).role === 'owner')
        throw new HttpError(400, 'The owner account cannot be deleted.');
      await options.beforeDeleteUser(id);
      users.deleteMember(id);
      return c.body(null, 204);
    });
}
