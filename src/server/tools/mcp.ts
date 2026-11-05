import { randomUUID } from 'node:crypto';
import {
  auth,
  createMCPClient,
  type MCPClient,
  type OAuthClientInformation,
  type OAuthClientProvider,
  type OAuthTokens,
} from '@ai-sdk/mcp';
import type { ToolSet } from 'ai';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { McpServer, McpTool, mcpServerSchema } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { mcpServers, type McpServerRow } from '../db/schema.js';
import { HttpError, notFound } from '../http.js';

type McpServerInput = z.infer<typeof mcpServerSchema>;

/** What we persist in `mcp_servers.oauth` during and after authorization. */
interface OAuthState {
  redirectUrl?: string;
  clientInformation?: OAuthClientInformation;
  tokens?: OAuthTokens;
  codeVerifier?: string;
  state?: string;
}

const CONNECT_TIMEOUT_MS = 15_000;

export function toMcpServer(row: McpServerRow): McpServer {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    enabled: row.enabled,
    headerNames: Object.keys(row.headers),
    toolPolicies: row.toolPolicies,
    authorized: Boolean((row.oauth as OAuthState).tokens),
  };
}

/** Separator between the server and tool name in tool ids shown to models. */
export const MCP_TOOL_SEPARATOR = '__';

function toolPrefix(serverName: string) {
  const slug = serverName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  return (slug || 'mcp').slice(0, 24);
}

/** Remote MCP servers configured by each user, and their tools. */
export class McpService {
  constructor(private readonly db: Db) {}

  list(userId: string) {
    return this.db
      .select()
      .from(mcpServers)
      .where(eq(mcpServers.userId, userId))
      .orderBy(mcpServers.name)
      .all()
      .map(toMcpServer);
  }

