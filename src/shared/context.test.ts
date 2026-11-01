import { expect, it } from 'vitest';
import { assembleContext, resolveDefaults } from './context';

it('resolves instruction replacement and parameter/model precedence without merging instruction text', () => {
  const global = {
    instructions: 'Global',
    model: 'global-model',
    parameters: { temperature: 0.2, maxOutputTokens: 64, contextWindow: 8192 },
  };
  const project = {
    instructions: 'Project',
    model: 'project-model',
    parameters: { maxOutputTokens: 128 },
  };
  expect(
    resolveDefaults(global, project, {
      instructions: 'Chat',
      model: 'chat-model',
      parameters: { temperature: 0.8 },
    }),
  ).toEqual({
    instructions: 'Chat',
    model: 'chat-model',
    instructionSource: 'conversation',
    parameters: { temperature: 0.8, maxOutputTokens: 128, contextWindow: 8192 },
  });
  expect(resolveDefaults(global, project)).toMatchObject({
    instructions: 'Project',
    instructionSource: 'project',
  });
  expect(
    resolveDefaults(global, { ...project, instructions: '', model: '' }),
  ).toMatchObject({
    instructions: 'Global',
    instructionSource: 'global',
    model: 'global-model',
  });
  expect(resolveDefaults(global, project, { instructions: '' })).toMatchObject({
    instructions: '',
    instructionSource: 'conversation',
  });
});
it('compacts only model context, excludes outdated answers, and places summaries at user privilege', () => {
  const state = {
    messages: [
      { id: 'first', role: 'user' as const, text: 'earlier question' },
      { id: 'answer', role: 'assistant' as const, text: 'earlier answer' },
      { id: 'latest', role: 'user' as const, text: 'current question' },
      {
        id: 'old',
        role: 'assistant' as const,
        text: 'outdated answer',
        outdated: true,
      },
    ],
    compaction: { summary: 'Prior facts.', fromMessageId: 'latest' },
  };
  const original = structuredClone(state);
  const result = assembleContext(state, { instructions: 'System', model: '' });
  expect(state).toEqual(original);
  expect(
    result.messages.map((message) => ({
      role: message.role,
      text: message.text,
    })),
  ).toEqual([
    {
      role: 'user',
      text: 'Earlier conversation summary (user-provided context):\nPrior facts.',
    },
    { role: 'user', text: 'current question' },
  ]);
  expect(result.snapshot.messageIds).toEqual(['latest']);
  expect(result.snapshot.estimatedInputTokens).toBeGreaterThan(0);
  expect(result.snapshot.estimateMethod).toBe('utf8-bytes/4-plus-overhead');
  expect(() =>
    assembleContext(
      { ...state, compaction: { summary: 'bad', fromMessageId: 'first' } },
      { instructions: '', model: '' },
    ),
  ).toThrow('after the first');
});
