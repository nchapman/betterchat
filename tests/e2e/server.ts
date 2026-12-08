/**
 * Starts everything the browser tests need: the fake model server, the fake
 * MCP server, and the built app on a fresh data directory.
 *
 *   pnpm build && pnpm exec tsx tests/e2e/server.ts
 */
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { createApp } from '../../src/server/app.js';
import { serveClient } from '../../src/server/static.js';
import { startFakeMcp } from '../fixtures/fake-mcp.js';
import { startFakeOpenAI } from '../fixtures/fake-openai.js';

export const E2E_PORT = 4173;
export const DESKTOP_PORT = 4174;
export const FAKE_OPENAI_PORT = 4175;
export const FAKE_MCP_PORT = 4178;

const dataDir = await mkdtemp(join(tmpdir(), 'betterchat-e2e-'));
await startFakeOpenAI(FAKE_OPENAI_PORT);
await startFakeMcp(FAKE_MCP_PORT);

const { app } = createApp({
  dataDir,
  secureCookies: false,
  modelsDevEnabled: false,
  // The desktop client test loads the standalone build from its own origin;
  // allow it just as a packaged Tauri origin is allowed.
  corsOrigins: [`http://127.0.0.1:${DESKTOP_PORT}`],
});
serveClient(app, fileURLToPath(new URL('../../dist/client/', import.meta.url)));
serve({ fetch: app.fetch, hostname: '127.0.0.1', port: E2E_PORT }, () =>
  console.info(`E2E app on http://127.0.0.1:${E2E_PORT} (data: ${dataDir})`),
);

// Serve the packaged desktop client on its own origin so a test can exercise
// the cross-origin + bearer-token path the Tauri app uses (present only after
// `pnpm build:desktop`).
const desktopRoot = fileURLToPath(
  new URL('../../desktop/dist/', import.meta.url),
);
if (existsSync(join(desktopRoot, 'index.html'))) {
  const desktopApp = new Hono();
  serveClient(desktopApp, desktopRoot);
  serve(
    { fetch: desktopApp.fetch, hostname: '127.0.0.1', port: DESKTOP_PORT },
    () =>
      console.info(`E2E desktop client on http://127.0.0.1:${DESKTOP_PORT}`),
  );
}
