import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

/**
 * A small OpenAI-compatible Chat Completions server for tests. Replies are
 * scripted by markers in the latest user message:
 *
 * - default: streams "Echo: <prompt>"
 * - `[think]`: streams `<think>` reasoning before the answer
 * - `[think-hold]`: streams reasoning, then holds so the client shows a live
 *   "Thinking" indicator until `release()` is called
 * - `[tool:name {"json":"args"}]`: calls the tool once, then reports its result
 * - `[tool-bad-json]`: calls `web_search` with malformed JSON arguments on
 *   every step (like a model that cannot recover), and, like llama-swap,
 *   rejects any later request whose history still carries those arguments
 *   with HTTP 400
 * - `[tool-hold]`: with a `[tool:…]` call, streams the call's arguments partway
 *   and then holds (to abort a call mid-input)
 * - `[hold]`: waits until `release()` is called or the request is aborted
 *   (with a tool marker: after the tool has run)
 * - `[error]`: answers with HTTP 400
 * - `[system]`: streams the system prompt instead of the echo
 * - `[mermaid]`: streams a Mermaid diagram
 *
 * Non-streaming completions return an empty title unless the conversation
 * contains `[title]` (French Revolution Causes) or `[title-error]` (HTTP 503).
 */

interface ChatRequest {
  stream?: boolean;
  model: string;
  messages: {
    role: string;
    content?:
      | string
      | { type: string; text?: string; image_url?: { url: string } }[]
      | null;
    tool_calls?: {
      id: string;
      function: { name: string; arguments: string };
    }[];
  }[];
  tools?: { function: { name: string } }[];
}

export const FAKE_API_KEY = 'fake-key';
export const FAKE_MODELS = ['fake-model', 'fake-vision'];

function textOf(content: ChatRequest['messages'][number]['content']) {
  if (typeof content === 'string') return content;
  return (content ?? []).map((part) => part.text ?? '').join('\n');
}

