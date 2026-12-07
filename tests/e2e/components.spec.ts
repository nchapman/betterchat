import { expect, test } from '@playwright/test';

test('a field hint stays out of the control label', async ({ page }) => {
  await page.goto('/settings/account');
  // The hint is announced as a description, not folded into the name, so the
  // label matches the field exactly.
  const instructions = page.getByLabel('Custom instructions', { exact: true });
  await expect(instructions).toBeVisible();
  await expect(page.getByLabel('Display name', { exact: true })).toBeVisible();

  // The hint is still reachable for assistive tech.
  const describedBy = await instructions.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`[id="${describedBy}"]`)).toContainText(
    'Added to every chat',
  );
});

test('keyboard focus is visible on the composer', async ({ page }) => {
  await page.goto('/');
  const composer = page.locator('.composer');
  const input = page.getByLabel('Message', { exact: true });
  // The composer autofocuses on load; move focus away to get a clean start.
  await input.blur();
  await expect(composer).toHaveCSS('outline-style', 'none');
  // The textarea suppresses its own outline, so the composer must show it.
  await input.focus();
  await expect(composer).toHaveCSS('outline-style', 'solid');
  await expect(composer).toHaveCSS('outline-color', 'rgb(60, 112, 96)');
});
