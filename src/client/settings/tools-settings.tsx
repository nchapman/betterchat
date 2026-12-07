import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import type {
  McpServer,
  ToolPolicy,
  WebSearchSettings,
} from '../../shared/api';
import { api, errorMessage } from '../api/client';
import {
  keys,
  useApiMutation,
  useMcpServers,
  useMcpTools,
  useUser,
  useWebSearchSettings,
} from '../api/queries';
import { Button } from '../ui/button';
import {
  Field,
  FormStatus,
  Select,
  SelectField,
  TextAreaField,
} from '../ui/form';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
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
  const user = useUser();
  return (
    <>
      {user.role === 'owner' && <WebSearch />}
      <McpServers />
    </>
  );
}

function WebSearch() {
  const settings = useWebSearchSettings().data;
  const save = useApiMutation(
    (input: { provider: string | null; apiKey?: string }) =>
      api<WebSearchSettings>('/settings/web-search', {
        method: 'PUT',
        json: input,
      }),
    [keys.webSearch],
  );
  if (!settings) return null;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { provider, apiKey } = formValues(event.currentTarget);
    save.mutate({ provider: provider || null, apiKey: apiKey || undefined });
  }

  return (
    <form className="settings-section settings-form" onSubmit={onSubmit}>
      <h2>Web search</h2>
      <p className="muted">
        Configure a provider to let tool-capable models search the web and read
        pages in any chat.
      </p>
      <SelectField
        label="Search provider"
        name="provider"
        defaultValue={settings.provider ?? ''}
      >
        <option value="">Off</option>
        <option value="brave">Brave Search</option>
        <option value="parallel">Parallel</option>
      </SelectField>
      <Field
        label="API key"
        name="apiKey"
        type="password"
        autoComplete="off"
        placeholder={settings.hasApiKey ? 'Saved — leave blank to keep' : ''}
      />
      <FormStatus error={save.error} success={save.isSuccess && 'Saved.'} />
      <div>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

function McpServers() {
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
      <FormStatus
        success={oauthResult === 'connected' && 'Server connected.'}
        error={
          oauthResult === 'failed' &&
          'Authorization failed. Try connecting again.'
        }
      />
      {servers.map((server) => (
        <ServerCard key={server.id} server={server} />
      ))}
      {adding ? (
        <ServerForm onDone={() => setAdding(false)} />
      ) : (
        <Button variant="secondary" onClick={() => setAdding(true)}>
          Add server
        </Button>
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
        autoFocus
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
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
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
      <div className="server-heading">
        <div className="server-identity">
          <strong>{server.name}</strong>
          <span className="muted small">{server.url}</span>
        </div>
        <label className="switch">
          <input
            type="checkbox"
            checked={server.enabled}
            disabled={update.isPending}
            aria-label={`Enabled: ${server.name}`}
            onChange={(event) =>
              update.mutate({ enabled: event.target.checked })
            }
          />
          Enabled
        </label>
        <Menu>
          <MenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Actions for ${server.name}`}
            >
              <MoreHorizontal size={16} />
            </Button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => setEditing(true)}>
              <Pencil size={15} />
              Edit server
            </MenuItem>
            <MenuItem variant="danger" onSelect={() => setConfirming(true)}>
              <Trash2 size={15} />
              Remove server
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      <div className="row">
        <Button
          variant="secondary"
          aria-expanded={showTools}
          onClick={() => setShowTools(!showTools)}
        >
          {showTools ? 'Hide tools' : 'Tools'}
        </Button>
        {server.authorized ? (
          <Button
            variant="secondary"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            Disconnect
          </Button>
        ) : (
          <Button
            variant="secondary"
            disabled={connect.isPending}
            onClick={() => connect.mutate()}
          >
            Connect with OAuth
          </Button>
        )}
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
          <Select
            className="narrow"
            aria-label={`${tool.name} permission`}
            value={tool.policy}
            onChange={(event) =>
              onPolicy(tool.name, event.target.value as ToolPolicy)
            }
          >
            <option value="ask">Ask first</option>
            <option value="allow">Always allow</option>
          </Select>
        </li>
      ))}
    </ul>
  );
}
