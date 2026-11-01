import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parseDiagram } from './diagrams';
import { DiagramPreview, DiagramSvg } from './diagram-preview';
import { layoutDiagram, wrapDiagramLabel } from './diagram-layout';

describe('restricted diagram grammar', () => {
  it('preserves Unicode, every cyclic/self/duplicate edge, and deterministic declarations', () => {
    const d = parseDiagram(
      'flowchart TD\nA --> B\nB["你好 世界"] -->|戻る| A[Start];\nA --> A\nA --> B\nA[Start]',
    );
    expect(d.nodes).toEqual([
      { id: 'A', label: 'Start' },
      { id: 'B', label: '你好 世界' },
    ]);
    expect(d.edges).toHaveLength(4);
    expect(
      parseDiagram('flowchart LR\n__proto__ --> constructor').nodes.map(
        (n) => n.id,
      ),
    ).toEqual(['__proto__', 'constructor']);
    expect(parseDiagram('flowchart TB\nA')).toMatchObject({ direction: 'TB' });
  });
  it('supports participants, implicit participants, replies, and self messages', () => {
    const d = parseDiagram(
      'sequenceDiagram\nparticipant A as Alice\nA->>B: Hello 🌍\nB-->>A: Reply\nA->>A: Thinking',
    );
    expect(d.nodes).toEqual([
      { id: 'A', label: 'Alice' },
      { id: 'B', label: 'B' },
    ]);
    expect(d.edges.map((e) => e.reply)).toEqual([false, true, false]);
    expect(d.edges[2]).toMatchObject({ from: 'A', to: 'A' });
  });
  it.each([
    '',
    'flowchart',
    'flowchart RL\nA',
    'flowchart TD\nA -->',
    'flowchart TD\nA[B',
    'flowchart TD\nA --> B --> C',
    'flowchart TD\nA[B[C]]',
    'flowchart TD\nA((B))',
    'flowchart TD\nsubgraph X',
    'flowchart TD\nclick A "https://x"',
    'flowchart TD\n%% comment',
    '%%{init: {}}%%\nflowchart TD\nA',
    'flowchart TD\nA[hello<br>world]',
    'flowchart TD\nA[a\\nb]',
    'flowchart TD\nA; B',
    'sequenceDiagram\nautonumber',
    'sequenceDiagram\nA->B: wrong arrow',
    'sequenceDiagram\nA->>B:',
    'sequenceDiagram\nloop forever',
    'sequenceDiagram\nNote over A: no',
  ])('rejects unsupported/incomplete source: %s', (source) => {
    expect(() => parseDiagram(source)).toThrow();
  });
  it('rejects conflicting explicit labels but permits implicit-to-explicit upgrades', () => {
    expect(() => parseDiagram('flowchart TD\nA[One]\nA[Two]')).toThrow(
      /Conflicting/,
    );
    expect(() =>
      parseDiagram(
        'sequenceDiagram\nparticipant A as One\nparticipant A as Two',
      ),
    ).toThrow(/Conflicting/);
    expect(parseDiagram('flowchart TD\nA[X]\nA').nodes[0]?.label).toBe('X');
  });
  it('enforces exact input, physical-line, label, node, and event limits', () => {
    const base = 'flowchart TD\nA';
    expect(() => parseDiagram(base.padEnd(8000, ' '))).not.toThrow();
    expect(() => parseDiagram(base.padEnd(8001, ' '))).toThrow(/8000/);
    expect(() => parseDiagram(base + '\n'.repeat(119))).not.toThrow();
    expect(() => parseDiagram(base + '\n'.repeat(120))).toThrow(/120/);
    for (const header of ['flowchart TD', 'sequenceDiagram']) {
      const sequence = header === 'sequenceDiagram';
      const declaration = (i: number) =>
        sequence ? `participant N${i}` : `N${i}`;
      expect(
        parseDiagram(
          header +
            '\n' +
            Array.from({ length: 24 }, (_, i) => declaration(i)).join('\n'),
        ).nodes,
      ).toHaveLength(24);
      expect(() =>
        parseDiagram(
          header +
            '\n' +
            Array.from({ length: 25 }, (_, i) => declaration(i)).join('\n'),
        ),
      ).toThrow(/24/);
      const edge = sequence ? 'A->>A: msg' : 'A --> A';
      expect(
        parseDiagram(header + '\n' + Array(48).fill(edge).join('\n')).edges,
      ).toHaveLength(48);
      expect(() =>
        parseDiagram(header + '\n' + Array(49).fill(edge).join('\n')),
      ).toThrow(/48/);
      const source = (n: number) =>
        header +
        '\n' +
        (sequence ? `A->>A: ${'🌍'.repeat(n)}` : `A[${'🌍'.repeat(n)}]`);
      expect(() => parseDiagram(source(100))).not.toThrow();
      expect(() => parseDiagram(source(101))).toThrow(/100/);
    }
  });
});
it('renders only escaped React text and local generated SVG attributes', () => {
  for (const source of [
    'flowchart LR\nA[onclick=evil() & javascript:bad] --> A',
    'sequenceDiagram\nA->>A: onclick="evil()" & javascript:bad',
  ]) {
    const html = renderToStaticMarkup(
      createElement(DiagramSvg, { diagram: parseDiagram(source) }),
    );
    expect(html).toContain('role="img"');
    if (source.startsWith('sequence')) expect(html).toContain('&quot;');
    expect(html).toContain('&amp;');
    expect(html).not.toMatch(
      /<(?:img|script|foreignObject|a)\b|\shref=|\sonclick=/i,
    );
    expect(html).toContain('<title');
    expect(html).toContain('<desc');
    expect(html).toContain('marker-end="url(#');
  }
  expect(() =>
    parseDiagram('flowchart TD\nA[<img src=x onerror=bad>]'),
  ).toThrow(/Markup/);
});
it('does not parse or render before explicit interaction, including oversized invalid source', () => {
  const html = renderToStaticMarkup(
    createElement(DiagramPreview, { source: 'invalid'.repeat(2000) }),
  );
  expect(html).toContain('Render diagram');
  expect(html).not.toMatch(/<svg|role="alert"/);
});

