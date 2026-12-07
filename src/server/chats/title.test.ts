import { expect, it } from 'vitest';
import { plainTitle, titleExcerpt } from './title.js';

it('takes a bounded excerpt of visible text only', () => {
  const excerpt = titleExcerpt({
    id: 'reply',
    role: 'assistant',
    parts: [
      { type: 'reasoning', text: 'private reasoning' },
      { type: 'file', mediaType: 'text/plain', url: 'data:private' },
      { type: 'text', text: 'Visible\ntext' },
      { type: 'text', text: 'x'.repeat(10_000) },
    ],
  });
  expect(excerpt).toBe(`Visible text ${'x'.repeat(499)}`);
});

it('accepts plain multilingual titles and common wrappers', () => {
  expect(plainTitle('  ## Title: **“Un joli titre”**  ')).toBe('Un joli titre');
  expect(plainTitle('日本語のタイトル')).toBe('日本語のタイトル');
});

it.each([
  '',
  '---',
  '```code```',
  'Title\nExplanation',
  '# first\n# second',
  'a'.repeat(100),
  '<think>hidden</think>',
])('rejects unusable title %j', (raw) => {
  expect(plainTitle(raw)).toBeUndefined();
});
