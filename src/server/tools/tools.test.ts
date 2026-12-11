import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  Chat,
  ChatMessage,
  McpServer,
  McpTool,
} from '../../shared/api.js';
import {
  FAKE_MCP_TOKEN,
  startFakeMcp,
} from '../../../tests/fixtures/fake-mcp.js';
import {
  readEvents,
  startTestServer,
  streamedText,
  type TestServer,
} from '../../../tests/helpers/server.js';
import { htmlToText, isPrivateHost } from './web.js';

let server: TestServer;
let mcp: Awaited<ReturnType<typeof startFakeMcp>>;
let providerId: string;
const searches: string[] = [];
const freshness: string[] = [];
const parallelRequests: unknown[] = [];

/**
 * Answers Brave and Parallel search requests; everything else goes to the
 * network stack.
 */
const fetcher: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname === 'api.search.brave.com') {
    searches.push(url.searchParams.get('q') ?? '');
    freshness.push(url.searchParams.get('freshness') ?? '');
    return Response.json({
      grounding: {
        generic: [
          {
            url: 'https://cats.example',
            title: 'Cats & kittens',
            snippets: ['All about cats.', 'A second relevant chunk.'],
          },
        ],
        map: [],
      },
      sources: {
        'https://cats.example': {
          title: 'Cats & kittens',
          hostname: 'cats.example',
          age: [
            'Friday, December 4, 2026',
            '2026-12-04',
            '1 day ago',
            '2026-12-04T10:00:00Z',
          ],
        },
      },
    });
  }
  if (url.hostname === 'api.parallel.ai') {
    parallelRequests.push(JSON.parse(String(init?.body)));
    return Response.json({
      results: [
        {
          url: 'https://dogs.example',
          title: 'All about dogs',
          publish_date: '2026-12-01',
          excerpts: ['**Dogs** are wonderful.', 'Second excerpt.'],
        },
      ],
    });
  }
  return fetch(input, init);
};

beforeEach(async () => {
  searches.length = 0;
  freshness.length = 0;
  parallelRequests.length = 0;
  server = await startTestServer({ fetcher });
  mcp = await startFakeMcp();
  await server.setup();
  providerId = await server.addProvider();
});

afterEach(async () => {
  await server.close();
  await mcp.close();
});

function send(
  chatId: string,
  message: ChatMessage,
  parentId: string | null,
  webSearch?: boolean,
) {
  return server.owner.request(`/api/chats/${chatId}/messages`, {
    method: 'POST',
    json: {
      message,
      parentId,
      model: { providerId, modelId: 'fake-model' },
      projectId: null,
      webSearch,
    },
  });
}

const userMessage = (text: string): ChatMessage => ({
  id: randomUUID(),
  role: 'user',
  parts: [{ type: 'text', text }],
});

async function addMcpServer(
  toolPolicies: Record<string, 'ask' | 'allow'> = {},
) {
  return server.owner.json<McpServer>('/api/mcp/servers', {
    method: 'POST',
    json: {
      name: 'Fake',
      url: mcp.url,
      headers: { Authorization: FAKE_MCP_TOKEN },
      toolPolicies,
    },
  });
}

describe('MCP tools', () => {
  it('lists a server’s tools without revealing header values', async () => {
    const created = await addMcpServer();

    expect(created.headerNames).toEqual(['Authorization']);
    expect(JSON.stringify(created)).not.toContain(FAKE_MCP_TOKEN);
    const tools = await server.owner.json<McpTool[]>(
      `/api/mcp/servers/${created.id}/tools`,
    );
    expect(tools).toEqual([
      { name: 'echo', description: 'Echoes the given text.', policy: 'ask' },
    ]);
  });

  it('asks for approval before running a tool, then continues the reply', async () => {
    await addMcpServer();
    const chatId = randomUUID();
    const question = userMessage('[tool:fake__echo {"text":"hi"}]');

    const events = await readEvents(await send(chatId, question, null));

    expect(events).toContainEqual(
      expect.objectContaining({ type: 'tool-approval-request' }),
    );
    expect(mcp.calls).toEqual([]);
    const pending = (await server.owner.json<Chat>(`/api/chats/${chatId}`))
      .messages[1]!;
    const approved: ChatMessage = {
      ...pending,
      parts: pending.parts.map((part) =>
        'approval' in part && part.approval
          ? ({
              ...part,
              state: 'approval-responded',
              approval: { id: part.approval.id, approved: true },
            } as ChatMessage['parts'][number])
          : part,
      ),
    };

    const continued = await readEvents(
      await send(chatId, approved, question.id),
    );

    expect(mcp.calls).toEqual([{ text: 'hi' }]);
    expect(streamedText(continued)).toContain('echo: hi');
    const chat = await server.owner.json<Chat>(`/api/chats/${chatId}`);
    expect(chat.messages).toHaveLength(2);
    expect(chat.messages[1]!.id).toBe(pending.id);
  });

  it('runs always-allowed tools without asking', async () => {
    await addMcpServer({ echo: 'allow' });

    const events = await readEvents(
      await send(
        randomUUID(),
        userMessage('[tool:fake__echo {"text":"yo"}]'),
        null,
      ),
    );

    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'tool-approval-request' }),
    );
    expect(streamedText(events)).toContain('echo: yo');
  });

  it('skips servers that cannot be reached', async () => {
    await addMcpServer();
    await mcp.close();

    const events = await readEvents(
      await send(randomUUID(), userMessage('Hello'), null),
    );

    expect(streamedText(events)).toBe('Echo: Hello');
  });
});

