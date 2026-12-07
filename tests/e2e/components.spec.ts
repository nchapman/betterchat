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

test('a select is labelled by id, not by wrapping', async ({ page }) => {
  await page.goto('/settings/tools');
  // A wrapping <label> would fold any hint into the name; this one is wired
  // by id so the name is exactly the label.
  const provider = page.getByRole('combobox', { name: 'Search provider' });
  await expect(provider).toBeVisible();
  const id = await provider.getAttribute('id');
  expect(id).toBeTruthy();
  await expect(page.locator(`label[for="${id}"]`)).toHaveText(
    'Search provider',
  );
});

test('theme choices share a tab stop and arrow keys select the theme', async ({
  page,
}) => {
  await page.goto('/settings/account');
  const group = page.getByRole('radiogroup', { name: 'Theme' });
  const system = group.getByRole('radio', { name: 'System' });
  const light = group.getByRole('radio', { name: 'Light' });

  // Safari's system keyboard preference governs whether Tab enters radio groups.
  await system.focus();
  await page.keyboard.press('ArrowRight');
  await expect(light).toBeFocused();
  await expect(light).toBeChecked();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light');
  await page.keyboard.press('ArrowLeft');
  await expect(system).toBeChecked();
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light dark');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Current password')).toBeFocused();
});

test('browser chrome follows an explicit theme over the OS one', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/settings/account');
  const meta = page.locator('meta[name="theme-color"]');
  // The OS reports dark, so the chrome starts dark.
  await expect(meta).toHaveAttribute('content', 'rgb(23, 23, 23)');
  // An explicit Light must win, or the chrome stays dark over a light page.
  await page.getByRole('radio', { name: 'Light', exact: true }).click();
  await expect(meta).toHaveAttribute('content', 'rgb(250, 250, 250)');
});

test('the model picker moves focus with the arrow keys', async ({ page }) => {
  await page.goto('/settings/models');
  await page
    .locator('.default-model')
    .getByRole('button', { name: 'Choose model' })
    .click();
  const list = page.locator('.model-list-scroll');
  await expect(list).toBeVisible();
  // Each row carries its own favourite toggle, so these cannot be listbox
  // options; they are plain buttons.
  await expect(list.getByRole('option')).toHaveCount(0);

  const first = list.getByRole('button', { name: 'fake-model', exact: true });
  const second = list.getByRole('button', { name: 'fake-vision', exact: true });
  // The filter box is focused first; arrows move into the list from there.
  await page.keyboard.press('ArrowDown');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(second).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(
    page
      .locator('.default-model')
      .getByRole('button', { name: 'Choose model' }),
  ).toBeFocused();
});

test('focusing the message input adds no outline in new or saved chats', async ({
  page,
}) => {
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  async function expectNoFocusOutline() {
    await input.focus();
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('outline-style', 'none');
    await expect(page.locator('.composer')).toHaveCSS('outline-style', 'none');
  }

  await page.goto('/');
  await expectNoFocusOutline();
  await input.fill('Hello');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page).toHaveURL(/\/c\//);
  await expect(page.locator('.message.assistant')).toContainText('Echo: Hello');
  await expectNoFocusOutline();
});
