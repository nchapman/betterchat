import { expect, test, type Page } from '@playwright/test';
import { OWNER } from './global-setup';

async function startChat(page: Page, text: string) {
  await page.goto('/');
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page).toHaveURL(/\/c\//);
  await expect(page.locator('.message.assistant')).toContainText(
    `Echo: ${text}`,
  );
}

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Chats' });

test('chats can be renamed, searched, archived, and deleted', async ({
  page,
}) => {
  await startChat(page, 'Plan the garden');
  const row = sidebar(page).locator('.chat-row', {
    hasText: 'Plan the garden',
  });

  await row.hover();
  await row.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.getByLabel('Chat title').fill('Garden ideas');
  await page.getByLabel('Chat title').press('Enter');
  await expect(sidebar(page)).toContainText('Garden ideas');

  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('textbox', { name: 'Search chats' }).fill('garden');
  await expect(page.locator('.search-list')).toContainText('Garden ideas');
  await page.keyboard.press('Escape');

  const renamed = sidebar(page).locator('.chat-row', {
    hasText: 'Garden ideas',
  });
  await renamed.hover();
  await renamed.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(sidebar(page)).not.toContainText('Garden ideas');
  await sidebar(page).getByRole('button', { name: 'Archived chats' }).click();
  await expect(sidebar(page)).toContainText('Garden ideas');

  page.once('dialog', (dialog) => void dialog.accept());
  const archived = sidebar(page).locator('.chat-row', {
    hasText: 'Garden ideas',
  });
  await archived.hover();
  await archived.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(sidebar(page)).not.toContainText('Garden ideas');
});

test('project files are used in project chats', async ({ page }) => {
  await page.goto('/');
  page.once('dialog', (dialog) => void dialog.accept('Research'));
  await sidebar(page).getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('heading', { name: 'Research' })).toBeVisible();

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Upload files' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'facts.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('The launch code is 4321.'),
  });
  await expect(page.locator('.item-list')).toContainText('facts.md');

  await sidebar(page).getByRole('link', { name: 'Research' }).click();
  await page
    .getByLabel('Message', { exact: true })
    .fill('Launch code? [system]');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.message.assistant')).toContainText(
    'The launch code is 4321.',
  );

  await sidebar(page).getByRole('link', { name: 'Research' }).click();
  await expect(page.locator('.project-chats')).toContainText(
    'Launch code? [system]',
  );
});

test.describe('without a saved session', () => {
  // Signing out ends the session, so this must not use the shared one.
  test.use({ storageState: { cookies: [], origins: [] } });

  test('signing in and out', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Username').fill(OWNER.username);
    await page.getByLabel('Password').fill('wrong-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toBeVisible();

    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('link', { name: 'New chat' })).toBeVisible();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  });
});
