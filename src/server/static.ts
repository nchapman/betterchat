import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Hono } from 'hono';

export function mountFrontend(app: Hono, root: string) {
  app.get('*', serveStatic({ root }));
  app.get('*', async (context, next) => {
    // Missing assets and API calls must return errors, not a successful HTML page.
    if (
      context.req.path.startsWith('/assets/') ||
      !context.req.header('Accept')?.includes('text/html')
    ) {
      return next();
    }
    context.header('Cache-Control', 'no-cache');
    return serveStatic({ path: join(root, 'index.html') })(context, next);
  });
}
