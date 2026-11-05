import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HttpError, type AppEnv } from '../http.js';
import type { ProjectService } from '../projects/projects.js';
import type { FileService } from './files.js';
import { isImage } from './extract.js';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export function fileRoutes(files: FileService, projects: ProjectService) {
  return new Hono<AppEnv>()
    .post(
      '/files',
      bodyLimit({
        maxSize: MAX_UPLOAD_BYTES + 64 * 1024,
        onError: (c) => c.json({ error: 'Files can be up to 25 MB.' }, 413),
      }),
      async (c) => {
        const form = await c.req.formData();
        const file = form.get('file');
        if (!(file instanceof File)) throw new HttpError(400, 'Choose a file.');
        const projectId = form.get('projectId');
        if (typeof projectId === 'string' && projectId)
          projects.get(c.var.user.id, projectId);
        const info = await files.upload(
          c.var.user.id,
          {
            name: file.name || 'file',
            type: file.type,
            bytes: Buffer.from(await file.arrayBuffer()),
          },
          typeof projectId === 'string' && projectId ? projectId : null,
        );
        return c.json(info, 201);
      },
    )
    .get('/files/:id', async (c) => {
      const row = files.get(c.var.user.id, c.req.param('id'));
      const bytes = await files.read(row);
      const disposition = isImage(row.mediaType) ? 'inline' : 'attachment';
      return c.body(new Uint8Array(bytes), 200, {
        'Content-Type': row.mediaType,
        'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
        'Content-Security-Policy': 'sandbox',
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
    })
    .delete('/files/:id', async (c) => {
      await files.delete(c.var.user.id, c.req.param('id'));
      return c.body(null, 204);
    });
}
