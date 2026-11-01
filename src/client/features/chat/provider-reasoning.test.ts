import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ProviderReasoning } from './provider-reasoning';

it('keeps explicit provider reasoning collapsed and renders it as literal untrusted text', () => {
  const html = renderToStaticMarkup(
    createElement(ProviderReasoning, {
      text: '<script>alert(1)</script> ![tracker](https://tracker.invalid/pixel) **not markup**',
    }),
  );
  expect(html).toContain('<summary>Provider reasoning</summary>');
  expect(html).not.toContain(' open');
  expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(html).toContain('**not markup**');
  expect(html).not.toMatch(/<(script|img|a)\b/);
  expect(html).toContain('not sent in future model');
  expect(html).toContain('Copy reasoning');
});

it('does not invent a reasoning panel when none was supplied', () => {
  expect(
    renderToStaticMarkup(createElement(ProviderReasoning, { text: '' })),
  ).toBe('');
});
