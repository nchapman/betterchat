import { expect, test } from '@playwright/test';

test('prose renders while code highlighting loads on demand', async ({
  page,
}) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/code-highlight-.*\.js/, async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto('/');
  await page
    .getByLabel('Message', { exact: true })
    .fill('**Hello**\n\n```javascript\nconst answer = 42;\n```');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant');
  await expect(reply.locator('strong')).toHaveText('Hello');
  await expect(reply.locator('pre code')).toContainText('const answer = 42;');
  await expect(reply.locator('.hljs-keyword')).toHaveCount(0);
  release();
  await expect(reply.locator('pre .hljs-keyword')).toHaveText('const');
});

test('a failed highlighter download leaves the message rendered', async ({
  page,
}) => {
  await page.route(/\/assets\/code-highlight-.*\.js/, (route) => route.abort());
  await page.goto('/');
  await page
    .getByLabel('Message', { exact: true })
    .fill('**Hello**\n\n```javascript\nconst answer = 42;\n```');
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant');
  await expect(reply.locator('strong')).toHaveText('Hello');
  await expect(reply.locator('pre code')).toContainText('const answer = 42;');
  await expect(page.getByText('Formatting unavailable.')).toHaveCount(0);
});

test('rich rendering preserves dollar amounts, tables, and highlighted code', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByLabel('Message', { exact: true })).toBeVisible();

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

  // Reloading renders formatted directly, with no deferred renderer step.
  await page.reload();
  await expect(reply.locator('strong')).toHaveText('Hello');
  await expect(reply).toContainText('$199.99');
});

test('prose lists and links keep markers and underline under preflight', async ({
  page,
}) => {
  await page.goto('/');
  await page
    .getByLabel('Message', { exact: true })
    .fill(
      'Lists:\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n[example](https://example.com)',
    );
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant');
  await expect(reply.locator('ul > li').first()).toHaveText('one');
  await expect(reply.locator('ul').first()).toHaveCSS(
    'list-style-type',
    'disc',
  );
  await expect(reply.locator('ul ul')).toHaveCSS('list-style-type', 'circle');
  await expect(reply.locator('ol')).toHaveCSS('list-style-type', 'decimal');
  const indent = await reply
    .locator('ul')
    .first()
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(indent).toBeGreaterThan(0);
  await expect(reply.locator('a')).toHaveCSS(
    'text-decoration-line',
    'underline',
  );
});

test('a Mermaid diagram follows an explicit theme over the OS one', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Message', { exact: true }).fill('[mermaid]');
  await page.getByRole('button', { name: 'Send' }).click();
  const diagram = page.locator('.mermaid-diagram svg');
  await expect(diagram).toBeVisible();
  const chatUrl = page.url();
  const lightMarkup = await diagram.innerHTML();
  expect(lightMarkup).not.toContain('graph TD');

  // The OS reports light, so an explicit dark preference must still win.
  await page.goto('/settings/account');
  await page.getByRole('radio', { name: 'Dark', exact: true }).click();
  await page.goto(chatUrl);
  await expect(diagram).toBeVisible();
  expect(await diagram.innerHTML()).not.toBe(lightMarkup);
});
