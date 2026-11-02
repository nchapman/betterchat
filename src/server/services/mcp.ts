import { McpOAuth } from './mcp-oauth.js';
import {
  resourceTemplateVariables,
  expandResourceTemplate,
} from '../../shared/mcp-resource-template.js';
import { createHash, randomUUID } from 'node:crypto';
import { and, eq, or, desc, count } from 'drizzle-orm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  mcpConnectionInputSchema,
  mcpExecutionInputSchema,
  type McpConnection,
  type McpConnectionInput,
  type McpCatalog,
  type McpExecution,
  type McpExecutionInput,
  type McpContext,
} from '../../shared/mcp.js';
import {
  mcpConnections,
  mcpExecutions,
  mcpOAuthGrants,
  users,
} from '../db/schema.js';
import type { openDatabase } from '../db/database.js';
import type { SecretBox } from './secret-box.js';
export class McpError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409 | 429 | 502 | 503,
    message: string,
  ) {
    super(message);
  }
}
type Connection = typeof mcpConnections.$inferSelect;
const warning =
  'MCP operation did not complete locally. The remote action may have completed; do not retry blindly.';
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
export class McpService {
  private active = new Map<
    string,
    { owner: string; controller: AbortController }
  >();
  private closed = false;
  private oauth: McpOAuth;
  oauthStart(...args: Parameters<McpOAuth['start']>) {
    return this.oauth.start(...args);
  }
  oauthComplete(...args: Parameters<McpOAuth['complete']>) {
    return this.oauth.complete(...args);
  }
  oauthStatus(owner: string, id: string) {
    return this.oauth.status(owner, id);
  }
  oauthDisconnect(owner: string, id: string, signal: AbortSignal) {
    return this.oauth.disconnect(owner, id, signal);
  }
  constructor(
    private db: ReturnType<typeof openDatabase>['db'],
    private secrets: SecretBox,
    private fetcher: typeof fetch = fetch,
  ) {
    this.oauth = new McpOAuth(
      db,
      secrets,
      (owner, id) => this.connection(owner, id),
      fetcher,
    );
    for (const row of db.select().from(mcpExecutions).all()) {
      const record = JSON.parse(row.record) as McpExecution;
      if (record.status === 'running')
        this.store(row.ownerId, {
          ...record,
          status: 'interrupted',
          isError: true,
          error: warning,
        });
    }
  }
  private actor(owner: string) {
    const user = this.db.select().from(users).where(eq(users.id, owner)).get();
    if (!user || user.disabledAt !== null)
      throw new McpError(403, 'Account unavailable.');
    return user;
  }
  private connection(owner: string, id: string) {
    this.actor(owner);
    const row = this.db
      .select()
      .from(mcpConnections)
      .where(
        and(
          eq(mcpConnections.id, id),
          or(
            eq(mcpConnections.scope, 'shared'),
            eq(mcpConnections.ownerId, owner),
          ),
        ),
      )
      .get();
    if (!row) throw new McpError(404, 'MCP connection not found.');
    return row;
  }
  /** Server-internal authorization snapshot; never expose this through HTTP. */
  authorizationFingerprint(owner: string, id: string): string {
    return createHash('sha256')
      .update(canonical(this.connection(owner, id)))
      .digest('hex');
  }
  private summary(owner: string, row: Connection): McpConnection {
    const editable =
      this.actor(owner).role === 'owner' &&
      (row.scope === 'shared' || row.ownerId === owner);
    return {
      id: row.id,
      name: row.name,
      ...(editable ? { url: row.url } : {}),
      scope: row.scope,
      enabled: row.enabled,
      headerName: row.headerName,
      authType: row.authType,
      oauthIssuer: row.oauthIssuer,
      oauthScopes: JSON.parse(row.oauthScopes),
      enabledTools: JSON.parse(row.enabledTools),
      hasSecret: !!row.secret,
      editable,
    };
  }
  list(owner: string): McpConnection[] {
    this.actor(owner);
    return this.db
      .select()
      .from(mcpConnections)
      .where(
        or(
          eq(mcpConnections.scope, 'shared'),
          eq(mcpConnections.ownerId, owner),
        ),
      )
      .all()
      .map((row) => this.summary(owner, row));
  }
  save(owner: string, input: McpConnectionInput, id?: string): McpConnection {
    if (this.actor(owner).role !== 'owner')
      throw new McpError(
        403,
        'Only the instance owner can configure MCP endpoints.',
      );
    const parsed = mcpConnectionInputSchema.safeParse(input);
    if (!parsed.success) throw new McpError(400, 'Invalid MCP connection.');
    const old = id ? this.connection(owner, id) : undefined;
    const value = parsed.data;
    if (value.authType === 'oauth' && (!value.oauthIssuer || value.secret))
      throw new McpError(
        400,
        'OAuth requires an issuer and does not accept a header secret.',
      );
    if (value.clearSecret && value.secret)
      throw new McpError(400, 'Cannot both clear and replace the credential.');
    if (
      old?.secret &&
      new URL(old.url).origin !== new URL(value.url).origin &&
      !value.secret &&
      !value.clearSecret
    )
      throw new McpError(
        400,
        'Changing origin requires replacing or clearing the credential.',
      );
    if (
      !old &&
      this.db
        .select()
        .from(mcpConnections)
        .where(eq(mcpConnections.ownerId, owner))
        .all().length >= 20
    )
      throw new McpError(409, 'MCP connection limit reached.');
    const key = id ?? randomUUID();
    const row: Connection = {
      authType: value.authType,
      oauthIssuer: value.oauthIssuer,
      oauthScopes: JSON.stringify(value.oauthScopes),
      authGeneration:
        (old?.authGeneration ?? 0) +
        (old &&
        (old.url !== value.url ||
          old.enabled !== value.enabled ||
          old.headerName !== value.headerName ||
          !!value.secret ||
          !!(value.clearSecret && old.secret) ||
          old.scope !== value.scope ||
          old.authType !== value.authType ||
          old.oauthIssuer !== value.oauthIssuer ||
          old.oauthScopes !== JSON.stringify(value.oauthScopes))
          ? 1
          : 0),
      id: key,
      ownerId: old?.ownerId ?? owner,
      name: value.name,
      url: value.url,
      scope: value.scope,
      enabled: value.enabled,
      enabledTools: JSON.stringify(value.enabledTools),
      headerName: value.headerName,
      secret:
        value.authType === 'oauth' || value.clearSecret
          ? ''
          : value.secret
            ? this.secrets.seal(value.secret, key)
            : (old?.secret ?? ''),
    };
    if (old)
      this.db
        .update(mcpConnections)
        .set(row)
        .where(eq(mcpConnections.id, key))
        .run();
    else this.db.insert(mcpConnections).values(row).run();
    if (old && old.authGeneration !== row.authGeneration) {
      this.oauth.invalidateConnection(key);
      this.db
        .delete(mcpOAuthGrants)
        .where(eq(mcpOAuthGrants.connectionId, key))
        .run();
    }
    return this.summary(owner, row);
  }
  delete(owner: string, id: string): void {
    const row = this.connection(owner, id);
    if (!this.summary(owner, row).editable)
      throw new McpError(
        403,
        'Only the instance owner can delete MCP connections.',
      );
    this.oauth.invalidateConnection(id);
    this.db.delete(mcpConnections).where(eq(mcpConnections.id, id)).run();
  }
  private async session<T>(
    row: Connection,
    signal: AbortSignal,
    fn: (client: Client, credentials: string[]) => Promise<T>,
    owner: string,
    validate: () => void = () => {},
  ): Promise<T> {
    const endpoint = new URL(row.url);
    const tokens =
      row.authType === 'oauth'
        ? await this.oauth.credentials(owner, row.id, signal)
        : undefined;
    const secret = tokens
      ? `Bearer ${tokens.access_token}`
      : row.secret
        ? this.secrets.open(row.secret, row.id)
        : '';
    const client = new Client({ name: 'betterchat', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(endpoint, {
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
      fetch: async (url, init) => {
        if (
          new URL(url instanceof Request ? url.url : String(url)).origin !==
            endpoint.origin ||
          (tokens &&
            new URL(url instanceof Request ? url.url : String(url)).href !==
              endpoint.href)
        )
          throw new McpError(502, 'Cross-origin MCP request blocked.');
        const headers = new Headers(init?.headers);
        if (secret)
          headers.set(tokens ? 'Authorization' : row.headerName, secret);
        const request: RequestInit = {
          ...init,
          headers,
          redirect: 'error',
          signal: AbortSignal.any([
            signal,
            ...(init?.signal ? [init.signal] : []),
          ]),
        };
        // Recheck after asynchronous credential acquisition and SDK discovery,
        // for every actual request (including header-auth and SDK retries).
        // Never dispatch a stale credential, even if configuration returned to A.
        const current = this.connection(owner, row.id);
        if (canonical(current) !== canonical(row))
          throw new McpError(409, 'MCP configuration changed.');
        request.signal!.throwIfAborted();
        validate();
        // No await between authorization and the actual network boundary.
        const response = await this.fetcher(url, request);
        if (response.status === 401 || response.status === 403) {
          if (tokens)
            this.oauth.rejectCredentials(owner, row.id, tokens.access_token);
          await response.body?.cancel();
          throw new McpError(
            502,
            'MCP authentication failed. Check the configured header; reauthorization may be required.',
          );
        }
        if (!response.body) return response;
        const reader = response.body.getReader();
        let bytes = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const next = await reader.read();
              if (next.done) {
                controller.close();
                return;
              }
              bytes += next.value.byteLength;
              if (bytes > 262144) {
                await reader.cancel();
                controller.error(
                  new McpError(502, 'MCP response exceeds 256 KB.'),
                );
                return;
              }
              controller.enqueue(next.value);
            } catch {
              controller.error(new McpError(502, 'MCP response unavailable.'));
            }
          },
          cancel: () => reader.cancel(),
        });
        return new Response(body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      },
    });
    const abort = () => {
      void client.close().catch(() => {});
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      await client.connect(
        transport as import('@modelcontextprotocol/sdk/shared/transport.js').Transport,
        { signal, timeout: 20000 },
      );
      return await fn(
        client,
        [tokens?.access_token, tokens?.refresh_token].filter(
          (v): v is string => !!v,
        ),
      );
    } finally {
      signal.removeEventListener('abort', abort);
      await client.close().catch(() => {});
    }
  }
  private async discover(
    client: Client,
    signal: AbortSignal,
    includeTemplates = true,
  ): Promise<McpCatalog> {
    const options = { signal, timeout: 20000 };
    const caps = client.getServerCapabilities();
    // A single page per category bounds discovery. nextCursor explicitly marks incompleteness.
    const tools = caps?.tools
      ? await client.listTools({}, options)
      : { tools: [] };
    const resources = caps?.resources
      ? await client.listResources({}, options)
      : { resources: [] };
    const prompts = caps?.prompts
      ? await client.listPrompts({}, options)
      : { prompts: [] };
    let templates: Awaited<ReturnType<Client['listResourceTemplates']>> = {
      resourceTemplates: [],
    };
    let templatesLimited = false;
    if (includeTemplates && caps?.resources) {
      try {
        templates = await client.listResourceTemplates({}, options);
      } catch {
        signal.throwIfAborted();
        // Optional templates must not make otherwise usable MCP capabilities fail.
        // A failed listing is explicitly marked incomplete in the catalog.
        templatesLimited = true;
      }
    }
    templatesLimited ||=
      !!templates.nextCursor || templates.resourceTemplates.length > 40;
    const resourceTemplates: McpCatalog['resourceTemplates'] = [];
    for (const t of templates.resourceTemplates.slice(0, 40)) {
      try {
        resourceTemplates.push({
          uriTemplate: t.uriTemplate,
          name: t.name,
          description: t.description ?? '',
          variables: resourceTemplateVariables(t.uriTemplate),
        });
      } catch {
        templatesLimited = true;
      }
    }
    return {
      resourceTemplates,
      tools: tools.tools.slice(0, 40).map((t) => ({
        name: t.name,
        description: t.description ?? '',
        inputSchema: t.inputSchema,
      })),
      resources: resources.resources.slice(0, 40).map((r) => ({
        uri: r.uri,
        name: r.name,
        description: r.description ?? '',
      })),
      prompts: prompts.prompts.slice(0, 40).map((p) => ({
        name: p.name,
        description: p.description ?? '',
        arguments: (p.arguments ?? []).map((a) => ({
          name: a.name,
          description: a.description ?? '',
          required: a.required ?? false,
        })),
      })),
      limited: !!(
        templatesLimited ||
        tools.nextCursor ||
        resources.nextCursor ||
        prompts.nextCursor ||
        tools.tools.length > 40 ||
        resources.resources.length > 40 ||
        prompts.prompts.length > 40
      ),
    };
  }
  private reserve(owner: string, key: string) {
    if (this.closed) throw new McpError(503, 'MCP service closed.');
    if (
      this.active.size >= 4 ||
      [...this.active.values()].some((a) => a.owner === owner)
    )
      throw new McpError(429, 'MCP operation already active.');
    const controller = new AbortController();
    this.active.set(key, { owner, controller });
    return controller;
  }
  async catalog(
    owner: string,
    id: string,
    signal: AbortSignal,
  ): Promise<McpCatalog> {
    const row = this.connection(owner, id);
    if (!row.enabled && !this.summary(owner, row).editable)
      throw new McpError(403, 'MCP connection disabled.');
    const key = randomUUID();
    const controller = this.reserve(owner, key);
    const combined = AbortSignal.any([
      signal,
      controller.signal,
      AbortSignal.timeout(20000),
    ]);
    try {
      return await this.session(
        row,
        combined,
        (c) => this.discover(c, combined),
        owner,
      );
    } catch (error) {
      throw error instanceof McpError
        ? error
        : new McpError(
            502,
            'MCP discovery failed. Check endpoint and authentication; reauthorization may be required.',
          );
    } finally {
      this.active.delete(key);
    }
  }
  private store(owner: string, record: McpExecution) {
    this.db
      .update(mcpExecutions)
      .set({ record: JSON.stringify(record) })
      .where(
        and(eq(mcpExecutions.ownerId, owner), eq(mcpExecutions.id, record.id)),
      )
      .run();
    return record;
  }
  private record(owner: string, id: string) {
    this.actor(owner);
    return this.storedRecord(owner, id);
  }
  // Internal settlement must remain possible after account access is revoked.
  private storedRecord(owner: string, id: string) {
    const row = this.db
      .select()
      .from(mcpExecutions)
      .where(and(eq(mcpExecutions.ownerId, owner), eq(mcpExecutions.id, id)))
      .get();
    if (!row) throw new McpError(404, 'MCP execution not found.');
    return JSON.parse(row.record) as McpExecution;
  }
  executions(owner: string): McpExecution[] {
    this.actor(owner);
    return this.db
      .select()
      .from(mcpExecutions)
      .where(eq(mcpExecutions.ownerId, owner))
      .orderBy(desc(mcpExecutions.createdAt))
      .all()
      .map((r) => JSON.parse(r.record) as McpExecution)
      .filter((record) => record.status !== 'archived');
  }
  async execute(
    owner: string,
    input: McpExecutionInput,
    validate: () => void = () => {},
  ): Promise<McpExecution> {
    // Validator exceptions can contain session/SDK details or credentials. They
    // are authorization failures, never caller-controlled stored error text.
    const validateAuthorization = () => {
      try {
        validate();
      } catch {
        throw new McpError(409, 'MCP execution authorization changed.');
      }
    };
    this.actor(owner);
    const parsed = mcpExecutionInputSchema.safeParse(input);
    if (!parsed.success)
      throw new McpError(
        400,
        'Explicit approval and valid bounded arguments are required.',
      );
    input = parsed.data;
    const { approved: _, ...payload } = input;
    void _;
    const row = this.connection(owner, input.connectionId);
    if (!row.enabled) throw new McpError(403, 'MCP connection disabled.');
    validateAuthorization();
    const hash = createHash('sha256').update(canonical(payload)).digest('hex');
    const previous = this.db
      .select()
      .from(mcpExecutions)
      .where(
        and(
          eq(mcpExecutions.ownerId, owner),
          eq(mcpExecutions.id, input.requestId),
        ),
      )
      .get();
    if (previous) {
      if (previous.hash !== hash)
        throw new McpError(
          409,
          'Request ID already used with different inputs.',
        );
      return JSON.parse(previous.record) as McpExecution;
    }
    if (
      input.kind === 'tool' &&
      !(JSON.parse(row.enabledTools) as string[]).includes(input.name)
    )
      throw new McpError(403, 'Tool is not explicitly enabled.');
    const key = owner + ':' + input.requestId;
    const controller = this.reserve(owner, key);
    try {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(20000),
      ]);
      let record: McpExecution = {
        id: input.requestId,
        connectionId: row.id,
        connectionName: row.name,
        kind: input.kind,
        name: input.name,
        status: 'running',
        createdAt: new Date().toISOString(),
        text: '',
        limited: false,
        isError: false,
      };
      // Tombstones retain hashes permanently; bound their total storage explicitly.
      const total = this.db
        .select({ value: count() })
        .from(mcpExecutions)
        .where(eq(mcpExecutions.ownerId, owner))
        .get()!.value;
      if (total >= 10000)
        throw new McpError(
          409,
          'MCP durable request limit (10,000) reached. Archiving cannot free request IDs; contact the instance administrator.',
        );
      if (this.executions(owner).length >= 100) {
        throw new McpError(
          409,
          'MCP execution history limit reached. Archive settled results to make room.',
        );
      }
      this.db
        .insert(mcpExecutions)
        .values({
          ownerId: owner,
          id: record.id,
          hash,
          record: JSON.stringify(record),
          createdAt: Date.now(),
        })
        .run();
      try {
        const result = await this.session(
          row,
          signal,
          async (client, credentials) => {
            // Template discovery is only required for template actions. Legacy or
            // partial template endpoints must not block tools/resources/prompts.
            const catalog = await this.discover(
              client,
              signal,
              input.kind === 'resource-template',
            );
            validateAuthorization();
            signal.throwIfAborted();
            const options = { signal, timeout: 20000 };
            let texts: string[];
            let isError = false;
            if (input.kind === 'tool') {
              if (!catalog.tools.some((t) => t.name === input.name))
                throw new McpError(400, 'Tool not advertised.');
              const result = await client.callTool(
                { name: input.name, arguments: input.arguments },
                undefined,
                options,
              );
              if (!Array.isArray(result.content))
                throw new McpError(502, 'Unsupported MCP result.');
              texts = result.content.map((item) => {
                if (item.type !== 'text' || typeof item.text !== 'string')
                  throw new McpError(
                    502,
                    'Only text MCP results are supported.',
                  );
                return item.text;
              });
              if (result.structuredContent !== undefined)
                texts.push(
                  'Structured content (JSON):\n' +
                    JSON.stringify(result.structuredContent),
                );
              isError = !!result.isError;
            } else if (
              input.kind === 'resource' ||
              input.kind === 'resource-template'
            ) {
              let uri = input.name;
              if (input.kind === 'resource-template') {
                if (
                  !catalog.resourceTemplates.some(
                    (t) => t.uriTemplate === input.name,
                  )
                )
                  throw new McpError(400, 'Resource template not advertised.');
                try {
                  uri = expandResourceTemplate(input.name, input.arguments);
                } catch {
                  throw new McpError(
                    400,
                    'Invalid resource template arguments or URI.',
                  );
                }
                signal.throwIfAborted();
                record = this.store(owner, { ...record, resourceUri: uri });
              }
              if (
                input.kind === 'resource' &&
                !catalog.resources.some((r) => r.uri === input.name)
              )
                throw new McpError(400, 'Resource not advertised.');
              const result = await client.readResource({ uri }, options);
              texts = result.contents.map((item) => {
                if (
                  !('text' in item) ||
                  typeof item.text !== 'string' ||
                  'blob' in item
                )
                  throw new McpError(502, 'Only text resources are supported.');
                return item.text;
              });
            } else {
              if (!catalog.prompts.some((p) => p.name === input.name))
                throw new McpError(400, 'Prompt not advertised.');
              if (
                Object.values(input.arguments).some(
                  (v) => typeof v !== 'string',
                )
              )
                throw new McpError(400, 'Prompt arguments must be strings.');
              const result = await client.getPrompt(
                {
                  name: input.name,
                  arguments: input.arguments as Record<string, string>,
                },
                options,
              );
              texts = result.messages.map((m) => {
                if (m.content.type !== 'text')
                  throw new McpError(502, 'Only text prompts are supported.');
                return m.content.text;
              });
            }
            // Upstream tool errors are never displayed verbatim.
            if (isError) throw new McpError(502, 'MCP tool reported failure.');
            let text = texts.join('\n');
            const secret = row.secret
              ? this.secrets.open(row.secret, row.id)
              : '';
            for (const credential of [secret, ...credentials].filter(
              (v): v is string => !!v,
            )) {
              const secret = credential;
              for (const value of [
                ...new Set([secret, JSON.stringify(secret).slice(1, -1)]),
              ].sort((a, b) => b.length - a.length))
                text = text.split(value).join('[redacted]');
            }
            return {
              text: text.slice(0, 16000),
              limited: text.length > 16000,
              isError,
            };
          },
          owner,
          validateAuthorization,
        );
        if (this.closed)
          return {
            ...record,
            status: 'cancelled',
            isError: true,
            error: warning,
          };
        if (this.storedRecord(owner, record.id).status === 'running')
          record = this.store(owner, {
            ...record,
            ...result,
            status: 'completed',
          });
        else record = this.storedRecord(owner, record.id);
      } catch (error) {
        if (this.closed)
          return {
            ...record,
            status: 'cancelled',
            isError: true,
            error: warning,
          };
        if (this.storedRecord(owner, record.id).status === 'running')
          record = this.store(owner, {
            ...record,
            status: controller.signal.aborted ? 'cancelled' : 'failed',
            isError: true,
            error:
              error instanceof McpError
                ? `${error.message} ${warning}`
                : warning,
          });
        else record = this.storedRecord(owner, record.id);
      }
      return record;
    } finally {
      this.active.delete(key);
    }
  }
  cancel(owner: string, id: string): McpExecution {
    const record = this.record(owner, id);
    if (record.status !== 'running') return record;
    this.active.get(owner + ':' + id)?.controller.abort();
    return this.store(owner, {
      ...record,
      status: 'cancelled',
      isError: true,
      error: warning,
    });
  }
  archive(owner: string, id: string): McpExecution {
    const record = this.record(owner, id);
    if (record.status === 'running')
      throw new McpError(409, 'Running MCP executions cannot be archived.');
    return this.store(owner, {
      ...record,
      status: 'archived',
      text: '',
      limited: false,
      isError: true,
      error:
        'Result archived. Request ID retained; this request will not be rerun.',
    });
  }
  context(owner: string, id: string): McpContext {
    const record = this.record(owner, id);
    // Stored evidence is private to its record owner, independent of source access.
    if (record.status !== 'completed' || record.isError)
      throw new McpError(
        409,
        'Only successful MCP results can be attached as user context.',
      );
    return {
      executionId: id,
      ...(record.resourceUri === undefined
        ? {}
        : { resourceUri: record.resourceUri }),
      connectionName: record.connectionName,
      kind: record.kind,
      name: record.name,
      text: record.text,
      limited: record.limited,
    };
  }
  close(): void {
    this.closed = true;
    this.oauth.close();
    for (const [key, active] of this.active) {
      if (key.startsWith(active.owner + ':')) {
        const id = key.slice(active.owner.length + 1);
        const row = this.db
          .select()
          .from(mcpExecutions)
          .where(
            and(
              eq(mcpExecutions.ownerId, active.owner),
              eq(mcpExecutions.id, id),
            ),
          )
          .get();
        if (row) {
          const record = JSON.parse(row.record) as McpExecution;
          if (record.status === 'running')
            this.store(active.owner, {
              ...record,
              status: 'cancelled',
              isError: true,
              error: warning,
            });
        }
      }
      active.controller.abort();
    }
  }
}
