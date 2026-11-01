import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { Hono, type Context } from 'hono';
import {
  authResponseSchema,
  loginSchema,
  setupOwnerSchema,
  changePasswordSchema,
  memberInputSchema,
  memberActionSchema,
  profileInputSchema,
  type User,
} from '../../shared/auth.js';
import { AccountError, AccountService } from '../services/accounts.js';
import { LoginLimiter } from '../services/login-limiter.js';

export const SESSION_COOKIE_NAME = 'betterchat_session';

function clientAddress(context: Context) {
  const env = context.env as
    { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'unknown';
}

function responseSession(
  context: Context,
  session: Awaited<ReturnType<AccountService['login']>>,
  allowBearer: boolean,
  secureCookies: boolean,
) {
  const secure = secureCookies;
  setCookie(context, SESSION_COOKIE_NAME, session.token, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
  });
  const body = authResponseSchema.parse({
    user: session.user,
    csrfToken: session.csrfToken,
    ...(allowBearer ? { sessionToken: session.token } : {}),
  });
  return context.json(body);
}

export function authRoutes(
  accounts: AccountService,
  setupToken: string,
  allowedOrigins: string[] = [],
  secureCookies = false,
) {
  const routes = new Hono();
  const loginLimiter = new LoginLimiter();
  routes.use('*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    await next();
  });
  routes.use(
    '*',
    bodyLimit({
      maxSize: 16_000,
      onError: (context) =>
        context.json(
          {
            error: {
              code: 'BODY_TOO_LARGE',
              message: 'Request body is too large.',
            },
          },
          413,
        ),
    }),
  );
  routes.get('/status', (context) =>
    context.json({ setupRequired: !accounts.hasUsers() }),
  );
  routes.post('/setup', async (context) => {
    if (
      !context.req
        .header('Content-Type')
        ?.toLowerCase()
        .includes('application/json')
    )
      return context.json(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'Expected a JSON request.',
          },
        },
        415,
      );
    const parsed = setupOwnerSchema.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return context.json(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'Check the owner setup fields.',
          },
        },
        400,
      );
    try {
      const { setupToken: suppliedToken, ...input } = parsed.data;
      const session = await accounts.createOwner(
        suppliedToken,
        setupToken,
        input,
      );
      const origin = context.req.header('Origin');
      return responseSession(
        context,
        session,
        Boolean(origin && allowedOrigins.includes(origin)),
        secureCookies,
      );
    } catch (error) {
      if (error instanceof AccountError)
        return context.json(
          { error: { code: 'AUTH_ERROR', message: error.message } },
          error.status,
        );
      throw error;
    }
  });
  routes.post('/login', async (context) => {
    if (
      !context.req
        .header('Content-Type')
        ?.toLowerCase()
        .includes('application/json')
    )
      return context.json(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'Expected a JSON request.',
          },
        },
        415,
      );
    const parsed = loginSchema.safeParse(
      await context.req.json().catch(() => undefined),
    );
    if (!parsed.success)
      return context.json(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'Check your username and password.',
          },
        },
        400,
      );
    const address = clientAddress(context);
    const release = loginLimiter.acquire(parsed.data.username, address);
    if (!release)
      return context.json(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many sign-in attempts. Try again later.',
          },
        },
        429,
      );
    try {
      const session = await accounts.login(
        parsed.data.username,
        parsed.data.password,
      );
      loginLimiter.succeeded(parsed.data.username, address);
      const origin = context.req.header('Origin');
      return responseSession(
        context,
        session,
        Boolean(origin && allowedOrigins.includes(origin)),
        secureCookies,
      );
    } catch (error) {
      if (error instanceof AccountError)
        return context.json(
          { error: { code: 'AUTH_ERROR', message: error.message } },
          error.status,
        );
      throw error;
    } finally {
      release();
    }
  });
  routes.get('/me', (context) => {
    const bearer = context.req
      .header('Authorization')
      ?.match(/^Bearer (.+)$/i)?.[1];
    const session = accounts.authenticate(
      bearer ?? getCookie(context, SESSION_COOKIE_NAME),
    );
    if (!session)
      return context.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
        401,
      );
    return context.json({ user: session.user, csrfToken: session.csrfToken });
  });
  routes.post('/logout', (context) => {
    const bearer = context.req
      .header('Authorization')
      ?.match(/^Bearer (.+)$/i)?.[1];
    const token = bearer ?? getCookie(context, SESSION_COOKIE_NAME);
    if (!token)
      return context.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
        401,
      );
    if (bearer) accounts.revokeToken(token);
    else {
      try {
        accounts.logout(token, context.req.header('X-CSRF-Token'));
      } catch (error) {
        if (error instanceof AccountError)
          return context.json(
            { error: { code: 'AUTH_ERROR', message: error.message } },
            error.status,
          );
        throw error;
      }
    }
    deleteCookie(context, SESSION_COOKIE_NAME, {
      path: '/',
      secure: secureCookies,
      sameSite: 'Lax',
    });
    return context.json({ ok: true });
  });
  const protectedRoutes = new Hono<{
    Variables: { token: string; user: User };
  }>();
  protectedRoutes.use('*', async (context, next) => {
    const bearer = context.req
      .header('Authorization')
      ?.match(/^Bearer (.+)$/i)?.[1];
    const token = bearer ?? getCookie(context, SESSION_COOKIE_NAME);
    const session = accounts.authenticate(token);
    if (!token || !session) throw new AccountError(401, 'Sign in to continue.');
    if (
      context.req.method !== 'GET' &&
      !bearer &&
      !accounts.verifyCsrf(token, context.req.header('X-CSRF-Token'))
    )
      throw new AccountError(401, 'Session or CSRF token is invalid.');
    if (
      session.user.mustChangePassword &&
      !context.req.path.endsWith('/password') &&
      !context.req.path.endsWith('/logout-all')
    )
      throw new AccountError(
        403,
        'Change your temporary password before continuing.',
      );
    context.set('token', token);
    context.set('user', session.user);
    if (context.req.method === 'GET') return next();
    const key = `account:${session.user.id}`;
    const address = clientAddress(context);
    const release = loginLimiter.acquire(key, address);
    if (!release)
      return context.json(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many account changes. Try again later.',
          },
        },
        429,
      );
    try {
      await next();
      if (context.res.status < 400) loginLimiter.succeeded(key, address);
    } finally {
      release();
    }
  });
  protectedRoutes.post('/password', async (context) => {
    const input = changePasswordSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      throw new AccountError(
        400,
        'Provide your current password and a new password of 12–256 characters.',
      );
    await accounts.changeOwnPassword(
      context.get('token'),
      input.data.currentPassword,
      input.data.password,
    );
    deleteCookie(context, SESSION_COOKIE_NAME, {
      path: '/',
      secure: secureCookies,
      sameSite: 'Lax',
    });
    return context.json({ ok: true });
  });
  protectedRoutes.post('/logout-all', (context) => {
    accounts.revokeUserSessions(context.get('user').id);
    deleteCookie(context, SESSION_COOKIE_NAME, {
      path: '/',
      secure: secureCookies,
      sameSite: 'Lax',
    });
    return context.json({ ok: true });
  });
  protectedRoutes.post('/profile', async (context) => {
    const input = profileInputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      throw new AccountError(400, 'Provide a display name of 1–80 characters.');
    return context.json(
      accounts.updateProfile(context.get('user').id, input.data),
    );
  });
  protectedRoutes.get('/users', (context) =>
    context.json(accounts.listUsers(context.get('user').id)),
  );
  protectedRoutes.post('/users', async (context) => {
    const input = memberInputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      throw new AccountError(
        400,
        'Invalid member fields. Passwords require at least 12 characters.',
      );
    return context.json(
      await accounts.createMember(context.get('user').id, input.data),
      201,
    );
  });
  protectedRoutes.post('/users/:id', async (context) => {
    const input = memberActionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success) throw new AccountError(400, 'Invalid account action.');
    return context.json(
      await accounts.manageMember(
        context.get('user').id,
        context.req.param('id'),
        input.data,
      ),
    );
  });
  routes.route('/account', protectedRoutes);
  routes.onError((error, context) =>
    error instanceof AccountError
      ? context.json(
          { error: { code: 'AUTH_ERROR', message: error.message } },
          error.status,
        )
      : context.json(
          {
            error: {
              code: 'INTERNAL_ERROR',
              message: 'Unexpected account error.',
            },
          },
          500,
        ),
  );
  return routes;
}
