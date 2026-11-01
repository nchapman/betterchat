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

  const createResponse = page.waitForResponse(
    (response) =>
      response.url() === 'http://127.0.0.1:4176/api/v1/chat/conversations' &&
      response.request().method() === 'POST',
  );
  await reloadedAccount.getByRole('button', { name: 'New chat' }).click();
  expect((await createResponse).status()).toBe(201);
  await expect(
    reloadedAccount.getByRole('combobox', { name: 'Model', exact: true }),
  ).toHaveValue('fixture-model');
  await reloadedAccount
    .getByRole('combobox', { name: 'Model', exact: true })
    .fill('fixture-alternate');
  await reloadedAccount
    .getByRole('textbox', { name: 'Message' })
    .fill('account UI durable chat smoke test');
  await reloadedAccount.getByRole('button', { name: 'Send' }).click();
  await expect(
    reloadedAccount.getByText(
      'Fixture: account UI durable chat smoke test — done.',
    ),
  ).toBeVisible({ timeout: 10_000 });
  const providerRequests = await page.request.get(
    'http://127.0.0.1:4175/requests',
  );
  expect(await providerRequests.json()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        prompt: 'account UI durable chat smoke test',
        model: 'fixture-alternate',
      }),
    ]),
  );
  const uiHistoryEntry = reloadedAccount.getByRole('button', {
    name: 'account UI durable chat smoke test',
    exact: true,
  });
  await expect(uiHistoryEntry).toBeVisible();

  await reloadedAccount.getByRole('button', { name: 'New chat' }).click();
  const emptyHistoryEntry = reloadedAccount.getByRole('button', {
    name: 'New conversation',
    exact: true,
  });
  await expect(emptyHistoryEntry).toBeVisible();
  await reloadedAccount
    .getByRole('textbox', { name: 'Message' })
    .fill('unsent draft survives navigation');
  await reloadedAccount
    .getByRole('combobox', { name: 'Model', exact: true })
    .fill('');
  await expect(
    reloadedAccount.getByRole('button', { name: 'Send', exact: true }),
  ).toBeEnabled();
  await uiHistoryEntry.click();
  await expect(uiHistoryEntry).toHaveAttribute('aria-current', 'page');
  await expect(
    reloadedAccount.getByText(
      'Fixture: account UI durable chat smoke test — done.',
    ),
  ).toBeVisible();
  await emptyHistoryEntry.click();
  await expect(emptyHistoryEntry).toHaveAttribute('aria-current', 'page');
  await expect(
    reloadedAccount.getByRole('textbox', { name: 'Message' }),
  ).toHaveValue('unsent draft survives navigation');
  await reloadedAccount
    .getByRole('button', { name: 'Delete New conversation', exact: true })
    .click();
  await reloadedAccount.getByRole('button', { name: 'Confirm delete' }).click();
  await expect(emptyHistoryEntry).toHaveCount(0);
  await expect(uiHistoryEntry).toHaveAttribute('aria-current', 'page');
  await expect(
    reloadedAccount.getByText(
      'Fixture: account UI durable chat smoke test — done.',
    ),
  ).toBeVisible();

  // Remote bearer sessions are memory-only; log in again after reload and ensure
  // the account UI restores the persisted transcript from the server.
  await page.reload();
  const historyAccount = page.getByRole('region', { name: 'Account' });
  await historyAccount.getByLabel('Username').fill('browser_owner');
  await historyAccount.getByLabel('Password').fill(password);
  await historyAccount.getByRole('button', { name: 'Sign in' }).click();
  await expect(
    historyAccount.getByRole('button', {
      name: 'account UI durable chat smoke test',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    historyAccount.getByText(
      'Fixture: account UI durable chat smoke test — done.',
    ),
  ).toBeVisible();

  await expect(
    historyAccount.getByRole('combobox', { name: 'Model', exact: true }),
  ).toHaveValue('fixture-alternate');
  // The signed-in experience is a viewport-sized chat workspace, not a setup card.
  await expect(
    page.getByRole('heading', { name: /Room for better/ }),
  ).toBeHidden();
  await expect(page.getByLabel('Server URL')).toBeHidden();
  const sidebar = page.getByRole('complementary', { name: 'Chat sidebar' });
  const sidebarBox = await sidebar.boundingBox();
  const composerBox = await historyAccount
    .getByRole('textbox', { name: 'Message' })
    .boundingBox();
  expect(sidebarBox!.x + sidebarBox!.width).toBeLessThan(composerBox!.x);
  expect(composerBox!.y).toBeGreaterThan(page.viewportSize()!.height / 2);
  await historyAccount
    .getByRole('button', { name: 'Settings', exact: true })
    .click();
  await expect(
    page.getByRole('dialog', { name: 'Server settings' }),
  ).toBeVisible();
  await expect(page.getByLabel('Server URL')).toBeVisible();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Server settings' }),
  ).toBeHidden();

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(sidebar).toBeHidden();
  await expect(
    historyAccount.getByRole('textbox', { name: 'Message' }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollHeight <= innerHeight,
    ),
  ).toBe(true);
  await page.getByRole('button', { name: 'Open history' }).click();
  await expect(sidebar).toBeVisible();
  await historyAccount
    .getByRole('button', {
      name: 'account UI durable chat smoke test',
      exact: true,
    })
    .click();
  await expect(sidebar).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });

  const durable = await page.evaluate(
    async ({ username, password }) => {
      const base = 'http://127.0.0.1:4176/api/v1';
      const loginResponse = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const login = await loginResponse.json();
      const authorization = { Authorization: `Bearer ${login.sessionToken}` };
      const createResponse = await fetch(`${base}/chat/conversations`, {
        method: 'POST',
        headers: authorization,
      });
      const created = await createResponse.json();
      const commandResponse = await fetch(
        `${base}/chat/conversations/${created.id}/commands`,
        {
          method: 'POST',
          headers: { ...authorization, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'send',
            text: 'durable browser message',
            revision: created.revision,
            requestId: crypto.randomUUID(),
          }),
        },
      );
      let conversation = await commandResponse.json();
      const deadline = Date.now() + 5_000;
      while (conversation.run?.status === 'running' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        const snapshot = await fetch(
          `${base}/chat/conversations/${created.id}`,
          { headers: authorization },
        );
        conversation = await snapshot.json();
      }
      return {
        token: login.sessionToken as string,
        id: created.id as string,
        status: conversation.run?.status as string,
        messages: conversation.messages as { text: string }[],
      };
    },
    { username: 'browser_owner', password },
  );
  expect(durable.status).toBe('completed');
  expect(durable.messages.map((message) => message.text)).toEqual([
    'durable browser message',
    'Fixture: durable browser message — done.',
  ]);

  await page.reload();
  const recovered = await page.evaluate(
    async ({ token, id }) => {
      // Port 4177 is a separate process sharing only the SQLite data directory.
      const response = await fetch(
        `http://127.0.0.1:4177/api/v1/chat/conversations/${id}`,
        {
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      return { status: response.status, conversation: await response.json() };
    },
    { token: durable.token, id: durable.id },
  );
  expect(recovered.status).toBe(200);
  expect(recovered.conversation.messages).toHaveLength(2);
});
