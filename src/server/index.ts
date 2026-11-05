import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { serveClient } from './static.js';

const config = readConfig(process.env);
// Keep the database and uploads private to the service user.
process.umask(0o077);
const { app, close } = createApp(config);
if (config.production)
  serveClient(app, fileURLToPath(new URL('../client/', import.meta.url)));

const server = serve(
  { fetch: app.fetch, hostname: config.host, port: config.port },
  (info) =>
    console.info(`BetterChat listening on http://${info.address}:${info.port}`),
);

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close();
  await close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
