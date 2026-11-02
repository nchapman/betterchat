import { startMcpOAuthFixture } from './mcp-oauth.js';
const fixture = await startMcpOAuthFixture(4188);
console.info(`MCP OAuth fixture: ${fixture.url}`);
async function shutdown() {
  await fixture.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
