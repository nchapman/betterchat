import { Hono } from 'hono';
import { chatUpdateSchema, sendMessageSchema } from '../../shared/api.js';
import { readJson, type AppEnv } from '../http.js';
import type { ProjectService } from '../projects/projects.js';
import type { ChatService } from './chats.js';
import { chatToMarkdown, markdownFileName } from './export.js';
import type { ReplyService } from './replies.js';
import type { RunRegistry } from './runs.js';

export function chatRoutes(
  chats: ChatService,
  replies: ReplyService,
  runs: RunRegistry,
  projects: ProjectService,
) {
  return new Hono<AppEnv>()
    .get('/chats', (c) =>
      c.json(
        chats.list(c.var.user.id, {
          archived: c.req.query('archived') === '1',
        }),
      ),
    )
    .get('/chats/search', (c) =>
      c.json(chats.search(c.var.user.id, c.req.query('q') ?? '')),
    )
    .get('/chats/:id', (c) =>
      c.json(chats.get(c.var.user.id, c.req.param('id'))),
    )
    .patch('/chats/:id', async (c) => {
      const changes = await readJson(c, chatUpdateSchema);
      if (changes.projectId) projects.get(c.var.user.id, changes.projectId);
      return c.json(chats.update(c.var.user.id, c.req.param('id'), changes));
    })
    .delete('/chats/:id', (c) => {
      const { id } = chats.row(c.var.user.id, c.req.param('id'));
      runs.stop(id);
      chats.delete(c.var.user.id, id);
      return c.body(null, 204);
    })
    .post('/chats/:id/messages', async (c) => {
      const body = await readJson(c, sendMessageSchema);
      return replies.send(c.var.user, c.req.param('id'), body);
    })
    .get('/chats/:id/stream', (c) => {
      const { id } = chats.row(c.var.user.id, c.req.param('id'));
      return runs.resume(id) ?? c.body(null, 204);
    })
    .post('/chats/:id/stop', async (c) => {
      const { id } = chats.row(c.var.user.id, c.req.param('id'));
      await runs.stop(id);
      return c.body(null, 204);
    })
    .get('/chats/:id/export', (c) => {
      const chat = chats.get(c.var.user.id, c.req.param('id'));
      return c.body(chatToMarkdown(chat), 200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(markdownFileName(chat))}`,
      });
    });
}
