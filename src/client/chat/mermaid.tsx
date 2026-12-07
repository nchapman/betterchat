import { useEffect, useId, useState } from 'react';
import type { SyntaxHighlighterProps } from '@assistant-ui/react-markdown';
import { useColorScheme } from '../lib/theme';

let mermaidLoader: Promise<typeof import('mermaid').default> | undefined;

function loadMermaid() {
  mermaidLoader ??= import('mermaid').then(({ default: mermaid }) => mermaid);
  return mermaidLoader;
}

/** Renders a ```mermaid block as a diagram, falling back to its source. */
export function MermaidDiagram({
  code,
  components: { Pre, Code },
}: SyntaxHighlighterProps) {
  const id = `mermaid-${useId()}`;
  const scheme = useColorScheme();
  const [svg, setSvg] = useState('');

  useEffect(() => {
    let cancelled = false;
    // Wait for the block to stop changing while it streams in.
    const timer = setTimeout(() => {
      loadMermaid()
        .then((mermaid) => {
          // Mermaid bakes its colors into the SVG, so re-initialize for the
          // current scheme rather than trusting the one from first load.
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: scheme === 'dark' ? 'dark' : 'default',
          });
          return mermaid.render(id, code);
        })
        .then(({ svg: rendered }) => !cancelled && setSvg(rendered))
        .catch(() => !cancelled && setSvg(''));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, id, scheme]);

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
