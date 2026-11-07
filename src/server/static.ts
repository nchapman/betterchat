import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { MiddlewareHandler } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Hono } from 'hono';

// serveStatic recognizes bare encoding tokens only. Offer one at a time in
// client preference order, keeping its sidecar lookup and file streaming.
function encodings(value: string) {
  const weights = new Map<string, number>();
  for (const part of value.toLowerCase().split(',')) {
    const [name = '', ...params] = part.trim().split(';');
    const q = params.find((p) => p.trim().startsWith('q='));
    const weight = q ? Number(q.trim().slice(2)) : 1;
    weights.set(
      name.trim(),
      Number.isFinite(weight) && weight >= 0 && weight <= 1 ? weight : 0,
    );
  }
  return ['br', 'gzip']
    .map((name) => ({ name, q: weights.get(name) ?? weights.get('*') ?? 0 }))
    .filter(({ q }) => q > 0 && q >= (weights.get('identity') ?? 0))
    .sort((a, b) => b.q - a.q)
    .map(({ name }) => name);
}

function staticFile(options: {
  root?: string;
  path?: string;
}): MiddlewareHandler {
  return async (c, next) => {
    if (c.req.path === '/api' || c.req.path.startsWith('/api/')) return next();
    const original = c.req.raw;
    let found = false;
    let etag = '';
    const deliver = serveStatic({
      ...options,
      precompressed: true,
      onFound(path) {
        found = true;
        const stat = statSync(path);
        etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
        c.header('ETag', etag);
        c.header('Vary', 'Accept-Encoding');
        const source = path.replace(/\.(br|gz)$/, '');
        c.header(
          'Cache-Control',
          /[/\\]assets[/\\].+-[\w-]{8,}\.[^/\\]+$/.test(source) &&
            !source.endsWith('.html')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        );
      },
    });
    try {
      // Probe each supported sidecar without changing the URL or file resolver.
      for (const encoding of [
        ...encodings(original.headers.get('accept-encoding') ?? ''),
        'identity',
      ]) {
        const headers = new Headers(original.headers);
        headers.set('accept-encoding', encoding);
        c.req.raw = new Request(original, { headers });
        const response = await deliver(c, async () => {});
        if (!found) return next();
        if (encoding !== 'identity' && !c.res.headers.has('Content-Encoding')) {
          await response?.body?.cancel();
          // serveStatic returns a response but does not finalize the context.
          continue;
        }
        const inm = original.headers.get('if-none-match');
        const modified = c.res.headers.get('Last-Modified');
        const ims = original.headers.get('if-modified-since');
        const unchanged =
          inm !== null
            ? inm
                .split(',')
                .some(
                  (tag) =>
                    tag.trim() === '*' ||
                    tag.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''),
                )
            : !!(ims && modified && Date.parse(modified) <= Date.parse(ims));
        if (unchanged) {
          await response?.body?.cancel();
          c.header('Content-Length', undefined);
          c.header('Content-Range', undefined);
          return c.body(null, 304);
        }
        return response;
      }
    } finally {
      c.req.raw = original;
    }
  };
}

/** Serves the built client, falling back to index.html for app routes. */
export function serveClient(app: Hono, root: string) {
  app.get('*', staticFile({ root }));
  app.get('*', async (c, next) => {
    // Missing assets must stay 404s rather than return the HTML page.
    if (c.req.path === '/assets' || c.req.path.startsWith('/assets/'))
      return next();
    return staticFile({ path: join(root, 'index.html') })(c, next);
  });
}
