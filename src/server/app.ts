import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { API_PATH } from '../shared/api.js';
import { infoRoutes } from './routes/info.js';

export interface AppOptions {
  serverId: string;
  allowedOrigins?: string[];
}

export function createApp({ serverId, allowedOrigins = [] }: AppOptions) {
  const app = new Hono();
  app.use('*', secureHeaders());
  app.use(
    '/api/*',
    cors({
      origin: (origin) =>
        allowedOrigins.includes(origin) ? origin : undefined,
      allowMethods: ['GET', 'OPTIONS'],
      allowHeaders: ['Content-Type'],
      maxAge: 600,
    }),
  );
  app.get('/healthz', (context) => context.json({ status: 'ok' }));
  app.route(API_PATH, infoRoutes(serverId));
  // API misses must never fall through to the frontend's HTML fallback.
  app.all('/api', (context) =>
    context.json(
      { error: { code: 'NOT_FOUND', message: 'API endpoint not found' } },
      404,
    ),
  );
  app.all('/api/*', (context) =>
    context.json(
      { error: { code: 'NOT_FOUND', message: 'API endpoint not found' } },
      404,
    ),
  );
  app.notFound((context) =>
    context.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404),
  );
  app.onError((_error, context) =>
    context.json(
      {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected server error occurred',
        },
      },
      500,
    ),
  );
  return app;
}
