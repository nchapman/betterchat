import type {
  FileMessagePartProps,
  ReasoningGroupProps,
  ReasoningMessagePartProps,
  ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { useAuiState } from '@assistant-ui/react';
import { ChevronRight, FileText, Globe, Wrench } from 'lucide-react';
import { useState } from 'react';
import { FileLink } from '../lib/files';
import { Button } from '../ui/button';

/**
 * Groups consecutive reasoning parts into one collapsible block. While the
 * reasoning is still streaming the label reads "Thinking" with a shimmer;
 * once it settles it reads "Thought". Either way it expands to the text.
 */
export function ReasoningGroup({ children, endIndex }: ReasoningGroupProps) {
  const thinking = useAuiState((s) => {
    const message = s.message;
    if (message.status?.type !== 'running') return false;
    const last = message.content.length - 1;
    return last === endIndex && message.content[last]?.type === 'reasoning';
  });
  return (
    <details className="reasoning">
      <summary>
        <span className={`thinking-label${thinking ? ' active' : ''}`}>
          {thinking ? 'Thinking' : 'Thought'}
        </span>
      </summary>
      <div className="reasoning-body">{children}</div>
    </details>
  );
}

export function Reasoning({ text }: ReasoningMessagePartProps) {
  return <p className="reasoning-text">{text}</p>;
}

export function FilePart({ data, filename, mimeType }: FileMessagePartProps) {
  return (
    <FileLink className="file-chip" path={data} filename={filename ?? mimeType}>
      <FileText size={15} /> {filename ?? mimeType}
    </FileLink>
  );
}

/** A search result as the providers produce it: Brave content chunks or
 * Parallel excerpts with a publish date. Older history may carry Brave's
 * former single `snippet`. */
interface SearchResult {
  title: string;
  url: string;
  snippet?: string;
  publishDate?: string;
  excerpts?: string[];
  snippets?: string[];
}

/** Human labels for built-in tools; MCP tools are named `server__tool`. */
function describeTool(
  toolName: string,
  args: Record<string, unknown>,
  running: boolean,
) {
  if (toolName === 'web_search') {
    // Brave takes one query; Parallel takes a batch.
    const query = Array.isArray(args.queries)
      ? args.queries.join(', ')
      : String(args.query ?? '');
    return `${running ? 'Searching' : 'Searched'} the web for “${query}”`;
  }
  if (toolName === 'read_url')
    return `${running ? 'Reading' : 'Read'} ${String(args.url ?? 'a page')}`;
  const [server, ...rest] = toolName.split('__');
  return rest.length ? `${server} · ${rest.join('__')}` : toolName;
}

function formatJson(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/** A tool call: what ran, its input and output, and approval when needed. */
export function ToolCall({
  toolName,
  args,
  result,
  isError,
  status,
  approval,
  respondToApproval,
}: ToolCallMessagePartProps<Record<string, unknown>>) {
  const [open, setOpen] = useState(false);
  const isWeb = toolName === 'web_search' || toolName === 'read_url';
  // A `resolution` without a decision means the request was skipped (the
  // user sent a new message instead of answering).
  const awaitingApproval =
    approval && approval.approved === undefined && !approval.resolution;
  const running = status.type === 'running' && !awaitingApproval;
  const results =
    toolName === 'web_search' && result && typeof result === 'object'
      ? ((result as { results?: SearchResult[] }).results ?? [])
      : [];

  return (
    <div className={`tool-call${isError ? ' error' : ''}`}>
      <button
        type="button"
        className="tool-call-summary"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        {isWeb ? <Globe size={15} /> : <Wrench size={15} />}
        <span className={`tool-label${running ? ' active' : ''}`}>
          {describeTool(toolName, args, running)}
        </span>
        {approval?.approved === false && (
          <span className="muted">declined</span>
        )}
        <ChevronRight size={15} className="chevron" />
      </button>

      {open && (
        <div className="tool-call-details">
          {results.length > 0 && (
            <ul className="search-results">
              {results.map((item, index) => {
                const preview =
                  item.snippet ?? item.excerpts?.[0] ?? item.snippets?.[0];
                return (
                  <li key={`${item.url}-${index}`}>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      {item.title || item.url}
                    </a>
                    {item.publishDate && (
                      <span className="search-date">{item.publishDate}</span>
                    )}
                    {preview && <p className="search-preview">{preview}</p>}
                  </li>
                );
              })}
            </ul>
          )}
          <div className="label">Input</div>
          <pre>{formatJson(args)}</pre>
          {result !== undefined && (
            <>
              <div className="label">{isError ? 'Error' : 'Output'}</div>
              <pre>{formatJson(result)}</pre>
            </>
          )}
        </div>
      )}

      {awaitingApproval && (
        <div className="tool-approval">
          <span>Allow this tool to run?</span>
          <Button
            variant="secondary"
            onClick={() => void respondToApproval({ approved: false })}
          >
            Deny
          </Button>
          <Button onClick={() => void respondToApproval({ approved: true })}>
            Allow
          </Button>
        </div>
      )}
    </div>
  );
}
