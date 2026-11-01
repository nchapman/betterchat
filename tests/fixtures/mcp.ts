import { createServer } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import {
  McpServer,
  ResourceTemplate,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export interface McpFixtureOptions {
  templateListHold?: { started: () => void; release: Promise<void> };
  templateListFailure?: 'http500' | 'malformed' | 'null';
}

export async function startMcpFixture(
  port = 0,
  secret = 'Bearer fixture-mcp-secret',
  options: McpFixtureOptions = {},
) {
  const requests: string[] = [];
  const calls: { name: string; arguments: unknown }[] = [];
  let release!: () => void;
  let started!: () => void;
  const controlled = new Promise<void>((resolve) => {
    release = resolve;
  });
  const controlledStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const servers = new Set<McpServer>();
  const listener = createServer(async (req, res) => {
    if (req.headers.authorization !== secret) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let body;
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      res.writeHead(400).end();
      return;
    }
    requests.push(body.method);
    if (
      body.method === 'resources/templates/list' &&
      options.templateListHold
    ) {
      options.templateListHold.started();
      await options.templateListHold.release;
    }
    if (
      body.method === 'resources/templates/list' &&
      options.templateListFailure
    ) {
      if (options.templateListFailure === 'http500') {
        res.writeHead(500).end('Template listing unavailable');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result:
              options.templateListFailure === 'null'
                ? null
                : { resourceTemplates: 'invalid' },
          }),
        );
      }
      return;
    }
    const server = new McpServer({ name: 'fixture-mcp', version: '1.0.0' });
    servers.add(server);
    const disconnected = new AbortController();
    server.registerTool(
      'fixture_sum',
      { inputSchema: { a: z.number(), b: z.number() } },
      async (args) => {
        calls.push({ name: 'fixture_sum', arguments: args });
        return {
          content: [{ type: 'text', text: `Fixture sum: ${args.a + args.b}` }],
        };
      },
    );
    server.registerTool(
      'fixture_delay',
      { inputSchema: {} },
      async (_args, extra) => {
        calls.push({ name: 'fixture_delay', arguments: {} });
        await setTimeout(30000, undefined, {
          signal: AbortSignal.any([extra.signal, disconnected.signal]),
        });
        return { content: [{ type: 'text', text: 'Delayed result' }] };
      },
    );
    server.registerTool(
      'fixture_controlled',
      { inputSchema: { fail: z.boolean() } },
      async ({ fail }) => {
        calls.push({ name: 'fixture_controlled', arguments: { fail } });
        started();
        await controlled;
        return {
          isError: fail,
          content: [{ type: 'text', text: 'Controlled result' }],
        };
      },
    );
    server.registerTool(
      'fixture_structured',
      { inputSchema: { large: z.boolean() } },
      async ({ large }) => ({
        content: [{ type: 'text', text: 'Structured result' }],
        structuredContent: {
          credential: secret,
          value: large ? 'x'.repeat(20000) : 42,
        },
      }),
    );
    server.registerTool('fixture_large', { inputSchema: {} }, async () => ({
      content: [{ type: 'text', text: 'x'.repeat(20000) }],
    }));
    server.registerTool('fixture_oversize', { inputSchema: {} }, async () => ({
      content: [{ type: 'text', text: 'x'.repeat(300000) }],
    }));
    server.registerTool('fixture_image', { inputSchema: {} }, async () => ({
      content: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }],
    }));
    server.registerTool('fixture_error', { inputSchema: {} }, async () => ({
      isError: true,
      content: [
        {
          type: 'text',
          text: 'Bearer fixture-mcp-secret private upstream error',
        },
      ],
    }));
    server.registerResource(
      'Project budget',
      new ResourceTemplate('notes://projects/{project}/budget', {
        list: undefined,
      }),
      {},
      async (uri, variables) => {
        const project =
          typeof variables.project === 'string'
            ? decodeURIComponent(variables.project)
            : variables.project;
        if (
          typeof project !== 'string' ||
          uri.href !== `notes://projects/${encodeURIComponent(project)}/budget`
        )
          throw new Error('Unexpected template read URI');
        calls.push({
          name: 'Project budget',
          arguments: { uri: uri.href, project },
        });
        return {
          contents: [
            {
              uri: uri.href,
              text: `Project ${project} budget 137 approval TEMPLATE_${project.toUpperCase()}`,
            },
          ],
        };
      },
    );
    server.registerResource('policy', 'fixture://policy', {}, async (uri) => {
      calls.push({ name: 'policy', arguments: {} });
      return {
        contents: [
          { uri: uri.href, text: 'Fixture travel budget is 72 credits.' },
        ],
      };
    });
    server.registerPrompt(
      'fixture_brief',
      { argsSchema: { topic: z.string() } },
      async (args) => {
        calls.push({ name: 'fixture_brief', arguments: args });
        return {
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Summarize ${args.topic} using supplied evidence.`,
              },
            },
          ],
        };
      },
    );
    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    res.on('close', () => {
      disconnected.abort();
      servers.delete(server);
      void server.close();
    });
    try {
      await server.connect(
        transport as import('@modelcontextprotocol/sdk/shared/transport.js').Transport,
      );
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(port, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (!address || typeof address === 'string')
    throw new Error('Fixture listener unavailable');
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    calls,
    requests,
    controlledStarted,
    release,
    close: async () => {
      await Promise.all([...servers].map((s) => s.close()));
      listener.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        listener.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
