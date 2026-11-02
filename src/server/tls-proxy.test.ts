import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { IncomingMessage } from 'node:http';
import type { Conversation } from '../shared/chat.js';
import { SqliteConversationPersistence } from './chat/persistence.js';
import { serve } from '@hono/node-server';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type Server,
} from 'node:http';
import { createServer, request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { createApp } from './app.js';
import { openDatabase } from './db/database.js';
import { AccountService } from './services/accounts.js';
import { ConversationService } from './spike/conversations.js';

const certificate = readFileSync(
  new URL('../../tests/fixtures/public-url-cert.pem', import.meta.url),
);
const key = readFileSync(
  new URL('../../tests/fixtures/public-url-key.pem', import.meta.url),
);

async function close(server: Server) {
  const closed = new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  server.closeAllConnections();
  await closed;
}

it('authenticates through a trusted TLS terminator without weakening cookie, CSRF or origin policy', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'betterchat-tls-proxy-'));
  const database = openDatabase(directory);
  const barrier = () => {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  };
  const more = barrier();
  const checkpoint = barrier();
  const stopped = barrier();
  const settled = barrier();
  let invocations = 0;
  let generationSignal: AbortSignal | undefined;
  const initial = 'café 🌿';
  const continuation = ' café 🌿'.repeat(2000);
  const persistence = new SqliteConversationPersistence(database.db);
  const service = new ConversationService(
    async function* (_messages, signal) {
      invocations++;
      generationSignal = signal;
      signal.addEventListener('abort', stopped.release, { once: true });
      try {
        yield { type: 'text', text: initial };
        await more.promise;
        if (signal.aborted) return;
        yield { type: 'text', text: continuation };
        checkpoint.release();
        await stopped.promise;
      } finally {
        settled.release();
      }
    },
    120_000,
    persistence,
  );
  const streams: IncomingMessage[] = [];
  let backend: Server | undefined;
  let proxy: ReturnType<typeof createServer> | undefined;
  try {
    const app = createApp({
      serverId: database.serverId,
      accounts: {
        service: new AccountService(database.db),
        setupToken: 'one-time-setup-token-with-32-chars',
        secureCookies: true,
      },
      chat: service,
      allowedOrigins: ['https://frontend.example'],
    });
    backend = serve({
      fetch: app.fetch,
      hostname: '127.0.0.1',
      port: 0,
      createServer: createHttpServer,
    }) as Server;
    if (!backend.listening)
      await new Promise<void>((resolve) => backend!.once('listening', resolve));
    const backendPort = (backend.address() as AddressInfo).port;
    proxy = createServer({ cert: certificate, key }, (incoming, outgoing) => {
      const upstream = httpRequest(
        {
          hostname: '127.0.0.1',
          agent: false,
          port: backendPort,
          path: incoming.url,
          method: incoming.method,
          headers: incoming.headers,
        },
        (response) => {
          outgoing.writeHead(response.statusCode!, response.headers);
          response.pipe(outgoing);
        },
      );
      upstream.on('error', () => outgoing.destroy());
      outgoing.on('close', () => upstream.destroy());
      incoming.pipe(upstream);
    });
    await new Promise<void>((resolve) =>
      proxy!.listen(0, '127.0.0.1', resolve),
    );
    const port = (proxy.address() as AddressInfo).port;
    async function send(
      path: string,
      method = 'GET',
      headers: Record<string, string> = {},
      body?: unknown,
    ) {
      return new Promise<{
        status: number;
        headers: import('node:http').IncomingHttpHeaders;
        body: Record<string, unknown>;
      }>((resolve, reject) => {
        const req = request(
          {
            hostname: 'public.example.com',
            port,
            path: path.startsWith('/') ? path : `/api/v1/auth/${path}`,
            method,
            ca: certificate,
            family: 4,
            lookup: (_hostname, _options, callback) =>
              callback(null, '127.0.0.1', 4),
            headers: {
              ...headers,
              ...(body ? { 'Content-Type': 'application/json' } : {}),
            },
            agent: false,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on('data', (chunk: Buffer) => chunks.push(chunk));
            response.on('error', reject);
            response.on('end', () => {
              try {
                resolve({
                  status: response.statusCode!,
                  headers: response.headers,
                  body: JSON.parse(
                    Buffer.concat(chunks).toString('utf8'),
                  ) as Record<string, unknown>,
                });
              } catch (error) {
                reject(error);
              }
            });
          },
        );
        req.setTimeout(5000, () =>
          req.destroy(new Error('TLS request timed out')),
        );
        req.on('error', reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
    }
    const credentials = {
      username: 'proxy_owner',
      displayName: 'Proxy Owner',
      password: 'a sufficiently long password',
    };
    const setup = await send(
      'setup',
      'POST',
      {},
      { ...credentials, setupToken: 'one-time-setup-token-with-32-chars' },
    );
    expect(setup.status).toBe(200);
    expect(setup.body.sessionToken).toBeUndefined();
    const assertCookie = (response: typeof setup) => {
      const cookie = response.headers['set-cookie']![0]!;
      for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/'])
        expect(cookie).toContain(attribute);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['strict-transport-security']).toBe(
        'max-age=15552000; includeSubDomains',
      );
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      return cookie.split(';')[0]!;
    };
    const cookie = assertCookie(setup);
    expect((await send('me', 'GET', { Cookie: cookie })).status).toBe(200);
    expect((await send('logout', 'POST', { Cookie: cookie })).status).toBe(401);
    expect(
      (
        await send('logout', 'POST', {
          Cookie: cookie,
          'X-CSRF-Token': String(setup.body.csrfToken),
        })
      ).status,
    ).toBe(200);
    expect((await send('me', 'GET', { Cookie: cookie })).status).toBe(401);
    const login = await send('login', 'POST', {}, credentials);
    expect(login.status).toBe(200);
    assertCookie(login);
    expect(login.body.sessionToken).toBeUndefined();
    // The real event API sends current snapshots, not delta replay by Last-Event-ID.
    const headers = {
      Cookie: login.headers['set-cookie']![0]!.split(';')[0]!,
      'X-CSRF-Token': String(login.body.csrfToken),
    };
    const created = await send('/api/v1/chat/conversations', 'POST', headers);
    expect(created.status).toBe(201);
    const id = String(created.body.id);
    const base = `/api/v1/chat/conversations/${id}`;
    const accepted = await send(`${base}/commands`, 'POST', headers, {
      action: 'send',
      text: 'hello',
      revision: created.body.revision,
      requestId: randomUUID(),
    });
    expect(accepted.status).toBe(202);
    async function snapshotStream() {
      return new Promise<{
        response: IncomingMessage;
        snapshot: Promise<Conversation>;
      }>((resolve, reject) => {
        const req = request(
          {
            hostname: 'public.example.com',
            port,
            path: `${base}/events`,
            ca: certificate,
            family: 4,
            agent: false,
            lookup: (_hostname, _options, callback) =>
              callback(null, '127.0.0.1', 4),
            headers,
          },
          (response) => {
            streams.push(response);
            const snapshot = new Promise<Conversation>((done, fail) => {
              const decoder = new StringDecoder('utf8');
              let text = '';
              response.on('data', (chunk: Buffer) => {
                // Deliberately split native Buffer chunks inside multibyte codepoints.
                for (let offset = 0; offset < chunk.length; offset += 7)
                  text += decoder.write(chunk.subarray(offset, offset + 7));
                const frame = text.split('\n\n')[0]!;
                const data = frame
                  .split('\n')
                  .find((line) => line.startsWith('data:'));
                if (text.includes('\n\n') && data) {
                  try {
                    done(JSON.parse(data.slice(5)) as Conversation);
                  } catch (error) {
                    fail(error);
                  }
                }
              });
              response.on('error', fail);
              response.on('end', () =>
                fail(new Error('SSE ended before snapshot')),
              );
            });
            resolve({ response, snapshot });
          },
        );
        req.setTimeout(5000, () => req.destroy(new Error('SSE deadline')));
        req.on('error', reject);
        req.end();
      });
    }
    const first = await snapshotStream();
    expect(first.response.statusCode).toBe(200);
    expect(first.response.headers['content-type']).toContain(
      'text/event-stream',
    );
    const firstSnapshot = await first.snapshot;
    expect(firstSnapshot.messages.at(-1)?.text).toBe(initial);
    expect(firstSnapshot.run?.status).toBe('running');
    // This assertion happens before releasing the provider: buffering would deadlock.
    first.response.destroy();
    expect(generationSignal?.aborted).toBe(false);
    more.release();
    await checkpoint.promise;
    const owner = (login.body.user as { id: string }).id;
    expect(persistence.load(owner, id)?.messages.at(-1)?.text).toBe(
      initial + continuation,
    );
    const reconnected = await snapshotStream();
    const resumed = await reconnected.snapshot;
    expect(resumed.messages.at(-1)?.text).toBe(initial + continuation);
    expect(resumed.run?.status).toBe('running');
    expect(generationSignal?.aborted).toBe(false);
    expect(invocations).toBe(1);
    const stop = await send(`${base}/stop`, 'POST', headers, {
      runId: resumed.run!.id,
    });
    expect(stop.status).toBe(200);
    await settled.promise;
    expect(generationSignal?.aborted).toBe(true);
    expect(persistence.load(owner, id)?.run?.status).toBe('cancelled');
    const terminal = await send(base, 'GET', headers);
    expect(terminal.status).toBe(200);
    expect((terminal.body.run as { status: string }).status).toBe('cancelled');
    expect(invocations).toBe(1);
    const allowed = await send(
      'login',
      'POST',
      { Origin: 'https://frontend.example' },
      credentials,
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers['access-control-allow-origin']).toBe(
      'https://frontend.example',
    );
    expect(allowed.headers['access-control-allow-credentials']).toBeUndefined();
    expect(allowed.body.sessionToken).toEqual(expect.any(String));
    expect(
      (
        await send('me', 'GET', {
          Authorization: `Bearer ${String(allowed.body.sessionToken)}`,
        })
      ).status,
    ).toBe(200);
    const evil = await send(
      'login',
      'POST',
      { Origin: 'https://evil.example' },
      credentials,
    );
    expect(evil.status).toBe(200);
    expect(evil.body.sessionToken).toBeUndefined();
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    expect(evil.headers['access-control-allow-credentials']).toBeUndefined();
  } finally {
    more.release();
    stopped.release();
    for (const stream of streams) stream.destroy();
    if (proxy) await close(proxy);
    if (backend) await close(backend);
    service.close();
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 15000);
