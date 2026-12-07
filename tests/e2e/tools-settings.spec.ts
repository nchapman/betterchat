import { expect, test } from '@playwright/test';

test('web search is the first Tools section for the owner, not a model setting', async ({
  page,
}) => {
  await page.goto('/settings/models');
  await expect(page.getByRole('heading', { name: 'Providers' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Web search' })).toHaveCount(
    0,
  );
  await page.getByRole('link', { name: 'Tools', exact: true }).click();
  await expect(
    page.getByRole('main').getByRole('heading', { level: 2 }),
  ).toHaveText(['Web search', 'MCP servers']);
  await expect(page.getByLabel('Search provider')).toBeVisible();
});

test('server settings expose tools and confirm removal from the keyboard', async ({
  page,
}) => {
  await page.goto('/settings/tools');
  const card = page.locator('.mcp-server', {
    has: page.getByRole('checkbox', { name: 'Enabled: fake' }),
  });
  const tools = card.getByRole('button', { name: 'Tools', exact: true });
  await tools.press('Enter');
  await expect(
    card.getByRole('button', { name: 'Hide tools' }),
  ).toHaveAttribute('aria-expanded', 'true');
  const actions = card.getByRole('button', { name: 'Actions for fake' });
  await actions.press('Enter');
  await expect(
    page.getByRole('menuitem', { name: 'Edit server' }),
  ).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(
    page.getByRole('menuitem', { name: 'Remove server' }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeVisible();
});

test('members can manage MCP servers without seeing owner web search settings', async ({
  page,
  baseURL,
}) => {
  const credentials = {
    username: `tools-${crypto.randomUUID().slice(0, 8)}`,
    password: 'member-password',
  };
  const headers = { Origin: baseURL! };
  await expect(
    await page.request.post('/api/members', {
      headers,
      data: { ...credentials, displayName: 'Tools member' },
    }),
  ).toBeOK();
  await expect(
    await page.request.post('/api/login', { headers, data: credentials }),
  ).toBeOK();
  await page.goto('/settings/tools');
  await expect(
    page.getByRole('main').getByRole('heading', { level: 2 }),
  ).toHaveText(['MCP servers']);
  await expect(page.getByRole('button', { name: 'Add server' })).toBeVisible();
});
