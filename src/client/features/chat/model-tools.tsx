import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChatApiError, type createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import {
  MAX_MODEL_TOOLS,
  type ModelToolCall,
  type ModelToolDefinition,
  type ToolPolicy,
} from '../../../shared/model-tools';
import type { McpConnection } from '../../../shared/mcp';
import { UiIcon } from '../../components/ui-icon';
import { AnswerSources } from './answer-sources';
import './model-tools.css';

export type ModelToolsClient = Pick<
  ReturnType<typeof createAccountChatClient>,
  | 'getModelToolCatalog'
  | 'setToolPolicy'
  | 'approveToolCall'
  | 'mcpConnections'
  | 'get'
>;

const activeStatuses = new Set(['awaiting-approval', 'approved', 'running']);
function serverIds(ids: string[]) {
  return new Set(
    ids.filter((id) => id.startsWith('mcp:')).map((id) => id.split(':')[1]),
  );
}
function CallText({ call }: { call: ModelToolCall }) {
  return (
    <>
      <p>Tool: {call.title}</p>
      <p>
        Operation: {call.toolId} · Alias: {call.name}
      </p>
      <p>Arguments (untrusted plain text):</p>
      <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
      {(call.result !== undefined || call.evidence) && (
        <AnswerSources evidence={call.evidence}>
          <pre>{call.result ?? 'No text result.'}</pre>
        </AnswerSources>
      )}
      {call.error && <pre>{call.error}</pre>}
    </>
  );
}

