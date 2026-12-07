import { expect, test } from '@playwright/test';

test('theme selection changes the rendered colors and survives reload', async ({
  page,
}) => {
  await page.goto('/settings/account');
  await page.getByRole('radio', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(33, 33, 33)',
  );
  await page.reload();
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(33, 33, 33)',
  );
  await page.getByRole('radio', { name: 'Light', exact: true }).click();
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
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

test('the owner default is used by a fresh chat without recent models', async ({
  page,
}) => {
  await page.goto('/settings/models');
  await page
    .locator('.default-model')
    .getByRole('button', { name: 'Choose model' })
    .click();
  try {
    await page
      .getByRole('button', { name: 'fake-vision', exact: true })
      .click();
    await expect(page.locator('.default-model')).toContainText('fake-vision');
    // A full navigation reads the persisted setting.
    await page.goto('/');
    await expect(page.locator('.composer')).toContainText('fake-vision');
  } finally {
    const reset = await page.request.put('/api/models/default', {
      headers: { Origin: new URL(page.url()).origin },
      data: { model: null },
    });
    expect(reset.ok()).toBe(true);
  }
});

for (const width of [1280, 390]) {
  test(`new chat centers the greeting and composer at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.locator('.greeting')).toBeVisible();
    const greeting = await page.locator('.greeting').boundingBox();
    const composer = await page.locator('.composer').boundingBox();
    expect(greeting).not.toBeNull();
    expect(composer).not.toBeNull();
    expect(greeting!.y + greeting!.height).toBeLessThan(composer!.y);
    const middle = (greeting!.y + composer!.y + composer!.height) / 2;
    expect(middle).toBeGreaterThan(300);
    expect(middle).toBeLessThan(500);
    expect(composer!.x).toBeGreaterThanOrEqual(0);
    expect(composer!.x + composer!.width).toBeLessThanOrEqual(width);

    await page.getByLabel('Message', { exact: true }).fill('Hello');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.message.assistant')).toContainText(
      'Echo: Hello',
    );
    await expect(page.locator('.greeting')).toHaveCount(0);
    const activeComposer = await page.locator('.composer').boundingBox();
    expect(activeComposer!.y + activeComposer!.height).toBeGreaterThan(750);
  });
}