/** Reads a streaming response until its text contains `marker`. */
async function readUntil(response: Response, marker: string) {
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let text = '';
  while (!text.includes(marker)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
  }
  void reader.cancel();
  return text;
}

async function waitForResumableStream(chatId: string) {
  for (;;) {
    const response = await server.owner.request(`/api/chats/${chatId}/stream`);
    if (response.status === 200) return response;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('web search', () => {
  beforeEach(async () => {
    await server.owner.json('/api/settings/web-search', {
      method: 'PUT',
      json: { provider: 'brave', apiKey: 'brave-key' },
    });
  });

  it('lets the model search without a per-chat option', async () => {
    const events = await readEvents(
      await send(
        randomUUID(),
        userMessage('[tool:web_search {"query":"cats"}]'),
        null,
      ),
    );

    expect(searches).toEqual(['cats']);
    expect(streamedText(events)).toContain('Cats & kittens');
    // The extracted content chunks survive as snippets, not a short snippet.
    expect(streamedText(events)).toContain('All about cats.');
    expect(streamedText(events)).toContain('A second relevant chunk.');
    expect(streamedText(events)).toContain('snippets');
    // The publish date from the sources metadata is passed through.
    expect(streamedText(events)).toContain('2026-12-04');
  });

  it('passes Brave freshness through to the API', async () => {
    await readEvents(
      await send(
        randomUUID(),
        userMessage('[tool:web_search {"query":"cats","freshness":"pw"}]'),
        null,
      ),
    );

    expect(freshness).toEqual(['pw']);
  });

  it('runs Parallel queries in one call and keeps its native output', async () => {
    await server.owner.json('/api/settings/web-search', {
      method: 'PUT',
      json: { provider: 'parallel', apiKey: 'parallel-key' },
    });
    const events = await readEvents(
      await send(
        randomUUID(),
        userMessage(
          '[tool:web_search {"objective":"Find reliable care advice for a new ' +
            'puppy","queries":["dog breeds","puppy care"]}]',
        ),
        null,
      ),
    );

    // The objective and both queries reach Parallel in a single request.
    expect(parallelRequests).toEqual([
      expect.objectContaining({
        objective: 'Find reliable care advice for a new puppy',
        search_queries: ['dog breeds', 'puppy care'],
      }),
    ]);
    // Parallel's excerpts and publish dates survive unwrapped, instead of
    // being flattened into a generic snippet.
    const reply = streamedText(events);
    expect(reply).toContain('excerpts');
    expect(reply).toContain('**Dogs** are wonderful.');
    expect(reply).toContain('2026-12-01');
    expect(reply).not.toContain('snippet');
  });

  it('offers both web tools in an existing chat even when a legacy client sends false', async () => {
    const id = randomUUID();
    await readEvents(await send(id, userMessage('First turn'), null, false));
    const saved = await server.owner.json<Chat>(`/api/chats/${id}`);
    expect(saved.webSearch).toBe(false);
    const events = await readEvents(
      await send(
        id,
        userMessage('Next turn'),
        saved.messages.at(-1)!.id,
        false,
      ),
    );
    expect(streamedText(events)).toBe('Echo: Next turn');
    expect(
      server.fake.requests.at(-1)!.tools?.map((tool) => tool.function.name),
    ).toEqual(expect.arrayContaining(['web_search', 'read_url']));
  });

  it('keeps a chat usable after a tool call with malformed arguments', async () => {
    // Two malformed steps, then the model gives up: the reply is saved with
    // the failed calls still in it. The fake server, like llama-swap, then
    // rejects any request whose history still carries those arguments.
    const id = randomUUID();
    await readEvents(
      await send(id, userMessage('[tool-bad-json] [tool-bad-json]'), null),
    );
    const broken = (await server.owner.json<Chat>(`/api/chats/${id}`))
      .messages[1]!;
    expect(broken.parts).toContainEqual(
      expect.objectContaining({
        type: 'tool-web_search',
        state: 'output-error',
      }),
    );

    const events = await readEvents(
      await send(id, userMessage('Try again now'), broken.id),
    );

    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(streamedText(events)).toBe('Echo: Try again now');
    const chat = await server.owner.json<Chat>(`/api/chats/${id}`);
    expect(chat.messages).toHaveLength(4);
    expect(chat.messages[3]!.metadata?.error).toBeUndefined();
  });

  it('marks a tool call cut off by stop as an error instead of leaving it streaming', async () => {
    const id = randomUUID();
    const original = send(
      id,
      userMessage('[tool-hold] [tool:web_search {"objective":"x"}]'),
      null,
    ).then(readEvents);
    const resumed = await waitForResumableStream(id);
    await readUntil(resumed, 'tool-input-start');
    await server.owner.request(`/api/chats/${id}/stop`, { method: 'POST' });
    await original;

    const reply = (await server.owner.json<Chat>(`/api/chats/${id}`))
      .messages[1]!;
    expect(reply.parts).toContainEqual(
      expect.objectContaining({
        type: 'tool-web_search',
        state: 'output-error',
      }),
    );
    expect(
      reply.parts.some(
        (part) => 'state' in part && part.state === 'input-streaming',
      ),
    ).toBe(false);
  });

  it('continues a chat whose last reply was cut off mid tool call by a crash', async () => {
    // If the server dies mid-stream no onEnd runs, so nothing settles the
    // reply; the client then posts back an assistant message whose tool call
    // is still mid-flight. It must not poison the history.
    const id = randomUUID();
    await readEvents(await send(id, userMessage('First turn'), null));
    const saved = await server.owner.json<Chat>(`/api/chats/${id}`);
    const stuck: ChatMessage = {
      id: randomUUID(),
      role: 'assistant',
      parts: [
        { type: 'step-start' },
        {
          type: 'tool-web_search',
          toolCallId: 'call_stuck',
          state: 'input-streaming',
        },
      ],
    };
    const accepted = await send(id, stuck, saved.messages.at(-1)!.id);
    expect(accepted.status).toBe(200);
    await readEvents(accepted);

    const events = await readEvents(
      await send(id, userMessage('Are you still there?'), stuck.id),
    );

    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(streamedText(events)).toBe('Echo: Are you still there?');
  });

  it.each(['output-error', 'output-available'] as const)(
    'replaces tool call input that is raw text (%s) before sending history',
    async (state) => {
      const id = randomUUID();
      await readEvents(await send(id, userMessage('First turn'), null));
      const saved = await server.owner.json<Chat>(`/api/chats/${id}`);
      // A saved part the SDK would not produce, to prove the invariant holds
      // whatever state a tool call is left in.
      const rawPart = {
        type: 'tool-web_search',
        toolCallId: 'call_raw',
        state,
        input: '{"objective":"never closed".',
        ...(state === 'output-error'
          ? { errorText: 'Invalid input: parse error' }
          : { output: { results: [] } }),
      } as ChatMessage['parts'][number];
      const raw: ChatMessage = {
        id: randomUUID(),
        role: 'assistant',
        parts: [{ type: 'step-start' }, rawPart],
      };
      const accepted = await send(id, raw, saved.messages.at(-1)!.id);
      expect(accepted.status).toBe(200);
      await readEvents(accepted);
      server.fake.requests.length = 0;

      await readEvents(await send(id, userMessage('Continue'), raw.id));

      // Every tool call sent back carries an object, which the fake server
      // (like llama-swap) requires of a history.
      const args = server.fake.requests
        .flatMap((request) => request.messages)
        .flatMap((message) => message.tool_calls ?? [])
        .map((call) => call.function.arguments);
      expect(args.length).toBeGreaterThan(0);
      for (const arg of args) expect(typeof JSON.parse(arg)).toBe('object');
    },
  );

  it.each([{ provider: null }, { provider: 'brave', apiKey: '' }])(
    'omits web tools for incomplete search settings: %o',
    async (json) => {
      await server.owner.json('/api/settings/web-search', {
        method: 'PUT',
        json,
      });
      const events = await readEvents(
        await send(randomUUID(), userMessage('Hello'), null),
      );
      expect(streamedText(events)).toBe('Echo: Hello');
      expect(server.fake.requests.at(-1)!.tools).toBeUndefined();
    },
  );

  it('omits configured web tools for models without tool support', async () => {
    await server.owner.json('/api/models/settings', {
      method: 'PUT',
      json: {
        providerId,
        modelId: 'fake-model',
        tools: false,
        vision: null,
        contextWindow: null,
      },
    });
    const events = await readEvents(
      await send(randomUUID(), userMessage('Hello'), null),
    );
    expect(streamedText(events)).toBe('Echo: Hello');
    expect(server.fake.requests.at(-1)!.tools).toBeUndefined();
  });
});

describe('page reading helpers', () => {
  it('refuses local network hosts', () => {
    expect(isPrivateHost('localhost')).toBe(true);
    expect(isPrivateHost('192.168.1.10')).toBe(true);
    expect(isPrivateHost('[::1]')).toBe(true);
    expect(isPrivateHost('example.com')).toBe(false);
  });

  it('turns HTML into readable text', () => {
    const html =
      '<html><head><title>T</title><style>p{}</style></head><body><h1>Title</h1><p>One &amp; two</p><script>x()</script></body></html>';
    expect(htmlToText(html)).toBe('Title\nOne & two');
  });
});
