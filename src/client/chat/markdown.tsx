import { memo } from 'react';
import {
  MarkdownTextPrimitive,
  memoizeMarkdownComponents,
  type CodeHeaderProps,
} from '@assistant-ui/react-markdown';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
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

/** Markdown for the current text part: GFM, math, code, and diagrams. */
export const MarkdownText = memo(function MarkdownText() {
  return (
    <MarkdownTextPrimitive
      className="markdown"
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[
        rehypeKatex,
        [rehypeHighlight, { detect: false, ignoreMissing: true }],
      ]}
      components={components}
      componentsByLanguage={componentsByLanguage}
    />
  );
});
