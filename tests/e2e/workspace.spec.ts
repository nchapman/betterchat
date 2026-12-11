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
  // Type without focusing first: proves the input owns initial focus.
  await page.keyboard.type('garden');
  await expect(page.locator('.search-list')).toContainText('Garden ideas');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/c\//);

  const renamed = sidebar(page).locator('.chat-row', {
    hasText: 'Garden ideas',
  });
  await renamed.hover();
  await renamed.getByRole('button', { name: 'Chat actions' }).click();
  // Closing without selecting returns focus to the trigger.
  await page.keyboard.press('Escape');
  await expect(
    renamed.getByRole('button', { name: 'Chat actions' }),
  ).toBeFocused();
  await renamed.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(sidebar(page)).not.toContainText('Garden ideas');
  await sidebar(page).getByRole('button', { name: 'Archived chats' }).click();
  await expect(sidebar(page)).toContainText('Garden ideas');

  const archived = sidebar(page).locator('.chat-row', {
    hasText: 'Garden ideas',
  });
  await archived.hover();
  await archived.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(page).toHaveURL(/\/$/);
  await expect(sidebar(page)).not.toContainText('Garden ideas');
});

test('the generated title appears in the header and sidebar without a reload', async ({
  page,
}) => {
  await startChat(page, '[title] What caused the French Revolution?');
  const title = 'French Revolution Causes';
  await expect(
    page.getByRole('heading', { name: title, exact: true }),
  ).toBeVisible();
  await expect(
    sidebar(page).getByRole('link', { name: title, exact: true }),
  ).toHaveAttribute('href', new URL(page.url()).pathname);
});

test('delete confirmation can be cancelled', async ({ page }) => {
  await startChat(page, 'Keep me');
  const row = sidebar(page).locator('.chat-row', { hasText: 'Keep me' });
  await row.hover();
  await row.getByRole('button', { name: 'Chat actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Keep me');
  // The menu hands focus to the dialog's safe default action.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sidebar(page)).toContainText('Keep me');
});

test('project prompt cancel creates nothing', async ({ page }) => {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Project name').fill('Nope');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Cancel' })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(sidebar(page)).not.toContainText('Nope');
  await expect(page).toHaveURL(/\/$/);
});

test('an existing project has a settings round trip without the sidebar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Open sidebar' });
  await open.click();
  await sidebar(page).getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Project name').fill('Website refresh');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/p\/[\w-]+$/);
  const projectPath = new URL(page.url()).pathname;
  await expect(
    page.getByRole('heading', { name: 'Website refresh' }),
  ).toBeVisible();
  await expect(page.getByText('No chats yet.')).toBeVisible();

  await open.click();
  await sidebar(page).getByRole('link', { name: 'New chat' }).click();
  await open.click();
  await sidebar(page).getByRole('link', { name: 'Website refresh' }).click();
  await expect(sidebar(page)).toBeHidden();
  await page
    .getByRole('link', { name: 'Project settings', exact: true })
    .click();
  await expect(page).toHaveURL(`${projectPath}/settings`);
  await expect(
    page.getByRole('heading', { name: 'Project settings' }),
  ).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Launch planning');
  await page.getByLabel('Instructions').fill('Keep updates concise.');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toHaveText('Changes saved.');
  await page.getByRole('link', { name: 'Back to project' }).click();
  await expect(page).toHaveURL(projectPath);
  await expect(
    page.getByRole('heading', { name: 'Launch planning' }),
  ).toBeVisible();
  await page
    .getByRole('link', { name: 'Project settings', exact: true })
    .click();
  await expect(page.getByLabel('Instructions')).toHaveValue(
    'Keep updates concise.',
  );
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue(
    'Launch planning',
  );
});

test('project files are used in project chats', async ({ page }) => {
  await page.goto('/');
  await sidebar(page).getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Project name').fill('Research');
  await page.getByRole('button', { name: 'Create' }).click();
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
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: 'facts.md' })).toBeVisible();

  await main.getByRole('link', { name: 'New chat', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'New chat in Research' }),
  ).toBeVisible();
  await page
    .getByLabel('Message', { exact: true })
    .fill('Launch code? [system]');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.message.assistant')).toContainText(
    'The launch code is 4321.',
  );

  await page.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Open project' }).click();
  const projectChat = main.getByRole('link', { name: 'Launch code? [system]' });
  await expect(projectChat).toBeVisible();
  await projectChat.click();
  await expect(page.locator('.message.assistant')).toContainText(
    'The launch code is 4321.',
  );
});

test('deleting a project returns to a new chat', async ({ page }) => {
  const response = await page.request.post('/api/projects', {
    headers: { Origin: 'http://127.0.0.1:4173' },
    data: { name: 'Temporary project' },
  });
  expect(response.ok()).toBe(true);
  const { id } = await response.json();
  await page.goto(`/p/${id}/settings`);
  await page
    .getByRole('button', { name: 'Delete project', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(page).toHaveURL('/');
  await expect(
    page.getByRole('textbox', { name: 'Message', exact: true }),
  ).toBeVisible();
  await expect(
    sidebar(page).getByRole('link', { name: 'Temporary project' }),
  ).toHaveCount(0);
});

test('the chat menu is navigable with the keyboard', async ({ page }) => {
  await startChat(page, 'Keyboard menu');
  const row = sidebar(page).locator('.chat-row', { hasText: 'Keyboard menu' });
  await row.hover();
  const trigger = row.getByRole('button', { name: 'Chat actions' });
  await trigger.focus();
  await page.keyboard.press('Enter');

  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  // Opening from the keyboard lands on the first item, and arrows move on
  // from there; the previous hand-rolled menu handled none of this.
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Pin' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeFocused();
  // Typeahead jumps straight to a matching item.
  await page.keyboard.press('a');
  await expect(menu.getByRole('menuitem', { name: 'Archive' })).toBeFocused();
  // Escape closes and returns focus to where the menu was opened.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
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

test('the conversation title and actions remain available with the sidebar closed', async ({
  page,
}) => {
  await startChat(page, 'Header controls');
  await page.getByRole('button', { name: 'Close sidebar' }).click();
  await expect(sidebar(page)).toBeHidden();
  const header = page.locator('.conversation-header');
  await expect(header.getByRole('heading')).toHaveText('Header controls');
  await header.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const input = header.getByRole('textbox', { name: 'Chat title' });
  await expect(input).toBeFocused();
  await input.fill('Discard this title');
  await input.press('Escape');
  await expect(header.getByRole('heading')).toHaveText('Header controls');
  await header.getByRole('button', { name: 'Conversation actions' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await input.fill('Renamed from header');
  await input.press('Enter');
  await expect(header.getByRole('heading')).toHaveText('Renamed from header');
  await page.getByRole('button', { name: 'Open sidebar' }).press('Enter');
  await expect(
    sidebar(page).getByRole('link', { name: 'Renamed from header' }),
  ).toBeVisible();
});

test('mobile sidebar closes on Escape and navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Open sidebar' });
  await open.click();
  await expect(
    page.getByRole('button', { name: 'Close sidebar' }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  await sidebar(page).getByRole('link', { name: 'New chat' }).click();
  await expect(open).toBeVisible();
  await expect(sidebar(page)).toBeHidden();
});
