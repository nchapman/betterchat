import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAKE_API_KEY,
  startFakeOpenAI,
} from '../../../tests/fixtures/fake-openai.js';
import type { Chat, ChatMessage, ChatSummary } from '../../shared/api.js';
import {
  readEvents,
  startTestServer,
  streamedText,
  type TestServer,
} from '../../../tests/helpers/server.js';

let server: TestServer;
let providerId: string;

beforeEach(async () => {
  server = await startTestServer();
  await server.setup();
  providerId = await server.addProvider();
});

afterEach(async () => {
  await server.close();
});

function userMessage(text: string, id = randomUUID()): ChatMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] };
}

function send(
  chatId: string,
  message: ChatMessage,
  parentId: string | null,
  client = server.owner,
  projectId: string | null = null,
) {
  return client.request(`/api/chats/${chatId}/messages`, {
    method: 'POST',
    json: {
      message,
      parentId,
      model: { providerId, modelId: 'fake-model' },
      projectId,
      webSearch: false,
    },
  });
}

const getChat = (id: string) => server.owner.json<Chat>(`/api/chats/${id}`);

describe('chat replies', () => {
  it('streams a reply and saves both messages', async () => {
    const chatId = randomUUID();
    const response = await send(chatId, userMessage('Hello there'), null);

    expect(response.status).toBe(200);
    expect(streamedText(await readEvents(response))).toBe('Echo: Hello there');
    const chat = await getChat(chatId);
    expect(chat.title).toBe('Hello there');
    expect(chat.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(chat.messages[1]!.parts).toContainEqual(
      expect.objectContaining({ type: 'text', text: 'Echo: Hello there' }),
    );
    expect(chat.messages[1]!.metadata).toMatchObject({
      providerId,
      modelId: 'fake-model',
      inputTokens: 10,
      outputTokens: 5,
    });
  });

  it('sends the whole saved history to the model', async () => {
    const chatId = randomUUID();
    const first = userMessage('First');
    await readEvents(await send(chatId, first, null));
    const reply = (await getChat(chatId)).messages[1]!;

    await readEvents(await send(chatId, userMessage('Second'), reply.id));

    const request = server.fake.requests.at(-1)!;
    expect(request.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
  });

  it('replaces later messages when an earlier message is edited', async () => {
    const chatId = randomUUID();
    const first = userMessage('Original');
    await readEvents(await send(chatId, first, null));
    const reply = (await getChat(chatId)).messages[1]!;
    await readEvents(await send(chatId, userMessage('Follow-up'), reply.id));

    await readEvents(
      await send(chatId, userMessage('Edited', randomUUID()), null),
    );

    const chat = await getChat(chatId);
    expect(chat.messages).toHaveLength(2);
    expect(chat.messages[0]!.parts).toEqual([{ type: 'text', text: 'Edited' }]);
    expect(chat.title).toBe('Original');
  });

  it('regenerates by resending the same user message', async () => {
    const chatId = randomUUID();
    const first = userMessage('Again');
    await readEvents(await send(chatId, first, null));
    const before = (await getChat(chatId)).messages[1]!.id;

    await readEvents(await send(chatId, first, null));

    const chat = await getChat(chatId);
    expect(chat.messages).toHaveLength(2);
    expect(chat.messages[1]!.id).not.toBe(before);
  });

  it("uses the chat's current project, not the one the client sent", async () => {
    const createProject = (name: string, instructions: string) =>
      server.owner.json<{ id: string }>('/api/projects', {
        method: 'POST',
        json: { name, instructions },
      });
    const garden = await createProject('Garden', 'Talk about plants.');
    const kitchen = await createProject('Kitchen', 'Talk about recipes.');
    const chatId = randomUUID();
    const first = userMessage('Hi');
    await readEvents(await send(chatId, first, null, server.owner, garden.id));
    const reply = (await getChat(chatId)).messages[1]!;

    await server.owner.json(`/api/chats/${chatId}`, {
      method: 'PATCH',
      json: { projectId: kitchen.id },
    });
    const response = await send(
      chatId,
      userMessage('Next'),
      reply.id,
      server.owner,
      garden.id,
    );
    await readEvents(response);

    const system = server.fake.requests.at(-1)!.messages[0]!.content;
    expect(system).toContain('Talk about recipes.');
    expect(system).not.toContain('Talk about plants.');
  });

  it('rejects a parent that is not in the chat', async () => {
    const response = await send(randomUUID(), userMessage('Hi'), 'missing');
    expect(response.status).toBe(409);
  });

  it('splits reasoning out of <think> tags', async () => {
    const chatId = randomUUID();
    await readEvents(await send(chatId, userMessage('[think] Why?'), null));

    const reply = (await getChat(chatId)).messages[1]!;
    expect(reply.parts).toContainEqual(
      expect.objectContaining({ type: 'reasoning', text: 'Thinking it over.' }),
    );
    expect(reply.parts).toContainEqual(
      expect.objectContaining({ type: 'text', text: 'Echo: [think] Why?' }),
    );
  });

  it('saves provider errors with the reply', async () => {
    const chatId = randomUUID();
    const events = await readEvents(
      await send(chatId, userMessage('[error]'), null),
    );

    expect(events.some((event) => event.type === 'error')).toBe(true);
    const chat = await getChat(chatId);
    expect(chat.messages[1]!.metadata?.error).toBeTruthy();
    expect(chat.titlePending).toBeFalsy();
    expect(server.fake.titleRequests).toHaveLength(0);
  });
});

describe('background chat titles', () => {
  it('finishes the stream while a title from the selected provider and model is pending', async () => {
    // The default provider also serves fake-vision. A fallback to it is observable.
    const selected = await startFakeOpenAI();
    const release = selected.holdNextTitle();
    try {
      const provider = await server.owner.json<{ id: string }>(
        '/api/providers',
        {
          method: 'POST',
          json: {
            name: 'Selected',
            baseUrl: selected.baseUrl,
            apiKey: FAKE_API_KEY,
          },
        },
      );
      const chatId = randomUUID();
      const prompt = '[title] What caused the French Revolution?';
      let reply: string | undefined;
      const main = server.owner
        .request(`/api/chats/${chatId}/messages`, {
          method: 'POST',
          json: {
            message: userMessage(prompt),
            parentId: null,
            projectId: null,
            model: { providerId: provider.id, modelId: 'fake-vision' },
          },
        })
        .then(readEvents)
        .then((events) => {
          reply = streamedText(events);
        });
      await expect.poll(() => selected.titleRequests.length).toBe(1);
      await expect.poll(() => reply).toBe(`Echo: ${prompt}`);
      await main;
      expect(await getChat(chatId)).toMatchObject({
        title: prompt,
        titlePending: true,
      });
      expect(selected.titleRequests[0]).toMatchObject({ model: 'fake-vision' });
      expect(JSON.stringify(selected.titleRequests[0]!.messages)).toContain(
        `Echo: ${prompt}`,
      );
      expect(selected.requests).toHaveLength(1);
      release();
      await expect
        .poll(async () => (await getChat(chatId)).title)
        .toBe('French Revolution Causes');
      expect((await getChat(chatId)).titlePending).toBeFalsy();
      expect(server.fake.titleRequests).toHaveLength(0);
    } finally {
      release();
      await selected.close();
    }
  });

  it('keeps a manual rename made while the generated title is in flight', async () => {
    const chatId = randomUUID();
    const release = server.fake.holdNextTitle();
    const first = userMessage('[title] My question');
    try {
      const main = send(chatId, first, null).then(readEvents);
      await expect.poll(() => server.fake.titleRequests.length).toBe(1);
      expect((await getChat(chatId)).titlePending).toBe(true);
      await server.owner.json(`/api/chats/${chatId}`, {
        method: 'PATCH',
        json: { title: 'My own title' },
      });
      release();
      await main;
      await readEvents(await send(chatId, first, null));
      const chat = await getChat(chatId);
      expect(chat.title).toBe('My own title');
      expect(chat.titlePending).toBeFalsy();
      expect(server.fake.titleRequests).toHaveLength(1);
    } finally {
      release();
    }
  });

  it.each([
    ['success', '[title] My question', 'French Revolution Causes'],
    [
      'retryable error',
      '[title-error] My question',
      '[title-error] My question',
    ],
  ])(
    'after title %s, does not regenerate on reload, retry, or follow-up',
    async (_, prompt, expectedTitle) => {
      const chatId = randomUUID();
      const first = userMessage(prompt);
      const events = await readEvents(await send(chatId, first, null));
      expect(streamedText(events)).toBe(`Echo: ${prompt}`);
      expect(events.some((event) => event.type === 'error')).toBe(false);
      await expect.poll(() => server.fake.titleRequests.length).toBe(1);
      await expect
        .poll(async () => (await getChat(chatId)).titlePending)
        .toBeFalsy();
      expect((await getChat(chatId)).title).toBe(expectedTitle);

      expect(
        (await server.owner.request(`/api/chats/${chatId}/stream`)).status,
      ).toBe(204);
      await readEvents(await send(chatId, first, null));
      const retried = await getChat(chatId);
      expect(retried.titlePending).toBeFalsy();
      const parent = retried.messages.at(-1)!;
      await readEvents(
        await send(chatId, userMessage('[title] Follow-up'), parent.id),
      );
      const final = await getChat(chatId);
      expect(final.title).toBe(expectedTitle);
      expect(final.titlePending).toBeFalsy();
      expect(server.fake.requests).toHaveLength(3);
      expect(server.fake.titleRequests).toHaveLength(1);
    },
  );
});

describe('running replies', () => {
  it('can be resumed and stopped, keeping the partial reply', async () => {
    const chatId = randomUUID();
    const original = send(chatId, userMessage('[hold] Wait'), null).then(
      readEvents,
    );
    const resumed = await waitForResumableStream(chatId);
    const resumedText = readUntil(resumed, 'Holding');

    expect((await send(chatId, userMessage('Too soon'), null)).status).toBe(
      409,
    );
    await resumedText;
    await server.owner.request(`/api/chats/${chatId}/stop`, { method: 'POST' });

    expect(streamedText(await original)).toBe('Holding… ');
    const chat = await getChat(chatId);
    expect(chat.titlePending).toBeFalsy();
    expect(server.fake.titleRequests).toHaveLength(0);
    const reply = chat.messages[1]!;
    expect(reply.parts).toContainEqual(
      expect.objectContaining({
        type: 'text',
        text: 'Holding… ',
        state: 'done',
      }),
    );
    expect(
      (await server.owner.request(`/api/chats/${chatId}/stream`)).status,
    ).toBe(204);
  });

  it('accepts a new message as soon as stop returns', async () => {
    const chatId = randomUUID();
    const original = send(chatId, userMessage('[hold] Wait'), null).then(
      readEvents,
    );
    await readUntil(await waitForResumableStream(chatId), 'Holding');

    await server.owner.request(`/api/chats/${chatId}/stop`, { method: 'POST' });
    const again = await send(chatId, userMessage('Edited'), null);

    expect(again.status).toBe(200);
    await readEvents(again);
    await original;
  });
});

async function waitForResumableStream(chatId: string) {
  for (;;) {
    const response = await server.owner.request(`/api/chats/${chatId}/stream`);
    if (response.status === 200) return response;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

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

describe('chat organization', () => {
  it('lists, renames, pins, archives, and deletes chats', async () => {
    const chatId = randomUUID();
    await readEvents(await send(chatId, userMessage('Organize me'), null));

    await server.owner.json(`/api/chats/${chatId}`, {
      method: 'PATCH',
      json: { title: 'Renamed', pinned: true },
    });
    let list = await server.owner.json<ChatSummary[]>('/api/chats');
    expect(list).toEqual([
      expect.objectContaining({ id: chatId, title: 'Renamed', pinned: true }),
    ]);

    await server.owner.json(`/api/chats/${chatId}`, {
      method: 'PATCH',
      json: { archived: true },
    });
    list = await server.owner.json<ChatSummary[]>('/api/chats');
    expect(list).toEqual([]);
    expect(await server.owner.json('/api/chats?archived=1')).toHaveLength(1);

    await server.owner.request(`/api/chats/${chatId}`, { method: 'DELETE' });
    expect((await server.owner.request(`/api/chats/${chatId}`)).status).toBe(
      404,
    );
  });

  it('finds chats by message text', async () => {
    await readEvents(
      await send(randomUUID(), userMessage('Tell me about penguins'), null),
    );
    await readEvents(
      await send(randomUUID(), userMessage('Something else'), null),
    );

    const results = await server.owner.json<{ snippet: string }[]>(
      '/api/chats/search?q=pengu',
    );

    expect(results).toHaveLength(1);
    expect(results[0]!.snippet).toContain('penguins');
  });

  it('exports a chat as Markdown', async () => {
    const chatId = randomUUID();
    await readEvents(await send(chatId, userMessage('Export this'), null));

    const response = await server.owner.request(`/api/chats/${chatId}/export`);

    expect(response.headers.get('content-type')).toContain('text/markdown');
    expect(await response.text()).toBe(
      '# Export this\n\n## You\n\nExport this\n\n## Assistant\n\nEcho: Export this\n',
    );
  });

  it('keeps chats private to their owner', async () => {
    const chatId = randomUUID();
    await readEvents(await send(chatId, userMessage('Private'), null));
    const member = await server.addMember('member');

    expect((await member.request(`/api/chats/${chatId}`)).status).toBe(404);
    expect(
      (await send(chatId, userMessage('Intrude'), null, member)).status,
    ).toBe(404);
    expect(await member.json('/api/chats')).toEqual([]);
  });
});
