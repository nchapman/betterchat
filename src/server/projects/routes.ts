import { Hono } from 'hono';
import { projectSchema } from '../../shared/api.js';
import { toFileInfo, type FileService } from '../files/files.js';
import { readJson, type AppEnv } from '../http.js';
import type { ProjectService } from './projects.js';

export function projectRoutes(projects: ProjectService, files: FileService) {
  return new Hono<AppEnv>()
    .get('/projects', (c) => c.json(projects.list(c.var.user.id)))
    .post('/projects', async (c) => {
      const input = await readJson(c, projectSchema);
      return c.json(projects.create(c.var.user.id, input), 201);
    })
    .patch('/projects/:id', async (c) => {
      const input = await readJson(c, projectSchema.partial());
      return c.json(projects.update(c.var.user.id, c.req.param('id'), input));
    })
    .delete('/projects/:id', async (c) => {
      const { id } = projects.get(c.var.user.id, c.req.param('id'));
      await files.deleteProjectFiles(c.var.user.id, id);
      projects.delete(c.var.user.id, id);
      return c.body(null, 204);
    })
    .get('/projects/:id/files', (c) => {
      const { id } = projects.get(c.var.user.id, c.req.param('id'));
      return c.json(files.listProjectFiles(c.var.user.id, id).map(toFileInfo));
    });
}
