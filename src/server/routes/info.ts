import { Hono } from 'hono';
import { API_VERSION, type ServerInfo } from '../../shared/api.js';

export function infoRoutes(serverId: string) {
  const info: ServerInfo = {
    name: 'BetterChat',
    apiVersion: API_VERSION,
    serverId,
    status: 'scaffold',
    capabilities: { authentication: false, chat: false },
  };
  return new Hono().get('/info', (context) => {
    context.header('Cache-Control', 'no-store');
    return context.json(info);
  });
}
