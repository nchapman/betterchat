import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

const requestSchema = z.object({
  model: z.enum(['fixture-model', 'fixture-alternate']),
  stream: z.literal(true),
  max_tokens: z.number().int().positive().optional(),
  temperature: z.number().optional(),
  messages: z.array(
    z.object({
      role: z.enum(['system', 'user', 'assistant']),
      content: z.string(),
    }),
  ),
});

// Test-only HTTP boundary: exercises the actual AI SDK Chat Completions adapter.
// Held streams are released explicitly, not by timing assumptions in tests.
export function createOpenAIFixture() {
  const requests: {
    model: string;
    prompt: string;
    messages: { role: string; content: string }[];
    aborted: boolean;
    maxTokens?: number | undefined;
    temperature?: number | undefined;
  }[] = [];
  const held = new Map<string, Set<() => void>>();
  const app = new Hono();
  app.get('/healthz', (c) => c.json({ status: 'ok' }));
  app.get('/requests', (c) => c.json(requests));
  app.get('/v1/models', (c) => {
    if (c.req.header('Authorization') !== 'Bearer fixture-provider-key')
      return c.json({ error: 'Unauthorized' }, 401);
    return c.json({
      data: [{ id: 'fixture-model' }, { id: 'fixture-alternate' }],
    });
  });
  app.post('/release', async (c) => {
    const { prompt } = await c.req.json<{ prompt: string }>();
    const callbacks = held.get(prompt);
    if (!callbacks?.size)
      return c.json({ error: 'No active held stream for this prompt' }, 404);
    for (const release of callbacks) release();
    return c.json({ ok: true });
  });
  app.post('/v1/chat/completions', async (c) => {
    if (c.req.header('Authorization') !== 'Bearer fixture-provider-key')
      return c.json(
        { error: { message: 'Invalid fixture provider key' } },
        401,
      );
    const parsed = requestSchema.safeParse(await c.req.json());
    if (!parsed.success)
      return c.json(
        { error: { message: 'Invalid Chat Completions request' } },
        400,
      );
    const { messages } = parsed.data;
    const prompt = messages.at(-1)?.content ?? '';
    const record = {
      prompt,
      messages,
      model: parsed.data.model,
      maxTokens: parsed.data.max_tokens,
      temperature: parsed.data.temperature,
      aborted: false,
    };
    requests.push(record);
    if (
      prompt.includes('[fail-once]') &&
      requests.filter((request) => request.prompt === prompt).length === 1
    ) {
      return c.json(
        {
          error: {
            message: 'DO_NOT_LEAK_PROVIDER_SECRET fixture-provider-key',
            type: 'server_error',
          },
        },
        503,
      );
    }
    return streamSSE(
      c,
      async (stream) => {
        let finished = false;
        let release: (() => void) | undefined;
        const wait = prompt.includes('[hold]')
          ? new Promise<void>((resolve) => {
              release = resolve;
            })
          : undefined;
        if (release) {
          const callbacks = held.get(prompt) ?? new Set();
          callbacks.add(release);
          held.set(prompt, callbacks);
        }
        stream.onAbort(() => {
          if (!finished) record.aborted = true;
          release?.();
        });
        const chunk = (content: string, finishReason: string | null = null) =>
          JSON.stringify({
            id: 'chatcmpl-fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'fixture-model',
            ...(finishReason
              ? {
                  usage: {
                    prompt_tokens: 12,
                    completion_tokens: 7,
                    total_tokens: 19,
                  },
                }
              : {}),
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content },
                finish_reason: finishReason,
              },
            ],
          });
        try {
          await stream.writeSSE({
            data: chunk(prompt.includes('[empty]') ? '' : `Fixture: ${prompt}`),
          });
          await wait;
          if (stream.aborted) return;
          if (prompt.includes('[partial-fail]')) return;
          await stream.writeSSE({
            data: chunk(
              prompt.includes('[empty]') ? '' : ' — done.',
              prompt.includes('[length]') ? 'length' : 'stop',
            ),
          });
          await stream.writeSSE({ data: '[DONE]' });
          finished = true;
        } finally {
          if (release) held.get(prompt)?.delete(release);
        }
      },
      async () => {},
    );
  });
  return {
    app,
    requests,
    release: (prompt: string) => {
      for (const release of held.get(prompt) ?? []) release();
    },
  };
}
