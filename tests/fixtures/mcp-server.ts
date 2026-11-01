import { startMcpFixture } from './mcp.js';
const fixture = await startMcpFixture(4178);
console.info(`MCP protocol fixture: ${fixture.url}`);
async function shutdown() {
  await fixture.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
