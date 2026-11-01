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

const config = readConfig(process.env);
const database = openDatabase(config.dataDir);
for (const directory of ['uploads', 'derived']) {
  mkdirSync(join(config.dataDir, directory), { recursive: true });
}
const accounts = new AccountService(database.db);
const spikeConfig = readSpikeConfig(process.env);
const generator = spikeConfig ? createGenerator(spikeConfig) : undefined;
const spike =
  spikeConfig && generator
    ? {
        token: spikeConfig.token,
        service: new ConversationService(generator),
      }
    : undefined;
const chat = generator
  ? new ConversationService(
      generator,
      120_000,
      new SqliteConversationPersistence(database.db),
    )
  : undefined;
const setupToken = config.setupToken ?? randomBytes(32).toString('hex');
if (!accounts.hasUsers()) {
  if (config.setupToken)
    console.info('Initial owner setup token is configured in SETUP_TOKEN.');
  else console.info(`Initial owner setup token: ${setupToken}`);
}
const app = createApp({
  serverId: database.serverId,
  accounts: {
    service: accounts,
    setupToken,
    secureCookies: config.cookieSecure,
  },
  allowedOrigins: config.allowedOrigins,
  ...(spike ? { spike } : {}),
  ...(chat ? { chat } : {}),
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
  mountFrontend(app, fileURLToPath(new URL('../client/', import.meta.url)));
}
const server = serve(
  { fetch: app.fetch, hostname: config.host, port: config.port },
  (address) => {
    console.info(`BetterChat API listening on ${config.host}:${address.port}`);
  },
);

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  spike?.service.close();
  chat?.close();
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
