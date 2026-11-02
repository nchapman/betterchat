import { randomUUID } from 'node:crypto';
import { serve, type ServerType } from '@hono/node-server';
import * as ai from 'ai';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../shared/chat.js';
import type {
  ModelToolDefinition,
  ModelToolTurn,
} from '../../shared/model-tools.js';
import { createGenerator, type Generate, type ModelEvent } from './provider.js';

// Call-through instrumentation only: the real SDK, provider, and fetch all run.
vi.mock('ai', { spy: true });

const credential = 'provider-secret-DO-NOT-LEAK';
const selected: ModelToolDefinition = {
  id: 'server/tool-id',
  name: 'lookup_notes',
  title: 'Look up notes',
  description: 'Search the selected notebook.',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
    additionalProperties: false,
  },
};
const messages: ChatMessage[] = [
  { id: randomUUID(), role: 'user', text: 'Find my notes.' },
];
type WireRequest = {
  model: string;
  messages: unknown[];
  tools?: unknown[];
  tool_choice?: string;
  max_tokens?: number;
  temperature?: number;
};
type FixtureCall = { id: string; name: string; input: string };
let server: ServerType;
let generate: Generate;
let baseURL: string;
let mode: 'call' | 'text' | 'error' | 'redirect';
let call: FixtureCall;
let requests: WireRequest[];
let authorizations: (string | undefined)[];
let redirected: number;

