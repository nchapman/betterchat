import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { RichText } from './rich-text';
import { parseDiagram } from './diagrams';
it('accepts 120 physical diagram lines with the terminating newline used by fenced code', () => {
  const source = ['flowchart TD', ...Array<string>(119).fill('A')].join('\n');
  expect(parseDiagram(`${source}\n`)).toEqual(parseDiagram(source));
  expect(() => parseDiagram(`${source}\nA\n`)).toThrow(/120/);
});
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

it('offers opt-in previews only for Mermaid while retaining escaped source and actions', () => {
  const html = render(
    '```mermaid\nflowchart TD\nA[onclick="bad()"] --> A\n```',
  );
  expect(html).toContain('Render diagram');
  expect(html).not.toContain('<svg');
  expect(html).toContain('Code block (mermaid)');
  expect(html).toContain('Copy code');
  expect(html).toContain('Download code');
  expect(html).toContain('flowchart TD');
  expect(html).toContain('--&gt; A');
  expect(render('```text\nflowchart TD\nA --> B\n```')).not.toContain(
    'Render diagram',
  );
  const invalid = render('```mermaid\n<script>bad</script>\n');
  expect(invalid).toContain('&lt;script&gt;bad&lt;/script&gt;');
  expect(invalid).toContain('Render diagram');
  expect(invalid).not.toContain('<svg');
});
