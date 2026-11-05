import { Hono } from 'hono';
import { mcpServerSchema } from '../../shared/api.js';
import { HttpError, readJson, type AppEnv } from '../http.js';
import { errorMessage, type McpService } from './mcp.js';

export function mcpRoutes(mcp: McpService) {
  return new Hono<AppEnv>()
    .get('/mcp/servers', (c) => c.json(mcp.list(c.var.user.id)))
    .post('/mcp/servers', async (c) => {
      const input = await readJson(c, mcpServerSchema);
      return c.json(mcp.create(c.var.user.id, input), 201);
    })
    .patch('/mcp/servers/:id', async (c) => {
      const input = await readJson(c, mcpServerSchema.partial());
      return c.json(mcp.update(c.var.user.id, c.req.param('id'), input));
    })
    .delete('/mcp/servers/:id', (c) => {
      mcp.delete(c.var.user.id, c.req.param('id'));
      return c.body(null, 204);
    })
    .get('/mcp/servers/:id/tools', async (c) => {
      try {
        return c.json(await mcp.listTools(c.var.user.id, c.req.param('id')));
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(
          502,
          `Could not reach the server: ${errorMessage(error)}`,
        );
      }
    })
    .post('/mcp/servers/:id/authorize', async (c) => {
      const origin = c.req.header('origin') ?? new URL(c.req.url).origin;
      try {
        const url = await mcp.authorize(
          c.var.user.id,
          c.req.param('id'),
          origin,
        );
        return c.json({ authorizationUrl: url });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(
          502,
          `Authorization failed: ${errorMessage(error)}`,
        );
      }
    })
    .delete('/mcp/servers/:id/authorization', (c) => {
      mcp.disconnect(c.var.user.id, c.req.param('id'));
      return c.body(null, 204);
    })
    .get('/mcp/oauth/callback', async (c) => {
      const { code, state, error } = c.req.query();
      let result = 'connected';
      if (error || !code || !state) result = 'failed';
      else {
        try {
          await mcp.completeAuthorization(c.var.user.id, code, state);
        } catch {
          result = 'failed';
        }
      }
      return c.redirect(`/settings/tools?mcp=${result}`);
    });
}
