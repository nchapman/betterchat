import { useEffect, useId, useState } from 'react';
import type { SyntaxHighlighterProps } from '@assistant-ui/react-markdown';

let mermaidLoader: Promise<typeof import('mermaid').default> | undefined;

function loadMermaid() {
  mermaidLoader ??= import('mermaid').then(({ default: mermaid }) => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: dark ? 'dark' : 'default',
    });
    return mermaid;
  });
  return mermaidLoader;
}

/** Renders a ```mermaid block as a diagram, falling back to its source. */
export function MermaidDiagram({
  code,
  components: { Pre, Code },
}: SyntaxHighlighterProps) {
  const id = `mermaid-${useId().replace(/:/g, '')}`;
  const [svg, setSvg] = useState('');

  useEffect(() => {
    let cancelled = false;
    // Wait for the block to stop changing while it streams in.
    const timer = setTimeout(() => {
      loadMermaid()
        .then((mermaid) => mermaid.render(id, code))
        .then(({ svg: rendered }) => !cancelled && setSvg(rendered))
        .catch(() => !cancelled && setSvg(''));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, id]);

  if (!svg)
    return (
      <Pre>
        <Code>{code}</Code>
      </Pre>
    );
  return (
    <div
      className="mermaid-diagram"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
