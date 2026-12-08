import { expect, test } from '@playwright/test';
import { OWNER } from './global-setup';

const DESKTOP_URL = 'http://127.0.0.1:4174';
const SERVER_URL = 'http://127.0.0.1:4173';

// The desktop build authenticates with a bearer token, not the web session
// cookie, so start from a clean storage state.
test.use({ storageState: { cookies: [], origins: [] } });

test('desktop client creates a chat against a cross-origin server', async ({
  page,
}) => {
  const probe = await page.request.get(DESKTOP_URL).catch(() => null);
  test.skip(
    !probe?.ok(),
    'standalone build not served on :4174; run pnpm build:desktop',
  );

  await page.goto(DESKTOP_URL);

  // Connect to the API server, a different origin than this client.
  await page.getByLabel('Server address').fill(SERVER_URL);
  await page.getByRole('button', { name: 'Connect' }).click();

  // Sign in; the desktop keeps the returned bearer token.
  await page.getByLabel('Username').fill(OWNER.username);
  await page.getByLabel('Password').fill(OWNER.password);
  await page.getByRole('button', { name: 'Sign in' }).click();

  // Sending creates the chat. The request must reach the API server with the
  // bearer token — not the client's own origin, which serves no API.
  const message = page.getByLabel('Message', { exact: true });
  await message.waitFor();
  await message.fill('Hello from desktop');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.message.assistant').last()).toContainText(
    'Echo: Hello from desktop',
  );
  await expect(page).toHaveURL(/\/c\/[\w-]+$/);
});