/** The server owns policy, proposals and history. Local state is only an unsaved selection. */
export function ModelTools({
  client,
  state,
  onUpdate,
  disabled = false,
  modelReady = false,
  modelLabel = 'the selected model',
  onBusyChange,
  onProtectionChange,
  children,
  onManageConnectedTools,
}: {
  children?: (trigger: ReactNode) => ReactNode;
  onManageConnectedTools?: (() => void) | undefined;
  client: ModelToolsClient;
  state: Conversation;
  onUpdate: (snapshot: Conversation) => void;
  disabled?: boolean;
  modelReady?: boolean;
  modelLabel?: string;
  onBusyChange?: (busy: boolean) => void;
  onProtectionChange?: (protectedView: boolean) => void;
}) {
  const panelId = useId();
  const configuration = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [policy, setPolicy] = useState<ToolPolicy>({
    enabled: false,
    toolIds: [],
  });
  const [connections, setConnections] = useState<McpConnection[]>([]);
  const [connectionId, setConnectionId] = useState('');
  const [catalog, setCatalog] = useState<ModelToolDefinition[]>();
  const [known, setKnown] = useState<Record<string, ModelToolDefinition>>({});
  const [inspected, setInspected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [mustReload, setMustReload] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => {
    onProtectionChange?.(busy || open || mustReload);
  }, [busy, open, mustReload, onProtectionChange]);

  async function work(
    operation: (signal: AbortSignal) => Promise<void>,
    mutation = false,
  ) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) {
        const conflict = cause instanceof ChatApiError && cause.status === 409;
        if (mutation && !conflict) setMustReload(true);
        setError(
          (cause instanceof Error ? cause.message : 'Tool request failed.') +
            (conflict
              ? ' This request was rejected. Reload tool status to review the current state before retrying.'
              : mutation
                ? ' The outcome may be uncertain. Reload tool status before any further action; this request will not be retried. Proposals are bound to the originating session, so approval after signing in again may be rejected.'
                : ''),
        );
      }
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function discover(signal: AbortSignal, id: string) {
    const value = await client.getModelToolCatalog(signal, id || undefined);
    if (signal.aborted) return;
    setCatalog(value.tools);
    setKnown((previous) => ({
      ...previous,
      ...Object.fromEntries(value.tools.map((tool) => [tool.id, tool])),
    }));
  }
  function toggleOpen() {
    if (open) {
      configuration.current?.close();
      return;
    }
    returnFocus.current = document.activeElement as HTMLElement;
    configuration.current?.showModal();
    setOpen(true);
    setPolicy(state.toolPolicy ?? { enabled: false, toolIds: [] });
    void work(async (signal) => {
      // Only connection metadata and configured built-ins are loaded on open.
      // No MCP server is contacted until Discover is explicitly clicked.
      const [servers] = await Promise.all([
        client.mcpConnections(signal),
        !connectionId && catalog === undefined
          ? discover(signal, '')
          : Promise.resolve(),
      ]);
      if (!signal.aborted) setConnections(servers);
    });
  }
  function choose(id: string, checked: boolean) {
    setPolicy((previous) => ({
      ...previous,
      toolIds: checked
        ? [...previous.toolIds, id]
        : previous.toolIds.filter((item) => item !== id),
    }));
  }
  const running = state.run?.status === 'running';
  const calls = state.run?.toolCalls ?? [];
  const activeCalls = calls.filter((call) => activeStatuses.has(call.status));
  const executing = calls.some((call) =>
    ['approved', 'running'].includes(call.status),
  );
  const history = [...(state.toolHistory ?? [])];
  for (const call of calls) {
    if (
      !activeStatuses.has(call.status) &&
      !history.some((item) => item.call.id === call.id)
    )
      history.push({ runId: state.run!.id, call });
  }
  const activityNeedsAttention =
    activeCalls.length > 0 || !!error || mustReload;
  const blocked = disabled || busy || mustReload;
  const uninspected = policy.toolIds.some((id) => !inspected.has(id));
  const invalidSelection =
    policy.toolIds.length > MAX_MODEL_TOOLS ||
    serverIds(policy.toolIds).size > 2;

  const trigger = (
    <LauncherButton
      type="button"
      className="model-tools-toggle"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={toggleOpen}
      disabled={busy}
    >
      Tools for this chat
    </LauncherButton>
  );
  return (
    <>
      {children ? children(trigger) : trigger}
      <div className="model-tools" data-active={activeCalls.length > 0}>
        {state.toolPolicy?.enabled && (
          <button
            type="button"
            className="model-tools-toggle"
            onClick={toggleOpen}
          >
            Tools enabled
          </button>
        )}

        {(activeCalls.length > 0 ||
          history.length > 0 ||
          error ||
          notice ||
          mustReload) && (
          <section
            aria-label="Model tool activity"
            className="model-tool-activity"
            data-idle={!activityNeedsAttention}
          >
            {activityNeedsAttention && <h3>Model tool activity</h3>}
            {activeCalls.map((call) => (
              <section
                className="model-tool-proposal"
                data-status={call.status}
                key={call.id}
                aria-label={`Tool proposal: ${call.title}`}
              >
                <p role="status" className="model-tool-call-status">
                  <UiIcon name="sparkles" size={16} />
                  {call.status === 'awaiting-approval'
                    ? 'Waiting for approval'
                    : call.status === 'approved'
                      ? 'Approved — waiting to execute'
                      : 'Tool running'}
                  {!running &&
                    ' · Response is no longer running; reload status.'}
                </p>
                <CallText call={call} />
                <p className="model-tool-warning">
                  Model and tool annotations are untrusted. This operation may
                  have side effects. Its result will be sent to{' '}
                  {state.run?.model ?? modelLabel} and stored privately in this
                  chat.
                </p>
                {call.status === 'awaiting-approval' && (
                  <div className="model-tools-actions">
                    {[true, false].map((approved) => (
                      <button
                        type="button"
                        key={String(approved)}
                        className={
                          approved ? 'model-tool-approve' : 'model-tool-deny'
                        }
                        disabled={blocked || !running || executing}
                        onClick={() => {
                          const run = state.run;
                          if (
                            !run ||
                            run.status !== 'running' ||
                            !run.toolCalls?.some(
                              (item) =>
                                item.id === call.id &&
                                item.status === 'awaiting-approval',
                            )
                          )
                            return;
                          void work(async (signal) => {
                            const snapshot = await client.approveToolCall(
                              state.id,
                              { runId: run.id, callId: call.id, approved },
                              signal,
                            );
                            if (!signal.aborted) onUpdate(snapshot);
                          }, true);
                        }}
                      >
                        {approved ? 'Approve' : 'Deny'}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ))}
            {error && (
              <p role="alert" className="error-message">
                {error}
              </p>
            )}
            {notice && (
              <p role="status" className="model-tool-notice">
                {notice}
              </p>
            )}
            {mustReload && (
              <p className="model-tool-lock" role="alert">
                Further tool actions are locked until you explicitly reload tool
                status. A previous request may already have taken effect; do not
                resubmit it without reviewing the authoritative state.
              </p>
            )}
            <div className="model-tool-history-row">
              {history.length > 0 && (
                <details className="model-tool-history">
                  <summary>
                    Tool history (last {Math.min(history.length, 100)} calls)
                  </summary>
                  <div className="model-tool-history-content">
                    {history
                      .slice(-100)
                      .reverse()
                      .map(({ runId, call }) => (
                        <details key={call.id}>
                          <summary>
                            {call.title} · {call.status}
                          </summary>
                          <p>Run: {runId}</p>
                          <CallText call={call} />
                        </details>
                      ))}
                  </div>
                </details>
              )}
              {(activityNeedsAttention || open) && (
                <button
                  type="button"
                  className="model-tool-reload"
                  aria-label="Reload tool status"
                  title="Reload tool status"
                  disabled={busy}
                  onClick={() =>
                    void work(async (signal) => {
                      const snapshot = await client.get(state.id, signal);
                      if (signal.aborted) return;
                      onUpdate(snapshot);
                      setMustReload(false);
                      setPolicy(
                        snapshot.toolPolicy ?? { enabled: false, toolIds: [] },
                      );
                      setNotice(
                        'Tool status reloaded. Review the current proposal before acting.',
                      );
                    })
                  }
                >
                  <UiIcon name="refresh" size={16} />
                  {mustReload && <span>Reload tool status</span>}
                </button>
              )}
            </div>
          </section>
        )}
        <LauncherDialog
          ref={configuration}
          onClose={() => {
            setOpen(false);
            if (!document.querySelector('dialog[open]'))
              returnFocus.current?.focus();
          }}
          id={panelId}
          aria-label="Model tool selection"
          className="provider-dialog model-tools-selection model-tools-dialog"
        >
          <header className="dialog-header">
            <h2>Tools for this chat</h2>
            <button
              type="button"
              aria-label="Close tools"
              onClick={() => configuration.current?.close()}
            >
              Close
            </button>
          </header>
          {onManageConnectedTools && (
            <button
              type="button"
              onClick={() => {
                configuration.current?.close();
                onManageConnectedTools();
              }}
            >
              Manage connected tools
            </button>
          )}
          <p className="settings-notice">
            Only selected tools are offered to the model. Every call needs your
            approval. Tools may have side effects; approved results are sent to
            the model and stored privately in this chat.
          </p>
          <details className="model-tools-guidance">
            <summary>How tool approvals work</summary>
            <p>
              Disabled by default. Save an explicit selection to let Send offer
              only these tools to the model. Enabling does not authorize
              execution: every call, including search and URL reading, needs a
              separate approval.
            </p>
            <p>
              At most 6 tools from at most 2 MCP connections; at most 3 calls
              per response, one at a time. The 120-second overall deadline
              includes approval waits and the final model answer. No hidden
              fallback.
            </p>
            <p>
              Descriptions, schemas, model arguments and tool annotations are
              untrusted. Operations may have side effects. Approved results
              leave this server for the selected model and are stored privately
              in this chat; connection credentials are not sent to the model.
            </p>
          </details>
          {!modelReady && (
            <p role="alert" className="field-help">
              Tools require an explicit saved provider connection, declared
              tool-calling support for the exact selected model, and a positive
              context limit. Unknown or unsupported models cannot use tools.
              Nothing is enabled automatically.
            </p>
          )}
          <p>Result destination: {modelLabel}</p>
          <label>
            <input
              type="checkbox"
              checked={policy.enabled}
              disabled={blocked || running || (!modelReady && !policy.enabled)}
              onChange={(event) =>
                setPolicy({ ...policy, enabled: event.target.checked })
              }
            />
            Enable selected model tools for this chat
          </label>
          <label htmlFor={`${panelId}-connection`}>Tool catalog</label>
          <select
            id={`${panelId}-connection`}
            value={connectionId}
            disabled={busy}
            onChange={(event) => {
              setConnectionId(event.target.value);
              setCatalog(undefined);
            }}
          >
            <option value="">Configured built-in web tools</option>
            {connections.map((connection) => (
              <option key={connection.id} value={connection.id}>
                {connection.name}
                {connection.enabled ? '' : ' (disabled)'}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void work((signal) => discover(signal, connectionId))
            }
          >
            {connectionId ? 'Discover selected server' : 'Load built-in tools'}
          </button>
          <p className="field-help">
            MCP still configures connections and per-tool allowlists. Discover
            contacts only the selected server; disallowed tools are not offered.
            Inspect each schema before selecting it. Discovery does not execute
            tools.
          </p>
          {catalog?.length === 0 && <p>No allowed tools were advertised.</p>}
          {catalog?.map((tool) => {
            const checked = policy.toolIds.includes(tool.id);
            const exceedsLimit =
              policy.toolIds.length >= MAX_MODEL_TOOLS ||
              serverIds([...policy.toolIds, tool.id]).size > 2;
            return (
              <div className="model-tools-choice" key={tool.id}>
                <details
                  onToggle={(event) => {
                    if (event.currentTarget.open)
                      setInspected(
                        (previous) => new Set([...previous, tool.id]),
                      );
                  }}
                >
                  <summary>Inspect {tool.title}</summary>
                  <p>{tool.description}</p>
                  <p>
                    Operation: {tool.id} · Alias: {tool.name}
                  </p>
                  <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                </details>
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={
                      blocked ||
                      running ||
                      (!checked && (exceedsLimit || !inspected.has(tool.id)))
                    }
                    onChange={(event) => choose(tool.id, event.target.checked)}
                  />
                  Select {tool.title}
                </label>
              </div>
            );
          })}
          <h4>
            Selected tools ({policy.toolIds.length}/{MAX_MODEL_TOOLS})
          </h4>
          {policy.toolIds.length === 0 && <p>No tools selected.</p>}
          <ul>
            {policy.toolIds.map((id) => (
              <li key={id}>
                {known[id]?.title ?? id}
                {known[id] && (
                  <details
                    onToggle={(event) => {
                      if (event.currentTarget.open)
                        setInspected((previous) => new Set([...previous, id]));
                    }}
                  >
                    <summary>Inspect selected tool</summary>
                    <p>{known[id].description}</p>
                    <pre>{JSON.stringify(known[id].inputSchema, null, 2)}</pre>
                  </details>
                )}
                <button
                  type="button"
                  disabled={blocked || running}
                  onClick={() => choose(id, false)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          {uninspected && policy.enabled && (
            <p>
              Discover and inspect every selected tool schema before saving an
              enabled policy.
            </p>
          )}
          <button
            type="button"
            disabled={
              blocked ||
              running ||
              invalidSelection ||
              (policy.enabled &&
                (!modelReady || uninspected || !policy.toolIds.length))
            }
            onClick={() =>
              void work(async (signal) => {
                const snapshot = await client.setToolPolicy(
                  state.id,
                  // Use the latest authoritative revision after sends, approvals
                  // and streamed completions, without resetting unsaved selection.
                  { revision: state.revision, policy },
                  signal,
                );
                if (signal.aborted) return;
                onUpdate(snapshot);
                setPolicy(
                  snapshot.toolPolicy ?? { enabled: false, toolIds: [] },
                );
                setNotice(
                  'Tool policy saved. Each proposed call still needs approval.',
                );
              }, true)
            }
          >
            <UiIcon name="check" size={16} />
            Save tool policy
          </button>
        </LauncherDialog>
      </div>
    </>
  );
}
