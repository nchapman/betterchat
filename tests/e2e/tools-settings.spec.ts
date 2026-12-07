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
