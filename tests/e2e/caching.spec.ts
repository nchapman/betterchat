import { expect, test, type Page, type Route } from '@playwright/test';
import { OWNER } from './global-setup';

const CACHE = 'betterchat:queries:v1';
const PROMPT = 'Caching browser behavior';

async function warmChat(page: Page) {
  await page.goto('/');
  await page.getByLabel('Message', { exact: true }).fill(PROMPT);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.message.assistant')).toContainText(
    `Echo: ${PROMPT}`,
  );
  await expect(page).toHaveURL(/\/c\/[\w-]+$/);
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), CACHE))
    .toContain(`Echo: ${PROMPT}`);
}

async function seedPrivatePreferences(page: Page) {
  await page.evaluate(() => {
    localStorage.setItem(
      'betterchat:draft:private',
      JSON.stringify('Private draft'),
    );
    localStorage.setItem(
      'betterchat:models',
      JSON.stringify({ favorites: [], recents: [] }),
    );
  });
}

async function expectCleared(page: Page) {
  await expect(page).toHaveURL(/\/$/);
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          Object.keys(localStorage).filter(
            (entry) =>
              (entry === key &&
                /Caching browser behavior|"username"/.test(
                  localStorage.getItem(key) ?? '',
                )) ||
              entry.startsWith('betterchat:draft:') ||
              entry === 'betterchat:models',
          ),
        CACHE,
      ),
    )
    .toEqual([]);
}

test('reload renders cached shell and chat before APIs finish, then refreshes the chat', async ({
  page,
}) => {
  await warmChat(page);
  const chatPath = new URL(page.url()).pathname.replace('/c/', '/api/chats/');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requested = new Set<string>();
  const handler = async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    requested.add(path);
    await gate;
    if (path === chatPath) {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replaceAll(
          `Echo: ${PROMPT}`,
          'Updated background reply',
        ),
      });
    } else {
      await route.continue();
    }
  };
  await page.route('**/api/**', handler);
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(
      page.getByRole('link', { name: 'New chat', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Chats' })).toContainText(
      PROMPT,
    );
    await expect(page.locator('.message.user')).toHaveText(PROMPT);
    await expect(page.locator('.message.assistant')).toContainText(
      `Echo: ${PROMPT}`,
    );
    await expect
      .poll(() => requested.has('/api/session') && requested.has(chatPath))
      .toBe(true);
    release();
    await expect(page.locator('.message.assistant')).toContainText(
      'Updated background reply',
    );
  } finally {
    // Release before waiting for handlers: otherwise a failing assertion deadlocks cleanup.
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('a stale background history response cannot replace a streaming reply', async ({
  page,
}) => {
  await warmChat(page);
  const chatPath = new URL(page.url()).pathname.replace('/c/', '/api/chats/');
  const gate = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  await page.route(`**${chatPath}`, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replaceAll(
      `Echo: ${PROMPT}`,
      'Stale background reply',
    );
    requested.resolve();
    await gate.promise;
    await route.fulfill({ response, body });
  });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await requested.promise;
    await expect(page.locator('.message.assistant')).toContainText(
      `Echo: ${PROMPT}`,
    );
    await page
      .getByLabel('Message', { exact: true })
      .fill('Keep streaming [hold]');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.message.assistant').last()).toContainText(
      'Holding…',
    );
    const refreshed = page.waitForResponse(
      (response) => new URL(response.url()).pathname === chatPath,
    );
    gate.resolve();
    await refreshed;
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page.locator('.message.assistant').last()).toContainText(
      'Holding…',
    );
    await page.unrouteAll({ behavior: 'wait' });
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
    await expect(page.locator('.message.assistant')).toHaveCount(2);
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), CACHE))
      .toContain('Holding…');
  } finally {
    gate.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

for (const failure of ['401', 'null session'] as const) {
  test(`${failure} clears hydrated private data and returns to sign in`, async ({
    page,
  }) => {
    await warmChat(page);
    await seedPrivatePreferences(page);
    // Intercept rather than expire the shared authenticated session.
    let firstRequest = true;
    await page.route('**/api/session', (route) => {
      const unauthorized = failure === '401' && firstRequest;
      firstRequest = false;
      return route.fulfill({
        status: unauthorized ? 401 : 200,
        json: unauthorized
          ? { error: 'Session expired' }
          : { user: null, setupRequired: false },
      });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectCleared(page);
  });
}

test('a forbidden chat response preserves the authenticated shell and persisted session', async ({
  page,
}) => {
  await warmChat(page);
  await seedPrivatePreferences(page);
  const chatPath = new URL(page.url()).pathname.replace('/c/', '/api/chats/');
  await page.route(`**${chatPath}`, (route) =>
    route.fulfill({ status: 403, json: { error: 'Forbidden cache test' } }),
  );
  const forbidden = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === chatPath &&
      response.status() === 403,
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await forbidden;
  await expect(
    page.getByRole('button', { name: 'Account menu' }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/c\/[\w-]+$/);
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), CACHE))
    .toContain(OWNER.username);
  expect(
    await page.evaluate(() => localStorage.getItem('betterchat:draft:private')),
  ).toContain('Private draft');
  expect(
    await page.evaluate(() => localStorage.getItem('betterchat:models')),
  ).not.toBeNull();
});

test.describe('isolated logout', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('sign out clears private data in every open tab', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await page.getByLabel('Username').fill(OWNER.username);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      page.getByRole('link', { name: 'New chat', exact: true }),
    ).toBeVisible();
    await warmChat(page);
    await seedPrivatePreferences(page);
    const otherTab = await context.newPage();
    await otherTab.goto('/');
    await expect(
      otherTab.getByRole('button', { name: 'Account menu' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expectCleared(page);
    await expectCleared(otherTab);
    await otherTab.close();
    await page.reload();
    await expectCleared(page);
  });
});