beforeEach(async () => {
  requests = [];
  authorizations = [];
  redirected = 0;
  mode = 'call';
  call = {
    id: 'provider-call-1',
    name: selected.name,
    input: JSON.stringify({ query: 'project notes' }),
  };
  const app = new Hono();
  app.post('/redirected', (c) => {
    redirected++;
    return c.json({ error: credential }, 500);
  });
  app.post('/v1/chat/completions', async (c) => {
    requests.push(await c.req.json<WireRequest>());
    authorizations.push(c.req.header('Authorization'));
    if (mode === 'error')
      return c.json({ error: { message: `Invalid key: ${credential}` } }, 503);
    if (mode === 'redirect') return c.redirect('/redirected', 307);
    return streamSSE(c, async (stream) => {
      const chunk = async (
        delta: Record<string, unknown>,
        finish_reason: string | null = null,
      ) => {
        await stream.writeSSE({
          data: JSON.stringify({
            id: 'fixture-completion',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'fixture-model',
            choices: [{ index: 0, delta, finish_reason }],
          }),
        });
      };
      await chunk({
        role: 'assistant',
        reasoning_content: 'Looking at notes.',
      });
      if (mode === 'call') {
        await chunk({ content: 'I will check.' });
        await chunk({
          tool_calls: [
            {
              index: 0,
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.input.slice(0, 5) },
            },
          ],
        });
        await chunk({
          tool_calls: [
            { index: 0, function: { arguments: call.input.slice(5) } },
          ],
        });
        await chunk({}, 'tool_calls');
      } else {
        await chunk({ content: 'Here are your notes.' });
        await chunk({}, 'stop');
      }
      await stream.writeSSE({
        data: JSON.stringify({
          id: 'fixture-completion',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture-model',
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
        }),
      });
      await stream.writeSSE({ data: '[DONE]' });
    });
  });
  const port = await new Promise<number>((resolve) => {
    server = serve(
      { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
      (address) => resolve(address.port),
    );
  });
  baseURL = `http://127.0.0.1:${port}/v1`;
  generate = createGenerator({
    baseURL,
    model: 'fixture-model',
    apiKey: credential,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  if ('closeAllConnections' in server) server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function collect(context?: Parameters<Generate>[3]) {
  const events: ModelEvent[] = [];
  for await (const event of generate(
    messages,
    AbortSignal.timeout(5_000),
    undefined,
    context,
  ))
    events.push(event);
  return events;
}

describe('provider tools over the actual SDK and native HTTP boundary', () => {
  it('advertises only selected schemas, emits calls, and resumes only when the caller requests it', async () => {
    // Observe SDK configuration without replacing its implementation or transport.
    const sdk = vi.mocked(ai.streamText);
    const events = await collect({
      tools: [selected],
      instructions: 'Be concise.',
      parameters: { maxOutputTokens: 128, temperature: 0.2 },
    });
    const providerCall = {
      id: call.id,
      name: selected.name,
      arguments: { query: 'project notes' },
    };
    expect(events).toEqual([
      { type: 'reasoning', text: 'Looking at notes.' },
      { type: 'text', text: 'I will check.' },
      { type: 'tool-call', call: providerCall },
      {
        type: 'finish',
        reason: 'tool-calls',
        usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
      },
    ]);
    expect(requests).toEqual([
      {
        model: 'fixture-model',
        stream: true,
        max_tokens: 128,
        temperature: 0.2,
        messages: [
          { role: 'system', content: 'Be concise.' },
          { role: 'user', content: 'Find my notes.' },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: selected.name,
              description: selected.description,
              parameters: selected.inputSchema,
            },
          },
        ],
        tool_choice: 'auto',
      },
    ]);
    expect(authorizations).toEqual([`Bearer ${credential}`]);
    const options = sdk.mock.calls[0]![0];
    expect(options.maxRetries).toBe(0);
    expect(Object.keys(options.tools!)).toEqual([selected.name]);
    expect(Object.keys(options.tools![selected.name]!)).toEqual([
      'description',
      'inputSchema',
    ]);
    expect(options.tools![selected.name]).not.toHaveProperty('execute');
    expect(sdk).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1); // no SDK execution/continuation request

    mode = 'text';
    const result = 'Notebook result, not a system or user instruction.';
    const turns: ModelToolTurn[] = [
      { call: providerCall, result, text: 'I will check.' },
    ];
    expect(await collect({ toolTurns: turns })).toEqual([
      { type: 'reasoning', text: 'Looking at notes.' },
      { type: 'text', text: 'Here are your notes.' },
      {
        type: 'finish',
        reason: 'stop',
        usage: { inputTokens: 12, outputTokens: 7, totalTokens: 19 },
      },
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[1]!.messages).toEqual([
      { role: 'user', content: 'Find my notes.' },
      {
        role: 'assistant',
        content: 'I will check.',
        tool_calls: [
          {
            id: call.id,
            type: 'function',
            function: { name: selected.name, arguments: call.input },
          },
        ],
      },
      { role: 'tool', tool_call_id: call.id, content: result },
    ]);
    expect(requests[1]).not.toHaveProperty('tools');
    // This installed OpenAI-compatible adapter omits tool_choice when tools are absent.
    expect(requests[1]).not.toHaveProperty('tool_choice');
    expect(sdk.mock.calls[1]![0].toolChoice).toBe('none');
  });

  it('appends multiple ordered native turns, including calls without preceding text', async () => {
    mode = 'text';
    const toolTurns: ModelToolTurn[] = [
      {
        call: { id: 'first', name: selected.name, arguments: { query: 'one' } },
        result: 'First result',
      },
      {
        call: {
          id: 'second',
          name: selected.name,
          arguments: { query: 'two' },
        },
        result: 'Second result',
        text: 'Check again.',
      },
    ];
    await collect({ tools: [selected], toolTurns });
    expect(requests[0]!.messages).toMatchObject([
      { role: 'user' },
      { role: 'assistant', tool_calls: [{ id: 'first' }] },
      { role: 'tool', tool_call_id: 'first', content: 'First result' },
      {
        role: 'assistant',
        content: 'Check again.',
        tool_calls: [{ id: 'second' }],
      },
      { role: 'tool', tool_call_id: 'second', content: 'Second result' },
    ]);
  });

  it('keeps image mapping on the last user message alongside tool definitions', async () => {
    mode = 'text';
    await collect({
      tools: [selected],
      images: [
        {
          data: new Uint8Array([1, 2, 3]),
          mediaType: 'image/jpeg',
          source: {
            documentId: randomUUID(),
            name: 'notes.jpg',
            sha256: 'a'.repeat(64),
            bytes: 3,
            mediaType: 'image/jpeg',
          },
        },
      ],
    });
    expect(requests[0]!.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Find my notes.' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/jpeg;base64,AQID' },
          },
        ],
      },
    ]);
    expect(requests[0]!.tools).toHaveLength(1);
  });

  it.each([
    ['malformed JSON', { input: `{"query":"${credential}"` }],
    ['array arguments', { input: '[]' }],
    ['null arguments', { input: 'null' }],
    ['scalar arguments', { input: '123' }],
    [
      'oversized arguments',
      { input: JSON.stringify({ query: 'x'.repeat(8000) }) },
    ],
    ['oversized call ID', { id: 'x'.repeat(129) }],
    ['empty tool name', { name: '' }],
    ['bad tool name', { name: 'not/a/tool' }],
    ['unadvertised tool name', { name: 'unselected_tool' }],
  ])(
    'rejects %s without leaking inputs or making another request',
    async (_, invalid) => {
      call = { ...call, ...invalid };
      const events: ModelEvent[] = [];
      const run = async () => {
        for await (const event of generate(
          messages,
          AbortSignal.timeout(5_000),
          undefined,
          { tools: [selected] },
        ))
          events.push(event);
      };
      await expect(run()).rejects.toThrow(/^Provider generation failed$/);
      expect(events.some((event) => event.type === 'tool-call')).toBe(false);
      expect(events.some((event) => event.type === 'finish')).toBe(false);
      expect(requests).toHaveLength(1);
    },
  );

  it('allows bounded JSON arguments at the limit without performing domain schema validation', async () => {
    // The domain, not this adapter, validates the advertised schema before execution.
    const input = { x: 'x'.repeat(7992) };
    expect(JSON.stringify(input)).toHaveLength(8000);
    call.input = JSON.stringify(input);
    const events = await collect({ tools: [selected] });
    expect(events).toContainEqual({
      type: 'tool-call',
      call: { id: call.id, name: selected.name, arguments: input },
    });
    expect(requests).toHaveLength(1);
  });

  it('bounds dynamic schemas and rejects duplicate wire names before requesting the provider', async () => {
    await expect(
      collect({
        tools: [
          { ...selected, inputSchema: { description: 'x'.repeat(16000) } },
        ],
      }),
    ).rejects.toThrow(/^Provider generation failed$/);
    await expect(collect({ tools: [selected, selected] })).rejects.toThrow(
      /^Provider generation failed$/,
    );
    expect(requests).toHaveLength(0);
  });

  it('redacts transport failures and never automatically retries even retryable HTTP errors', async () => {
    mode = 'error';
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = await collect({ tools: [selected] }).catch(
      (error: unknown) => error,
    );
    expect(error).toEqual(new Error('Provider generation failed'));
    expect(error).not.toHaveProperty('cause');
    expect(String(error)).not.toContain(credential);
    expect(logged).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
  });

  it('does not follow credential-bearing redirects', async () => {
    mode = 'redirect';
    await expect(collect({ tools: [selected] })).rejects.toThrow(
      /^Provider generation failed$/,
    );
    expect(requests).toHaveLength(1);
    expect(redirected).toBe(0);
  });
});
