import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { mountFrontend } from './static.js';
import { AccountService } from './services/accounts.js';
import { readSpikeConfig } from './spike/config.js';
import { createGenerator } from './spike/provider.js';
import { ConversationService } from './spike/conversations.js';
import { SqliteConversationPersistence } from './chat/persistence.js';

import { ModelCatalogService } from './services/model-catalog.js';
import { ProviderService } from './services/providers.js';
import { ProjectService } from './services/projects.js';
import { PortabilityService } from './services/portability.js';
import { PreferenceService } from './services/preferences.js';
import { DocumentService } from './services/documents.js';
import { WebSearchService } from './services/web-search.js';
import { SecretBox, loadSecretKey } from './services/secret-box.js';
import { providers as providerTable, mcpConnections } from './db/schema.js';
import { McpService } from './services/mcp.js';

export interface StartServerOptions {
  webSearch?: WebSearchService;
  frontendDirectory?: string;
}

export function startServer({
  webSearch,
  frontendDirectory,
}: StartServerOptions = {}) {
  // Keep newly created SQLite/WAL files and data directories private to the service user.
  process.umask(0o077);
  const config = readConfig(process.env);
  const database = openDatabase(config.dataDir);
  for (const directory of ['uploads', 'derived']) {
    mkdirSync(join(config.dataDir, directory), { recursive: true });
  }
  const accounts = new AccountService(database.db);
  const spikeConfig = readSpikeConfig(process.env);
  const secrets = new SecretBox(
    loadSecretKey(
      join(config.dataDir, 'encryption.key'),
      Boolean(
        database.db.select().from(providerTable).limit(1).get() ||
        database.db.select().from(mcpConnections).limit(1).get(),
      ),
    ),
  );
  const providers = new ProviderService(
    database.db,
    secrets,
    config.modelsDevEnabled,
  );
  const mcp = new McpService(database.db, secrets);
  const generator = spikeConfig ? createGenerator(spikeConfig) : undefined;
  const spike =
    spikeConfig && generator
      ? {
          token: spikeConfig.token,
          service: new ConversationService(generator),
        }
      : undefined;
  const chat = new ConversationService(
    async function* (messages, signal, model, context) {
      if (context?.providerId && context.ownerId) {
        const connection = providers.resolve(
          context.ownerId,
          context.providerId,
        );
        yield* createGenerator(connection)(messages, signal, model, context);
      } else if (generator) {
        yield* generator(messages, signal, model, context);
      } else {
        throw new Error(
          'Select a configured provider connection before sending.',
        );
      }
    },
    120_000,
    new SqliteConversationPersistence(database.db),
  );
  const setupToken = config.setupToken ?? randomBytes(32).toString('hex');
  if (!accounts.hasUsers()) {
    if (config.setupToken)
      console.info('Initial owner setup token is configured in SETUP_TOKEN.');
    else console.info(`Initial owner setup token: ${setupToken}`);
  }
  const documents = new DocumentService(database.db);
  documents.start();
  const app = createApp({
    serverId: database.serverId,
    accounts: {
      service: accounts,
      setupToken,
      secureCookies: config.cookieSecure,
    },
    allowedOrigins: config.allowedOrigins,
    ...(spike ? { spike } : {}),
    chat,
    providers,
    projects: new ProjectService(database.db),
    portability: new PortabilityService(database.db),
    preferences: new PreferenceService(database.db),
    webSearch: webSearch ?? new WebSearchService(config.webSearch),
    documents,
    mcp,
    ...(spikeConfig
      ? {
          models: new ModelCatalogService({
            baseURL: spikeConfig.baseURL,
            model: spikeConfig.model,
            apiKey: spikeConfig.apiKey,
            metadataEnabled: config.modelsDevEnabled,
          }),
        }
      : {}),
  });
  if (config.production) {
    mountFrontend(
      app,
      frontendDirectory ??
        fileURLToPath(new URL('../client/', import.meta.url)),
    );
  }
  const server = serve(
    { fetch: app.fetch, hostname: config.host, port: config.port },
    (address) => {
      console.info(
        `BetterChat API listening on ${config.host}:${address.port}`,
      );
    },
  );

  let closing = false;
  function shutdown() {
    if (closing) return;
    closing = true;
    spike?.service.close();
    chat?.close();
    mcp.close();
    documents.close();
    // Bound shutdown if a client holds a connection open indefinitely.
    const timeout = setTimeout(() => {
      if ('closeAllConnections' in server) server.closeAllConnections();
      database.close();
      process.exit(1);
    }, 10_000);
    timeout.unref();
    server.close((error) => {
      clearTimeout(timeout);
      database.close();
      process.exit(error ? 1 : 0);
    });
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
