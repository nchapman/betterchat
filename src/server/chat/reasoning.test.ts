import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { ConversationService } from '../spike/conversations.js';
import { createGenerator, type Generate } from '../spike/provider.js';
import { assembleContext } from '../../shared/context.js';
import { exportConversation } from '../../shared/history.js';
import { backupSchema } from '../../shared/backup.js';

function done(service: ConversationService, id: string) {
  return new Promise<void>((resolve) => {
    const off = service.subscribe(id, () => {
      if (service.snapshot(id).run?.status !== 'running') {
        off();
        resolve();
      }
    });
  });
}
it('maps explicit SDK reasoning and leaves literal think tags as answer text', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const delta of [
      { reasoning_content: 'private' },
      { content: '<think>literal</think> answer' },
    ])
      res.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
      );
    res.end(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('address');
    const events = [];
    for await (const event of createGenerator({
      baseURL: `http://127.0.0.1:${address.port}`,
      model: 'test',
    })(
      [{ id: randomUUID(), role: 'user', text: 'hello' }],
      new AbortController().signal,
    ))
      events.push(event);
    expect(events.slice(0, 2)).toEqual([
      { type: 'reasoning', text: 'private' },
      { type: 'text', text: '<think>literal</think> answer' },
    ]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
it('retains pending reasoning on no-answer failure and excludes it from context and escapes exports', async () => {
  const generate: Generate = async function* () {
    yield { type: 'reasoning', text: '<private>' };
    yield { type: 'text', text: '  ' };
    yield { type: 'finish', reason: 'length' };
  };
  const service = new ConversationService(generate);
  const state = service.create();
  const finished = done(service, state.id);
  service.command(state.id, {
    action: 'send',
    text: 'hello',
    revision: 0,
    requestId: randomUUID(),
  });
  await finished;
  const next = service.snapshot(state.id);
  expect(next.run).toMatchObject({
    status: 'failed',
    awaitingFirstToken: true,
    reasoning: '<private>',
  });
  expect(next.run?.error).toContain('reasoning but no answer');
  expect(exportConversation(next, 'markdown')).toContain('\\<private\\>');
  expect(exportConversation(next, 'text')).toContain('<private>');
  const backup = {
    format: 'betterchat.backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: [],
    conversations: [next],
  };
  expect(backupSchema.parse(backup).conversations[0]?.run?.reasoning).toBe(
    '<private>',
  );
  next.messages.push({
    id: randomUUID(),
    role: 'assistant',
    text: 'answer',
    reasoning: 'secret',
  });
  expect(
    assembleContext(next, { instructions: '', model: '' }).messages.at(-1),
  ).not.toHaveProperty('reasoning');
  next.messages[0]!.reasoning = 'invalid';
  expect(
    backupSchema.safeParse({ ...backup, conversations: [next] }).success,
  ).toBe(false);
});
it('bounds combined output without appending an oversized chunk', async () => {
  const service = new ConversationService(async function* () {
    yield { type: 'reasoning', text: 'r'.repeat(31999) };
    yield { type: 'text', text: 'too long' };
  });
  const state = service.create();
  const finished = done(service, state.id);
  service.command(state.id, {
    action: 'send',
    text: 'hello',
    revision: 0,
    requestId: randomUUID(),
  });
  await finished;
  expect(service.snapshot(state.id).run?.status).toBe('failed');
  expect(service.snapshot(state.id).run?.error).toContain(
    'combined reasoning and answer limit',
  );
  expect(service.snapshot(state.id).messages).toHaveLength(1);
  expect(service.snapshot(state.id).run?.reasoning).toHaveLength(31999);
});
