import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

// Backend test contract: startMcpOAuthFixture(port?, options?) returns url (/mcp),
// issuer (origin), authorize({authorizationUrl, subject?}), calls, tokens, close.
// holdExchange/holdRefresh: { started(): void, release: Promise<void> }.
export interface OAuthFixtureOptions {
  tokenLifetimeSeconds?: number;
  holdExchange?: { started: () => void; release: Promise<void> };
  holdRefresh?: { started: () => void; release: Promise<void> };
  protectedResourceMetadata?: Record<string, unknown>;
  authorizationServerMetadata?: Record<string, unknown>;
}
interface Grant {
  clientId: string;
  resource: string;
  subject: string;
}
interface Token extends Grant {
  kind: 'access' | 'refresh';
  expiresAt: number;
  revoked: boolean;
}
export async function startMcpOAuthFixture(
  port = 0,
  options: OAuthFixtureOptions = {},
) {
  const calls: {
    name: string;
    subject?: string;
    clientId?: string;
    resource?: string;
  }[] = [];
  const tokens = new Map<string, Token>();
  const clients = new Map<string, string[]>();
  const codes = new Map<
    string,
    Grant & { redirectUri: string; challenge: string }
  >();
  const servers = new Set<McpServer>();
  let issuer = '';
  let url = '';
  const listener = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => {
      res
        .writeHead(status, {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        })
        .end(JSON.stringify(body));
    };
    try {
      const target = new URL(req.url!, issuer);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString();
      const form = new URLSearchParams(raw);
      const error = () => json(400, { error: 'invalid_grant' });
      if (
        target.pathname === '/.well-known/oauth-protected-resource/mcp' ||
        target.pathname === '/.well-known/oauth-protected-resource'
      ) {
        json(200, {
          resource: url,
          authorization_servers: [issuer],
          scopes_supported: ['mcp:read'],
          ...options.protectedResourceMetadata,
        });
        return;
      }
      if (target.pathname === '/.well-known/oauth-authorization-server') {
        json(200, {
          issuer,
          authorization_endpoint: issuer + '/authorize',
          token_endpoint: issuer + '/token',
          registration_endpoint: issuer + '/register',
          revocation_endpoint: issuer + '/revoke',
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          ...options.authorizationServerMetadata,
        });
        return;
      }
      if (target.pathname === '/register' && req.method === 'POST') {
        const data = JSON.parse(raw);
        if (
          data.token_endpoint_auth_method !== 'none' ||
          !Array.isArray(data.redirect_uris) ||
          !data.redirect_uris.length ||
          !data.redirect_uris.every((uri: string) => {
            const u = new URL(uri);
            return (
              u.protocol === 'http:' &&
              ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) &&
              !u.hash &&
              !u.username &&
              !u.password
            );
          }) ||
          JSON.stringify(data.grant_types) !==
            JSON.stringify(['authorization_code', 'refresh_token']) ||
          JSON.stringify(data.response_types) !== JSON.stringify(['code'])
        ) {
          json(400, { error: 'invalid_client_metadata' });
          return;
        }
        const clientId = randomUUID();
        clients.set(clientId, data.redirect_uris);
        json(201, { ...data, client_id: clientId });
        return;
      }
      if (target.pathname === '/authorize') {
        const p = req.method === 'POST' ? form : target.searchParams;
        const clientId = p.get('client_id') ?? '';
        const redirectUri = p.get('redirect_uri') ?? '';
        if (
          !clients.get(clientId)?.includes(redirectUri) ||
          p.get('resource') !== url ||
          p.get('response_type') !== 'code' ||
          p.get('code_challenge_method') !== 'S256' ||
          !/^[A-Za-z0-9_-]{43}$/.test(p.get('code_challenge') ?? '') ||
          !p.get('state') ||
          p.get('scope') !== 'mcp:read'
        ) {
          error();
          return;
        }
        if (req.method === 'GET') {
          const escape = (s: string) =>
            s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
          res.writeHead(200, { 'Content-Type': 'text/html' }).end(
            `<form method="post" action="/authorize">${Array.from(p)
              .map(
                ([k, v]) =>
                  `<input type="hidden" name="${escape(k)}" value="${escape(v)}">`,
              )
              .join(
                '',
              )}<label>Subject <input name="subject" value="fixture-user"></label><button name="decision" value="approve">Approve fixture access</button><button name="decision" value="deny">Deny fixture access</button></form>`,
          );
          return;
        }
        const redirect = new URL(redirectUri);
        redirect.searchParams.set('mcp_oauth_callback', '1');
        redirect.searchParams.set('state', p.get('state')!);
        if (p.get('decision') !== 'approve')
          redirect.searchParams.set('error', 'access_denied');
        else {
          const code = randomUUID();
          codes.set(code, {
            clientId,
            resource: url,
            subject: p.get('subject') || 'fixture-user',
            redirectUri,
            challenge: p.get('code_challenge')!,
          });
          redirect.searchParams.set('code', code);
        }
        res.writeHead(302, { Location: redirect.href }).end();
        return;
      }
      if (target.pathname === '/token' && req.method === 'POST') {
        const clientId = form.get('client_id') ?? '';
        const resource = form.get('resource') ?? '';
        let grant: Grant | undefined;
        const refresh = form.get('grant_type') === 'refresh_token';
        const hold = refresh ? options.holdRefresh : options.holdExchange;
        calls.push({
          name: refresh ? 'refresh' : 'exchange',
          clientId,
          resource,
        });
        if (hold) {
          hold.started();
          await hold.release;
        }
        if (refresh) {
          const token = tokens.get(form.get('refresh_token') ?? '');
          if (
            token?.kind === 'refresh' &&
            !token.revoked &&
            token.clientId === clientId &&
            token.resource === resource &&
            token.expiresAt > Date.now()
          ) {
            grant = token;
            token.revoked = true;
          }
        } else if (form.get('grant_type') === 'authorization_code') {
          const code = form.get('code') ?? '';
          const stored = codes.get(code);
          if (
            stored &&
            stored.clientId === clientId &&
            stored.resource === resource &&
            stored.redirectUri === form.get('redirect_uri') &&
            /^[A-Za-z0-9._~-]{43,128}$/.test(form.get('code_verifier') ?? '') &&
            createHash('sha256')
              .update(form.get('code_verifier')!)
              .digest('base64url') === stored.challenge
          ) {
            grant = stored;
            codes.delete(code);
          }
        }
        if (!grant) {
          error();
          return;
        }
        const lifetime = options.tokenLifetimeSeconds ?? 300;
        const access = randomUUID();
        const refreshToken = randomUUID();
        tokens.set(access, {
          ...grant,
          kind: 'access',
          expiresAt: Date.now() + lifetime * 1000,
          revoked: false,
        });
        tokens.set(refreshToken, {
          ...grant,
          kind: 'refresh',
          expiresAt: Date.now() + 86400000,
          revoked: false,
        });
        json(200, {
          access_token: access,
          refresh_token: refreshToken,
          expires_in: lifetime,
          token_type: 'Bearer',
          scope: 'mcp:read',
        });
        return;
      }
      if (target.pathname === '/revoke' && req.method === 'POST') {
        const token = tokens.get(form.get('token') ?? '');
        if (token && token.clientId === form.get('client_id'))
          token.revoked = true;
        json(200, {});
        return;
      }
      if (target.pathname === '/mcp') {
        const token = tokens.get(
          req.headers.authorization?.replace(/^Bearer /, '') ?? '',
        );
        if (
          !req.headers.authorization?.startsWith('Bearer ') ||
          !token ||
          token.kind !== 'access' ||
          token.revoked ||
          token.expiresAt <= Date.now() ||
          token.resource !== url
        ) {
          res
            .writeHead(401, {
              'WWW-Authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"`,
            })
            .end();
          return;
        }
        if (req.method !== 'POST') {
          res.writeHead(405).end();
          return;
        }
        const server = new McpServer({
          name: 'oauth-fixture',
          version: '1.0.0',
        });
        servers.add(server);
        server.registerTool(
          'oauth_identity',
          { inputSchema: {}, annotations: { readOnlyHint: true } },
          async () => {
            calls.push({
              name: 'oauth_identity',
              subject: token.subject,
              clientId: token.clientId,
              resource: token.resource,
            });
            return {
              content: [
                {
                  type: 'text',
                  text: `OAuth fixture subject ${token.subject} budget 149 code OAUTH_IRIS`,
                },
              ],
            };
          },
        );
        const transport = new StreamableHTTPServerTransport({
          enableJsonResponse: true,
        });
        res.on('close', () => {
          void transport.close();
          void server.close();
          servers.delete(server);
        });
        await server.connect(
          transport as import('@modelcontextprotocol/sdk/shared/transport.js').Transport,
        );
        await transport.handleRequest(req, res, JSON.parse(raw));
        return;
      }
      json(404, { error: 'not_found' });
    } catch {
      if (!res.headersSent) json(400, { error: 'invalid_request' });
      else res.end();
    }
  });
  await new Promise<void>((resolve) =>
    listener.listen(port, '127.0.0.1', resolve),
  );
  const address = listener.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing fixture address');
  issuer = `http://127.0.0.1:${address.port}`;
  url = issuer + '/mcp';
  return {
    url,
    issuer,
    calls,
    tokens,
    async authorize({
      authorizationUrl,
      subject = 'fixture-user',
    }: {
      authorizationUrl: string;
      subject?: string;
    }) {
      const target = new URL(authorizationUrl);
      if (target.origin !== issuer || target.pathname !== '/authorize')
        throw new Error('Not a fixture authorization URL');
      const page = await fetch(target, { redirect: 'manual' });
      if (!page.ok) throw new Error('Invalid fixture authorization request');
      await page.text();
      const body = new URLSearchParams(target.search);
      body.set('subject', subject);
      body.set('decision', 'approve');
      const response = await fetch(target, {
        method: 'POST',
        body,
        redirect: 'manual',
      });
      const location = response.headers.get('location');
      if (!location) throw new Error('Missing authorization redirect');
      const callback = new URL(location);
      return {
        code: callback.searchParams.get('code')!,
        state: callback.searchParams.get('state')!,
      };
    },
    async close() {
      await Promise.all([...servers].map((server) => server.close()));
      listener.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        listener.close((err) => (err ? reject(err) : resolve())),
      );
    },
  };
}
