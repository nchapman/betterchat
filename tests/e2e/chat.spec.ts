import { expect, test, type Page } from '@playwright/test';

// One bounded spike backend is shared by these scenarios.
test.describe.configure({ mode: 'default' });

const token = 'test-access-token-with-at-least-32-characters';
async function unlock(page: Page) {
  await page.getByLabel('Spike access token').fill(token);
  await page.getByRole('button', { name: 'Open chat' }).click();
  await expect(
    page.getByRole('status', { name: 'Generation status' }),
  ).toHaveText('Ready');
}
async function openChat(page: Page) {
  await page.goto('/');
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await unlock(page);
}
async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}
const status = (page: Page) =>
  page.getByRole('status', { name: 'Generation status' });

test('streams through assistant-ui and edits only the latest message without branches', async ({
  page,
}) => {
  await openChat(page);
  await send(page, 'Hello model');
  await expect(page.locator('.assistant-message')).toContainText(
    'Fixture: Hello model — done.',
  );
  await expect(status(page)).toHaveText('Ready');
  await page.getByRole('button', { name: 'Edit last message' }).click();
  await page
    .getByLabel('Edit last message', { exact: true })
    .fill('An edited question');
  await page.getByRole('button', { name: 'Save and send' }).click();
  await expect(page.locator('.assistant-message')).toContainText(
    'Fixture: An edited question — done.',
  );
  await expect(page.locator('.user-message')).toHaveCount(1);
  await expect(page.locator('.assistant-message')).toHaveCount(1);
  await expect(
    page.getByRole('button', { name: /regenerate|branch/i }),
  ).toHaveCount(0);
});

test('stops generation while preserving partial text', async ({ page }) => {
  await openChat(page);
  await send(page, '[hold] browser stop');
  await expect(page.locator('.assistant-message')).toContainText(
    'Fixture: [hold] browser stop',
  );
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(status(page)).toHaveText('Stopped');
  await expect(page.locator('.assistant-message')).not.toContainText('— done.');
});

test('recovers a failed provider request without duplicating the user message', async ({
  page,
}) => {
  await openChat(page);
  const prompt = `[fail-once] browser retry ${crypto.randomUUID()}`;
  await send(page, prompt);
  await expect(status(page)).toHaveText('Failed');
  await expect(page.getByRole('alert')).toContainText('model request failed');
  await expect(page.getByText('DO_NOT_LEAK_PROVIDER_SECRET')).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry failed response' }).click();
  await expect(status(page)).toHaveText('Ready');
  await expect(page.locator('.assistant-message')).toContainText(
    `Fixture: ${prompt} — done.`,
  );
  await expect(page.locator('.user-message')).toHaveCount(1);
});

test('reloads and reconnects to a running generation on the separate backend', async ({
  page,
  request,
}) => {
  await openChat(page);
  const prompt = `[hold] browser reload ${crypto.randomUUID()}`;
  await send(page, prompt);
  await expect(page.locator('.assistant-message')).toContainText(
    `Fixture: ${prompt}`,
  );
  await page.reload();
  // The access token is intentionally not persisted.
  await expect(page.getByLabel('Spike access token')).toHaveValue('');
  await page.getByLabel('Spike access token').fill(token);
  await page.getByRole('button', { name: 'Open chat' }).click();
  await expect(status(page)).toHaveText('Generating');
  await expect(page.locator('.assistant-message')).toContainText(
    `Fixture: ${prompt}`,
  );
  const released = await request.post('http://127.0.0.1:4175/release', {
    data: { prompt },
  });
  expect(released.ok()).toBe(true);
  await expect(status(page)).toHaveText('Ready');
  await expect(page.locator('.assistant-message')).toContainText('— done.');
  const records = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as { prompt: string }[];
  expect(records.filter((record) => record.prompt === prompt)).toHaveLength(1);
});

test('retries an ambiguous submission with the same idempotency key', async ({
  page,
  request,
}) => {
  await openChat(page);
  await page.route(
    '**/api/v1/spike/conversations/*/commands',
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  const prompt = `lost response ${crypto.randomUUID()}`;
  await send(page, prompt);
  await expect(
    page.getByRole('button', { name: 'Retry submission' }),
  ).toBeVisible();
  await expect(page.locator('.pending-command')).toContainText(prompt);
  await page.getByRole('button', { name: 'Retry submission' }).click();
  await expect(page.locator('.assistant-message')).toContainText(
    `Fixture: ${prompt} — done.`,
  );
  await expect(page.locator('.user-message')).toHaveCount(1);
  const records = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as { prompt: string }[];
  expect(records.filter((record) => record.prompt === prompt)).toHaveLength(1);
});

test('retains an ambiguous submission when its retry is rejected', async ({
  page,
}) => {
  await openChat(page);
  let attempts = 0;
  await page.route('**/api/v1/spike/conversations/*/commands', (route) => {
    attempts++;
    if (attempts === 1) return route.abort();
    return route.fulfill({
      status: 429,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'CHAT_ERROR', message: 'Generation limit reached.' },
      }),
    });
  });
  await send(page, 'Preserve the uncertain submission');
  await page.getByRole('button', { name: 'Retry submission' }).click();
  await expect(page.getByRole('alert')).toContainText('Generation limit');
  await expect(page.locator('.pending-command')).toContainText(
    'Preserve the uncertain submission',
  );
});

test('restores the composer when the server rejects a submission', async ({
  page,
}) => {
  await openChat(page);
  await page.route(
    '**/api/v1/spike/conversations/*/commands',
    (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'CHAT_ERROR', message: 'Generation limit reached.' },
        }),
      }),
    { times: 1 },
  );
  await send(page, 'Do not lose this draft');
  await expect(page.getByRole('alert')).toContainText('Generation limit');
  await expect(
    page.getByRole('textbox', { name: 'Message', exact: true }),
  ).toHaveValue('Do not lose this draft');
});

test('offers a new chat when the server has forgotten the current conversation', async ({
  page,
}) => {
  await openChat(page);
  await page.route(
    /\/api\/v1\/spike\/conversations\/[a-f0-9-]+$/,
    (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'CHAT_ERROR',
            message: 'Conversation not found after restart.',
          },
        }),
      }),
    { times: 1 },
  );
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(status(page)).toHaveText('Disconnected');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page
    .getByRole('button', { name: 'Start new chat', exact: true })
    .click();
  await expect(status(page)).toHaveText('Ready');
  await send(page, 'Recovered after restart');
  await expect(page.locator('.assistant-message')).toContainText(
    'Recovered after restart — done.',
  );
});

test('keeps the connection screen usable if the chat chunk cannot load', async ({
  page,
}) => {
  await page.route('**/assets/spike-chat-*.js', (route) => route.abort());
  await page.goto('/');
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Chat could not load');
  await expect(page.getByLabel('Server URL')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Reload app' })).toBeVisible();
});

test('rejects a wrong spike token without opening a chat', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByLabel('Spike access token').fill('wrong-token');
  await page.getByRole('button', { name: 'Open chat' }).click();
  await expect(page.getByRole('alert')).toContainText('spike access token');
  await expect(
    page.getByRole('textbox', { name: 'Message', exact: true }),
  ).toHaveCount(0);
});
