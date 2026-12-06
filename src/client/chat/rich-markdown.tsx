import { lazy, memo, Suspense } from 'react';
import {
  MarkdownTextPrimitive,
  memoizeMarkdownComponents,
  type CodeHeaderProps,
  type SyntaxHighlighterProps,
} from '@assistant-ui/react-markdown';
import remarkGfm from 'remark-gfm';
import { CopyButton } from '../ui/copy-button';
import { MermaidDiagram } from './mermaid';

function CodeHeader({ language, code }: CodeHeaderProps) {
  return (
    <div className="code-header">
      <span>{language || 'text'}</span>
      <CopyButton text={code} label="Copy code" />
    </div>
  );
}

const components = memoizeMarkdownComponents({
  CodeHeader,
  SyntaxHighlighter: CodeFence,
  a: (props) => <a {...props} target="_blank" rel="noreferrer noopener" />,
  // Remote images could track readers; show them as links instead.
  img: ({ src, alt }) =>
    typeof src === 'string' ? (
      <a href={src} target="_blank" rel="noreferrer noopener">
        {alt || src}
      </a>
    ) : null,
  table: (props) => (
    <div className="table-scroll">
      <table {...props} />
    </div>
  ),
});

const componentsByLanguage = { mermaid: { SyntaxHighlighter: MermaidDiagram } };

/** Plain code: the fallback while the highlighter loads, or if it fails. */
function PlainCode({
  components: { Pre, Code },
  code,
}: Omit<SyntaxHighlighterProps, 'node'>) {
  return (
    <Pre>
      <Code>{code}</Code>
    </Pre>
  );
}

// A failed highlighter download degrades to plain code, not a failed message.
const CodeHighlight = lazy(() =>
  import('./code-highlight').catch(() => ({ default: PlainCode })),
);

/** Code waits for its highlighter; prose and plain code never wait. */
function CodeFence(props: Omit<SyntaxHighlighterProps, 'node'>) {
  return (
    <Suspense fallback={<PlainCode {...props} />}>
      <CodeHighlight {...props} />
    </Suspense>
  );
}

/** Markdown for the current text part: GFM, code, and diagrams. */
export const MarkdownText = memo(function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      className="markdown"
      remarkPlugins={[remarkGfm]}
      components={components}
      componentsByLanguage={componentsByLanguage}
    />
  );
});
