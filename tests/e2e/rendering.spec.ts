import { expect, test } from '@playwright/test';

test('a failed renderer download leaves the reply readable and the composer usable', async ({
  page,
}) => {
  await page.route(/\/assets\/rich-markdown-.*\.js/, (route) => route.abort());
  await page.goto('/');
  await page
    .getByLabel('Message', { exact: true })
    .fill('Hello without formatting');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Formatting unavailable. Reload to retry.',
  );
  await expect(page.locator('.message.assistant')).toContainText(
    'Echo: Hello without formatting',
  );
  await expect(page.getByLabel('Message', { exact: true })).toBeVisible();
});

test('saved replies stay hidden until the renderer is ready', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Message', { exact: true }).fill('**Hello**');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant');
  await expect(reply.locator('strong')).toHaveText('Hello');

  // Hold the renderer download across a reload: no raw markdown may paint.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/rich-markdown-.*\.js/, async (route) => {
    await gate;
    await route.continue();
  });
  await page.reload();
  await expect(reply).toBeVisible();
  await expect(reply).not.toContainText('**Hello**');
  release();
  await expect(reply.locator('strong')).toHaveText('Hello');
});

test('rich rendering loads on demand and preserves dollar amounts, tables, and highlighted code', async ({
  page,
}) => {
  const rendererRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/assets\/rich-markdown-.*\.js/.test(request.url()))
      rendererRequests.push(request.url());
  });
  await page.goto('/');
  await expect(page.getByLabel('Message', { exact: true })).toBeVisible();
  expect(rendererRequests).toHaveLength(0);

  await page
    .getByLabel('Message', { exact: true })
    .fill(
      [
        '**Hello**',
        '| Planet | Diameter |\n|---|---|\n| Earth | 12742 |',
        '```javascript\nconst answer = 42;\n```',
        "List is $449, but they've been dropping them to $199.99 on Amazon and $369 on Bose.com.",
      ].join('\n\n'),
    );
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant');
  await expect(reply.locator('strong')).toHaveText('Hello');
  await expect(reply.locator('table')).toContainText('12742');
  await expect(reply.locator('pre code')).toContainText('const answer = 42;');
  await expect(reply.locator('pre .hljs-keyword')).toHaveText('const');
  await expect(reply).toContainText(
    "List is $449, but they've been dropping them to $199.99 on Amazon and $369 on Bose.com.",
  );
  await expect(reply.locator('.katex')).toHaveCount(0);
  expect(rendererRequests).toHaveLength(1);

  await page.reload();
  await expect(reply.locator('strong')).toHaveText('Hello');
  await expect(reply).toContainText('$199.99');
});
