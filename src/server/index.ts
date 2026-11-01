import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { mountFrontend } from './static.js';

const config = readConfig(process.env);
const database = openDatabase(config.dataDir);
for (const directory of ['uploads', 'derived']) {
  mkdirSync(join(config.dataDir, directory), { recursive: true });
}
const app = createApp({
  serverId: database.serverId,
  allowedOrigins: config.allowedOrigins,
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
