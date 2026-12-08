import { expect, test, type Page } from '@playwright/test';
import { OWNER } from './global-setup';

const DESKTOP_URL = 'http://127.0.0.1:4174';
const SERVER_URL = 'http://127.0.0.1:4173';

// A one-pixel PNG, enough to exercise the image attachment pipeline.
const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// The desktop build authenticates with a bearer token, not the web session
// cookie, so start from a clean storage state.
test.use({ storageState: { cookies: [], origins: [] } });

/** Connects to the API server on another origin and signs in. */
async function connectAndSignIn(page: Page) {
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

  await page.getByLabel('Message', { exact: true }).waitFor();
}

test('desktop client creates a chat against a cross-origin server', async ({
  page,
}) => {
  await connectAndSignIn(page);

  // Sending creates the chat. The request must reach the API server with the
  // bearer token — not the client's own origin, which serves no API.
  await page.getByLabel('Message', { exact: true }).fill('Hello from desktop');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.message.assistant').last()).toContainText(
    'Echo: Hello from desktop',
  );
  await expect(page).toHaveURL(/\/c\/[\w-]+$/);
});

test('attachment images load through the authenticated file fetch', async ({
  page,
}) => {
  await connectAndSignIn(page);

  await page.getByRole('button', { name: 'Attach files' }).click();
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: /Add photos & files/ }).click();
  await (
    await picker
  ).setFiles({
    name: 'pixel.png',
    mimeType: 'image/png',
    buffer: Buffer.from(PNG_1PX, 'base64'),
  });
  await expect(page.locator('.composer .attachment-chip')).toContainText(
    'pixel.png',
  );

  await page.getByLabel('Message', { exact: true }).fill('Look at this');
  await page.getByRole('button', { name: 'Send' }).click();

  // An <img> cannot carry the bearer token, so the desktop must fetch the
  // file itself and render it as a blob — a relative URL would 404 on the
  // webview origin.
  const image = page.locator('.message.user .attachment-image img');
  await expect(image).toHaveAttribute('src', /^blob:/);
  await expect
    .poll(() => image.evaluate((el) => (el as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
});
