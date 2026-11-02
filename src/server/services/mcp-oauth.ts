import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  discoverOAuthProtectedResourceMetadata,
  discoverAuthorizationServerMetadata,
  registerClient,
  startAuthorization,
  exchangeAuthorization,
  refreshAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import {
  InvalidGrantError,
  InvalidClientError,
  UnauthorizedClientError,
  UnsupportedGrantTypeError,
  InvalidScopeError,
  AccessDeniedError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { mcpOAuthGrants, users } from '../db/schema.js';
import type { mcpConnections } from '../db/schema.js';
import type { openDatabase } from '../db/database.js';
import type { SecretBox } from './secret-box.js';
import { McpError } from './mcp.js';
type Connection = typeof mcpConnections.$inferSelect;
type Metadata = NonNullable<
  Awaited<ReturnType<typeof discoverAuthorizationServerMetadata>>
>;
type ClientInfo = Awaited<ReturnType<typeof registerClient>>;
type Tokens = Awaited<ReturnType<typeof exchangeAuthorization>>;
type Binding = {
  metadata: Metadata;
  client: ClientInfo;
  redirectUri: string;
  resource: string;
  tokens?: Tokens;
};
type Flow = Binding & {
  owner: string;
  id: string;
  hash: string;
  generation: number;
  version: string;
  expires: number;
  verifier: string;
};
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
// Keep this marker independent of McpError to avoid the mcp.ts import cycle.
class InvalidOAuthTokensError extends Error {
  constructor() {
    super('Invalid OAuth token response.');
  }
}
// Validate issuer-controlled tokens once, before either persistence or use.
function validateTokens(tokens: Tokens): Tokens {
  const invalid = () => {
    throw new InvalidOAuthTokensError();
  };
  if (
    !tokens.access_token ||
    tokens.access_token.length > 8000 ||
    !/^[A-Za-z0-9\-._~+/]+=*$/.test(tokens.access_token) ||
    !/^Bearer$/i.test(tokens.token_type)
  )
    invalid();
  if (
    tokens.refresh_token !== undefined &&
    (!tokens.refresh_token ||
      tokens.refresh_token.length > 8000 ||
      Array.from(tokens.refresh_token).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
      ))
  )
    invalid();
  if (tokens.expires_in !== undefined) {
    const deadline = Date.now() + tokens.expires_in * 1000;
    // Fractional seconds are supported; only representable Date deadlines are allowed.
    if (
      !Number.isFinite(tokens.expires_in) ||
      tokens.expires_in <= 0 ||
      !Number.isFinite(deadline) ||
      Math.abs(deadline) > 8.64e15
    )
      invalid();
  }
  if (tokens.scope !== undefined) {
    const scopes = tokens.scope.split(' ').filter(Boolean);
    if (
      scopes.length > 20 ||
      scopes.some(
        (scope) =>
          scope.length > 128 || !/^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope),
      )
    )
      invalid();
  }
  return { ...tokens, token_type: 'Bearer' };
}
export class McpOAuth {
  private flows = new Map<string, Flow>();
  private starts = new Map<string, number[]>();
  private closed = false;
  close() {
    this.closed = true;
    this.flows.clear();
    this.starts.clear();
  }
  invalidateConnection(id: string) {
    for (const [key, flow] of this.flows)
      if (flow.id === id) this.flows.delete(key);
  }
  private busy = new Set<string>();
  private refreshing = new Map<string, Promise<Tokens>>();
  constructor(
    private db: ReturnType<typeof openDatabase>['db'],
    private secrets: SecretBox,
    private connection: (owner: string, id: string) => Connection,
    private fetcher: typeof fetch,
  ) {}
  private row(owner: string, id: string) {
    this.prune();
    if (this.closed) throw new McpError(503, 'OAuth service closed.');
    const row = this.connection(owner, id);
    const user = this.db.select().from(users).where(eq(users.id, owner)).get();
    if (!user || user.disabledAt !== null || user.mustChangePassword)
      throw new McpError(403, 'Account unavailable.');
    if (!row.enabled || row.authType !== 'oauth')
      throw new McpError(409, 'OAuth connection unavailable.');
    return row;
  }
  private grant(owner: string, id: string) {
    return this.db
      .select()
      .from(mcpOAuthGrants)
      .where(
        and(
          eq(mcpOAuthGrants.ownerId, owner),
          eq(mcpOAuthGrants.connectionId, id),
        ),
      )
      .get();
  }
  private prune() {
    const now = Date.now();
    for (const [k, v] of this.flows) if (v.expires <= now) this.flows.delete(k);
    for (const [k, v] of this.starts) {
      const live = v.filter((t) => now - t < 60000);
      if (live.length) this.starts.set(k, live);
      else this.starts.delete(k);
    }
  }
  private async operation<T>(
    owner: string,
    signal: AbortSignal,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    this.prune();
    if (this.busy.has(owner) || this.busy.size >= 4)
      throw new McpError(429, 'OAuth operation already active.');
    this.busy.add(owner);
    try {
      return await fn(AbortSignal.any([signal, AbortSignal.timeout(20000)]));
    } catch (e) {
      if (e instanceof McpError) throw e;
      if (e instanceof InvalidOAuthTokensError)
        throw new McpError(502, e.message);
      throw new McpError(
        502,
        'OAuth operation failed; explicitly retry the operation. If it continues to fail, reconnect OAuth.',
      );
    } finally {
      this.busy.delete(owner);
    }
  }
  private fetch(origin: string, signal: AbortSignal): typeof fetch {
    return async (input, init) => {
      const u = new URL(input instanceof Request ? input.url : String(input));
      if (
        u.origin !== origin ||
        u.username ||
        u.password ||
        u.hash ||
        !(
          u.protocol === 'https:' ||
          (u.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
        )
      )
        throw new McpError(400, 'Unsupported OAuth endpoint origin.');
      const response = await this.fetcher(input, {
        ...init,
        redirect: 'error',
        signal,
      });
      const reader = response.body?.getReader();
      const parts: Uint8Array[] = [];
      let size = 0;
      if (reader) {
        try {
          while (true) {
            const n = await reader.read();
            if (n.done) break;
            size += n.value.length;
            if (size > 262144)
              throw new McpError(502, 'OAuth response too large.');
            parts.push(n.value);
          }
        } finally {
          await reader.cancel();
        }
      }
      return new Response(Buffer.concat(parts), {
        status: response.status,
        headers: response.headers,
      });
    };
  }
  invalidate(owner: string, id: string) {
    for (const [k, f] of this.flows)
      if (f.owner === owner && f.id === id) this.flows.delete(k);
    const row = this.connection(owner, id);
    this.db
      .insert(mcpOAuthGrants)
      .values({
        ownerId: owner,
        connectionId: id,
        authGeneration: row.authGeneration,
        grantVersion: randomUUID(),
        sealed: '',
        expiresAt: null,
      })
      .onConflictDoUpdate({
        target: [mcpOAuthGrants.connectionId, mcpOAuthGrants.ownerId],
        set: {
          grantVersion: randomUUID(),
          sealed: '',
          expiresAt: null,
          authGeneration: row.authGeneration,
        },
      })
      .run();
  }
  async disconnect(owner: string, id: string, signal: AbortSignal) {
    this.row(owner, id);
    const grant = this.grant(owner, id);
    this.invalidate(owner, id);
    let binding: Binding | undefined;
    try {
      if (grant?.sealed)
        binding = JSON.parse(
          this.secrets.open(grant.sealed, `oauth:${id}:${owner}`),
        ) as Binding;
    } catch {
      // A corrupt or undecryptable grant cannot prevent local revocation.
      return { authorized: false, scopes: [] as string[] };
    }
    if (
      binding &&
      'revocation_endpoint' in binding.metadata &&
      typeof binding.metadata.revocation_endpoint === 'string'
    ) {
      try {
        const endpoint = binding.metadata.revocation_endpoint;
        await this.operation(owner, signal, async (signal) => {
          const fetchFn = this.fetch(
            new URL(binding.metadata.issuer).origin,
            signal,
          );
          for (const token of [
            binding.tokens?.refresh_token,
            binding.tokens?.access_token,
          ])
            if (token)
              await fetchFn(endpoint, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: new URLSearchParams({
                  token,
                  client_id: binding.client.client_id,
                }),
              });
        });
      } catch {
        /* Local invalidation succeeds even if remote revocation is unavailable. */
      }
    }
    return { authorized: false, scopes: [] as string[] };
  }
  status(owner: string, id: string) {
    const row = this.row(owner, id);
    const g = this.grant(owner, id);
    if (!g?.sealed || g.authGeneration !== row.authGeneration)
      return { authorized: false, scopes: [] as string[] };
    const b = this.secrets.open(g.sealed, `oauth:${id}:${owner}`);
    const binding = JSON.parse(b) as Binding;
    return {
      authorized: true,
      ...(g.expiresAt
        ? { expiresAt: new Date(g.expiresAt).toISOString() }
        : {}),
      scopes:
        binding.tokens?.scope?.split(' ').filter(Boolean) ??
        (JSON.parse(row.oauthScopes) as string[]),
    };
  }
  async start(
    owner: string,
    token: string,
    id: string,
    redirectUri: string,
    signal: AbortSignal,
    validate: () => void,
  ) {
    return this.operation(owner, signal, async (signal) => {
      const row = this.row(owner, id);
      const history = this.starts.get(owner) ?? [];
      if (
        history.length >= 12 ||
        (this.starts.size >= 200 && !this.starts.has(owner))
      )
        throw new McpError(429, 'OAuth start limit reached.');
      history.push(Date.now());
      this.starts.set(owner, history);
      this.invalidate(owner, id);
      if (this.flows.size >= 200)
        throw new McpError(429, 'OAuth flow limit reached.');
      const version = this.grant(owner, id)!.grantVersion;
      const resource = new URL(row.url).href;
      const protectedMetadata = await discoverOAuthProtectedResourceMetadata(
        resource,
        undefined,
        this.fetch(new URL(resource).origin, signal),
      );
      if (
        protectedMetadata.resource !== resource ||
        !protectedMetadata.authorization_servers?.includes(row.oauthIssuer)
      )
        throw new McpError(
          400,
          'OAuth issuer or resource does not match trusted configuration.',
        );
      const fetchFn = this.fetch(new URL(row.oauthIssuer).origin, signal);
      const metadata = await discoverAuthorizationServerMetadata(
        row.oauthIssuer,
        { fetchFn },
      );
      if (!metadata || metadata.issuer !== row.oauthIssuer)
        throw new McpError(400, 'OAuth issuer mismatch.');
      for (const endpoint of [
        metadata.authorization_endpoint,
        metadata.token_endpoint,
        metadata.registration_endpoint,
        'revocation_endpoint' in metadata
          ? metadata.revocation_endpoint
          : undefined,
      ])
        if (endpoint) {
          const u = new URL(endpoint);
          if (
            u.origin !== new URL(row.oauthIssuer).origin ||
            u.username ||
            u.password ||
            u.hash ||
            !(
              u.protocol === 'https:' ||
              (u.protocol === 'http:' &&
                ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
            )
          )
            throw new McpError(
              400,
              'Distinct OAuth endpoint origins are unsupported.',
            );
        }
      if (!metadata.registration_endpoint)
        throw new McpError(400, 'OAuth requires dynamic client registration.');
      const scope = (JSON.parse(row.oauthScopes) as string[]).join(' ');
      const client = await registerClient(row.oauthIssuer, {
        metadata,
        clientMetadata: {
          redirect_uris: [redirectUri],
          client_name: 'BetterChat',
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        },
        scope,
        fetchFn,
      });
      const state = randomBytes(32).toString('hex');
      const auth = await startAuthorization(row.oauthIssuer, {
        metadata,
        clientInformation: client,
        redirectUrl: redirectUri,
        scope,
        state,
        resource,
      });
      validate();
      const current = this.row(owner, id);
      if (
        current.authGeneration !== row.authGeneration ||
        this.grant(owner, id)?.grantVersion !== version
      )
        throw new McpError(409, 'OAuth configuration changed.');
      const expires = Date.now() + 600000;
      this.flows.set(state, {
        owner,
        id,
        hash: hash(token),
        generation: row.authGeneration,
        version,
        expires,
        verifier: auth.codeVerifier,
        metadata,
        client,
        redirectUri,
        resource,
      });
      return {
        state,
        authorizationUrl: auth.authorizationUrl.href,
        expiresAt: new Date(expires).toISOString(),
      };
    });
  }
  private write(
    owner: string,
    id: string,
    generation: number,
    version: string,
    binding: Binding,
    validate: () => void,
  ) {
    this.db.transaction(() => {
      validate();
      const row = this.row(owner, id);
      const g = this.grant(owner, id);
      if (row.authGeneration !== generation || g?.grantVersion !== version)
        throw new McpError(409, 'OAuth authorization changed.');
      this.db
        .update(mcpOAuthGrants)
        .set({
          sealed: this.secrets.seal(
            JSON.stringify(binding),
            `oauth:${id}:${owner}`,
          ),
          expiresAt:
            binding.tokens?.expires_in !== undefined
              ? Date.now() + binding.tokens.expires_in * 1000
              : null,
        })
        .where(
          and(
            eq(mcpOAuthGrants.ownerId, owner),
            eq(mcpOAuthGrants.connectionId, id),
            eq(mcpOAuthGrants.grantVersion, version),
          ),
        )
        .run();
    });
  }
  async complete(
    owner: string,
    token: string,
    id: string,
    state: string,
    code: string,
    signal: AbortSignal,
    validate: () => void,
  ) {
    return this.operation(owner, signal, async (signal) => {
      const row = this.row(owner, id);
      const f = this.flows.get(state);
      if (!f || f.owner !== owner || f.id !== id || f.hash !== hash(token))
        throw new McpError(
          400,
          'Invalid or expired OAuth state. Restart authorization after a server restart.',
        );
      this.flows.delete(state);
      if (
        row.authGeneration !== f.generation ||
        this.grant(owner, id)?.grantVersion !== f.version
      )
        throw new McpError(409, 'OAuth authorization changed.');
      const tokens = validateTokens(
        await exchangeAuthorization(row.oauthIssuer, {
          metadata: f.metadata,
          clientInformation: f.client,
          authorizationCode: code,
          codeVerifier: f.verifier,
          redirectUri: f.redirectUri,
          resource: f.resource,
          fetchFn: this.fetch(new URL(row.oauthIssuer).origin, signal),
        }),
      );
      this.write(
        owner,
        id,
        f.generation,
        f.version,
        {
          metadata: f.metadata,
          client: f.client,
          redirectUri: f.redirectUri,
          resource: f.resource,
          tokens,
        },
        validate,
      );
      return this.status(owner, id);
    });
  }
  rejectCredentials(owner: string, id: string, accessToken: string) {
    const g = this.grant(owner, id);
    if (g?.sealed) {
      const b = JSON.parse(
        this.secrets.open(g.sealed, `oauth:${id}:${owner}`),
      ) as Binding;
      if (b.tokens?.access_token === accessToken) this.invalidate(owner, id);
    }
  }
  async credentials(
    owner: string,
    id: string,
    signal: AbortSignal,
  ): Promise<Tokens> {
    const row = this.row(owner, id);
    const g = this.grant(owner, id);
    if (!g?.sealed || g.authGeneration !== row.authGeneration)
      throw new McpError(
        409,
        'Connect OAuth before using this MCP connection.',
      );
    const b = JSON.parse(
      this.secrets.open(g.sealed, `oauth:${id}:${owner}`),
    ) as Binding;
    if (g.expiresAt && g.expiresAt <= Date.now() + 30000) {
      const key = `${id}:${owner}:${g.grantVersion}`;
      const pending = this.refreshing.get(key);
      if (pending) return pending;
      const refresh = this.operation(owner, signal, async (signal) => {
        try {
          if (!b.tokens?.refresh_token) throw new InvalidOAuthTokensError();
          const tokens = validateTokens(
            await refreshAuthorization(row.oauthIssuer, {
              metadata: b.metadata,
              clientInformation: b.client,
              refreshToken: b.tokens.refresh_token,
              resource: b.resource,
              fetchFn: this.fetch(new URL(row.oauthIssuer).origin, signal),
            }),
          );
          this.write(
            owner,
            id,
            row.authGeneration,
            g.grantVersion,
            { ...b, tokens },
            () => {},
          );
          return tokens;
        } catch (e) {
          if (
            !signal.aborted &&
            (e instanceof InvalidOAuthTokensError ||
              e instanceof InvalidGrantError ||
              e instanceof InvalidClientError ||
              e instanceof UnauthorizedClientError ||
              e instanceof UnsupportedGrantTypeError ||
              e instanceof InvalidScopeError ||
              e instanceof AccessDeniedError) &&
            this.grant(owner, id)?.grantVersion === g.grantVersion
          )
            this.invalidate(owner, id);
          throw e;
        }
      });
      this.refreshing.set(key, refresh);
      try {
        return await refresh;
      } finally {
        this.refreshing.delete(key);
      }
    }
    return b.tokens!;
  }
}
