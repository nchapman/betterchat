import { expect, test } from '@playwright/test';

test('connects to the bundled backend and clearly identifies the scaffold', async ({
  page,
}) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: /Room for better/ }),
  ).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(
    page.getByText('Accounts and chat are coming next.', { exact: false }),
  ).toBeVisible();
});

test('connects to a different-origin backend by URL and remembers it', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  const response = page.waitForResponse('http://127.0.0.1:4174/api/v1/info');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  expect((await response).status()).toBe(200);
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.reload();
  await expect(page.getByLabel('Server URL')).toHaveValue(
    'http://127.0.0.1:4174',
  );
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.getByRole('button', { name: 'Use this server' }).click();
  await expect(page.getByLabel('Server URL')).toHaveValue(
    'http://127.0.0.1:4173',
  );
  await expect(page.getByRole('status')).toHaveText('Connected');
});

test('shows invalid URLs without losing the active connection', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  await page.getByLabel('Server URL').fill('not a URL');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('complete server URL');
  await expect(page.getByRole('status')).toHaveText('Connected');
});

test('shows a useful failure when a server is unavailable', async ({
  page,
}) => {
  await page.route('http://127.0.0.1:4999/**', (route) => route.abort());
  await page.goto('/');
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4999');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Unavailable');
  await expect(page.getByRole('alert')).toContainText(
    'Check that the server is running',
  );
});

test('fits a narrow viewport without horizontal scrolling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
