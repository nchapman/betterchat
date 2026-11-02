import { openServerConnection } from './navigation';
import { expect, test } from '@playwright/test';

test('preserves focus moved before a delayed dialog close event', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Appearance', exact: true });
  await dialog.evaluate(async (element) => {
    const input = document.getElementById('server-url');
    if (!input) throw new Error('Missing server field');
    await new Promise<void>((resolve) => {
      element.addEventListener('close', () => queueMicrotask(resolve), {
        once: true,
      });
      (element as HTMLDialogElement).close();
      // Reproduce keyboard navigation before the browser delivers its queued close event.
      input.focus();
    });
  });
  await expect(page.getByLabel('Server URL')).toBeFocused();
});

test('connects to the bundled backend and clearly identifies the scaffold', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await expect(
    page.getByRole('heading', { name: /Room for better/ }),
  ).toBeVisible();
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
  await expect(
    page.getByText('Streaming chat is enabled.', { exact: false }),
  ).toBeVisible();
});

test('connects to a different-origin backend by URL and remembers it', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  const response = page.waitForResponse('http://127.0.0.1:4174/api/v1/info');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  expect((await response).status()).toBe(200);
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
  await page.reload();
  await openServerConnection(page);
  await expect(page.getByLabel('Server URL')).toHaveValue(
    'http://127.0.0.1:4174',
  );
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
  await page
    .getByRole('button', { name: 'Use this app’s default server' })
    .click();
  await expect(page.getByLabel('Server URL')).toHaveValue(
    'http://127.0.0.1:4173',
  );
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
});

test('shows invalid URLs without losing the active connection', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
  await page.getByLabel('Server URL').fill('not a URL');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('complete server URL');
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
});

test('shows a useful failure when a server is unavailable', async ({
  page,
}) => {
  await page.route('http://127.0.0.1:4999/**', (route) => route.abort());
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4999');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Unavailable',
  );
  await expect(page.getByRole('alert')).toContainText(
    'Check that the server is running',
  );
});

test('fits a narrow viewport without horizontal scrolling', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await openServerConnection(page);
  await expect(page.getByRole('status', { includeHidden: true })).toHaveText(
    'Connected',
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test('collapses server and developer controls before auth but leaves non-auth spike access open', async ({
  page,
}) => {
  await page.goto('/');
  const summary = page.locator('details.connection-summary > summary');
  await expect(summary).toBeVisible();
  await expect(page.getByLabel('Server URL')).toBeHidden();
  await expect(page.getByLabel('Spike access token')).toBeHidden();
  await expect(
    page.getByRole('region', { name: 'Account', exact: true }),
  ).toBeVisible();
  // The bundled fixture supports accounts too; advertise the spike-only
  // capability shape to exercise the non-authentication branch independently.
  await page.route('http://127.0.0.1:4174/api/v1/info', async (route) => {
    const response = await route.fetch();
    const info = await response.json();
    await route.fulfill({
      response,
      json: {
        ...info,
        capabilities: { ...info.capabilities, authentication: false },
      },
    });
  });
  await summary.click();
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Connected');
  await expect(summary).toHaveCount(0);
  await expect(page.getByLabel('Server URL')).toBeVisible();
  await expect(page.getByLabel('Spike access token')).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Account', exact: true }),
  ).toHaveCount(0);
});
