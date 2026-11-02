import {
  Children,
  isValidElement,
  memo,
  useState,
  useContext,
  type ReactNode,
} from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { copyText, downloadText } from '../../platform/text-actions';
import { UiIcon } from '../../components/ui-icon';
import 'katex/dist/katex.min.css';
import './rich-text.css';
import { DiagramPreview } from './diagram-preview';
import { AnswerSourcesContext } from './answer-sources-context';
import { resolveAnswerSource } from './answer-source-entries';

export function CopyText({
  text,
  label,
  iconOnly = false,
}: {
  text: string;
  label: string;
  iconOnly?: boolean;
}) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await copyText(text);
      setFeedback('Copied.');
    } catch {
      setFeedback('Clipboard unavailable. Select and copy the text manually.');
    }
  }
  return (
    <span className="copy-action">
      <button
        type="button"
        className={iconOnly ? 'icon-button' : 'text-button'}
        aria-label={label}
        title={label}
        onClick={() => void copy()}
      >
        {iconOnly ? (
          <UiIcon name={feedback === 'Copied.' ? 'check' : 'copy'} size={16} />
        ) : (
          label
        )}
      </button>
      <span role="status">{feedback}</span>
    </span>
  );
}
function plainText(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number')
        return String(child);
      return isValidElement<{ children?: ReactNode }>(child)
        ? plainText(child.props.children)
        : '';
    })
    .join('');
}
const extensions: Record<string, string> = {
  mermaid: 'mmd',
  javascript: 'js',
  js: 'js',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  jsx: 'jsx',
  python: 'py',
  py: 'py',
  json: 'json',
  css: 'css',
  html: 'html',
  bash: 'sh',
  shell: 'sh',
  sh: 'sh',
  sql: 'sql',
  rust: 'rs',
  go: 'go',
  java: 'java',
  c: 'c',
  cpp: 'cpp',
  yaml: 'yaml',
  markdown: 'md',
};
function CodeBlock({ children }: { children?: ReactNode }) {
  const [wrapped, setWrapped] = useState(false),
    [expanded, setExpanded] = useState(false);
  const [error, setError] = useState('');
  const code = Children.toArray(children).find(
    (child) => isValidElement(child) && child.type === 'code',
  );
  const className = isValidElement<{ className?: string }>(code)
    ? code.props.className
    : '';
  const language =
    /(?:^|\s)language-([\w+-]+)/.exec(className ?? '')?.[1] ?? 'text';
  const text = plainText(children);
  return (
    <div
      className="code-block"
      role="group"
      aria-label={`Code block (${language})`}
    >
      <div className="code-toolbar">
        <span>{language}</span>
        <CopyText text={text} label="Copy code" />
        <button
          type="button"
          className="text-button"
          onClick={() => {
            try {
              downloadText(text, `code.${extensions[language] ?? 'txt'}`);
              setError('');
            } catch {
              setError('Download failed. Copy the code instead.');
            }
          }}
        >
          Download code
        </button>
        <button
          type="button"
          className="text-button"
          aria-pressed={wrapped}
          onClick={() => setWrapped((value) => !value)}
        >
          Wrap code
        </button>
        <button
          type="button"
          className="text-button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Collapse code' : 'Expand code'}
        </button>
      </div>
      {language === 'mermaid' && <DiagramPreview source={text} />}
      {error && <p role="alert">{error}</p>}
      <pre
        tabIndex={0}
        aria-label="Code"
        className={`${wrapped ? 'code-wrapped' : ''} ${expanded ? 'code-expanded' : ''}`}
      >
        {children}
      </pre>
    </div>
  );
}
// Reject relative/protocol-relative links as well as script/data/custom schemes.
// Remote images are never fetched merely because a model included Markdown.
function safeUrl(value: string): string {
  try {
    const url = new URL(value);
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : '';
  } catch {
    return '';
  }
}
function SourceLink({
  href,
  children,
}: {
  href?: string | undefined;
  children?: ReactNode;
}) {
  const inspection = useContext(AnswerSourcesContext);
  // Only targets deliberately resolved before URL normalization become citations.
  const source = inspection?.sources.find((item) => item.target === href);
  if (source && inspection)
    return (
      <button
        type="button"
        className="source-citation"
        aria-label={`Inspect source: ${source.title}`}
        onClick={(event) => inspection.open(source.target, event.currentTarget)}
      >
        {children}
      </button>
    );
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
    >
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}
const components: Components = {
  pre: CodeBlock,
  a: SourceLink,
  img: ({ alt }) => (
    <span className="blocked-image">
      [Image: {alt || 'unnamed'} — remote loading disabled]
    </span>
  ),
  table: ({ children }) => (
    <div
      className="markdown-table"
      role="region"
      aria-label="Table"
      tabIndex={0}
    >
      <table>{children}</table>
    </div>
  ),
};
export const RichText = memo(function RichText({ text }: { text: string }) {
  const inspection = useContext(AnswerSourcesContext);
  return (
    <div className="rich-text">
      <Markdown
        skipHtml
        urlTransform={(value) =>
          (inspection &&
            resolveAnswerSource(value, inspection.sources)?.target) ||
          safeUrl(value)
        }
        remarkPlugins={[
          remarkGfm,
          [remarkMath, { singleDollarTextMath: false }],
        ]}
        rehypePlugins={[
          [
            rehypeKatex,
            { trust: false, maxExpand: 100, maxSize: 20, strict: 'ignore' },
          ],
          [rehypeHighlight, { detect: false }],
        ]}
        components={components}
      >
        {text}
      </Markdown>
    </div>
  );
});
