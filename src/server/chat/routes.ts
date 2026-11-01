import { getCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { chatCommandSchema, stopCommandSchema } from '../../shared/chat.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import { AccountService } from '../services/accounts.js';
import { ChatError, type ConversationService } from '../spike/conversations.js';

import type { ModelCatalogService } from '../services/model-catalog.js';

interface Variables {
  userId: string;
}

export function chatRoutes(
  service: ConversationService,
  accounts: AccountService,
  models?: ModelCatalogService,
) {
  const app = new Hono<{ Variables: Variables }>();
  app.use('*', async (context, next) => {
    const bearer = context.req
      .header('Authorization')
      ?.match(/^Bearer (.+)$/i)?.[1];
    const token = bearer ?? getCookie(context, SESSION_COOKIE_NAME);
    const session = accounts.authenticate(token);
    if (!session || !token) {
      return context.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
        401,
      );
    }
    if (
      context.req.method !== 'GET' &&
      !bearer &&
      !accounts.verifyCsrf(token, context.req.header('X-CSRF-Token'))
    ) {
      return context.json(
        {
          error: {
            code: 'CSRF_REJECTED',
            message: 'Session or CSRF token is invalid.',
          },
        },
        401,
      );
    }
    context.set('userId', session.user.id);
    context.header('Cache-Control', 'no-store');
    await next();
  });
  app.use(
    '*',
    bodyLimit({
      maxSize: 40_000,
      onError: (context) =>
        context.json(
          {
            error: { code: 'TOO_LARGE', message: 'Request body is too large.' },
          },
          413,
        ),
    }),
  );
  app.onError((error, context) => {
    if (error instanceof ChatError)
      return context.json(
        { error: { code: 'CHAT_ERROR', message: error.message } },
        error.status,
      );
    return context.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Unexpected chat error.' } },
      500,
    );
  });
  app.get('/models', async (context) => {
    if (!models)
      return context.json(
        {
          error: {
            code: 'UNAVAILABLE',
            message: 'Model discovery is not configured.',
          },
        },
        503,
      );
    return context.json(await models.list());
  });
  app.get('/conversations', (context) =>
    context.json(service.list(context.get('userId'))),
  );
  app.post('/conversations', (context) =>
    context.json(service.create(context.get('userId')), 201),
  );
  app.delete('/conversations/:id', (context) => {
    service.delete(context.req.param('id'), context.get('userId'));
    return context.json({ deleted: true });
  });
  app.get('/conversations/:id', (context) =>
    context.json(
      service.snapshot(context.req.param('id'), context.get('userId')),
    ),
  );
  app.post('/conversations/:id/commands', async (context) => {
    const command = chatCommandSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!command.success)
      return context.json(
        {
          error: { code: 'INVALID_COMMAND', message: 'Invalid chat command.' },
        },
        400,
      );
    return context.json(
      service.command(
        context.req.param('id'),
        command.data,
        context.get('userId'),
      ),
      202,
    );
  });
  app.post('/conversations/:id/stop', async (context) => {
    const command = stopCommandSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!command.success)
      return context.json(
        {
          error: { code: 'INVALID_COMMAND', message: 'Invalid stop command.' },
        },
        400,
      );
    return context.json(
      service.stop(
        context.req.param('id'),
        command.data.runId,
        context.get('userId'),
      ),
    );
  });
  app.get('/conversations/:id/events', (context) => {
    const id = context.req.param('id');
    const ownerId = context.get('userId');
    let wake: (() => void) | undefined;
    const unsubscribe = service.subscribe(id, () => wake?.(), ownerId);
    context.header('X-Accel-Buffering', 'no');
    return streamSSE(
      context,
      async (stream) => {
        stream.onAbort(() => wake?.());
        let revision = -1;
        try {
          while (!stream.aborted) {
            const snapshot = service.snapshot(id, ownerId);
            if (snapshot.revision !== revision) {
              await stream.writeSSE({
                event: 'snapshot',
                id: String(snapshot.revision),
                data: JSON.stringify(snapshot),
              });
              revision = snapshot.revision;
            }
            if (snapshot.run?.status !== 'running') break;
            await new Promise<void>((resolve) => {
              const heartbeat = setTimeout(done, 15_000);
              function done() {
                clearTimeout(heartbeat);
                wake = undefined;
                resolve();
              }
              wake = done;
              if (
                stream.aborted ||
                service.snapshot(id, ownerId).revision !== revision
              )
                done();
            });
            if (!stream.aborted) await stream.write(': keepalive\n\n');
          }
        } finally {
          unsubscribe();
        }
      },
      async () => unsubscribe(),
    );
  });
  return app;
}
