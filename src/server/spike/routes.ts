import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { chatCommandSchema, stopCommandSchema } from '../../shared/chat.js';
import { ChatError, type ConversationService } from './conversations.js';

export function spikeRoutes(service: ConversationService, token: string) {
  const app = new Hono();
  app.use('*', async (context, next) => {
    const supplied = Buffer.from(context.req.header('Authorization') ?? '');
    const expected = Buffer.from(`Bearer ${token}`);
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      return context.json(
        {
          error: {
            code: 'UNAUTHORIZED',
            message: 'Enter the server’s spike access token.',
          },
        },
        401,
      );
    }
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
      { error: { code: 'INTERNAL_ERROR', message: 'Unexpected spike error.' } },
      500,
    );
  });
  app.post('/conversations', (context) => context.json(service.create(), 201));
  app.get('/conversations/:id', (context) =>
    context.json(service.snapshot(context.req.param('id'))),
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
      service.command(context.req.param('id'), command.data),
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
      service.stop(context.req.param('id'), command.data.runId),
    );
  });
  app.get('/conversations/:id/events', (context) => {
    const id = context.req.param('id');
    let wake: (() => void) | undefined;
    // Validate the conversation/subscriber limit before starting an HTTP 200 stream.
    const unsubscribe = service.subscribe(id, () => wake?.());
    context.header('X-Accel-Buffering', 'no');
    return streamSSE(
      context,
      async (stream) => {
        stream.onAbort(() => wake?.());
        let revision = -1;
        try {
          while (!stream.aborted) {
            const snapshot = service.snapshot(id);
            if (snapshot.revision !== revision) {
              await stream.writeSSE({
                event: 'snapshot',
                id: String(snapshot.revision),
                data: JSON.stringify(snapshot),
              });
              revision = snapshot.revision;
            }
            if (snapshot.run?.status !== 'running') break;
            // Only retain the latest snapshot under backpressure, not an unbounded
            // queue of token events. Reconnect always receives authoritative state.
            await new Promise<void>((resolve) => {
              const heartbeat = setTimeout(done, 15_000);
              function done() {
                clearTimeout(heartbeat);
                wake = undefined;
                resolve();
              }
              wake = done;
              if (stream.aborted || service.snapshot(id).revision !== revision)
                done();
            });
            if (!stream.aborted) await stream.write(': keepalive\n\n');
          }
        } finally {
          unsubscribe();
        }
      },
      async () => {
        unsubscribe();
      },
    );
  });
  return app;
}
