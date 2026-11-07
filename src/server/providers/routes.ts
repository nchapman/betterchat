import { Hono } from 'hono';
import {
  defaultModelSchema,
  modelSettingsSchema,
  providerSchema,
  type ModelList,
} from '../../shared/api.js';
import { readJson, requireOwner, type AppEnv } from '../http.js';
import type { SettingsService } from '../settings/settings.js';
import type { ModelCatalog } from './models.js';
import { toProvider, type ProviderService } from './providers.js';

export function providerRoutes(
  providers: ProviderService,
  catalog: ModelCatalog,
  settings: SettingsService,
) {
  return new Hono<AppEnv>()
    .get('/providers', (c) => {
      const isOwner = c.var.user.role === 'owner';
      return c.json(providers.list().map((row) => toProvider(row, isOwner)));
    })
    .post('/providers', async (c) => {
      requireOwner(c.var.user);
      const row = providers.create(await readJson(c, providerSchema));
      return c.json(toProvider(row, true), 201);
    })
    .patch('/providers/:id', async (c) => {
      requireOwner(c.var.user);
      const id = c.req.param('id');
      const row = providers.update(id, await readJson(c, providerSchema));
      catalog.invalidate(id);
      return c.json(toProvider(row, true));
    })
    .delete('/providers/:id', (c) => {
      requireOwner(c.var.user);
      providers.delete(c.req.param('id'));
      catalog.invalidate(c.req.param('id'));
      return c.body(null, 204);
    })
    .get('/models', async (c) => {
      const list: ModelList = {
        ...(await catalog.list()),
        defaultModel: settings.defaultModel(),
      };
      return c.json(list);
    })
    .put('/models/default', async (c) => {
      requireOwner(c.var.user);
      const { model } = await readJson(c, defaultModelSchema);
      settings.setDefaultModel(model);
      return c.body(null, 204);
    })
    .put('/models/settings', async (c) => {
      requireOwner(c.var.user);
      const { providerId, modelId, ...overrides } = await readJson(
        c,
        modelSettingsSchema,
      );
      catalog.setOverrides(providerId, modelId, overrides);
      return c.body(null, 204);
    });
}
