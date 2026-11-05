import { Hono } from 'hono';
import {
  webSearchSettingsSchema,
  type WebSearchSettings,
} from '../../shared/api.js';
import { readJson, requireOwner, type AppEnv } from '../http.js';
import type { SettingsService } from './settings.js';

export function settingsRoutes(settings: SettingsService) {
  const webSearch = (): WebSearchSettings => {
    const { provider, apiKey } = settings.webSearch();
    return { provider, hasApiKey: Boolean(apiKey) };
  };
  return new Hono<AppEnv>()
    .get('/settings/web-search', (c) => c.json(webSearch()))
    .put('/settings/web-search', async (c) => {
      requireOwner(c.var.user);
      const { provider, apiKey } = await readJson(c, webSearchSettingsSchema);
      settings.setWebSearch(provider, apiKey);
      return c.json(webSearch());
    });
}
