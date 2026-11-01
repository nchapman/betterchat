import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { RichText } from './rich-text';
const render = (text: string) =>
  renderToStaticMarkup(createElement(RichText, { text }));
it('renders headings, tables, math, and highlighted code without evaluating code', () => {
  const html = render(
    '# Heading\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n$$x^2$$\n\n```javascript\nconst value = 42;\n```',
  );
  expect(html).toContain('<h1>Heading</h1>');
  expect(html).toContain('<table>');
  expect(html).toContain('class="katex"');
  expect(html).toContain('hljs-keyword');
  expect(html).toContain('Copy code');
  expect(html).toContain('Download code');
});
it('blocks raw markup, unsafe URLs, automatic image requests, and trusted math commands', () => {
  const html = render(
    '<script>alert(1)</script>\n\n<img src="https://tracker.invalid/x" onerror="alert(1)">\n\n[bad](javascript:alert%281%29) [relative](/api/v1/auth/logout) [credentials](https://user:secret@example.com) [good](https://example.com)\n\n![Tracking](https://tracker.invalid/pixel)\n\n$$\\href{javascript:alert(1)}{bad}$$',
  );
  expect(html).not.toMatch(
    /<(script|img|iframe)\b|onerror=|href="(?:javascript|\/api|https:\/\/user)/,
  );
  expect(html).not.toContain('tracker.invalid');
  expect(html).toContain('remote loading disabled');
  expect(html).toContain('href="https://example.com/"');
  expect(html).toContain('rel="noopener noreferrer"');
});
it('preserves ordinary currency and shell variables instead of interpreting them as math', () => {
  const text = 'It costs $5 and the tax is $10. Use $HOME and $PATH.';
  const html = render(text);
  expect(html).toContain(text);
  expect(html).not.toContain('katex');
});

it('keeps incomplete fences, unsupported languages, and invalid math readable during streaming', () => {
  const html = render('```unknown-language\n<script>not executed</script>\n');
  expect(html).toContain('&lt;script&gt;not executed&lt;/script&gt;');
  expect(html).toContain('Copy code');
  expect(() => render('$$\\unknowncommand{$$')).not.toThrow();
});
