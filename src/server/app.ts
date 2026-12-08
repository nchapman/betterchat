import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { corsCsrf } from './cors.js';
import type { ApiErrorBody } from '../shared/api.js';
import { ChatService } from './chats/chats.js';
import { ReplyService } from './chats/replies.js';
import { chatRoutes } from './chats/routes.js';
import { RunRegistry } from './chats/runs.js';
import { DataService } from './data/data.js';
import { dataRoutes } from './data/routes.js';
import { openDatabase } from './db/index.js';
import { FileService } from './files/files.js';
import { stopOcr } from './files/ocr.js';
import { fileRoutes } from './files/routes.js';
import { HttpError, type AppEnv } from './http.js';
import { ProjectService } from './projects/projects.js';
import { projectRoutes } from './projects/routes.js';
import { ModelCatalog } from './providers/models.js';
import { ProviderService } from './providers/providers.js';
import { providerRoutes } from './providers/routes.js';
import { settingsRoutes } from './settings/routes.js';
import { SettingsService } from './settings/settings.js';
import { McpService } from './tools/mcp.js';
import { mcpRoutes } from './tools/routes.js';
import { accountRoutes, sessionToken, sessionRoutes } from './users/routes.js';
import { UserService } from './users/users.js';

export interface AppOptions {
  dataDir: string;
  secureCookies: boolean;
  modelsDevEnabled: boolean;
  /** Extra browser origins allowed to call the API (besides same-origin and
   * packaged desktop origins). */
  corsOrigins?: string[];
  /** Injected in tests to reach fake model and search servers. */
  fetcher?: typeof fetch;
}

/** Wires services and routes. Static files are served by the caller. */
export function createApp(options: AppOptions) {
  const database = openDatabase(options.dataDir);
  const { db } = database;
  const users = new UserService(db);
  const providers = new ProviderService(db, options.fetcher);
  const catalog = new ModelCatalog(db, providers, {
    modelsDevEnabled: options.modelsDevEnabled,
    fetcher: options.fetcher,
  });
  const settings = new SettingsService(db);
  const projects = new ProjectService(db);
  const files = new FileService(db, options.dataDir);
  const chats = new ChatService(db);
  const runs = new RunRegistry();
  const mcp = new McpService(db);
  const replies = new ReplyService({
    chats,
    runs,
    files,
    projects,
    providers,
    catalog,
    settings,
    mcp,
    fetcher: options.fetcher,
  });
  const data = new DataService(db, chats);

  const api = new Hono<AppEnv>()
    .use(async (c, next) => {
      // The application's query cache owns private data caching; proxies and
      // the HTTP cache must not replay one account's responses after logout.
      c.header('Cache-Control', 'no-store');
      await next();
      c.header('Cache-Control', 'no-store');
    })
    .use(corsCsrf(options.corsOrigins ?? []))
    .route('/', sessionRoutes(users, options.secureCookies))
    .use(async (c, next) => {
      const user = users.authenticate(sessionToken(c));
      if (!user) throw new HttpError(401, 'Sign in to continue.');
      c.set('user', user);
      await next();
    })
    .route(
      '/',
      accountRoutes(users, {
        secureCookies: options.secureCookies,
        beforeDeleteUser: (id) => files.deleteUserFiles(id),
      }),
    )
    .route('/', providerRoutes(providers, catalog, settings))
    .route('/', settingsRoutes(settings))
    .route('/', projectRoutes(projects, files))
    .route('/', fileRoutes(files, projects))
    .route('/', chatRoutes(chats, replies, runs, projects))
    .route('/', mcpRoutes(mcp))
    .route('/', dataRoutes(data));

  const app = new Hono()
    // For container health checks; deliberately outside the session gate.
    .get('/healthz', (c) => c.text('ok'))
    .route('/api', api)
    .notFound((c) => c.json<ApiErrorBody>({ error: 'Not found.' }, 404))
    .onError((error, c) => {
      if (error instanceof HttpError)
        return c.json<ApiErrorBody>({ error: error.message }, error.status);
      // Raised by Hono middleware such as the CSRF check.
      if (error instanceof HTTPException)
        return c.json<ApiErrorBody>(
          { error: error.message || 'Request rejected.' },
          error.status,
        );
      console.error(error);
      return c.json<ApiErrorBody>({ error: 'Something went wrong.' }, 500);
    });

  return {
    app,
    async close() {
      runs.stopAll();
      await stopOcr();
      database.close();
    },
  };
}
