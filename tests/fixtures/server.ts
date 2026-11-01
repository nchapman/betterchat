import { serve } from '@hono/node-server';
import { createOpenAIFixture } from './openai.js';
import { createWebSearchFixture } from './web-search.js';

const fixture = createOpenAIFixture();
fixture.app.route('/search', createWebSearchFixture().app);
const server = serve({
  fetch: fixture.app.fetch,
  hostname: '127.0.0.1',
  port: 4175,
});
function shutdown() {
  if ('closeAllConnections' in server) server.closeAllConnections();
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
