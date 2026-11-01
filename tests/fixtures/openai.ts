import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

export const FIXTURE_REASONING =
  'Provider-only analysis 🪐: <script>window.reasoningAttack = true</script> ![tracking](https://tracker.invalid/reasoning)';

const requestSchema = z.object({
  model: z
    .string()
    .regex(/^(fixture-model|fixture-alternate|fixture-catalog-\d{3})$/),
  stream: z.literal(true),
  max_tokens: z.number().int().positive().optional(),
  temperature: z.number().optional(),
  messages: z.array(
    z.object({
      role: z.enum(['system', 'user', 'assistant']),
      content: z.union([
        z.string(),
        z.array(
          z.discriminatedUnion('type', [
            z.object({ type: z.literal('text'), text: z.string() }),
            z.object({
              type: z.literal('image_url'),
              image_url: z.object({
                url: z.string().regex(/^data:image\/jpeg;base64,/),
                detail: z.enum(['auto', 'low', 'high']).optional(),
              }),
            }),
          ]),
        ),
      ]),
    }),
  ),
});

// Test-only HTTP boundary: exercises the actual AI SDK Chat Completions adapter.
// Held streams are released explicitly, not by timing assumptions in tests.
export function createOpenAIFixture() {
  const requests: {
    model: string;
    prompt: string;
    messages: z.infer<typeof requestSchema>['messages'];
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
  app.get('/catalog/v1/models', (c) => {
    if (c.req.header('Authorization') !== 'Bearer fixture-provider-key')
      return c.json({ error: 'Unauthorized' }, 401);
    return c.json({
      data: Array.from({ length: 250 }, (_, index) => ({
        id: `fixture-catalog-${String(index).padStart(3, '0')}`,
      })),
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
  app.on(
    'POST',
    ['/v1/chat/completions', '/catalog/v1/chat/completions'],
    async (c) => {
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
      const content = messages.at(-1)?.content ?? '';
      const prompt =
        typeof content === 'string'
          ? content
          : content
              .flatMap((part) => (part.type === 'text' ? [part.text] : []))
              .join('\n');
      const imageCount = messages.reduce(
        (count, message) =>
          count +
          (typeof message.content === 'string'
            ? 0
            : message.content.filter((part) => part.type === 'image_url')
                .length),
        0,
      );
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
          const exposedReasoning =
            prompt.includes('[reasoning]') ||
            prompt.includes('[reasoning-only]');
          const reasoningOnly =
            prompt.includes('[reasoning-only]') &&
            requests.filter((request) => request.prompt === prompt).length ===
              1;
          const chunk = (
            content: string,
            finishReason: string | null = null,
            reasoning = false,
          ) =>
            JSON.stringify({
              id: 'chatcmpl-fixture',
              object: 'chat.completion.chunk',
              created: 1,
              model: parsed.data.model,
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
                  delta: {
                    role: 'assistant',
                    ...(reasoning
                      ? { reasoning_content: content }
                      : { content }),
                  },
                  finish_reason: finishReason,
                },
              ],
            });
          try {
            await stream.writeSSE({
              data: exposedReasoning
                ? chunk(FIXTURE_REASONING, null, true)
                : chunk(
                    prompt.includes('[empty]')
                      ? ''
                      : imageCount
                        ? `Vision fixture received ${imageCount} sanitized image(s). [Image](#source-image-1).`
                        : prompt.includes('[cite-documents]')
                          ? 'Document evidence: [Budget](#source-document-1). Unknown: [unapproved](#source-document-99).'
                          : `Fixture: ${prompt}`,
                  ),
            });
            await wait;
            if (stream.aborted) return;
            if (prompt.includes('[partial-fail]')) return;
            if (exposedReasoning && !reasoningOnly)
              await stream.writeSSE({ data: chunk(`Fixture: ${prompt}`) });
            await stream.writeSSE({
              data: chunk(
                prompt.includes('[empty]') || reasoningOnly ? '' : ' — done.',
                prompt.includes('[length]') || reasoningOnly
                  ? 'length'
                  : 'stop',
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
    },
  );
  return {
    app,
    requests,
    release: (prompt: string) => {
      for (const release of held.get(prompt) ?? []) release();
    },
  };
}
