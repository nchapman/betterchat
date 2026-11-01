import { expect, test } from '@playwright/test';

const setupToken = 'e2e-owner-bootstrap-token-32chars';
const password = 'a sufficiently long password';

test('sets up the owner and resumes remote authentication through bearer sessions', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setupField = account.getByLabel('One-time setup token');
  await expect(
    setupField.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setupField.isVisible()) {
    await setupField.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account.getByRole('button', { name: 'Create owner account' }).click();
  } else {
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account.getByRole('button', { name: 'Sign in' }).click();
  }
  await expect(account.getByText('Browser Owner')).toBeVisible();
  await expect(account.getByText('@browser_owner · owner')).toBeVisible();

  // Remote bearer credentials intentionally live only in memory; reload asks for sign-in again.
  await page.reload();
  const reloadedAccount = page.getByRole('region', { name: 'Account' });
  await expect(
    reloadedAccount.getByRole('button', { name: 'Sign in' }),
  ).toBeVisible();
  await reloadedAccount.getByLabel('Username').fill('browser_owner');
  await reloadedAccount.getByLabel('Password').fill(password);
  await reloadedAccount.getByRole('button', { name: 'Sign in' }).click();
  await expect(reloadedAccount.getByText('Browser Owner')).toBeVisible();

  await reloadedAccount.getByRole('button', { name: 'Sign out' }).click();
  await expect(
    reloadedAccount.getByRole('button', { name: 'Sign in' }),
  ).toBeVisible();
  await reloadedAccount.getByLabel('Username').fill('browser_owner');
  await reloadedAccount.getByLabel('Password').fill(password);
  await reloadedAccount.getByRole('button', { name: 'Sign in' }).click();
  await expect(reloadedAccount.getByText('Browser Owner')).toBeVisible();
});
