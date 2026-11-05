import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

export const FAKE_MCP_TOKEN = 'Bearer fake-mcp-token';

async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
  return chunks.length
    ? (JSON.parse(Buffer.concat(chunks).toString()) as unknown)
    : undefined;
}

/**
 * A stateless Streamable HTTP MCP server with one `echo` tool. Requests must
 * carry `FAKE_MCP_TOKEN` as their Authorization header.
 */
export async function startFakeMcp(port = 0) {
  const calls: unknown[] = [];
  const listener = createServer(async (request, response) => {
    if (request.headers.authorization !== FAKE_MCP_TOKEN) {
      response.writeHead(401).end();
      return;
    }
    if (request.method !== 'POST') {
      response.writeHead(405).end();
      return;
    }
    const server = new McpServer({ name: 'fake-mcp', version: '1.0.0' });
    server.registerTool(
      'echo',
      {
        description: 'Echoes the given text.',
        inputSchema: { text: z.string() },
      },
      ({ text }) => {
        calls.push({ text });
        return { content: [{ type: 'text', text: `echo: ${text}` }] };
      },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    response.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request, response, await readBody(request));
  });
  await new Promise<void>((resolve) =>
    listener.listen(port, '127.0.0.1', resolve),
  );
  const { port: actual } = listener.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${actual}/mcp`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        listener.closeAllConnections();
        listener.close(() => resolve());
      }),
  };
}
