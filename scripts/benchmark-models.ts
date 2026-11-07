/** Isolated /models benchmark: pnpm exec tsx scripts/benchmark-models.ts */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.js';

const dataDir = await mkdtemp(join(tmpdir(), 'betterchat-model-bench-'));
const data = Array.from({ length: 1000 }, (_, i) => ({ id: `model-${i}` }));
let close = async () => {};
try {
  const instance = createApp({
    dataDir,
    secureCookies: false,
    modelsDevEnabled: false,
    fetcher: async () => Response.json({ data }),
  });
  close = () => instance.close();
  const origin = 'http://localhost';
  let cookie = '';
  async function request(path: string, body?: unknown) {
    const response = await instance.app.request(origin + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }
  await request('/api/setup', {
    username: 'owner',
    displayName: 'Owner',
    password: 'benchmark-password',
  });
  for (let i = 0; i < 2; i++)
    await request('/api/providers', {
      name: `Provider ${i}`,
      baseUrl: `http://provider-${i}.test/v1`,
    });
  await request('/api/models');
  const samples = [];
  for (let i = 0; i < 25; i++) {
    const start = performance.now();
    await request('/api/models');
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        models: 2000,
        samples: samples.length,
        medianMs: samples[12],
        p95Ms: samples[23],
      },
      null,
      2,
    ),
  );
} finally {
  await close();
  await rm(dataDir, { recursive: true, force: true });
}