  get(userId: string, id: string): McpServerRow {
    const row = this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.id, id), eq(mcpServers.userId, userId)))
      .get();
    if (!row) throw notFound('MCP server not found.');
    return row;
  }

  create(userId: string, input: McpServerInput) {
    const row = this.db
      .insert(mcpServers)
      .values({
        id: randomUUID(),
        userId,
        name: input.name,
        url: input.url,
        enabled: input.enabled ?? true,
        headers: input.headers ?? {},
        toolPolicies: input.toolPolicies ?? {},
      })
      .returning()
      .get();
    return toMcpServer(row);
  }

  update(userId: string, id: string, input: Partial<McpServerInput>) {
    const current = this.get(userId, id);
    const row = this.db
      .update(mcpServers)
      .set({
        name: input.name,
        url: input.url,
        enabled: input.enabled,
        headers: input.headers,
        toolPolicies: input.toolPolicies,
        // Tokens belong to the old address; require a new authorization.
        ...(input.url && input.url !== current.url ? { oauth: {} } : {}),
      })
      .where(eq(mcpServers.id, id))
      .returning()
      .get();
    return toMcpServer(row);
  }

  delete(userId: string, id: string) {
    this.get(userId, id);
    this.db.delete(mcpServers).where(eq(mcpServers.id, id)).run();
  }

  disconnect(userId: string, id: string) {
    this.get(userId, id);
    this.saveOAuth(id, {});
  }

  async listTools(userId: string, id: string): Promise<McpTool[]> {
    const row = this.get(userId, id);
    const client = await this.connect(row);
    try {
      const { tools } = await client.listTools();
      return tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        policy: row.toolPolicies[tool.name] ?? 'ask',
      }));
    } finally {
      await client.close();
    }
  }

  /**
   * Connects to the user's enabled servers and returns their tools for one
   * generation. Unreachable servers are skipped. Call `close` when done.
   */
  async toolsForChat(userId: string) {
    const rows = this.db
      .select()
      .from(mcpServers)
      .where(and(eq(mcpServers.userId, userId), eq(mcpServers.enabled, true)))
      .all();
    const clients: MCPClient[] = [];
    const tools: ToolSet = {};
    const warnings: string[] = [];
    await Promise.all(
      rows.map(async (row) => {
        try {
          const client = await this.connect(row);
          clients.push(client);
          const prefix = toolPrefix(row.name);
          for (const [name, tool] of Object.entries(await client.tools())) {
            const id = `${prefix}${MCP_TOOL_SEPARATOR}${name}`.slice(0, 64);
            tools[id] = {
              ...tool,
              needsApproval: (row.toolPolicies[name] ?? 'ask') !== 'allow',
            };
          }
        } catch (error) {
          warnings.push(`${row.name}: ${errorMessage(error)}`);
        }
      }),
    );
    return {
      tools,
      warnings,
      close: async () => {
        await Promise.allSettled(clients.map((client) => client.close()));
      },
    };
  }

  /**
   * Starts OAuth for a server. Returns the URL the browser should visit, or
   * null when the server is already authorized.
   */
  async authorize(userId: string, id: string, origin: string) {
    const row = this.get(userId, id);
    const redirectUrl = `${origin}/api/mcp/oauth/callback`;
    this.saveOAuth(id, { redirectUrl });
    const provider = this.oauthProvider(id);
    const result = await auth(provider, { serverUrl: row.url });
    return result === 'REDIRECT' ? provider.authorizationUrl : null;
  }

  /** Completes OAuth when the authorization server redirects back. */
  async completeAuthorization(userId: string, code: string, state: string) {
    const row = this.list(userId)
      .map((server) => this.get(userId, server.id))
      .find((candidate) => (candidate.oauth as OAuthState).state === state);
    if (!row) throw new HttpError(400, 'This authorization link has expired.');
    await auth(this.oauthProvider(row.id), {
      serverUrl: row.url,
      authorizationCode: code,
      callbackState: state,
    });
    return row;
  }

  private async connect(row: McpServerRow) {
    const authorized = Boolean((row.oauth as OAuthState).tokens);
    return createMCPClient({
      transport: {
        type: 'http',
        url: row.url,
        headers: row.headers,
        redirect: 'follow',
        ...(authorized ? { authProvider: this.oauthProvider(row.id) } : {}),
      },
      clientName: 'BetterChat',
      initializationOptions: {
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      },
    });
  }

  private readOAuth(id: string): OAuthState {
    const row = this.db
      .select({ oauth: mcpServers.oauth })
      .from(mcpServers)
      .where(eq(mcpServers.id, id))
      .get();
    return (row?.oauth ?? {}) as OAuthState;
  }

  private saveOAuth(id: string, oauth: OAuthState) {
    this.db
      .update(mcpServers)
      .set({ oauth: oauth as Record<string, unknown> })
      .where(eq(mcpServers.id, id))
      .run();
  }

  private patchOAuth(id: string, changes: Partial<OAuthState>) {
    this.saveOAuth(id, { ...this.readOAuth(id), ...changes });
  }

  /** An OAuth client provider whose state lives in the server's row. */
  private oauthProvider(id: string) {
    const read = () => this.readOAuth(id);
    const patch = (changes: Partial<OAuthState>) =>
      this.patchOAuth(id, changes);
    const redirectUrl =
      read().redirectUrl ?? 'http://localhost/api/mcp/oauth/callback';
    const provider: OAuthClientProvider & { authorizationUrl: string | null } =
      {
        authorizationUrl: null,
        redirectUrl,
        clientMetadata: {
          client_name: 'BetterChat',
          redirect_uris: [redirectUrl],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        },
        clientInformation: () => read().clientInformation,
        isClientInformationDynamicallyRegistered: () => true,
        saveClientInformation: (clientInformation) =>
          patch({ clientInformation }),
        tokens: () => read().tokens,
        saveTokens: (tokens) => patch({ tokens }),
        codeVerifier: () => {
          const verifier = read().codeVerifier;
          if (!verifier) throw new Error('Authorization was not started.');
          return verifier;
        },
        saveCodeVerifier: (codeVerifier) => patch({ codeVerifier }),
        state: () => {
          const state = randomUUID();
          patch({ state });
          return state;
        },
        storedState: () => read().state,
        redirectToAuthorization: (url) => {
          provider.authorizationUrl = url.toString();
        },
        invalidateCredentials: (scope) => {
          const current = read();
          if (scope === 'all') return this.saveOAuth(id, { redirectUrl });
          if (scope === 'client') delete current.clientInformation;
          if (scope === 'tokens') delete current.tokens;
          if (scope === 'verifier') delete current.codeVerifier;
          this.saveOAuth(id, current);
        },
      };
    return provider;
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
