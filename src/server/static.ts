import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Hono } from 'hono';

/** Serves the built client, falling back to index.html for app routes. */
export function serveClient(app: Hono, root: string) {
  app.get('*', serveStatic({ root }));
  app.get('*', async (c, next) => {
    // Missing assets must stay 404s rather than return the HTML page.
    if (c.req.path.startsWith('/assets/') || c.req.path.startsWith('/api/'))
      return next();
    c.header('Cache-Control', 'no-cache');
    return serveStatic({ path: join(root, 'index.html') })(c, next);
  });
}
