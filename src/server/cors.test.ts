import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  startTestServer,
  type TestServer,
} from '../../tests/helpers/server.js';
import { isAllowedOrigin } from './cors.js';

describe('isAllowedOrigin', () => {
  it('allows packaged desktop origins', () => {
    for (const origin of [
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
    ])
      expect(isAllowedOrigin(origin, 'anything', '', [])).toBe(true);
  });

  it('allows Tauri dev webview origins', () => {
    for (const origin of ['http://127.0.0.1:1420', 'http://localhost:1420'])
      expect(isAllowedOrigin(origin, 'nas.local:3000', '', [])).toBe(true);
  });

  it('allows configured extra origins, ignoring case', () => {
    expect(
      isAllowedOrigin('https://app.example', 'host', '', [
        'https://app.example',
      ]),
    ).toBe(true);
    expect(
      isAllowedOrigin('https://APP.example', 'host', '', [
        'https://app.example',
      ]),
    ).toBe(true);
  });

  it('allows the request’s own origin', () => {
    expect(
      isAllowedOrigin(
        'http://localhost:3000',
        'localhost:3000',
        'http://localhost:3000',
        [],
      ),
    ).toBe(true);
  });

  it('matches the Host header host:port, filling default ports', () => {
    expect(
      isAllowedOrigin('http://nas.local:3000', 'nas.local:3000', '', []),
    ).toBe(true);
    expect(isAllowedOrigin('http://nas.local', 'nas.local:80', '', [])).toBe(
      true,
    );
    expect(isAllowedOrigin('https://nas.local', 'nas.local:443', '', [])).toBe(
      true,
    );
  });

  it('rejects empty, foreign, and mismatched origins', () => {
    expect(
      isAllowedOrigin('', 'nas.local:3000', 'http://nas.local:3000', []),
    ).toBe(false);
    expect(
      isAllowedOrigin(
        'https://evil.example',
        'nas.local:3000',
        'http://nas.local:3000',
        [],
      ),
    ).toBe(false);
    expect(
      isAllowedOrigin('http://nas.local:4000', 'nas.local:3000', '', []),
    ).toBe(false);
  });
});

describe('CORS middleware', () => {
  let server: TestServer;
  beforeEach(async () => {
    server = await startTestServer();
  });
  afterEach(async () => {
    await server.close();
  });

  it('returns CORS headers for an allowed desktop origin', async () => {
    const response = await server.raw('/api/session', {
      headers: { Origin: 'tauri://localhost' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'tauri://localhost',
    );
    expect(response.headers.get('access-control-allow-credentials')).toBe(
      'true',
    );
  });

  it('answers a preflight for an allowed origin', async () => {
    const response = await server.raw('/api/session', {
      method: 'OPTIONS',
      headers: {
        Origin: 'tauri://localhost',
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe(
      'tauri://localhost',
    );
    expect(response.headers.get('access-control-allow-methods')).toContain(
      'POST',
    );
    expect(response.headers.get('access-control-allow-headers')).toContain(
      'Authorization',
    );
  });

  it('omits CORS headers for an unknown origin', async () => {
    const response = await server.raw('/api/session', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('blocks a cross-origin state change from an unknown origin', async () => {
    await server.setup();
    const response = await server.raw('/api/logout', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    expect(response.status).toBe(403);
  });
});
