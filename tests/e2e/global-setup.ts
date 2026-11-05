import { mkdir, writeFile } from 'node:fs/promises';
import { FAKE_MCP_TOKEN } from '../fixtures/fake-mcp.js';
import { FAKE_API_KEY } from '../fixtures/fake-openai.js';

const BASE = 'http://127.0.0.1:4173';
export const OWNER = {
  username: 'owner',
  displayName: 'Owner',
  password: 'owner-password',
};

/**
 * Creates the owner, a provider backed by the fake model server, and an MCP
 * server, then saves the owner's session for every test.
 */
export default async function globalSetup() {
  let cookie = '';
  async function post(path: string, body: unknown) {
    const response = await fetch(`${BASE}/api${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: BASE,
        Cookie: cookie,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(`${path}: ${response.status} ${await response.text()}`);
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
  }

  await post('/setup', OWNER);
  await post('/providers', {
    name: 'Fake',
    baseUrl: 'http://127.0.0.1:4175/v1',
    apiKey: FAKE_API_KEY,
  });
  await post('/mcp/servers', {
    name: 'fake',
    url: 'http://127.0.0.1:4178/mcp',
    headers: { Authorization: FAKE_MCP_TOKEN },
  });

  const name = cookie.slice(0, cookie.indexOf('='));
  const value = cookie.slice(name.length + 1);
  await mkdir('tests/e2e/.auth', { recursive: true });
  await writeFile(
    'tests/e2e/.auth/owner.json',
    JSON.stringify({
      cookies: [
        {
          name,
          value,
          domain: '127.0.0.1',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: false,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    }),
  );
}
