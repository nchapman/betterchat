import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import type { McpServer, ToolPolicy } from '../../shared/api';
import { api, errorMessage } from '../api/client';
import {
  keys,
  useApiMutation,
  useMcpServers,
  useMcpTools,
} from '../api/queries';
import { Field, FormStatus, TextAreaField } from '../ui/form';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { formValues } from '../lib/form-values';

/** Parses "Name: value" lines into a header map. */
function parseHeaders(text: string) {
  const headers: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const index = line.indexOf(':');
    if (index > 0)
      headers[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  }
  return headers;
}

export function ToolsSettings() {
  const servers = useMcpServers().data ?? [];
  const [params] = useSearchParams();
  const [adding, setAdding] = useState(false);
  const oauthResult = params.get('mcp');

  return (
    <section className="settings-section">
      <h2>MCP servers</h2>
      <p className="muted">
        Connect Model Context Protocol servers to give models more tools. Tools
        ask before running unless you allow them.
      </p>
      {oauthResult === 'connected' && (
        <p className="form-success">Server connected.</p>
      )}
      {oauthResult === 'failed' && (
        <p className="form-error">
          Authorization failed. Try connecting again.
        </p>
      )}
      {servers.map((server) => (
        <ServerCard key={server.id} server={server} />
      ))}
      {adding ? (
        <ServerForm onDone={() => setAdding(false)} />
      ) : (
        <button
          type="button"
          className="button"
          onClick={() => setAdding(true)}
        >
          Add server
        </button>
      )}
    </section>
  );
}

function ServerForm({
  server,
  onDone,
}: {
  server?: McpServer;
  onDone: () => void;
}) {
  const save = useApiMutation(
    (input: object) =>
      server
        ? api(`/mcp/servers/${server.id}`, { method: 'PATCH', json: input })
        : api('/mcp/servers', { method: 'POST', json: input }),
    [keys.mcpServers],
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { name, url, headers = '' } = formValues(event.currentTarget);
    // Blank headers on edit keep the stored ones.
    const headerMap =
      headers.trim() || !server ? parseHeaders(headers) : undefined;
    save.mutate({ name, url, headers: headerMap }, { onSuccess: onDone });
  }

  return (
    <form className="card settings-form" onSubmit={onSubmit}>
      <Field
        label="Name"
        name="name"
        defaultValue={server?.name}
        required
        placeholder="GitHub"
      />
      <Field
        label="URL"
        name="url"
        type="url"
        defaultValue={server?.url}
        required
        placeholder="https://example.com/mcp"
      />
      <TextAreaField
        label="Headers"
        name="headers"
        rows={2}
        placeholder={
          server?.headerNames.length
            ? `${server.headerNames.join(', ')} saved — leave blank to keep`
            : 'Authorization: Bearer …'
        }
        hint="Optional. One “Name: value” per line."
      />
      <FormStatus error={save.error} />
      <div className="row">
        <button
          type="submit"
          className="button primary"
          disabled={save.isPending}
        >
          Save
        </button>
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ServerCard({ server }: { server: McpServer }) {
  const [editing, setEditing] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const invalidate = [keys.mcpServers, keys.mcpTools(server.id)];
  const update = useApiMutation(
    (input: Partial<Pick<McpServer, 'enabled' | 'toolPolicies'>>) =>
      api(`/mcp/servers/${server.id}`, { method: 'PATCH', json: input }),
    invalidate,
  );
  const remove = useApiMutation(
    () => api(`/mcp/servers/${server.id}`, { method: 'DELETE' }),
    [keys.mcpServers],
  );
  const connect = useApiMutation(async () => {
    const { authorizationUrl } = await api<{ authorizationUrl: string }>(
      `/mcp/servers/${server.id}/authorize`,
      { method: 'POST' },
    );
    window.location.assign(authorizationUrl);
  });
  const disconnect = useApiMutation(
    () => api(`/mcp/servers/${server.id}/authorization`, { method: 'DELETE' }),
    invalidate,
  );

  if (editing)
    return <ServerForm server={server} onDone={() => setEditing(false)} />;

  return (
    <div className="card mcp-server">
      <div className="row">
        <label className="switch">
          <input
            type="checkbox"
            checked={server.enabled}
            aria-label={`Enable ${server.name}`}
            onChange={(event) =>
              update.mutate({ enabled: event.target.checked })
            }
          />
        </label>
        <span className="truncate">
          <strong>{server.name}</strong>{' '}
          <span className="muted">{server.url}</span>
        </span>
      </div>
      <div className="row">
        <button
          type="button"
          className="button"
          onClick={() => setShowTools(!showTools)}
        >
          {showTools ? 'Hide tools' : 'Tools'}
        </button>
        {server.authorized ? (
          <button
            type="button"
            className="button"
            onClick={() => disconnect.mutate()}
          >
            Disconnect
          </button>
        ) : (
          <button
            type="button"
            className="button"
            onClick={() => connect.mutate()}
          >
            Connect with OAuth
          </button>
        )}
        <button
          type="button"
          className="button"
          onClick={() => setEditing(true)}
        >
          Edit
        </button>
        <button
          type="button"
          className="button danger"
          onClick={() => setConfirming(true)}
        >
          Remove
        </button>
      </div>
      <FormStatus
        error={
          update.error ?? remove.error ?? connect.error ?? disconnect.error
        }
      />
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          remove.mutate();
        }}
        title={`Remove ${server.name}?`}
        description="Its tools will no longer be available in chats."
        confirmLabel="Remove"
        busy={remove.isPending}
      />
      {showTools && (
        <ToolList
          server={server}
          onPolicy={(name, policy) =>
            update.mutate({
              toolPolicies: { ...server.toolPolicies, [name]: policy },
            })
          }
        />
      )}
    </div>
  );
}

function ToolList({
  server,
  onPolicy,
}: {
  server: McpServer;
  onPolicy: (name: string, policy: ToolPolicy) => void;
}) {
  const tools = useMcpTools(server.id);
  if (tools.isPending) return <p className="muted">Loading tools…</p>;
  if (tools.error)
    return <p className="form-error">{errorMessage(tools.error)}</p>;
  if (!tools.data.length)
    return <p className="muted">This server has no tools.</p>;
  return (
    <ul className="item-list tool-list">
      {tools.data.map((tool) => (
        <li key={tool.name}>
          <span>
            <code>{tool.name}</code>
            <span className="muted small"> {tool.description}</span>
          </span>
          <select
            className="input narrow"
            aria-label={`${tool.name} permission`}
            value={tool.policy}
            onChange={(event) =>
              onPolicy(tool.name, event.target.value as ToolPolicy)
            }
          >
            <option value="ask">Ask first</option>
            <option value="allow">Always allow</option>
          </select>
        </li>
      ))}
    </ul>
  );
}
