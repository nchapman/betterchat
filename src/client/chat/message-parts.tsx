import type {
  FileMessagePartProps,
  ReasoningGroupProps,
  ReasoningMessagePartProps,
  ToolCallMessagePartProps,
} from '@assistant-ui/react';
import { Brain, ChevronRight, FileText, Globe, Wrench } from 'lucide-react';
import { useState } from 'react';

/** Groups consecutive reasoning parts into one collapsible block. */
export function ReasoningGroup({ children }: ReasoningGroupProps) {
  return (
    <details className="reasoning">
      <summary>
        <Brain size={15} /> Reasoning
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
    <a className="file-chip" href={data} target="_blank" rel="noreferrer">
      <FileText size={15} /> {filename ?? mimeType}
    </a>
  );
}

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Human labels for built-in tools; MCP tools are named `server__tool`. */
function describeTool(toolName: string, args: Record<string, unknown>) {
  if (toolName === 'web_search')
    return `Searched the web for “${String(args.query ?? '')}”`;
  if (toolName === 'read_url') return `Read ${String(args.url ?? 'a page')}`;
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
        <span>{describeTool(toolName, args)}</span>
        {running && <span className="muted">running…</span>}
        {approval?.approved === false && (
          <span className="muted">declined</span>
        )}
        <ChevronRight size={15} className="chevron" />
      </button>

      {results.length > 0 && (
        <ul className="search-results">
          {results.map((item) => (
            <li key={item.url}>
              <a href={item.url} target="_blank" rel="noreferrer noopener">
                {item.title || item.url}
              </a>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <div className="tool-call-details">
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
          <button
            type="button"
            className="button"
            onClick={() => void respondToApproval({ approved: false })}
          >
            Deny
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => void respondToApproval({ approved: true })}
          >
            Allow
          </button>
        </div>
      )}
    </div>
  );
}
