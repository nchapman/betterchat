import { expect, type Page } from '@playwright/test';

// Authentication-capable servers collapse connection controls before sign-in.
export async function openServerConnection(page: Page) {
  const summary = page.locator('details.connection-summary > summary');
  await expect(summary).toBeVisible();
  if (!(await summary.evaluate((element) => element.closest('details')!.open)))
    await summary.click();
  await expect(page.getByLabel('Server URL')).toBeVisible();
}

export async function openDeveloperAccess(page: Page) {
  const summary = page.getByText('Developer access', { exact: true });
  await expect(summary).toBeVisible();
  if (!(await summary.evaluate((element) => element.closest('details')!.open)))
    await summary.click();
  await expect(page.getByLabel('Spike access token')).toBeVisible();
}