describe('bounded diagram layout', () => {
  const label = '🌍'.repeat(100);
  it('wraps display columns without losing Unicode code points', () => {
    const rows = wrapDiagramLabel(label);
    expect(rows).toHaveLength(10);
    expect(rows.join('')).toBe(label);
    expect(rows.every((row) => [...row].length === 10)).toBe(true);
    expect(wrapDiagramLabel('a'.repeat(19) + '界')).toEqual([
      'a'.repeat(19),
      '界',
    ]);
  });
  it.each(['LR', 'TD', 'TB'])(
    'includes full node and edge bounds for %s',
    (direction) => {
      const diagram = parseDiagram(
        `flowchart ${direction}\nA[${label}]\nB[${label}]\nA -->|${label}| B\nB -->|${label}| A\nB -->|${label}| B`,
      );
      const layout = layoutDiagram(diagram);
      for (const node of layout.nodes) {
        expect(node.rows.join('')).toBe(label);
        expect(node.height).toBeGreaterThanOrEqual(node.rows.length * 16 + 24);
        expect(node.x - node.width / 2).toBeGreaterThanOrEqual(0);
        expect(node.y - node.height / 2).toBeGreaterThanOrEqual(0);
        expect(node.x + node.width / 2).toBeLessThan(layout.width);
        expect(node.y + node.height / 2).toBeLessThan(layout.height);
      }
      for (const [i, edge] of layout.edges.entries()) {
        expect(edge.rows.join('')).toBe(label);
        expect(edge.x).toBeGreaterThanOrEqual(0);
        expect(edge.top).toBeGreaterThanOrEqual(0);
        expect(edge.x + edge.width).toBeLessThan(layout.width);
        expect(edge.top + edge.height).toBeLessThan(layout.height);
        if (i) {
          const previous = layout.edges[i - 1]!;
          expect(
            direction === 'LR'
              ? edge.top > previous.top + previous.height
              : edge.x > previous.x + previous.width,
          ).toBe(true);
        }
      }
      const html = renderToStaticMarkup(createElement(DiagramSvg, { diagram }));
      expect(html).toContain(`viewBox="0 0 ${layout.width} ${layout.height}"`);
    },
  );
  it('stacks variable-height messages above arrows and reserves last-participant self-label space', () => {
    const layout = layoutDiagram(
      parseDiagram(
        `sequenceDiagram\nparticipant A as ${label}\nparticipant B as ${label}\nA->>B: short\nB-->>A: ${label}\nB->>B: ${label}\nA->>B: done`,
      ),
    );
    let bottom = Math.max(
      ...layout.nodes.map((node) => node.y + node.height / 2),
    );
    for (const [i, edge] of layout.edges.entries()) {
      expect(edge.top).toBeGreaterThan(bottom);
      expect(edge.top + edge.height).toBeLessThan(edge.arrowY);
      expect(edge.x + edge.width).toBeLessThan(layout.width);
      bottom = edge.arrowY + (i === 2 ? 45 : 0);
      expect(bottom).toBeLessThan(layout.height);
    }
    expect(layout.edges[2]!.x).toBeGreaterThan(layout.nodes[1]!.x);
    expect(layout.edges[1]!.height).toBeGreaterThan(layout.edges[0]!.height);
  });
});
