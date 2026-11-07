import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync, gunzipSync } from 'node:zlib';
import { Hono } from 'hono';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { serveClient } from './static.js';

let root: string;
let app: Hono;
const html = '<html>Hello world</html>';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'static-test-'));
  mkdirSync(join(root, 'assets'));
  for (const name of ['index.html', 'assets/main-abcdefgh.js', 'plain.js']) {
    writeFileSync(join(root, name), html);
    writeFileSync(join(root, `${name}.br`), brotliCompressSync(html));
    writeFileSync(join(root, `${name}.gz`), gzipSync(html));
  }
  app = new Hono();
  app.get('/api/events', (c) =>
    c.body('data: hello\n\n', 200, { 'Content-Type': 'text/event-stream' }),
  );
  serveClient(app, root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('caches only hashed assets immutably', async () => {
  const asset = await app.request('/assets/main-abcdefgh.js');
  expect(asset.headers.get('cache-control')).toBe(
    'public, max-age=31536000, immutable',
  );
  expect((await app.request('/plain.js')).headers.get('cache-control')).toBe(
    'no-cache',
  );
  expect((await app.request('/assets/missing.js')).status).toBe(404);
});

it.each(['/index.html', '/', '/chat/123'])(
  'revalidates HTML at %s',
  async (path) => {
    const response = await app.request(path);
    expect(await response.text()).toBe(html);
    expect(response.headers.get('cache-control')).toBe('no-cache');
    const etag = response.headers.get('etag')!;
    expect(etag).toBeTruthy();
    const cached = await app.request(path, {
      headers: { 'If-None-Match': etag },
    });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe('');
    expect(cached.headers.has('content-length')).toBe(false);
    expect(
      (
        await app.request(path, {
          headers: {
            'If-Modified-Since': response.headers.get('last-modified')!,
          },
        })
      ).status,
    ).toBe(304);
    expect(
      (
        await app.request(path, {
          headers: {
            'If-None-Match': '"different"',
            'If-Modified-Since': response.headers.get('last-modified')!,
          },
        })
      ).status,
    ).toBe(200);
  },
);

it('negotiates sidecars with quality weights and varies identity too', async () => {
  const response = await app.request('/', {
    headers: { 'Accept-Encoding': 'br;q=0.5, gzip;q=1' },
  });
  expect(response.headers.get('content-encoding')).toBe('gzip');
  expect(gunzipSync(Buffer.from(await response.arrayBuffer())).toString()).toBe(
    html,
  );
  expect(response.headers.get('vary')).toBe('Accept-Encoding');
  const identity = await app.request('/', {
    headers: { 'Accept-Encoding': 'br;q=0, gzip;q=0' },
  });
  expect(identity.headers.has('content-encoding')).toBe(false);
  expect(identity.headers.get('vary')).toBe('Accept-Encoding');
  expect(await identity.text()).toBe(html);
  expect(
    (
      await app.request('/', { headers: { 'Accept-Encoding': 'gzip, br' } })
    ).headers.get('content-encoding'),
  ).toBe('br');
});

it('preserves HEAD and ranges and leaves APIs/SSE alone', async () => {
  const head = await app.request('/', { method: 'HEAD' });
  expect(await head.text()).toBe('');
  expect(head.headers.get('content-length')).toBe(
    String(Buffer.byteLength(html)),
  );
  const range = await app.request('/index.html', {
    headers: { Range: 'bytes=0-5' },
  });
  expect(range.status).toBe(206);
  expect(await range.text()).toBe(html.slice(0, 6));
  const sse = await app.request('/api/events', {
    headers: { 'Accept-Encoding': 'br, gzip' },
  });
  expect(sse.headers.has('content-encoding')).toBe(false);
  expect(sse.headers.has('etag')).toBe(false);
  expect((await app.request('/api/missing')).status).toBe(404);
});
