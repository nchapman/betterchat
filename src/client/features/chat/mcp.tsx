import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { McpAuthorization } from './mcp-authorization';
import {
  useEffect,
  useImperativeHandle,
  type Ref,
  useRef,
  useState,
} from 'react';
import type { createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import {
  mcpExecutionInputSchema,
  type McpConnection,
  type McpConnectionInput,
  type McpCatalog,
  type McpExecution,
  type McpContext,
} from '../../../shared/mcp';
import { DialogSections } from '../../components/dialog-sections';
import { copyText } from '../../platform/text-actions';
type Client = ReturnType<typeof createAccountChatClient>;
const connectionInput = (value: McpConnection): McpConnectionInput => ({
  name: value.name,
  url: value.url ?? '',
  scope: value.scope,
  enabled: value.enabled,
  enabledTools: value.enabledTools,
  headerName: value.headerName,
  authType: value.authType,
  oauthIssuer: value.oauthIssuer,
  oauthScopes: value.oauthScopes,
});
export function McpEvidence({ value }: { value: McpContext }) {
  return (
    <section className="project-context" aria-label="MCP evidence">
      <p>
        {value.connectionName} · {value.kind}: {value.name}
      </p>
      {value.resourceUri && <p>Requested resource URI: {value.resourceUri}</p>}
      <pre>{value.text}</pre>
      {value.limited && (
        <p>Result was shortened or contains omitted content.</p>
      )}
    </section>
  );
}
export function McpPanel({
  ref,
  client,
  conversation,
  onChange,
  canManage,
}: {
  ref?: Ref<{ open: () => void }>;
  client: Client;
  conversation: Conversation;
  onChange: (value: Conversation) => void;
  canManage: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    request = useRef<AbortController>(null);
  const [section, setSection] = useState<'connections' | 'run' | 'history'>(
    'connections',
  );
  const [connections, setConnections] = useState<McpConnection[]>([]),
    [selectedId, setSelectedId] = useState(''),
    [catalog, setCatalog] = useState<McpCatalog>(),
    [records, setRecords] = useState<McpExecution[]>([]),
    [state, setState] = useState<Conversation>();
  const [kind, setKind] = useState<
      'tool' | 'resource' | 'resource-template' | 'prompt'
    >('tool'),
    [name, setName] = useState(''),
    [args, setArgs] = useState('{}'),
    [templateArgs, setTemplateArgs] = useState<Record<string, string>>({}),
    [approved, setApproved] = useState(false),
    [activeId, setActiveId] = useState<string | null>(null),
    [formRevision, setFormRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [oauthStatus, setOauthStatus] = useState<{
    key: string;
    authorized: boolean;
  }>();
  const authorizationKey = `${selectedId}:${formRevision}`;
  const oauthAuthorized =
    oauthStatus?.key === authorizationKey && oauthStatus.authorized;
  function setOauthAuthorized(authorized: boolean) {
    setOauthStatus({ key: authorizationKey, authorized });
  }
  const template = catalog?.resourceTemplates.find(
    (item) => item.uriTemplate === name,
  );
  const selected = connections.find((item) => item.id === selectedId);
  useEffect(() => () => request.current?.abort(), []);
  function record(value: McpExecution) {
    setRecords((items) => [
      value,
      ...items.filter((item) => item.id !== value.id),
    ]);
  }
  async function work(fn: (signal: AbortSignal) => Promise<void>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      await fn(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          (cause instanceof Error ? cause.message : 'MCP request failed.') +
            ' If an action was submitted, reload execution history before approving another call; it may already have completed.',
        );
    } finally {
      if (request.current === controller) setBusy(false);
    }
  }
  async function load(signal: AbortSignal) {
    const [servers, history, latest] = await Promise.all([
      client.mcpConnections(signal),
      client.mcpExecutions(signal),
      client.get(conversation.id, signal),
    ]);
    if (signal.aborted) return;
    setConnections(servers);
    setRecords(history);
    setState(latest);
    onChange(latest);
    setApproved(false);
    setCatalog(undefined);
  }
  async function cancel(id: string) {
    try {
      record(await client.cancelMcp(id, new AbortController().signal));
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Cancellation could not be confirmed. Reload history.',
      );
    }
  }
  async function attach(signal: AbortSignal, id: string | null) {
    if (!state) return;
    const latest = await client.get(state.id, signal);
    if (
      JSON.stringify(latest.mcpContext ?? null) !==
      JSON.stringify(state.mcpContext ?? null)
    )
      throw new Error(
        'MCP context changed in another client. Reload before replacing it.',
      );
    const saved = await client.updateMcpContext(
      state.id,
      latest.revision,
      id,
      signal,
    );
    if (signal.aborted) return;
    setState(saved);
    onChange(saved);
  }
  const options =
    kind === 'tool'
      ? catalog?.tools.map((item) => ({ name: item.name, label: item.name }))
      : kind === 'resource'
        ? catalog?.resources.map((item) => ({
            name: item.uri,
            label: item.name,
          }))
        : kind === 'resource-template'
          ? catalog?.resourceTemplates.map((item) => ({
              name: item.uriTemplate,
              label: item.name,
            }))
          : catalog?.prompts.map((item) => ({
              name: item.name,
              label: item.name,
            }));
  const safetyNotice = (
    <p className="settings-notice">
      Every invocation requires your approval. Closing this panel does not
      cancel server-side actions. Cancellation, timeout, or disconnect cannot
      guarantee a remote action did not complete. Reload execution history
      before trying again; requests are never automatically replayed.
    </p>
  );
  useImperativeHandle(ref, () => ({
    open: () => {
      dialog.current?.showModal();
      void work(load);
    },
  }));
  return (
    <>
      <LauncherButton
        aria-label="Connected tools (MCP)"
        type="button"
        className="text-button"
        onClick={() => {
          dialog.current?.showModal();
          void work(load);
        }}
      >
        Connected tools (MCP)
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="MCP servers and actions"
        onClose={() => request.current?.abort()}
      >
        <header>
          <h2>Connected tools (MCP)</h2>
          <button
            aria-label="Close MCP"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        {state?.mcpContext ? (
          <section className="settings-notice" aria-label="Active MCP context">
            <p>
              <strong>Included in this chat:</strong>{' '}
              {state.mcpContext.connectionName} · {state.mcpContext.name}
            </p>
            <details className="settings-disclosure">
              <summary>Review included result</summary>
              <McpEvidence value={state.mcpContext} />
            </details>
            <button
              type="button"
              disabled={busy || conversation.run?.status === 'running'}
              onClick={() => void work((signal) => attach(signal, null))}
            >
              Remove MCP context
            </button>
            <p>
              Removing stops future inclusion; the latest run retains its
              recorded evidence.
            </p>
          </section>
        ) : (
          <p className="settings-meta">
            {state
              ? 'Included in this chat: None. No MCP result is included in future requests.'
              : 'Loading included MCP result…'}
          </p>
        )}
        <div className="settings-toolbar">
          <label>
            MCP connection
            <select
              disabled={busy}
              value={selectedId}
              onChange={(event) => {
                setOauthAuthorized(false);
                setSelectedId(event.target.value);
                setCatalog(undefined);
                setName('');
                setApproved(false);
              }}
            >
              <option value="">
                {canManage && section === 'connections'
                  ? 'New connection'
                  : 'Choose a connection'}
              </option>
              {connections.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.scope}
                  {item.enabled ? '' : ' · disabled'}
                </option>
              ))}
            </select>
          </label>
        </div>
        {busy && <p role="status">Working with MCP…</p>}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        {(activeId || records.some((item) => item.status === 'running')) && (
          <section
            className="settings-notice"
            aria-label="Active MCP operations"
          >
            <p role="status">
              An MCP operation is running. You can switch sections without
              cancelling it.
            </p>
            {activeId && (
              <button type="button" onClick={() => void cancel(activeId)}>
                Cancel active MCP operation
              </button>
            )}
            {records
              .filter(
                (item) => item.status === 'running' && item.id !== activeId,
              )
              .map((item) => (
                <div key={item.id} className="settings-entity-actions">
                  <span>
                    {item.connectionName} · {item.name}: running
                  </span>
                  <button type="button" onClick={() => void cancel(item.id)}>
                    Cancel {item.name}
                  </button>
                </div>
              ))}
            {safetyNotice}
          </section>
        )}
        {records.some((item) =>
          ['interrupted', 'cancelled', 'failed'].includes(item.status),
        ) && (
          <section className="settings-notice" aria-label="MCP recovery notice">
            <p>
              History contains failed, cancelled, or interrupted operations.
              Their remote outcome may be uncertain; cancellation does not
              guarantee undo. Review and reload history before trying again.
            </p>
            <button type="button" onClick={() => setSection('history')}>
              Review execution history
            </button>
          </section>
        )}
        <DialogSections
          label="Connected tools sections"
          value={section}
          onChange={setSection}
          sections={[
            {
              id: 'connections',
              label: 'Connections',
              content: (
                <section
                  className="settings-section"
                  aria-label="MCP connections"
                >
                  {canManage && (!selected || selected.editable) && (
                    <ConnectionForm
                      key={`${selectedId}:${formRevision}`}
                      value={selected}
                      busy={busy}
                      onSave={(input) =>
                        void work(async (signal) => {
                          const saved = await client.saveMcp(
                            input,
                            selected?.id,
                            signal,
                          );
                          if (signal.aborted) return;
                          setConnections((items) => [
                            saved,
                            ...items.filter((item) => item.id !== saved.id),
                          ]);
                          setSelectedId(saved.id);
                          setCatalog(undefined);
                          setApproved(false);
                          setFormRevision((value) => value + 1);
                        })
                      }
                    />
                  )}
                  {!canManage && !connections.length && (
                    <p>
                      The owner must configure an enabled shared MCP connection.
                    </p>
                  )}
                  {selected?.authType === 'oauth' && (
                    <McpAuthorization
                      key={`${selected.id}:${formRevision}`}
                      client={client}
                      id={selected.id}
                      onStatus={(authorized) => {
                        setOauthAuthorized(authorized === true);
                        // Pending checks gate actions without discarding a fresh catalog.
                        if (authorized === false) {
                          setApproved(false);
                          setCatalog(undefined);
                        }
                      }}
                    />
                  )}
                  {selected && (
                    <section className="settings-section">
                      <p>
                        Endpoint: {selected.url ?? 'managed by the owner'}.
                        Credential configured:{' '}
                        {selected.hasSecret ? 'yes' : 'no'}.
                      </p>
                      {selected.editable && (
                        <button
                          className="danger-button"
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (
                              window.confirm(
                                `Delete MCP connection ${selected.name}? Private execution history remains.`,
                              )
                            )
                              void work(async (signal) => {
                                await client.deleteMcp(selected.id, signal);
                                setSelectedId('');
                                await load(signal);
                              });
                          }}
                        >
                          Delete MCP connection
                        </button>
                      )}
                    </section>
                  )}
                  {selected && (
                    <section
                      className="settings-section"
                      aria-label="MCP tool allowlist"
                    >
                      <h3>Tool allowlist</h3>
                      <p>
                        Enabled tools:{' '}
                        {selected.enabledTools.length
                          ? selected.enabledTools.join(', ')
                          : 'None'}
                        . The allowlist restricts tools only, not resources,
                        templates or prompts.
                      </p>
                      {!catalog ? (
                        <p>
                          Use Discover capabilities in Run operation, then
                          return here to enable individual tools.
                        </p>
                      ) : !catalog.tools.length ? (
                        <p>No tools were advertised.</p>
                      ) : null}
                      {catalog?.tools.map((tool) => (
                        <div key={tool.name}>
                          {selected?.editable && (
                            <label>
                              <input
                                type="checkbox"
                                disabled={busy}
                                checked={selected.enabledTools.includes(
                                  tool.name,
                                )}
                                onChange={(event) => {
                                  const tools = event.target.checked
                                    ? [...selected.enabledTools, tool.name]
                                    : selected.enabledTools.filter(
                                        (name) => name !== tool.name,
                                      );
                                  setConnections((items) =>
                                    items.map((item) =>
                                      item.id === selected.id
                                        ? { ...item, enabledTools: tools }
                                        : item,
                                    ),
                                  );
                                  void work(async (signal) => {
                                    let saved: McpConnection;
                                    try {
                                      saved = await client.saveMcp(
                                        {
                                          ...connectionInput(selected),
                                          enabledTools: tools,
                                        },
                                        selected.id,
                                        signal,
                                      );
                                    } catch (cause) {
                                      setConnections((items) =>
                                        items.map((item) =>
                                          item.id === selected.id
                                            ? selected
                                            : item,
                                        ),
                                      );
                                      throw cause;
                                    }
                                    setConnections((items) =>
                                      items.map((item) =>
                                        item.id === saved.id ? saved : item,
                                      ),
                                    );
                                    setApproved(false);
                                    setFormRevision((value) => value + 1);
                                  });
                                }}
                              />
                              Enable tool {tool.name}
                            </label>
                          )}
                        </div>
                      ))}
                    </section>
                  )}
                </section>
              ),
            },
            {
              id: 'run',
              label: 'Run operation',
              content: (
                <>
                  <section
                    className="settings-section"
                    aria-label="Run an MCP operation"
                  >
                    <h3>Run operation</h3>
                    <p>
                      Only the selected arguments/resource URI go to this
                      server; chat content is not sent automatically. Tool
                      descriptions and annotations are untrusted and never
                      replace approval.
                    </p>
                    <details className="settings-disclosure">
                      <summary>Supported connection protocol</summary>
                      <p>
                        Remote Streamable HTTP only. No stdio, automatic model
                        tool calls, or background loops.
                      </p>
                    </details>
                    {selected && safetyNotice}
                    {!selected && (
                      <p>
                        Choose a saved connection above, or configure a new one
                        in Connections.
                      </p>
                    )}
                    {selected && (
                      <div className="settings-notice">
                        <p>
                          <strong>{selected.name}</strong> · {selected.scope}
                          {selected.enabled ? '' : ' · disabled'}
                        </p>
                        <p>
                          Endpoint: {selected.url ?? 'managed by the owner'}.
                          Credential configured:{' '}
                          {selected.hasSecret ? 'yes' : 'no'}.
                        </p>

                        {selected.authType === 'oauth' && !oauthAuthorized && (
                          <p>
                            Authorize this connection in Connections before
                            discovering capabilities.
                          </p>
                        )}
                        <button
                          type="button"
                          disabled={
                            busy ||
                            (selected.authType === 'oauth' && !oauthAuthorized)
                          }
                          onClick={() =>
                            void work(async (signal) => {
                              const found = await client.mcpCatalog(
                                selected.id,
                                signal,
                              );
                              if (signal.aborted) return;
                              setCatalog(found);
                              setName('');
                              setApproved(false);
                            })
                          }
                        >
                          Discover capabilities
                        </button>
                      </div>
                    )}
                    {catalog && (
                      <section
                        aria-label="MCP capability catalog"
                        className="project-context"
                      >
                        <p>
                          {catalog.limited
                            ? 'Discovery was limited; not all capabilities are listed.'
                            : 'Advertised capabilities loaded.'}
                        </p>
                        {catalog.tools.map((tool) => (
                          <details
                            className="settings-disclosure"
                            key={`tool:${tool.name}`}
                          >
                            <summary>Tool: {tool.name}</summary>
                            <p>{tool.description}</p>
                            <pre className="project-context">
                              {JSON.stringify(tool.inputSchema, null, 2)}
                            </pre>
                          </details>
                        ))}
                        {catalog.resources.map((resource) => (
                          <details
                            className="settings-disclosure"
                            key={`resource:${resource.uri}`}
                          >
                            <summary>Resource: {resource.name}</summary>
                            <p>{resource.uri}</p>
                            <p>{resource.description}</p>
                          </details>
                        ))}
                        {catalog.prompts.map((prompt) => (
                          <details
                            className="settings-disclosure"
                            key={`prompt:${prompt.name}`}
                          >
                            <summary>Prompt: {prompt.name}</summary>
                            <p>{prompt.description}</p>
                            <pre>
                              {JSON.stringify(prompt.arguments, null, 2)}
                            </pre>
                          </details>
                        ))}
                      </section>
                    )}
                    <form
                      hidden={!selected || !catalog}
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (!selected) return;
                        let parsed;
                        try {
                          parsed = mcpExecutionInputSchema.safeParse({
                            requestId: crypto.randomUUID(),
                            connectionId: selected.id,
                            kind,
                            name,
                            arguments:
                              kind === 'resource-template'
                                ? Object.fromEntries(
                                    (template?.variables ?? []).map(
                                      (variable) => [
                                        variable,
                                        templateArgs[variable] ?? '',
                                      ],
                                    ),
                                  )
                                : JSON.parse(args),
                            approved,
                          });
                        } catch {
                          setError('Arguments must be valid JSON.');
                          return;
                        }
                        if (!parsed.success) {
                          setError(
                            kind === 'resource-template'
                              ? 'Provide template values within the 8,000-byte total argument limit and approve this operation.'
                              : 'Provide valid bounded JSON arguments and approve this operation.',
                          );
                          return;
                        }
                        const input = parsed.data;
                        setApproved(false);
                        setActiveId(input.requestId);
                        void work(async (signal) => {
                          try {
                            record(await client.executeMcp(input, signal));
                          } finally {
                            setActiveId(null);
                          }
                        });
                      }}
                    >
                      <fieldset
                        disabled={
                          busy ||
                          !selected?.enabled ||
                          !catalog ||
                          (selected.authType === 'oauth' && !oauthAuthorized)
                        }
                      >
                        <legend>One explicit operation</legend>
                        <label>
                          Operation type
                          <select
                            value={kind}
                            onChange={(event) => {
                              setKind(event.target.value as typeof kind);
                              setName('');
                              setArgs('{}');
                              setTemplateArgs({});
                              setApproved(false);
                            }}
                          >
                            <option value="tool">Tool</option>
                            <option value="resource">Resource</option>
                            <option value="resource-template">
                              Resource template
                            </option>
                            <option value="prompt">Prompt</option>
                          </select>
                        </label>
                        <label>
                          Operation name
                          <select
                            value={name}
                            onChange={(event) => {
                              setName(event.target.value);
                              setTemplateArgs({});
                              setApproved(false);
                            }}
                          >
                            <option value="">
                              Choose an advertised operation
                            </option>
                            {options?.map((option) => (
                              <option key={option.name} value={option.name}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        {kind === 'resource-template' ? (
                          <>
                            {template && (
                              <p>Template URI: {template.uriTemplate}</p>
                            )}
                            <p>
                              The server expands and validates the template
                              using these values before reading the resource.
                            </p>
                            {template?.variables.map((variable) => (
                              <label key={variable}>
                                Template variable: {variable}
                                <input
                                  type="text"
                                  maxLength={2048}
                                  value={templateArgs[variable] ?? ''}
                                  onChange={(event) => {
                                    setTemplateArgs((values) => ({
                                      ...values,
                                      [variable]: event.target.value,
                                    }));
                                    setApproved(false);
                                  }}
                                />
                              </label>
                            ))}
                          </>
                        ) : (
                          <label>
                            Operation arguments (JSON)
                            <textarea
                              value={args}
                              maxLength={8000}
                              onChange={(event) => {
                                setArgs(event.target.value);
                                setApproved(false);
                              }}
                            />
                          </label>
                        )}
                        <p>
                          Resources use an empty object. Prompt argument values
                          must be strings. Tools must be explicitly enabled in
                          Connections.
                        </p>
                        <label>
                          <input
                            type="checkbox"
                            checked={approved}
                            onChange={(event) =>
                              setApproved(event.target.checked)
                            }
                          />
                          Approve this one operation on the selected server
                        </label>
                        <button
                          type="submit"
                          disabled={
                            !approved ||
                            !name ||
                            (kind === 'tool' &&
                              !selected?.enabledTools.includes(name))
                          }
                        >
                          Run approved operation
                        </button>
                      </fieldset>
                    </form>
                  </section>
                </>
              ),
            },
            {
              id: 'history',
              label: 'History',
              content: (
                <>
                  <section aria-label="MCP execution history">
                    <h3>Private execution history</h3>
                    {safetyNotice}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void work(load)}
                    >
                      Reload MCP history
                    </button>

                    <p>
                      Completed text can be copied as a prompt starter or
                      explicitly included in future model requests. Only the
                      selected result is shared with the model; original
                      credentials and execution permissions are not shared.
                      Archive settled results to free the 100-result capacity;
                      retained request IDs prevent replay (10,000 receipts per
                      account).
                    </p>
                    {!records.length && (
                      <p>
                        No executions yet. Choose Run operation to discover and
                        approve an operation.
                      </p>
                    )}
                    <div className="settings-entity-list">
                      {records.map((item) => (
                        <section
                          key={item.id}
                          aria-label={`${item.kind}: ${item.name}`}
                          className="settings-entity-row project-context"
                        >
                          <h4>
                            {item.connectionName} · {item.name}
                          </h4>
                          <p className="settings-meta">
                            Status: {item.status} · {item.createdAt}
                          </p>
                          {item.resourceUri && (
                            <p>Requested resource URI: {item.resourceUri}</p>
                          )}
                          {item.error && <p>{item.error}</p>}
                          {item.isError && (
                            <p>The remote operation reported an error.</p>
                          )}
                          {item.text && <pre>{item.text}</pre>}
                          {item.limited && (
                            <p>Result shortened or content omitted.</p>
                          )}
                          <div className="settings-entity-actions">
                            <button
                              aria-label={`Archive result ${item.name}`}
                              type="button"
                              disabled={busy || item.status === 'running'}
                              onClick={() => {
                                if (
                                  window.confirm(
                                    'Archive this execution result? Copied chat evidence remains; its request ID is retained to prevent replay.',
                                  )
                                )
                                  void work(async (signal) => {
                                    await client.archiveMcp(item.id, signal);
                                    await load(signal);
                                  });
                              }}
                            >
                              Archive
                            </button>
                            {item.status === 'running' ? (
                              <button
                                type="button"
                                onClick={() => void cancel(item.id)}
                              >
                                Cancel {item.name}
                              </button>
                            ) : (
                              item.status === 'completed' &&
                              !item.isError && (
                                <>
                                  <CopyMcpResult
                                    text={item.text}
                                    label={`Copy result ${item.name}`}
                                  />
                                  <button
                                    aria-label={`Use result ${item.name} in chat`}
                                    className="primary-button"
                                    type="button"
                                    disabled={
                                      busy ||
                                      !state ||
                                      conversation.run?.status === 'running'
                                    }
                                    onClick={() =>
                                      void work((signal) =>
                                        attach(signal, item.id),
                                      )
                                    }
                                  >
                                    Use in chat
                                  </button>
                                </>
                              )
                            )}
                          </div>
                        </section>
                      ))}
                    </div>
                  </section>
                </>
              ),
            },
          ]}
        />
      </LauncherDialog>
    </>
  );
}
function ConnectionForm({
  value,
  busy,
  onSave,
}: {
  value: McpConnection | undefined;
  busy: boolean;
  onSave: (input: McpConnectionInput) => void;
}) {
  const [name, setName] = useState(value?.name ?? ''),
    [url, setUrl] = useState(value?.url ?? ''),
    [scope, setScope] = useState<'personal' | 'shared'>(
      value?.scope ?? 'personal',
    ),
    [enabled, setEnabled] = useState(value?.enabled ?? true),
    [headerName, setHeaderName] = useState<'Authorization' | 'X-API-Key'>(
      value?.headerName ?? 'Authorization',
    ),
    [authType, setAuthType] = useState<'header' | 'oauth'>(
      value?.authType ?? 'header',
    ),
    [oauthIssuer, setOauthIssuer] = useState(value?.oauthIssuer ?? ''),
    [oauthScopes, setOauthScopes] = useState(
      (value?.oauthScopes ?? []).join(' '),
    ),
    [secret, setSecret] = useState(''),
    [clearSecret, setClearSecret] = useState(false),
    [scopeError, setScopeError] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const scopes = oauthScopes.split(/\s+/).filter(Boolean);
        if (authType === 'oauth') {
          const message =
            scopes.length > 20
              ? 'OAuth scopes: enter at most 20 scopes.'
              : scopes.some((scope) => scope.length > 128)
                ? 'OAuth scopes: each scope must be at most 128 characters.'
                : scopes.some(
                      (scope) => !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope),
                    )
                  ? 'OAuth scopes: use printable ASCII characters except double quotes and backslashes.'
                  : '';
          setScopeError(message);
          if (message) return;
        }
        onSave({
          name,
          url,
          scope,
          enabled,
          headerName,
          authType,
          oauthIssuer,
          oauthScopes: oauthScopes.split(/\s+/).filter(Boolean),
          enabledTools: value?.enabledTools ?? [],
          ...(authType === 'header' && secret ? { secret } : {}),
          clearSecret: authType === 'oauth' || clearSecret,
        });
      }}
    >
      <fieldset disabled={busy}>
        <legend>
          {value ? 'Edit MCP connection' : 'Configure MCP connection'}
        </legend>
        <p>
          Enabling a shared connection grants members access to all its
          advertised resources, templates and prompts; the per-tool allowlist
          restricts tools only. Only trusted owner-configured endpoints may
          target private networks. Use TLS for remote credentials; private HTTP
          requires deliberate operator trust. API keys are encrypted on the
          server. OAuth supports DCR with PKCE, an owner-pinned issuer and
          same-origin issuer endpoints.
        </p>
        <label>
          MCP server name
          <input
            required
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          MCP endpoint
          <input
            required
            type="url"
            maxLength={2048}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
          />
        </label>
        <label>
          MCP scope
          <select
            value={scope}
            onChange={(event) => setScope(event.target.value as typeof scope)}
          >
            <option value="personal">Personal</option>
            <option value="shared">Shared</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
          />
          Enable MCP connection
        </label>
        <label>
          MCP authorization
          <select
            value={authType}
            onChange={(event) => {
              setAuthType(event.target.value as typeof authType);
              setSecret('');
              setClearSecret(false);
            }}
          >
            <option value="header">Header / API key</option>
            <option value="oauth">OAuth (per user)</option>
          </select>
        </label>
        {authType === 'oauth' ? (
          <>
            <label>
              OAuth issuer
              <input
                type="url"
                required
                maxLength={2048}
                value={oauthIssuer}
                onChange={(event) => setOauthIssuer(event.target.value)}
              />
            </label>
            <label>
              OAuth scopes
              <input
                maxLength={4000}
                value={oauthScopes}
                onChange={(event) => {
                  setOauthScopes(event.target.value);
                  setScopeError('');
                }}
              />
            </label>
            {scopeError && <p role="alert">{scopeError}</p>}
            <p>
              Space-separated scopes (maximum 20). Each user authorizes their
              own access.
            </p>
          </>
        ) : (
          <>
            <label>
              Credential header
              <select
                value={headerName}
                onChange={(event) =>
                  setHeaderName(event.target.value as typeof headerName)
                }
              >
                <option value="Authorization">Authorization</option>
                <option value="X-API-Key">X-API-Key</option>
              </select>
            </label>
            <label>
              Credential value
              <input
                type="password"
                autoComplete="off"
                maxLength={4000}
                value={secret}
                onChange={(event) => {
                  setSecret(event.target.value);
                  setClearSecret(false);
                }}
              />
            </label>
            <p>
              Include the Bearer prefix when required. Blank retains the saved
              value.
            </p>
            <label>
              <input
                type="checkbox"
                checked={clearSecret}
                onChange={(event) => {
                  setClearSecret(event.target.checked);
                  if (event.target.checked) setSecret('');
                }}
              />
              Remove saved credential
            </label>
          </>
        )}
        <div className="settings-form-actions">
          <button type="submit">Save MCP connection</button>
        </div>
      </fieldset>
    </form>
  );
}

function CopyMcpResult({ text, label }: { text: string; label: string }) {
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
        className="text-button"
        aria-label={label}
        title={label}
        onClick={() => void copy()}
      >
        Copy
      </button>
      <span role="status">{feedback}</span>
    </span>
  );
}
