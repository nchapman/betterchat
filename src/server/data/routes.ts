import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ZodError } from 'zod';
import { HttpError, type AppEnv } from '../http.js';
import type { DataService } from './data.js';

export function dataRoutes(data: DataService) {
  return new Hono<AppEnv>()
    .get('/data/export', (c) => {
      const date = new Date().toISOString().slice(0, 10);
      c.header(
        'Content-Disposition',
        `attachment; filename="betterchat-${c.var.user.username}-${date}.json"`,
      );
      return c.json(data.export(c.var.user.id));
    })
    .post(
      '/data/import',
      bodyLimit({
        maxSize: 200 * 1024 * 1024,
        onError: (c) => c.json({ error: 'The import file is too large.' }, 413),
      }),
      async (c) => {
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          throw new HttpError(400, 'The import file is not valid JSON.');
        }
        try {
          return c.json(data.import(c.var.user.id, body));
        } catch (error) {
          if (error instanceof ZodError)
            throw new HttpError(400, 'This is not a BetterChat export file.');
          throw error;
        }
      },
    );
}
