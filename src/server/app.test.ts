import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { serverInfoSchema } from '../shared/api.js';
import { createApp } from './app.js';
import { mountFrontend } from './static.js';

const serverId = randomUUID();
const directories: string[] = [];
afterEach(() =>
  directories
    .splice(0)
    .forEach((path) => rmSync(path, { recursive: true, force: true })),
);

describe('application API', () => {
  it('reports health', async () => {
    const response = await createApp({ serverId }).request('/healthz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('advertises only implemented capabilities and a stable identity', async () => {
    const response = await createApp({ serverId }).request('/api/v1/info');
    const info = serverInfoSchema.parse(await response.json());
    expect(info.serverId).toBe(serverId);
    expect(info.capabilities).toEqual({ authentication: false, chat: false });
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it.each(['/api', '/api/v1/missing', '/api/v2/info'])(
    'returns JSON for missing API route %s',
    async (path) => {
      const response = await createApp({ serverId }).request(path, {
        headers: { Accept: 'text/html' },
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        error: { code: 'NOT_FOUND' },
      });
    },
  );

  it('allows an approved remote frontend to preflight tool-policy updates', async () => {
    const app = createApp({
      serverId,
      allowedOrigins: ['https://chat.example.com'],
    });
    const response = await app.request(
      '/api/v1/chat/conversations/example/tool-policy',
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://chat.example.com',
          'Access-Control-Request-Method': 'PUT',
          'Access-Control-Request-Headers': 'authorization,content-type',
        },
      },
    );
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://chat.example.com',
    );
    expect(
      response.headers.get('Access-Control-Allow-Methods')?.split(','),
    ).toContain('PUT');
  });

  it('allows only explicitly configured CORS origins', async () => {
    const app = createApp({
      serverId,
      allowedOrigins: ['https://chat.example.com'],
    });
    const allowed = await app.request('/api/v1/info', {
      headers: { Origin: 'https://chat.example.com' },
    });
    const denied = await app.request('/api/v1/info', {
      headers: { Origin: 'https://other.example.com' },
    });
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://chat.example.com',
    );
    expect(denied.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(allowed.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });
});

describe('production frontend', () => {
  function appWithFrontend() {
    const root = mkdtempSync(join(tmpdir(), 'betterchat-static-'));
    directories.push(root);
    writeFileSync(
      join(root, 'index.html'),
      '<!doctype html><title>BetterChat</title>',
    );
    const app = createApp({ serverId });
    mountFrontend(app, root);
    return app;
  }

  it('serves the entry page and browser navigation fallback', async () => {
    const app = appWithFrontend();
    for (const path of ['/', '/settings']) {
      const response = await app.request(path, {
        headers: { Accept: 'text/html' },
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('<title>BetterChat</title>');
    }
  });

  it('does not turn missing API routes or assets into successful HTML responses', async () => {
    const app = appWithFrontend();
    for (const path of ['/api/v1/missing', '/assets/missing.js']) {
      const response = await app.request(path, {
        headers: { Accept: 'text/html' },
      });
      expect(response.status).toBe(404);
    }
  });
});
