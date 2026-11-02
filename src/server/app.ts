import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { API_PATH } from '../shared/api.js';
import { infoRoutes } from './routes/info.js';
import { chatRoutes } from './chat/routes.js';
import { authRoutes } from './routes/auth.js';
import type { AccountService } from './services/accounts.js';
import { spikeRoutes } from './spike/routes.js';
import type { ConversationService } from './spike/conversations.js';

import type { ModelCatalogService } from './services/model-catalog.js';
import type { ProviderService } from './services/providers.js';
import type { ProjectService } from './services/projects.js';
import type { PortabilityService } from './services/portability.js';
import type { PreferenceService } from './services/preferences.js';
import type { McpService } from './services/mcp.js';
import type { DocumentService } from './services/documents.js';
import type { WebSearchService } from './services/web-search.js';

export interface AppOptions {
  serverId: string;
  allowedOrigins?: string[];
  spike?: { token: string; service: ConversationService };
  chat?: ConversationService;
  models?: ModelCatalogService;
  providers?: ProviderService;
  projects?: ProjectService;
  portability?: PortabilityService;
  preferences?: PreferenceService;
  webSearch?: WebSearchService;
  documents?: DocumentService;
  mcp?: McpService;
  accounts?: {
    service: AccountService;
    setupToken: string;
    secureCookies?: boolean;
  };
}

export function createApp({
  serverId,
  allowedOrigins = [],
  spike,
  chat,
  models,
  providers,
  projects,
  portability,
  preferences,
  webSearch,
  documents,
  mcp,
  accounts,
}: AppOptions) {
  const app = new Hono();
  app.use('*', secureHeaders());
  app.use(
    '/api/*',
    cors({
      origin: (origin) =>
        allowedOrigins.includes(origin) ? origin : undefined,
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
      maxAge: 600,
    }),
  );
  app.get('/healthz', (context) => context.json({ status: 'ok' }));
  app.route(
    API_PATH,
    infoRoutes(serverId, Boolean(spike || chat), Boolean(accounts)),
  );
  if (accounts)
    app.route(
      `${API_PATH}/auth`,
      authRoutes(
        accounts.service,
        accounts.setupToken,
        allowedOrigins,
        accounts.secureCookies,
      ),
    );
  if (spike)
    app.route(`${API_PATH}/spike`, spikeRoutes(spike.service, spike.token));
  if (chat && accounts)
    app.route(
      `${API_PATH}/chat`,
      chatRoutes(
        chat,
        accounts.service,
        models,
        providers,
        projects,
        portability,
        preferences,
        webSearch,
        documents,
        mcp,
        allowedOrigins,
      ),
    );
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
