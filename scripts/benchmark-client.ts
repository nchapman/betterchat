/** Production browser benchmark with isolated data and a fake provider.
 * Run after `pnpm build`: pnpm exec tsx scripts/benchmark-client.ts
 * Timings are medians of five fresh browser contexts, at 4x CPU slowdown.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { chromium } from '@playwright/test';
import { createApp } from '../src/server/app.js';
import { serveClient } from '../src/server/static.js';
import {
  startFakeOpenAI,
  FAKE_API_KEY,
} from '../tests/fixtures/fake-openai.js';
import type { ModelList } from '../src/shared/api.js';

const directory = await mkdtemp(join(tmpdir(), 'betterchat-bench-'));
let fake: Awaited<ReturnType<typeof startFakeOpenAI>> | undefined;
let instance: ReturnType<typeof createApp> | undefined;
let server: ReturnType<typeof serve> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  fake = await startFakeOpenAI();
  instance = createApp({
    dataDir: directory,
    secureCookies: false,
    modelsDevEnabled: false,
  });
  serveClient(instance.app, resolve('dist/client'));
  server = serve({
    fetch: instance.app.fetch,
    hostname: '127.0.0.1',
    port: 0,
  });
  await new Promise<void>((resolve, reject) => {
    server!.once('listening', resolve);
    server!.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing server address');
  const base = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
  const setup = await browser.newContext({ baseURL: base });
  const post = async (path: string, data: unknown) => {
    const response = await setup.request.post(path, {
      headers: { Origin: base },
      data,
    });
    if (!response.ok()) throw new Error(`${path}: ${await response.text()}`);
    return response;
  };
  await post('/api/setup', {
    username: 'owner',
    displayName: 'Owner',
    password: 'benchmark-password',
  });
  await post('/api/providers', {
    name: 'Fake',
    baseUrl: fake.baseUrl,
    apiKey: FAKE_API_KEY,
  });
  const modelList = (await (
    await setup.request.get('/api/models')
  ).json()) as ModelList;
  const template = modelList.models[0]!;
  const catalog: ModelList = {
    ...modelList,
    models: Array.from({ length: 500 }, (_, i) => ({
      ...template,
      id: `model-${i}`,
      name: `Model ${i}`,
    })),
  };
  const storageState = await setup.storageState();
  await setup.close();
  const samples: Record<string, number>[] = [];
  for (let i = 0; i < 5; i++) {
    const context = await browser.newContext({
      baseURL: base,
      storageState,
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await page.route('**/api/models', (route) =>
      route.fulfill({ json: catalog }),
    );
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    let apiRequests = 0;
    page.on('request', (request) => {
      if (request.url().includes('/api/')) apiRequests++;
    });
    await page.goto('/');
    await page
      .locator('.composer')
      .getByRole('button', { name: 'Choose model' })
      .waitFor();
    await page
      .locator('.composer')
      .getByText('Model 0', { exact: true })
      .waitFor();
    const readyMs = await page.evaluate(() => performance.now());
    await page.waitForLoadState('networkidle');
    const initial = await page.evaluate(() => {
      const resources = performance.getEntriesByType(
        'resource',
      ) as PerformanceResourceTiming[];
      return {
        jsBytes: resources
          .filter((r) => /\.js(?:\?|$)/.test(r.name))
          .reduce((sum, r) => sum + r.encodedBodySize, 0),
      };
    });
    const start = performance.now();
    await page.getByRole('button', { name: 'Choose model' }).click();
    await page.getByRole('textbox', { name: 'Search models' }).waitFor();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const pickerMs = performance.now() - start;
    samples.push({
      readyMs: Math.round(readyMs),
      jsBytes: initial.jsBytes,
      pickerMs: Math.round(pickerMs),
      apiRequests,
    });
    await context.close();
  }
  const median = Object.fromEntries(
    Object.keys(samples[0]!).map((key) => [
      key,
      samples.map((s) => s[key]!).sort((a, b) => a - b)[2],
    ]),
  );
  // Request interception disables Chromium's HTTP cache. Measure real warm
  // loads separately, without interception, using the fake provider's catalog.
  const cachedLoads: Record<string, number>[] = [];
  for (let i = 0; i < 5; i++) {
    const context = await browser.newContext({ baseURL: base, storageState });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    for (const visit of ['cold', 'warm']) {
      await page.goto('/');
      await page
        .locator('.composer')
        .getByText('fake-model', { exact: true })
        .waitFor();
      const readyMs = await page.evaluate(() => performance.now());
      await page.waitForLoadState('networkidle');
      const jsTransferBytes = await page.evaluate(() =>
        (
          performance.getEntriesByType(
            'resource',
          ) as PerformanceResourceTiming[]
        )
          .filter((resource) => /\.js(?:\?|$)/.test(resource.name))
          .reduce((sum, resource) => sum + resource.transferSize, 0),
      );
      if (visit === 'cold')
        cachedLoads.push({
          coldReadyMs: Math.round(readyMs),
          coldJsTransferBytes: jsTransferBytes,
        });
      else
        Object.assign(cachedLoads.at(-1)!, {
          warmReadyMs: Math.round(readyMs),
          warmJsTransferBytes: jsTransferBytes,
        });
    }
    await context.close();
  }
  console.log(
    JSON.stringify(
      { cpuSlowdown: 4, models: 500, samples, median, cachedLoads },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  if (server?.listening)
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve())),
    );
  await instance?.close();
  await fake?.close();
  await rm(directory, { recursive: true, force: true });
}