export function createFakeOpenAI() {
  const requests: ChatRequest[] = [];
  const titleRequests: ChatRequest[] = [];
  let nextTitleGate: Promise<void> | undefined;
  const holds = new Set<() => void>();
  const app = new Hono();

  app.use('*', async (c, next) => {
    if (c.req.header('Authorization') !== `Bearer ${FAKE_API_KEY}`)
      return c.json({ error: { message: 'Invalid API key' } }, 401);
    await next();
  });

  app.get('/v1/models', (c) =>
    c.json({ data: FAKE_MODELS.map((id) => ({ id })) }),
  );

  app.post('/v1/chat/completions', async (c) => {
    const body = await c.req.json<ChatRequest>();
    if (!body.stream) {
      titleRequests.push(body);
      const gate = nextTitleGate;
      nextTitleGate = undefined;
      if (gate) await gate;
      const input = body.messages
        .map((message) => textOf(message.content))
        .join('\n');
      if (input.includes('[title-error]'))
        return c.json({ error: { message: 'Title generation failed.' } }, 503);
      return c.json({
        id: 'chatcmpl-title',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model: body.model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: input.includes('[title]')
                ? 'French Revolution Causes'
                : '',
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    requests.push(body);
    const lastUser = body.messages.findLast(
      (message) => message.role === 'user',
    );
    let prompt = textOf(lastUser?.content);
    const last = body.messages.at(-1);

    // A malformed tool call in the history poisons the conversation: the
    // server refuses the whole request instead of letting the model recover.
    // Arguments must parse to a JSON object; a double-encoded string does
    // not count.
    const poisoned = body.messages.some((message) =>
      message.tool_calls?.some((call) => {
        try {
          return typeof JSON.parse(call.function.arguments) !== 'object';
        } catch {
          return true;
        }
      }),
    );
    if (poisoned)
      return c.json(
        {
          error: {
            message: 'invalid assistant tool_calls: expected `,` or `}`',
            type: 'invalid_request_error',
          },
        },
        400,
      );

    if (prompt.includes('[error]'))
      return c.json({ error: { message: 'The fake model failed.' } }, 400);

    const toolMatch = prompt.match(/\[tool:(\S+?)(?:\s+(\{.*?\}))?\]/);
    let toolCall: { name: string; arguments: string } | undefined;
    let text = `Echo: ${prompt}`;
    const holdTool = prompt.includes('[tool-hold]');
    if (holdTool) prompt = prompt.replace('[tool-hold]', '');
    const badJsonSteps = (prompt.match(/\[tool-bad-json\]/g) ?? []).length;
    // Each `[tool-bad-json]` is one malformed step; the model then gives up
    // and answers, so the loop ends before the step limit.
    const badSoFar = body.messages.filter((m) => m.role === 'tool').length;
    if (badSoFar < badJsonSteps) {
      toolCall = {
        name: 'web_search',
        arguments: '{"objective":"Find the answer".',
      };
    } else if (toolMatch && last?.role !== 'tool') {
      toolCall = { name: toolMatch[1]!, arguments: toolMatch[2] ?? '{}' };
    } else if (last?.role === 'tool') {
      text = `Tool said: ${textOf(last.content)}`;
    }
    if (prompt.includes('[system]'))
      text = `System: ${body.messages
        .filter((m) => m.role === 'system')
        .map((m) => textOf(m.content))
        .join('\n')}`;
    if (prompt.includes('[think]'))
      text = `<think>Thinking it over.</think>${text}`;

    if (prompt.includes('[mermaid]'))
      text = [
        '```mermaid',
        'graph TD;',
        '  Start[Begin] --> End[Done];',
        '```',
      ].join('\n');

    return streamSSE(c, async (stream) => {
      const send = (delta: object, finish: string | null = null) =>
        stream.writeSSE({
          data: JSON.stringify({
            id: 'chatcmpl-fake',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: body.model,
            choices: [{ index: 0, delta, finish_reason: finish }],
          }),
        });

      await send({ role: 'assistant', content: '' });
      const hold = () =>
        new Promise<void>((resolve) => {
          const release = () => {
            holds.delete(release);
            resolve();
          };
          holds.add(release);
          stream.onAbort(release);
        });
      if (prompt.includes('[think-hold]')) {
        // Stream a native reasoning delta, then pause so the client shows a
        // live "Thinking" indicator (as real reasoning models do).
        await send({ reasoning_content: 'Thinking it over.' });
        await hold();
        if (stream.aborted) return;
        for (const piece of text.match(/.{1,12}/gs) ?? [])
          await send({ content: piece });
        await send({}, 'stop');
      } else {
        if (prompt.includes('[hold]') && !toolCall) {
          await send({ content: 'Holding… ' });
          await hold();
          if (stream.aborted) return;
        }
        if (toolCall) {
          if (holdTool) {
            await send({
              tool_calls: [
                {
                  index: 0,
                  id: 'call_fake',
                  type: 'function',
                  function: { name: toolCall.name, arguments: '' },
                },
              ],
            });
            await send({
              tool_calls: [
                {
                  index: 0,
                  function: { arguments: '{"objective":"Still thinking' },
                },
              ],
            });
            await hold();
            if (stream.aborted) return;
          }
          await send({
            tool_calls: [
              {
                index: 0,
                id: 'call_fake',
                type: 'function',
                function: toolCall,
              },
            ],
          });
          await send({}, 'tool_calls');
        } else {
          for (const piece of text.match(/.{1,12}/gs) ?? [])
            await send({ content: piece });
          await send({}, 'stop');
        }
      }
      await stream.writeSSE({
        data: JSON.stringify({
          id: 'chatcmpl-fake',
          object: 'chat.completion.chunk',
          created: Math.floor(Date.now() / 1000),
          model: body.model,
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      });
      await stream.writeSSE({ data: '[DONE]' });
    });
  });

  return {
    app,
    requests,
    titleRequests,
    /** Holds only the next non-streaming completion; call the returned function to release it. */
    holdNextTitle() {
      const gate = Promise.withResolvers<void>();
      nextTitleGate = gate.promise;
      return gate.resolve;
    },
    /** Lets every held stream finish. */
    release() {
      for (const release of [...holds]) release();
    },
  };
}

/** Starts the fake server on a free port (or the given one). */
export async function startFakeOpenAI(port = 0) {
  const fake = createFakeOpenAI();
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const instance = serve(
      { fetch: fake.app.fetch, port, hostname: '127.0.0.1' },
      () => resolve(instance),
    );
  });
  const { port: actual } = server.address() as AddressInfo;
  return {
    ...fake,
    baseUrl: `http://127.0.0.1:${actual}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
