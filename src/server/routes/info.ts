import { Hono } from 'hono';
import { API_VERSION, type ServerInfo } from '../../shared/api.js';

export function infoRoutes(
  serverId: string,
  chatEnabled = false,
  authenticationEnabled = false,
) {
  const info: ServerInfo = {
    name: 'BetterChat',
    apiVersion: API_VERSION,
    serverId,
    status: chatEnabled ? 'streaming-spike' : 'scaffold',
    capabilities: { authentication: authenticationEnabled, chat: chatEnabled },
  };
  return new Hono().get('/info', (context) => {
    context.header('Cache-Control', 'no-store');
    return context.json(info);
  });
}
