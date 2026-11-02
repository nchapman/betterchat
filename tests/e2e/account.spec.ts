import { openServerConnection } from './navigation';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { richDocumentFixtures } from '../fixtures/rich-documents';
import { ocrDocumentFixtures } from '../fixtures/ocr-documents';

async function openModelControls(account: Locator) {
  await closeChatsSidebar(account);
  const trigger = account
    .getByRole('button', { name: 'Model and connection', exact: true })
    .filter({ visible: true });
  await expect(trigger).toBeVisible();
  if (!(await trigger.evaluate((el) => el.closest('details')?.open))) {
    await trigger.click();
  }
}

// Launchers and their dialogs are portaled to document.body. Keep thread
// messages/composers account-scoped, but resolve the active options panel on page.
async function openChatsSidebar(account: Locator) {
  const sidebar = account.getByRole('complementary', {
    name: 'Chat sidebar',
    includeHidden: true,
  });
  await expect(sidebar).toBeAttached();
  if (!(await sidebar.isVisible()))
    await account
      .getByRole('button', { name: 'Open chats sidebar', exact: true })
      .filter({ visible: true })
      .click();
  await expect(sidebar).toBeVisible();
}

async function closeChatsSidebar(account: Locator) {
  const close = account.getByRole('button', {
    name: 'Close chats sidebar',
    exact: true,
  });
  if (await close.isVisible()) await close.click();
}

async function openOptions(account: Locator, name: string) {
  const trigger = account
    .getByRole('button', { name, exact: true })
    .filter({ visible: true });
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute('aria-expanded')) !== 'true')
    await trigger.click();
  const panel = account
    .page()
    .getByRole('group', { name, exact: true })
    .filter({ visible: true });
  await expect(panel).toBeVisible();
  return panel;
}

async function openSettings(account: Locator, destination?: string) {
  await openChatsSidebar(account);
  const panel = await openOptions(account, 'Settings');
  if (destination)
    await panel.getByRole('button', { name: destination, exact: true }).click();
  return panel;
}

async function openChatOptions(account: Locator, destination?: string) {
  await closeChatsSidebar(account);
  const panel = await openOptions(account, 'Chat options');
  if (destination)
    await panel.getByRole('button', { name: destination, exact: true }).click();
  return panel;
}

async function openHistoryOptions(account: Locator) {
  await openChatsSidebar(account);
  return openOptions(account, 'History options');
}

async function filterHistoryByProject(account: Locator, label: string) {
  const panel = await openHistoryOptions(account);
  const filter = panel.getByRole('combobox', {
    name: 'Filter by project',
    exact: true,
  });
  await filter.selectOption({ label });
  await filter.press('Escape');
}

async function deleteHistoryChat(account: Locator, title: string) {
  await openChatsSidebar(account);
  const panel = await openOptions(account, `Chat actions: ${title}`);
  await panel
    .getByRole('button', { name: 'Delete chat…', exact: true })
    .click();
}

async function openResponseDetails(account: Locator) {
  const panel = await openChatOptions(account);
  const summary = panel.getByText('Response details', { exact: true });
  if (!(await summary.evaluate((element) => element.closest('details')?.open)))
    await summary.click();
  return panel;
}

async function editLastMessage(account: Locator) {
  const message = account
    .locator('.chat-thread')
    .filter({ visible: true })
    .locator('.user-message')
    .last();
  await message.hover();
  await message
    .getByRole('button', { name: 'Edit last message', exact: true })
    .click();
}

// These browser flows share the single-owner bootstrap database.
test.describe.configure({ mode: 'default' });

const setupToken = 'e2e-owner-bootstrap-token-32chars';
const password = 'a sufficiently long password';

async function startNavigationChat(page: Page) {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account', exact: true });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await closeChatsSidebar(account);
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Navigation must preserve this composer draft 🌱');
  return account;
}

// Metadata reads are allowed on dialog open. Mutations (including discovery,
// retrieval, uploads, approvals and execution) require an explicit action.
function watchNavigationEffects(page: Page) {
  const effects: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.pathname.startsWith('/api/v1/') &&
      (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) ||
        /\/chat\/(models|backup)$/.test(url.pathname) ||
        (url.pathname.endsWith('/model-tools/catalog') &&
          url.searchParams.has('connectionId')))
    )
      effects.push(`${request.method()} ${url.pathname}${url.search}`);
  });
  return effects;
}

test('scrolls history endlessly and automatically retires idle views without losing drafts, model choices or reading position', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  const base = 'http://127.0.0.1:4176/api/v1';
  const login = await page.request.post(`${base}/auth/login`, {
    headers: { Origin: 'http://127.0.0.1:4173' },
    data: { username: 'browser_owner', password },
  });
  const headers = {
    Authorization: `Bearer ${(await login.json()).sessionToken}`,
  };
  const projectId = crypto.randomUUID();
  const name = `Paged history ${Date.now()}`;
  const importedResponse = await page.request.post(
    `${base}/chat/backup/import`,
    {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        backup: {
          format: 'betterchat.backup',
          version: 1,
          exportedAt: new Date().toISOString(),
          projects: [
            { id: projectId, name, instructions: '', model: '', revision: 0 },
          ],
          conversations: Array.from({ length: 55 }, (_, i) => ({
            id: crypto.randomUUID(),
            projectId,
            title: `Paged chat ${i}`,
            revision: 0,
            messages: [
              {
                id: crypto.randomUUID(),
                role: 'user',
                text: `Imported prompt ${i}`,
              },
              {
                id: crypto.randomUUID(),
                role: 'assistant',
                text: Array.from(
                  { length: 30 },
                  (_, line) =>
                    `Paragraph ${line}: a preserved history reading position.`,
                ).join('\n\n'),
              },
            ],
            run: null,
          })),
        },
      },
    },
  );
  expect(importedResponse.status()).toBe(200);
  const imported = (await importedResponse.json()) as {
    conversationIds: string[];
    projectIds: string[];
  };
  try {
    let failFirstTranscript = true;
    await page.route('**/api/v1/chat/conversations/*', async (route) => {
      if (
        failFirstTranscript &&
        route.request().method() === 'GET' &&
        /\/conversations\/[\da-f-]+$/.test(route.request().url())
      ) {
        failFirstTranscript = false;
        await route.fulfill({
          status: 503,
          json: {
            error: {
              code: 'UNAVAILABLE',
              message: 'One transcript is unavailable',
            },
          },
        });
      } else await route.continue();
    });
    await page.reload();
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      account.getByRole('button', { name: 'New chat', exact: true }),
    ).toBeEnabled();
    await expect(account.getByRole('alert')).toContainText(
      'One transcript is unavailable',
    );
    await account
      .locator('.account-chat-history-item')
      .first()
      .getByRole('button')
      .first()
      .click();
    await filterHistoryByProject(account, name);
    const rows = account.locator('.account-chat-history-item');
    await expect(rows).toHaveCount(50);
    const composer = account
      .getByRole('textbox', { name: 'Message', exact: true })
      .filter({ visible: true });
    await expect(composer).toBeEnabled();
    await composer.fill('Draft survives history paging');
    let transcriptGets = 0;
    page.on('request', (request) => {
      if (
        request.method() === 'GET' &&
        /\/chat\/conversations\/[\da-f-]+$/.test(request.url())
      )
        transcriptGets++;
    });
    const history = account.getByRole('navigation', {
      name: 'Conversation history',
    });
    await expect(
      account.getByRole('button', { name: /^(Previous|Next|Last)$/ }),
    ).toHaveCount(0);
    let moreRequests = 0;
    await page.route('**/api/v1/chat/history**', async (route) => {
      if (!new URL(route.request().url()).searchParams.has('cursor'))
        return route.continue();
      moreRequests++;
      if (moreRequests === 1)
        await route.fulfill({
          status: 503,
          json: {
            error: {
              code: 'UNAVAILABLE',
              message: 'Temporary history failure',
            },
          },
        });
      else await route.continue();
    });
    await history.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const retry = history.getByRole('button', { name: 'Retry loading chats' });
    await expect(retry).toBeVisible();
    await expect(rows).toHaveCount(50);
    await expect(composer).toHaveValue('Draft survives history paging');
    expect(moreRequests).toBe(1);
    await retry.click();
    await expect(rows).toHaveCount(55);
    expect(moreRequests).toBe(2);
    expect(
      new Set(
        await rows.locator(':scope > button.text-button').allTextContents(),
      ).size,
    ).toBe(55);
    await expect(composer).toHaveValue('Draft survives history paging');
    expect(transcriptGets).toBe(0);
    const target = rows.last().getByRole('button').first();
    const title = (await target.innerText()).trim();
    await target.click();
    await expect(composer).toHaveValue('');
    await composer.fill('Saved across automatic view retirement');
    expect(transcriptGets).toBeGreaterThan(0);
    const retiredId = await account
      .locator('.chat-thread')
      .filter({ visible: true })
      .getAttribute('data-conversation-id');
    await openModelControls(account);
    await account
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true })
      .fill('unsent-cached-model');
    await account
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true })
      .press('Escape');
    await editLastMessage(account);
    await account
      .getByRole('textbox', { name: 'Edit last message', exact: true })
      .filter({ visible: true })
      .fill('Edit survives automatic view retirement');
    const viewport = account
      .locator('.chat-viewport')
      .filter({ visible: true });
    await viewport.evaluate((element) => {
      element.scrollTop = 100;
    });
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBe(100);
    // A retained (still mounted) view must preserve reading position too.
    await rows.first().getByRole('button').first().click();
    await target.click();
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBe(100);
    for (let i = 0; i < 23; i++) {
      const choice = rows.nth(i).getByRole('button').first();
      await choice.click();
      await expect(choice).toHaveAttribute('aria-current', 'page');
      await expect(
        account
          .getByRole('status', { name: 'Generation status' })
          .filter({ visible: true }),
      ).toHaveText('Ready');
      await expect(
        account
          .locator('.chat-thread')
          .filter({ visible: true })
          .getByRole('textbox', { name: 'Message', exact: true }),
      ).toBeEnabled();
    }
    await expect(account.locator('.chat-thread')).toHaveCount(20);
    await expect(
      account.locator(`[data-conversation-id="${retiredId}"]`),
    ).toHaveCount(0);
    await expect(
      account.getByRole('button', { name: 'Open chats', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('dialog', {
        name: 'Open chats',
        exact: true,
        includeHidden: true,
      }),
    ).toHaveCount(0);
    await expect(account.getByRole('alert')).toHaveCount(0);
    await expect(rows).toHaveCount(55);
    await account
      .getByRole('navigation', { name: 'Conversation history' })
      .getByRole('button', { name: title, exact: true })
      .click();
    await expect(
      account
        .getByRole('textbox', { name: 'Edit last message', exact: true })
        .filter({ visible: true }),
    ).toHaveValue('Edit survives automatic view retirement');
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollTop))
      .toBe(100);
    await openModelControls(account);
    await expect(
      account
        .getByRole('combobox', { name: 'Model', exact: true })
        .filter({ visible: true }),
    ).toHaveValue('unsent-cached-model');
    await account
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true })
      .press('Escape');
    await account
      .getByRole('button', { name: 'Cancel edit', exact: true })
      .filter({ visible: true })
      .click();
    await expect(composer).toHaveValue(
      'Saved across automatic view retirement',
    );
  } finally {
    for (const id of imported.conversationIds)
      expect(
        (
          await page.request.delete(`${base}/chat/conversations/${id}`, {
            headers,
          })
        ).ok(),
      ).toBe(true);
    for (const id of imported.projectIds)
      expect(
        (
          await page.request.delete(`${base}/chat/projects/${id}`, { headers })
        ).ok(),
      ).toBe(true);
  }
});

test('removes deleted images from an unsaved selection and requires renewed consent', async ({
  page,
}) => {
  const created = page.waitForResponse(
    (response) =>
      response.url().endsWith('/chat/conversations') &&
      response.request().method() === 'POST',
  );
  const account = await startNavigationChat(page);
  const chatId = (await (await created).json()).id;
  const base = 'http://127.0.0.1:4176/api/v1';
  const login = await page.request.post(`${base}/auth/login`, {
    headers: { Origin: 'http://127.0.0.1:4173' },
    data: { username: 'browser_owner', password },
  });
  expect(login.ok()).toBe(true);
  const headers = {
    Authorization: `Bearer ${(await login.json()).sessionToken}`,
  };
  const names = [`keep-${Date.now()}.png`, `remove-${Date.now()}.png`];
  try {
    await openChatOptions(account, 'Documents & images');
    const dialog = page.getByRole('dialog', {
      name: 'Documents and knowledge',
      exact: true,
    });
    const fixture = ocrDocumentFixtures()[0]!;
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    for (const name of names) {
      await dialog
        .getByLabel('Document file', { exact: true })
        .setInputFiles({ name, mimeType: 'image/png', buffer: fixture.bytes });
      await dialog
        .getByRole('button', { name: 'Upload document', exact: true })
        .click();
      await expect(
        dialog.getByRole('button', { name: `Delete ${name}`, exact: true }),
      ).toBeEnabled();
    }
    await dialog.getByRole('tab', { name: 'Images', exact: true }).click();
    for (const name of names)
      await dialog
        .getByRole('checkbox', { name: `Image pixels: ${name}`, exact: true })
        .check();
    const consent = dialog.getByRole('checkbox', {
      name: 'Send selected image pixels to the model provider',
      exact: true,
    });
    await consent.check();
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    page.once('dialog', (confirmation) => confirmation.accept());
    await dialog
      .getByRole('button', { name: `Delete ${names[1]}`, exact: true })
      .click();
    await expect(
      dialog.getByRole('button', { name: `Delete ${names[1]}`, exact: true }),
    ).toHaveCount(0);
    await dialog.getByRole('tab', { name: 'Images', exact: true }).click();
    await expect(
      dialog.getByRole('checkbox', {
        name: `Image pixels: ${names[0]}`,
        exact: true,
      }),
    ).toBeChecked();
    await expect(consent).not.toBeChecked();
    const use = dialog.getByRole('button', { name: 'Use images', exact: true });
    await expect(use).toBeDisabled();
    await consent.check();
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith('/images') &&
        response.request().method() === 'POST',
    );
    await use.click();
    expect((await saved).ok()).toBe(true);
    await dialog
      .getByText('Review images included in future sends, edits, and retries', {
        exact: true,
      })
      .click();
    await expect(dialog.getByLabel('Active vision images')).toContainText(
      names[0]!,
    );
    await expect(dialog.getByLabel('Active vision images')).not.toContainText(
      names[1]!,
    );
  } finally {
    // These flows share the owner database; leave no selected-image chat for the next test.
    await page.request.delete(`${base}/chat/conversations/${chatId}`, {
      headers,
    });
    const library = await page.request.get(`${base}/chat/documents`, {
      headers,
    });
    expect(library.ok()).toBe(true);
    for (const file of await library.json()) {
      if (names.includes(file.name))
        await page.request.delete(`${base}/chat/documents/${file.id}`, {
          headers,
        });
    }
  }
});

test('sends consented vision pixels and preserves frozen sources after original deletion', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  const newChat = account.getByRole('button', {
    name: 'New chat',
    exact: true,
  });
  await expect(newChat).toBeEnabled();
  const base = 'http://127.0.0.1:4176/api/v1';
  const login = await page.request.post(`${base}/auth/login`, {
    headers: { Origin: 'http://127.0.0.1:4173' },
    data: { username: 'browser_owner', password },
  });
  expect(login.ok()).toBe(true);
  const headers = {
    Authorization: `Bearer ${(await login.json()).sessionToken}`,
  };
  let providerId: string | undefined;
  let documentId: string | undefined;
  let chatId: string | undefined;
  try {
    const provider = await page.request.post(`${base}/chat/providers`, {
      headers,
      data: {
        name: 'Vision fixture',
        scope: 'personal',
        baseURL: 'http://127.0.0.1:4175/v1',
        model: 'fixture-model',
        apiKey: 'fixture-provider-key',
        modelOverrides: [{ id: 'fixture-model', imageInput: true }],
      },
    });
    expect(provider.ok()).toBe(true);
    providerId = (await provider.json()).id;
    await openSettings(account, 'AI providers');
    const connections = page.getByRole('dialog', {
      name: 'Provider connections',
    });
    await connections
      .getByRole('button', { name: 'Refresh connections' })
      .click();
    await expect(connections).toContainText('Vision fixture');
    await connections
      .getByRole('button', { name: 'Close connections' })
      .click();
    const created = page.waitForResponse(
      (r) =>
        r.url().endsWith('/chat/conversations') &&
        r.request().method() === 'POST',
    );
    await newChat.click();
    chatId = (await (await created).json()).id;
    await openModelControls(account);
    await account
      .getByRole('combobox', { name: 'Connection', exact: true })
      .filter({ visible: true })
      .selectOption(providerId!);
    const composer = account
      .getByRole('textbox', { name: 'Message', exact: true })
      .filter({ visible: true });
    const prompt = `Describe consented image ${Date.now()}`;
    await composer.fill(prompt);
    await openChatOptions(account, 'Documents & images');
    const documents = page.getByRole('dialog', {
      name: 'Documents and knowledge',
      exact: true,
    });
    const fixture = ocrDocumentFixtures()[0]!;
    const uploaded = page.waitForResponse(
      (r) => r.url().endsWith('/documents') && r.request().method() === 'POST',
    );
    await documents.getByRole('tab', { name: 'Upload', exact: true }).click();
    await documents.getByLabel('Document file', { exact: true }).setInputFiles({
      name: fixture.name,
      mimeType: 'image/png',
      buffer: fixture.bytes,
    });
    await documents
      .getByRole('button', { name: 'Upload document', exact: true })
      .click();
    documentId = (await (await uploaded).json()).id;
    await documents
      .getByRole('tab', { name: 'Documents', exact: true })
      .click();
    await documents
      .getByRole('checkbox', {
        name: `Select ${fixture.name}`,
        exact: true,
      })
      .check();
    await documents.getByRole('tab', { name: 'Images', exact: true }).click();
    const vision = documents.getByRole('region', { name: 'Vision images' });
    await expect(vision).toContainText('No active vision images.');
    const useImages = vision.getByRole('button', {
      name: 'Use images',
      exact: true,
    });
    await expect(useImages).toBeDisabled();
    await vision
      .getByRole('checkbox', {
        name: `Image pixels: ${fixture.name}`,
        exact: true,
      })
      .check();
    await expect(useImages).toBeDisabled();
    await vision
      .getByRole('checkbox', {
        name: 'Send selected image pixels to the model provider',
        exact: true,
      })
      .check();
    await useImages.click();
    await documents
      .getByText('Review images included in future sends, edits, and retries', {
        exact: true,
      })
      .click();
    await expect(documents.getByLabel('Active vision images')).toContainText(
      fixture.name,
    );
    await documents
      .getByRole('button', { name: 'Close documents', exact: true })
      .click();
    await expect(composer).toHaveValue(prompt);
    await expect(
      account
        .getByLabel('Selected vision images', { exact: true })
        .filter({ visible: true }),
    ).toContainText(fixture.name);
    const send = account
      .getByRole('button', { name: 'Send', exact: true })
      .filter({ visible: true });
    await send.click();
    await expect(
      account.locator('.assistant-message').filter({ visible: true }).last(),
    ).toContainText('Vision fixture received 1 sanitized image(s).');
    await expect(
      account
        .getByRole('status', { name: 'Generation status' })
        .filter({ visible: true }),
    ).toHaveText('Ready');
    const snapshotResponse = await page.request.get(
      `${base}/chat/conversations/${chatId}`,
      { headers },
    );
    expect(snapshotResponse.ok()).toBe(true);
    const snapshot = await snapshotResponse.json();
    expect(snapshot.run.context.estimatedImageTokens).toBe(2048);
    const image = snapshot.run.context.imageSources[0];
    expect(image).toMatchObject({
      documentId,
      name: fixture.name,
      mediaType: 'image/png',
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      normalized: {
        width: 1024,
        height: 154,
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        bytes: expect.any(Number),
      },
    });
    expect(JSON.stringify(snapshot)).not.toMatch(
      /data:image|base64|iVBORw0KGgo|\/9j\//,
    );
    const citation = account
      .getByRole('button', {
        name: `Inspect source: ${fixture.name}`,
        exact: true,
      })
      .filter({ visible: true });
    const inspect = async () => {
      await citation.click();
      const sources = page.getByRole('dialog', {
        name: 'Answer sources',
        exact: true,
      });
      await expect(sources).toContainText(fixture.name);
      await expect(sources).toContainText(
        'Metadata only. Image pixels are not stored in this snapshot.',
      );
      await expect(sources).toContainText(
        `Original file SHA-256: ${image.sha256}`,
      );
      await expect(sources).toContainText(
        `Normalized SHA-256: ${image.normalized.sha256}`,
      );
      await expect(sources).toContainText('Normalized dimensions: 1024 × 154');
      await expect(sources.locator('img')).toHaveCount(0);
      await sources
        .getByRole('button', { name: 'Close answer sources' })
        .click();
    };
    await inspect();
    expect(
      (
        await page.request.delete(`${base}/chat/documents/${documentId}`, {
          headers,
        })
      ).ok(),
    ).toBe(true);
    documentId = undefined;
    const requestCount = async () =>
      (await (await page.request.get('http://127.0.0.1:4175/requests')).json())
        .length;
    const before = await requestCount();
    const retained = 'Keep this draft when the original image is unavailable';
    await composer.fill(retained);
    const rejected = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.status() === 409 &&
        r.url().includes(`/conversations/${chatId}/`),
    );
    await send.click();
    await rejected;
    await expect(
      account.getByRole('alert').filter({ visible: true }),
    ).toContainText('unavailable');
    await expect(composer).toHaveValue(retained);
    expect(await requestCount()).toBe(before);
    await openChatOptions(account, 'Documents & images');
    await documents
      .getByRole('button', { name: 'Clear selected images', exact: true })
      .click();
    await expect(vision).toContainText('No active vision images.');
    await documents
      .getByRole('button', { name: 'Close documents', exact: true })
      .click();
    await expect(composer).toHaveValue(retained);
    await send.click();
    await expect(
      account.getByText(`Fixture: ${retained} — done.`, { exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    await inspect();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(375);
  } finally {
    for (const [kind, id] of [
      ['conversations', chatId],
      ['documents', documentId],
      ['providers', providerId],
    ]) {
      if (id)
        expect(
          (
            await page.request.delete(`${base}/chat/${kind}/${id}`, { headers })
          ).ok(),
        ).toBe(true);
    }
  }
});

test('persists appearance and keyboard/pointer sidebar sizing without losing the composer draft', async ({
  page,
}) => {
  await page.goto('/');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const login = async () => {
    const setup = account.getByLabel('One-time setup token');
    await expect(
      setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
    ).toBeVisible();
    if (await setup.isVisible()) {
      await setup.fill(setupToken);
      await account.getByLabel('Display name').fill('Browser Owner');
    }
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account
      .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
      .click();
    await expect(
      account.getByRole('button', { name: 'New chat', exact: true }),
    ).toBeEnabled();
  };
  await login();
  const composer = account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true });
  if ((await composer.count()) === 0)
    await account
      .getByRole('button', { name: 'New chat', exact: true })
      .click();
  await composer.fill(
    'Appearance sample\n```js\nconst value = "visible";\n```\nEnd sample.',
  );
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    account
      .getByRole('status', { name: 'Generation status' })
      .filter({ visible: true }),
  ).toHaveText('Ready');
  const draft = '  Preserve my appearance draft 🌱\nnext line  ';
  await composer.fill(draft);
  const background = () =>
    page.evaluate(
      () => getComputedStyle(document.documentElement).backgroundColor,
    );
  await expect
    .poll(() =>
      page.evaluate(() => ({
        background: getComputedStyle(document.documentElement).backgroundColor,
        selected: document.documentElement.dataset.theme,
        scheme: getComputedStyle(document.documentElement).colorScheme,
        media: matchMedia('(prefers-color-scheme: dark)').matches,
        stored: localStorage.getItem('betterchat.theme.v1'),
      })),
    )
    .toEqual({
      background: 'rgb(33, 33, 33)',
      selected: 'dark',
      scheme: 'dark',
      media: true,
      stored: null,
    });
  await openSettings(account, 'Appearance');
  const dialog = page.getByRole('dialog', { name: 'Appearance', exact: true });
  const theme = dialog.getByRole('combobox', { name: 'Theme' });
  await expect(theme).toHaveValue('system');
  await expect(dialog).toContainText('Reduced motion: On');
  await theme.selectOption('light');
  await expect.poll(background).toBe('rgb(255, 255, 255)');
  await theme.selectOption('dark');
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await expect.poll(background).toBe('rgb(33, 33, 33)');
  await theme.selectOption('system');
  await expect.poll(background).toBe('rgb(255, 255, 255)');
  await page.emulateMedia({
    colorScheme: 'dark',
    reducedMotion: 'no-preference',
  });
  await expect(dialog).toContainText('Reduced motion: Off');
  await expect.poll(background).toBe('rgb(33, 33, 33)');
  await theme.selectOption('light');
  await theme.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(
    account.getByRole('button', { name: 'Settings', exact: true }),
  ).toBeFocused();
  const resize = page.getByRole('separator', { name: 'Resize chat sidebar' });
  // Settings is the last sidebar control; Tab reaches the resize separator.
  for (let steps = 0; steps < 3; steps++) {
    await page.keyboard.press('Tab');
    if (await resize.evaluate((element) => document.activeElement === element))
      break;
  }
  await expect(resize).toBeFocused();
  await resize.press('End');
  await expect(resize).toHaveAttribute('aria-valuenow', '380');
  await resize.press('ArrowRight');
  await expect(resize).toHaveAttribute('aria-valuenow', '380');
  await resize.press('Home');
  await expect(resize).toHaveAttribute('aria-valuenow', '220');
  await resize.press('ArrowRight');
  await expect(resize).toHaveAttribute('aria-valuenow', '230');
  await expect(resize).toHaveCSS('outline-style', 'solid');
  await resize.press('Enter');
  const box = (await resize.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 65, box.y + 80);
  await page.mouse.up();
  await expect(resize).toHaveAttribute('aria-valuenow', '325');
  await expect(composer).toHaveValue(draft);
  await page.reload();
  await login();
  await expect(resize).toHaveAttribute('aria-valuenow', '325');
  await expect.poll(background).toBe('rgb(255, 255, 255)');
  await expect(composer).toHaveValue(draft);
  // Theme colors must remain readable, including highlighted code and primary actions.
  const contrast = () =>
    page.evaluate(() => {
      const luminance = (color: string) => {
        const rgb = color
          .match(/[\d.]+/g)!
          .slice(0, 3)
          .map(Number)
          .map((v) => {
            const c = v / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
        return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
      };
      const surface = getComputedStyle(
        document.querySelector('.account-chat')!,
      ).backgroundColor;
      const color = getComputedStyle(
        document.querySelector('.hljs-keyword')!,
      ).color;
      const a = luminance(surface),
        b = luminance(color);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
  const otherTab = await page.context().newPage();
  await otherTab.goto('/');
  await otherTab
    .getByRole('button', { name: 'Appearance', exact: true })
    .filter({ visible: true })
    .click();
  await otherTab
    .getByRole('dialog', { name: 'Appearance', exact: true })
    .getByRole('combobox', { name: 'Theme' })
    .selectOption('dark');
  await expect.poll(background).toBe('rgb(33, 33, 33)');
  expect(await contrast()).toBeGreaterThanOrEqual(4.5);
  await otherTab.close();
  await page.setViewportSize({ width: 760, height: 812 });
  await resize.focus();
  await resize.press('End');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    760,
  );
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(resize).toBeHidden();
  await openSettings(account);
  await expect(
    page.getByRole('button', { name: 'Appearance', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await closeChatsSidebar(account);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await expect(composer).toHaveValue(draft);
});

test('keeps appearance usable when browser preference storage fails', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem,
      set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'betterchat.theme.v1') throw new Error('denied');
      return get.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (key === 'betterchat.theme.v1') throw new Error('quota');
      return set.call(this, key, value);
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Appearance', exact: true });
  await expect(dialog.getByRole('alert')).toContainText('could not be loaded');
  await dialog.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  await expect(dialog.getByRole('alert')).toContainText('could not be saved');
  expect(
    await page.evaluate(
      () => getComputedStyle(document.documentElement).backgroundColor,
    ),
  ).toBe('rgb(33, 33, 33)');
});

test('searches the full model catalog and preserves connection-scoped favorites and recents', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const login = async () => {
    const setup = account.getByLabel('One-time setup token');
    await expect(
      setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
    ).toBeVisible();
    if (await setup.isVisible()) {
      await setup.fill(setupToken);
      await account.getByLabel('Display name').fill('Browser Owner');
    }
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account
      .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
      .click();
    await expect(
      account.getByRole('button', { name: 'New chat', exact: true }),
    ).toBeEnabled();
  };
  await login();
  await openSettings(account, 'AI providers');
  const connections = page.getByRole('dialog', {
    name: 'Provider connections',
  });
  await connections.getByRole('button', { name: 'Add connection' }).click();
  await connections.getByLabel('Connection name').fill('Large model catalog');
  await connections
    .getByLabel('API base URL')
    .fill('http://127.0.0.1:4175/catalog/v1');
  await connections.getByLabel('Default model ID').fill('fixture-catalog-000');
  await connections
    .getByLabel('API key', { exact: true })
    .fill('fixture-provider-key');
  const savedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/chat/providers') &&
      response.request().method() === 'POST',
  );
  await connections.getByRole('button', { name: 'Save connection' }).click();
  const saved = (await (await savedResponse).json()) as { id: string };
  await connections.getByRole('button', { name: 'Close connections' }).click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await openModelControls(account);
  const connection = account
    .getByRole('combobox', { name: 'Connection', exact: true })
    .filter({ visible: true });
  const model = account
    .getByRole('combobox', { name: 'Model', exact: true })
    .filter({ visible: true });
  const composer = account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true });
  const browse = account
    .getByRole('button', { name: 'Browse models', exact: true })
    .filter({ visible: true });
  await connection.selectOption(saved.id);
  await composer.fill('  keep picker draft 🌱  ');
  await browse.click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await expect(picker).toContainText('250 matching models of 250');
  await expect(
    picker.getByRole('region', { name: 'Favorite models' }),
  ).toHaveCount(0);
  await expect(
    picker.getByRole('region', { name: 'Recent model selections' }),
  ).toHaveCount(0);
  await expect(
    picker.getByRole('region', { name: 'Catalog results' }).getByRole('button'),
  ).toHaveCount(50);
  await picker.getByLabel('Filter models').fill('249');
  await expect(picker).toContainText('1 matching models of 250');
  await picker
    .getByRole('region', { name: 'Catalog results' })
    .getByRole('button', {
      name: 'fixture-catalog-249',
      exact: true,
    })
    .click();
  await expect(model).toHaveValue('fixture-catalog-249');
  await expect(composer).toHaveValue('  keep picker draft 🌱  ');
  await account
    .getByRole('button', { name: 'Favorite current model', exact: true })
    .filter({ visible: true })
    .click();
  await account
    .getByRole('button', { name: 'Unfavorite current model', exact: true })
    .filter({ visible: true })
    .click();
  await account
    .getByRole('button', { name: 'Favorite current model', exact: true })
    .filter({ visible: true })
    .click();
  await browse.click();
  await expect(
    picker.getByRole('region', { name: 'Favorite models' }),
  ).toContainText('fixture-catalog-249');
  await expect(
    picker
      .getByRole('region', { name: 'Recent model selections' })
      .getByRole('button'),
  ).toHaveCount(1);
  await picker.getByRole('button', { name: 'Close model picker' }).click();
  // Canonical manual IDs are saved without requiring catalog membership.
  await model.fill('  fixture-catalog-999  ');
  await account
    .getByRole('button', { name: 'Favorite current model', exact: true })
    .filter({ visible: true })
    .click();
  await model.fill('bad\tmodel');
  await expect(
    account
      .getByRole('button', { name: 'Favorite current model', exact: true })
      .filter({ visible: true }),
  ).toBeDisabled();
  await browse.click();
  await picker
    .getByRole('region', { name: 'Favorite models' })
    .getByRole('button', {
      name: 'fixture-catalog-999 — Not in current catalog (manual ID)',
      exact: true,
    })
    .click();
  await expect(model).toHaveValue('fixture-catalog-999');
  const prompt = `picker manual model [hold] ${crypto.randomUUID()}`;
  await composer.fill(prompt);
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  const generation = account
    .getByRole('status', { name: 'Generation status' })
    .filter({ visible: true });
  await expect(generation).toHaveText('Generating');
  await openModelControls(account);
  await expect(browse).toBeDisabled();
  await expect(model).toBeDisabled();
  await expect(
    account.getByText(`Fixture: ${prompt}`, { exact: true }),
  ).toBeVisible();
  await expect(
    account
      .getByRole('button', { name: 'Unfavorite current model', exact: true })
      .filter({ visible: true }),
  ).toBeDisabled();
  expect(
    (
      await page.request.post('http://127.0.0.1:4175/release', {
        data: { prompt },
      })
    ).ok(),
  ).toBe(true);
  await expect(generation).toHaveText('Ready');
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  const calls = (await (
    await page.request.get('http://127.0.0.1:4175/requests')
  ).json()) as { prompt: string; model: string }[];
  expect(calls.findLast((call) => call.prompt === prompt)?.model).toBe(
    'fixture-catalog-999',
  );
  await composer.fill('survives picker reload');
  await openModelControls(account);
  await connection.selectOption('');
  await browse.click();
  await expect(
    picker.getByRole('region', { name: 'Favorite models' }).getByRole('button'),
  ).toHaveCount(0);
  await expect(
    picker
      .getByRole('region', { name: 'Recent model selections' })
      .getByRole('button'),
  ).toHaveCount(0);
  await picker.getByRole('button', { name: 'Close model picker' }).click();
  await connection.selectOption(saved.id);
  await page.reload();
  await login();
  await expect(composer).toHaveValue('survives picker reload');
  await openModelControls(account);
  await browse.click();
  await expect(
    picker.getByRole('region', { name: 'Favorite models' }),
  ).toContainText('fixture-catalog-249');
  await expect(
    picker
      .getByRole('region', { name: 'Recent model selections' })
      .getByRole('button')
      .first(),
  ).toContainText('fixture-catalog-999');
  await expect(
    picker
      .getByRole('region', { name: 'Recent model selections' })
      .getByRole('button'),
  ).toHaveCount(2);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await picker.getByLabel('Filter models').press('Escape');
  await expect(picker).not.toBeVisible();
  await expect(browse).toBeFocused();
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('betterchat.models.v1')) throw new Error('quota');
      return original.call(this, key, value);
    };
  });
  await model.fill('fixture-catalog-998');
  await account
    .getByRole('button', { name: 'Favorite current model', exact: true })
    .filter({ visible: true })
    .click();
  await browse.click();
  await expect(picker.getByRole('status')).toContainText('tab only');
  await expect(
    picker.getByRole('region', { name: 'Favorite models' }),
  ).toContainText('fixture-catalog-998');
  await picker.getByRole('button', { name: 'Close model picker' }).click();
  await expect(composer).toHaveValue('survives picker reload');
});

test('manages saved connections and preserves provider selection through reload and deletion', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await openSettings(account, 'AI providers');
  const dialog = page.getByRole('dialog', { name: 'Provider connections' });
  const navigationEffects = watchNavigationEffects(page);
  await expect(dialog.getByLabel('Connection name')).toBeHidden();
  await dialog.getByRole('button', { name: 'Add connection' }).click();
  await dialog
    .getByLabel('Connection name')
    .fill('Discard this unsaved connection');
  await dialog
    .getByRole('button', { name: 'Back to connections', exact: true })
    .click();
  await expect(dialog.getByLabel('Connection name')).toBeHidden();
  expect(navigationEffects).toEqual([]);
  await dialog.getByRole('button', { name: 'Add connection' }).click();
  await dialog.getByLabel('Connection name').fill('Fixture saved connection');
  expect(navigationEffects).toEqual([]);
  await dialog.getByLabel('API base URL').fill('http://127.0.0.1:4175/v1');
  await dialog.getByLabel('Default model ID').fill('fixture-alternate');
  await dialog
    .getByLabel('API key', { exact: true })
    .fill('fixture-provider-key');
  await dialog
    .getByText('Model metadata overrides (0)', { exact: true })
    .click();
  await dialog
    .getByRole('button', { name: 'Add model override', exact: true })
    .click();
  const override = dialog.getByRole('group', {
    name: 'Model override 1',
    exact: true,
  });
  await override.getByLabel('Override model ID').fill('fixture-alternate');
  await override.getByLabel('Declared context window').fill('131072');
  await override
    .getByRole('combobox', { name: 'Image input', exact: true })
    .selectOption('false');
  await override
    .getByRole('combobox', { name: 'Tool calling', exact: true })
    .selectOption('true');
  const savedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/chat/providers') &&
      response.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Save connection' }).click();
  const response = await savedResponse;
  expect(response.status()).toBe(201);
  const saved = (await response.json()) as { id: string };
  expect(JSON.stringify(saved)).not.toContain('fixture-provider-key');
  await dialog
    .getByRole('button', { name: 'Edit Fixture saved connection' })
    .click();
  await expect(dialog.getByLabel('API key', { exact: true })).toHaveValue('');
  await dialog
    .getByText('Model metadata overrides (1)', { exact: true })
    .click();
  await expect(
    override.getByRole('combobox', { name: 'Image input', exact: true }),
  ).toHaveValue('false');
  await expect(override.getByLabel('Declared context window')).toHaveValue(
    '131072',
  );
  await dialog.getByLabel('Connection name').fill('Renamed fixture');
  await dialog.getByText('Advanced headers', { exact: true }).click();
  await dialog.getByLabel('Custom headers (JSON)').fill('{invalid');
  await dialog.getByRole('button', { name: 'Save connection' }).click();
  await expect(dialog.getByRole('alert')).toContainText(
    'must be a JSON object',
  );
  await dialog.getByLabel('Custom headers (JSON)').fill('');
  await dialog.getByRole('button', { name: 'Save connection' }).click();
  await dialog
    .getByRole('button', { name: 'Test discovery Renamed fixture' })
    .click();
  await expect(dialog.getByRole('status')).toContainText(
    '2 model IDs available',
  );
  await dialog.getByRole('button', { name: 'Close connections' }).click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await openModelControls(account);
  await account
    .getByRole('combobox', { name: 'Connection', exact: true })
    .filter({ visible: true })
    .selectOption(saved.id);
  await expect(
    account
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('fixture-alternate');
  await account
    .getByText(/^Model info/)
    .filter({ visible: true })
    .click();
  const modelInfo = account.locator('.model-info').filter({ visible: true });
  await expect(modelInfo).toContainText(
    'Image input: Unsupported (owner override)',
  );
  await expect(modelInfo).toContainText(
    'Tool calling: Supported (owner override)',
  );
  await expect(modelInfo).toContainText('Reasoning: Unknown (unknown)');
  await expect(modelInfo).toContainText('131,072 (owner override)');
  await account
    .getByRole('combobox', { name: 'Model', exact: true })
    .filter({ visible: true })
    .fill('unlisted-no-override');
  await expect(modelInfo).toContainText('Image input: Unknown (unknown)');
  await account
    .getByRole('combobox', { name: 'Model', exact: true })
    .filter({ visible: true })
    .fill('fixture-alternate');
  await expect(modelInfo).toContainText(
    'Image input: Unsupported (owner override)',
  );
  await account
    .getByText(/^Model info/)
    .filter({ visible: true })
    .click();
  await account
    .getByRole('textbox', { name: 'Message' })
    .fill('saved connection UI validation');
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText('Fixture: saved connection UI validation — done.'),
  ).toBeVisible();
  const requests = await (
    await page.request.get('http://127.0.0.1:4175/requests')
  ).json();
  expect(requests).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        prompt: 'saved connection UI validation',
        model: 'fixture-alternate',
      }),
    ]),
  );
  await page.reload();
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account.getByRole('button', { name: 'Sign in' }).click();
  await openModelControls(account);
  await expect(
    account
      .getByRole('combobox', { name: 'Connection', exact: true })
      .filter({ visible: true }),
  ).toHaveValue(saved.id);
  await expect(
    account
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('fixture-alternate');
  await page.setViewportSize({ width: 390, height: 844 });
  await openSettings(account, 'AI providers');
  await dialog
    .getByRole('button', { name: 'Edit Renamed fixture', exact: true })
    .click();
  await dialog
    .getByText('Model metadata overrides (1)', { exact: true })
    .click();
  await expect(
    override.getByRole('combobox', { name: 'Image input', exact: true }),
  ).toHaveValue('false');
  await dialog
    .getByRole('button', { name: 'Remove model override 1', exact: true })
    .click();
  await dialog
    .getByRole('button', { name: 'Save connection', exact: true })
    .click();
  await expect(dialog.getByRole('status')).toContainText('Connection saved');
  await dialog.getByRole('button', { name: 'Close connections' }).click();
  await openModelControls(account);
  await account
    .getByText(/^Model info/)
    .filter({ visible: true })
    .click();
  await expect(modelInfo).toContainText('Image input: Unknown (unknown)');
  await expect(modelInfo).toContainText('Context window: Unknown (unknown)');
  await account
    .getByText(/^Model info/)
    .filter({ visible: true })
    .click();
  await openSettings(account, 'AI providers');
  await dialog.getByRole('button', { name: 'Delete Renamed fixture' }).click();
  await dialog
    .getByRole('button', { name: 'Confirm delete connection' })
    .click();
  await expect(dialog.getByRole('status')).toContainText('Connection deleted');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await dialog.getByRole('button', { name: 'Close connections' }).click();
  await expect(account.getByRole('alert')).toContainText(
    'removed or is no longer accessible',
  );
  await closeChatsSidebar(account);
  await account
    .getByRole('textbox', { name: 'Message' })
    .fill('draft after deletion');
  await expect(
    account.getByRole('button', { name: 'Send', exact: true }),
  ).toBeDisabled();
  await openModelControls(account);
  await account
    .getByRole('combobox', { name: 'Connection', exact: true })
    .filter({ visible: true })
    .selectOption('');
  await expect(
    account.getByRole('button', { name: 'Send', exact: true }),
  ).toBeEnabled();
  await expect(account.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'draft after deletion',
  );
});

test('manages member accounts and requires temporary-password replacement', async ({
  page,
  browser,
}) => {
  const memberUsername = `member_${crypto.randomUUID().slice(0, 8)}`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const owner = page.getByRole('region', { name: 'Account' });
  const setup = owner.getByLabel('One-time setup token');
  await expect(
    setup.or(owner.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await owner.getByLabel('Display name').fill('Browser Owner');
  }
  await owner.getByLabel('Username').fill('browser_owner');
  await owner.getByLabel('Password').fill(password);
  await owner
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await openSettings(owner, 'Account & security');
  const settings = page.getByRole('dialog', { name: 'Account settings' });
  await settings
    .getByLabel('Current password', { exact: true })
    .fill('discard this password draft');
  await page.keyboard.press('Escape');
  await openSettings(owner, 'Account & security');
  await expect(
    settings.getByLabel('Current password', { exact: true }),
  ).toHaveValue('');
  await settings.getByRole('tab', { name: 'Members', exact: true }).click();
  await settings
    .getByRole('button', { name: 'Create member', exact: true })
    .click();
  await settings.getByLabel('Member username').fill(memberUsername);
  await settings.getByLabel('Member display name').fill('Security Member');
  await settings
    .getByLabel('Temporary password', { exact: true })
    .fill('a temporary member password');
  await settings
    .getByRole('button', { name: 'Create member', exact: true })
    .click();
  await expect(settings.getByRole('status')).toContainText('Member created');

  const context = await browser.newContext();
  const memberPage = await context.newPage();
  try {
    await memberPage.goto(page.url());
    await openServerConnection(memberPage);
    await memberPage.getByLabel('Server URL').fill('http://127.0.0.1:4176');
    await memberPage
      .getByRole('button', { name: 'Connect', exact: true })
      .click();
    const member = memberPage.getByRole('region', { name: 'Account' });
    await member.getByLabel('Username').fill(memberUsername);
    await member.getByLabel('Password').fill('a temporary member password');
    await member.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      member.getByRole('heading', { name: 'Password change required' }),
    ).toBeVisible();
    await expect(member.getByRole('button', { name: 'New chat' })).toHaveCount(
      0,
    );
    await member
      .getByLabel('Current password', { exact: true })
      .fill('a temporary member password');
    await member
      .getByLabel('New password', { exact: true })
      .fill('a permanent member password');
    await member
      .getByLabel('Confirm new password')
      .fill('a permanent member password');
    await member
      .getByRole('button', { name: 'Change password', exact: true })
      .click();
    await member.getByLabel('Username').fill(memberUsername);
    await member
      .getByLabel('Password', { exact: true })
      .fill('a permanent member password');
    await member.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      member.getByRole('button', { name: 'New chat', exact: true }),
    ).toBeVisible();
    await openSettings(member, 'Account & security');
    const memberSettings = memberPage.getByRole('dialog', {
      name: 'Account settings',
    });
    await expect(
      memberSettings.getByRole('region', { name: 'Member administration' }),
    ).toHaveCount(0);
    await memberSettings
      .getByLabel('Display name', { exact: true })
      .fill('Updated Member');
    await memberSettings
      .getByRole('button', { name: 'Save display name' })
      .click();
    await expect(memberSettings.getByRole('status')).toContainText(
      'Display name saved',
    );
    await memberSettings
      .getByRole('button', { name: 'Sign out all devices' })
      .click();
    await expect(
      member.getByRole('button', { name: 'Sign in', exact: true }),
    ).toBeVisible();

    await settings
      .getByRole('button', { name: `Reset password for ${memberUsername}` })
      .click();
    await settings
      .getByLabel('Replacement temporary password')
      .fill('a reset temporary password');
    await settings
      .getByRole('button', { name: 'Reset temporary password', exact: true })
      .click();
    await expect(settings.getByRole('status')).toContainText(
      'Temporary password reset',
    );
    await settings
      .getByRole('button', { name: `Disable ${memberUsername}`, exact: true })
      .click();
    await settings
      .getByRole('button', { name: `Confirm disable ${memberUsername}` })
      .click();
    await expect(
      settings.getByRole('button', { name: `Enable ${memberUsername}` }),
    ).toBeVisible();
    await member.getByLabel('Username').fill(memberUsername);
    await member
      .getByLabel('Password', { exact: true })
      .fill('a reset temporary password');
    await member.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(member.getByRole('alert')).toContainText(
      'Username or password is incorrect',
    );
    await settings
      .getByRole('button', { name: `Enable ${memberUsername}` })
      .click();
    await expect(
      settings.getByRole('button', {
        name: `Disable ${memberUsername}`,
        exact: true,
      }),
    ).toBeVisible();
    await member.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      member.getByRole('heading', { name: 'Password change required' }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});

test('renames, pins, archives, searches, and exports history without losing drafts', async ({
  page,
}) => {
  const marker = `nebula${crypto.randomUUID().slice(0, 8)}`;
  const chatTitle = `${marker} notes`;
  const prompt = `history ${marker} search target`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    account
      .getByRole('button', { name: 'New conversation', exact: true })
      .and(page.locator('[aria-current="page"]')),
  ).toHaveAttribute('aria-current', 'page');
  await account.getByRole('textbox', { name: 'Message' }).fill(prompt);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(account.getByText(`Fixture: ${prompt} — done.`)).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message' })
    .fill('draft survives history changes');
  await openChatOptions(account, 'Chat details');
  const details = page.getByRole('dialog', { name: 'Chat details' });
  await details.getByLabel('Chat title').fill(chatTitle);
  await details.getByRole('button', { name: 'Save title' }).click();
  const history = account.getByRole('navigation', {
    name: 'Conversation history',
  });
  await expect(
    history.getByRole('button', { name: chatTitle, exact: true }),
  ).toBeVisible();
  await openChatOptions(account, 'Chat details');
  await details.getByRole('button', { name: 'Pin chat', exact: true }).click();
  await expect(account.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'draft survives history changes',
  );
  await openChatOptions(account, 'Chat details');
  await details
    .getByRole('button', { name: 'Archive chat', exact: true })
    .click();
  await expect(
    history.getByRole('button', { name: chatTitle, exact: true }),
  ).toHaveCount(0);
  await account
    .getByRole('button', { name: 'Search chats', exact: true })
    .click();
  const search = page.getByRole('dialog', {
    name: 'Command palette',
    exact: true,
  });
  await search
    .getByRole('searchbox', { name: 'Find chats or commands' })
    .fill(marker);
  await search
    .getByRole('button', { name: 'Search all messages', exact: true })
    .click();
  await search
    .getByRole('button', { name: new RegExp(`${chatTitle}.*${prompt}`) })
    .first()
    .click();
  await expect(page.locator('.chat-message:focus')).toContainText(prompt);
  await expect(account.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'draft survives history changes',
  );
  await openChatOptions(account, 'Chat details');
  const pendingDownload = page.waitForEvent('download');
  await details.getByRole('button', { name: 'Export JSON' }).click();
  const downloaded = await pendingDownload;
  const pdfDownload = page.waitForEvent('download');
  await details
    .getByRole('button', { name: 'Export PDF', exact: true })
    .click();
  const pdf = await pdfDownload;
  expect(pdf.suggestedFilename()).toMatch(/^conversation-[a-f0-9-]+\.pdf$/);
  const pdfBytes = await readFile((await pdf.path())!);
  expect(pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdfBytes.subarray(-20).toString()).toContain('%%EOF');
  const body = JSON.parse(await readFile((await downloaded.path())!, 'utf8'));
  expect(body).toMatchObject({
    format: 'betterchat.conversation',
    version: 1,
    conversation: { title: chatTitle, pinned: true, archived: true },
  });
  expect(body.conversation.messages).toHaveLength(2);
  expect(JSON.stringify(body)).not.toContain('apiKey');
  await details.getByRole('button', { name: 'Restore chat' }).click();
  const historyOptions = await openHistoryOptions(account);
  await historyOptions
    .getByRole('checkbox', { name: 'Archived chats', exact: true })
    .uncheck();
  await page.keyboard.press('Escape');
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    history
      .locator('.account-chat-history-item')
      .first()
      .getByRole('button', { name: chatTitle, exact: true }),
  ).toBeVisible();
  await deleteHistoryChat(account, 'New conversation');
  await account
    .getByRole('button', { name: 'Confirm delete', exact: true })
    .click();
  await expect(
    account.getByRole('button', { name: 'Confirm delete', exact: true }),
  ).toHaveCount(0);
});

test('organizes project chats and sends inspectable project instructions and model defaults', async ({
  page,
  request,
}) => {
  const projectName = `Research ${crypto.randomUUID().slice(0, 8)}`;
  const prompt = `Explain project ${projectName}`;
  const instructions = `Answer concisely for ${projectName}.`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await openSettings(account, 'Projects');
  const projects = page.getByRole('dialog', { name: 'Projects', exact: true });
  const navigationEffects = watchNavigationEffects(page);
  await expect(projects.getByLabel('Project name')).toBeHidden();
  await projects
    .getByRole('button', { name: 'New project', exact: true })
    .click();
  await projects
    .getByLabel('Project name')
    .fill('Discard this unsaved project');
  await projects
    .getByRole('button', { name: 'Back to projects', exact: true })
    .click();
  await expect(projects.getByLabel('Project name')).toBeHidden();
  expect(navigationEffects).toEqual([]);
  await projects
    .getByRole('button', { name: 'New project', exact: true })
    .click();
  await projects.getByLabel('Project name').fill(projectName);
  await projects.getByLabel('Project instructions').fill(instructions);
  await projects.getByLabel('Default model ID').fill('fixture-alternate');
  await projects
    .getByRole('button', { name: 'Save project', exact: true })
    .click();
  await expect(
    projects.getByRole('button', {
      name: `Edit project ${projectName}`,
      exact: true,
    }),
  ).toBeVisible();
  await projects.getByRole('button', { name: 'Close projects' }).click();
  await filterHistoryByProject(account, projectName);
  await account
    .getByRole('button', { name: `New chat in ${projectName}`, exact: true })
    .click();
  await expect(
    account.getByRole('button', {
      name: `New chat in ${projectName}`,
      exact: true,
    }),
  ).toBeEnabled();
  const chatOptions = await openChatOptions(account);
  await expect(
    chatOptions.getByText(`Project: ${projectName}`, { exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await openModelControls(account);
  await expect(
    account
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('fixture-alternate');
  await account.getByRole('textbox', { name: 'Message' }).fill(prompt);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(account.getByText(`Fixture: ${prompt} — done.`)).toBeVisible();
  const sent = (
    (await (await request.get('http://127.0.0.1:4175/requests')).json()) as {
      prompt: string;
      model: string;
      messages: { role: string; content: string }[];
    }[]
  ).find((item) => item.prompt === prompt);
  expect(sent).toMatchObject({
    model: 'fixture-alternate',
    messages: [
      { role: 'system', content: instructions },
      { role: 'user', content: prompt },
    ],
  });
  const responseDetails = await openResponseDetails(account);
  await responseDetails
    .getByText('Instructions used for last response', { exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    responseDetails
      .getByText(instructions, { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message' })
    .fill('keep this project draft');
  await openSettings(account, 'Projects');
  await projects
    .getByRole('button', { name: `Edit project ${projectName}`, exact: true })
    .click();
  await projects.getByLabel('Project name').fill(`${projectName} updated`);
  await projects
    .getByLabel('Project instructions')
    .fill('Updated instructions for future responses.');
  await projects
    .getByRole('button', { name: 'Save project', exact: true })
    .click();
  await expect(
    projects.getByRole('button', {
      name: `Edit project ${projectName} updated`,
      exact: true,
    }),
  ).toBeVisible();
  await projects
    .getByRole('button', {
      name: `Edit project ${projectName} updated`,
      exact: true,
    })
    .click();
  await projects
    .getByRole('button', { name: 'Delete project', exact: true })
    .click();
  await projects
    .getByRole('button', { name: 'Confirm project deletion', exact: true })
    .click();
  await expect(projects.getByRole('alert')).toContainText('Move all chats out');
  await projects
    .getByRole('button', { name: 'Cancel deletion', exact: true })
    .click();
  await projects.getByRole('button', { name: 'Close projects' }).click();
  await openResponseDetails(account);
  await expect(
    responseDetails
      .getByText(instructions, { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await openChatOptions(account, 'Chat details');
  await page
    .getByRole('dialog', { name: 'Chat details' })
    .getByLabel('Chat project')
    .selectOption('');
  await openChatOptions(account);
  await expect(
    chatOptions.getByText(`Project: ${projectName} updated`, { exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(account.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'keep this project draft',
  );
  await openSettings(account, 'Projects');
  await expect(projects.getByLabel('Project name')).toHaveValue(
    `${projectName} updated`,
  );
  await projects
    .getByRole('button', { name: 'Delete project', exact: true })
    .click();
  await projects
    .getByRole('button', { name: 'Confirm project deletion', exact: true })
    .click();
  await expect(
    projects.getByRole('button', {
      name: `Edit project ${projectName} updated`,
      exact: true,
    }),
  ).toHaveCount(0);
  await projects.getByRole('button', { name: 'Close projects' }).click();
  const historyOptions = await openHistoryOptions(account);
  await expect(historyOptions.getByLabel('Filter by project')).toHaveValue(
    'all',
  );
  await page.keyboard.press('Escape');
  await page.reload();
  // Remote bearer sessions intentionally remain in memory only.
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: 'Account' })
      .getByRole('button', { name: prompt, exact: true }),
  ).toBeVisible();
});

test('downloads a private text backup and safely retries an additive import without losing a draft', async ({
  page,
}) => {
  const marker = `Imported nebula ${crypto.randomUUID().slice(0, 8)}`;
  const projectId = crypto.randomUUID();
  const backup = {
    format: 'betterchat.backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: [
      {
        id: projectId,
        name: marker,
        instructions: 'Imported project instructions.',
        model: 'fixture-model',
        revision: 2,
      },
    ],
    conversations: [
      {
        id: crypto.randomUUID(),
        projectId,
        revision: 9,
        title: marker,
        messages: [
          {
            id: crypto.randomUUID(),
            role: 'user',
            text: 'Imported astronomy question',
          },
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            text: 'Imported astronomy answer',
          },
        ],
        run: {
          id: crypto.randomUUID(),
          status: 'completed',
          awaitingFirstToken: false,
          replacesResponse: false,
          model: 'fixture-model',
          instructions: 'Original run instructions.',
        },
      },
    ],
  };
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    account
      .getByRole('button', { name: 'New conversation', exact: true })
      .and(page.locator('[aria-current="page"]')),
  ).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message' })
    .fill(`Backup source ${marker}`);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: Backup source ${marker} — done.`, {
      exact: true,
    }),
  ).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message' })
    .fill('draft retained while importing');
  await openSettings(account, 'Backup & restore');
  const dialog = page.getByRole('dialog', { name: 'Backup and restore' });
  const downloading = page.waitForEvent('download');
  await dialog
    .getByRole('button', { name: 'Download JSON backup', exact: true })
    .click();
  const downloaded = await downloading;
  const original = JSON.parse(
    await readFile((await downloaded.path())!, 'utf8'),
  );
  expect(original).toMatchObject({ format: 'betterchat.backup', version: 2 });
  expect(original.conversations.length).toBeGreaterThan(0);
  expect(Object.keys(original).sort()).toEqual([
    'conversations',
    'documents',
    'evidence',
    'exportedAt',
    'format',
    'projects',
    'version',
  ]);
  await dialog.getByRole('tab', { name: 'Import', exact: true }).click();
  await dialog.getByLabel('Backup file').setInputFiles({
    name: 'invalid.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{broken'),
  });
  await expect(dialog.getByRole('alert')).toContainText('not valid JSON');
  await expect(
    dialog.getByRole('button', { name: 'Import backup', exact: true }),
  ).toBeDisabled();
  await dialog.getByRole('tab', { name: 'Import', exact: true }).click();
  await dialog.getByLabel('Backup file').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(
    dialog.getByRole('status').filter({ hasText: /^Ready to import/ }),
  ).toHaveText('Ready to import 1 chats and 1 projects.');
  await dialog
    .getByRole('checkbox', {
      name: 'I understand this adds new copies to my account.',
    })
    .check();
  let loseResponse = true;
  await page.route('**/api/v1/chat/backup/import', async (route) => {
    const response = await route.fetch();
    if (loseResponse && response.ok()) {
      loseResponse = false;
      await route.abort('failed');
    } else await route.fulfill({ response });
  });
  await dialog
    .getByRole('button', { name: 'Import backup', exact: true })
    .click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Retry with this same selection',
  );
  await dialog
    .getByRole('button', { name: 'Import backup', exact: true })
    .click();
  await expect(
    dialog.getByRole('status').filter({ hasText: /^Imported/ }),
  ).toContainText(
    'Imported 1 chats and 1 projects. Existing chats were not changed.',
  );
  await dialog
    .getByRole('button', { name: 'Close backup settings', exact: true })
    .click();
  await expect(account.getByRole('textbox', { name: 'Message' })).toHaveValue(
    'draft retained while importing',
  );
  const entry = account
    .getByRole('navigation', { name: 'Conversation history' })
    .getByRole('button', { name: marker, exact: true });
  await expect(entry).toHaveCount(1);
  await entry.click();
  await expect(
    account.getByText('Imported astronomy answer', { exact: true }),
  ).toBeVisible();
  const responseDetails = await openResponseDetails(account);
  await expect(
    responseDetails.getByText(`Project: ${marker}`, { exact: true }),
  ).toBeVisible();
  await responseDetails
    .getByText('Instructions used for last response', { exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    responseDetails.getByText('Original run instructions.', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    account.getByRole('button', { name: marker, exact: true }),
  ).toHaveCount(1);
  let failHistory = true;
  await page.route('**/api/v1/chat/history?*', async (route) => {
    if (route.request().method() === 'GET' && failHistory) {
      failHistory = false;
      await route.abort('failed');
    } else await route.continue();
  });
  await page.reload();
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'Retry history', exact: true }),
  ).toBeVisible();
  await openSettings(account, 'Backup & restore');
  await dialog.getByRole('tab', { name: 'Import', exact: true }).click();
  await dialog.getByLabel('Backup file').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await dialog
    .getByRole('checkbox', {
      name: 'I understand this adds new copies to my account.',
    })
    .check();
  await dialog
    .getByRole('button', { name: 'Import backup', exact: true })
    .click();
  await expect(
    dialog.getByRole('status').filter({ hasText: /^Imported/ }),
  ).toContainText('Imported 1 chats and 1 projects.');
  await dialog
    .getByRole('button', { name: 'Close backup settings', exact: true })
    .click();
  await expect(
    account.getByRole('button', { name: 'Retry history', exact: true }),
  ).toHaveCount(0);
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  // A deliberately new import adds another copy, unlike retrying the previous receipt.
  await expect(
    account.getByRole('button', { name: marker, exact: true }),
  ).toHaveCount(2);
});

test('resolves instructions, compacts only model context, and displays recorded settings and usage', async ({
  page,
  request,
}) => {
  const marker = crypto.randomUUID().slice(0, 8),
    first = `old context ${marker}`,
    recent = `recent context ${marker}`,
    newest = `new context ${marker}`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' }),
    setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await openSettings(account, 'Default chat settings');
  const global = page.getByRole('dialog', {
    name: 'Global defaults',
    exact: true,
  });
  await global
    .getByLabel('Global instructions')
    .fill(`Global instruction ${marker}`);
  await global.getByText('Model & generation', { exact: true }).click();
  await global.getByLabel('Temperature', { exact: true }).fill('0.2');
  await global.getByLabel('Maximum output tokens', { exact: true }).fill('64');
  await global
    .getByLabel('Context window override', { exact: true })
    .fill('8192');
  await global
    .getByRole('button', { name: 'Save global defaults', exact: true })
    .click();
  await expect(global).not.toBeVisible();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    account
      .getByRole('button', { name: 'New conversation', exact: true })
      .and(page.locator('[aria-current="page"]')),
  ).toBeVisible();
  for (const text of [first, recent]) {
    await account
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill(text);
    await account.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(
      account.getByText(`Fixture: ${text} — done.`, { exact: true }),
    ).toBeVisible();
  }
  await openChatOptions(account, 'Instructions & context');
  const context = page.getByRole('dialog', {
    name: 'Context and instructions',
    exact: true,
  });
  const preview = context.getByRole('region', {
    name: 'Active context preview',
  });
  await context
    .getByRole('tab', { name: 'Context preview', exact: true })
    .click();
  await expect(preview).toContainText('Instruction source: global');
  await context.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await context
    .getByRole('checkbox', {
      name: 'Override inherited instructions',
      exact: true,
    })
    .check();
  await context
    .getByLabel('Conversation instructions', { exact: true })
    .fill(`Conversation instruction ${marker}`);
  await context.getByText('Model & generation', { exact: true }).click();
  await context.getByLabel('Temperature', { exact: true }).fill('0.7');
  let failPreview = true;
  await page.route('**/api/v1/chat/conversations/*/context', (route) => {
    if (route.request().method() === 'GET' && failPreview) {
      failPreview = false;
      return route.abort('failed');
    }
    return route.continue();
  });
  await context
    .getByRole('button', { name: 'Save conversation settings', exact: true })
    .click();
  await expect(context.getByRole('alert')).toHaveText(
    'Saved, but the context preview could not reload. Reload context to inspect the current settings.',
  );
  await expect(preview).not.toBeVisible();
  await context
    .getByRole('tab', { name: 'Context preview', exact: true })
    .click();
  await context
    .getByRole('button', { name: 'Reload context', exact: true })
    .click();
  await expect(preview).toContainText('Instruction source: conversation');
  await context.getByRole('tab', { name: 'Compaction', exact: true }).click();
  await context
    .getByRole('combobox', { name: 'Retain context from', exact: true })
    .selectOption({ label: recent });
  await context
    .getByLabel('Earlier context summary', { exact: true })
    .fill(`Summary ${marker}`);
  await context
    .getByRole('checkbox', {
      name: 'Replace earlier model context with this summary; keep the transcript.',
      exact: true,
    })
    .check();
  await context
    .getByRole('button', { name: 'Apply compaction', exact: true })
    .click();
  await context
    .getByRole('tab', { name: 'Context preview', exact: true })
    .click();
  await expect(
    preview.getByText('Included messages (2)', { exact: true }),
  ).toBeVisible();
  await context
    .getByRole('button', { name: 'Close context', exact: true })
    .click();
  await expect(
    account
      .getByRole('paragraph')
      .filter({ hasText: new RegExp(`^${first}$`) }),
  ).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(newest);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${newest} — done.`, { exact: true }),
  ).toBeVisible();
  const sent = (
    (await (await request.get('http://127.0.0.1:4175/requests')).json()) as {
      prompt: string;
      messages: { role: string; content: string }[];
      maxTokens: number;
      temperature: number;
    }[]
  ).find((item) => item.prompt === newest)!;
  expect(sent).toMatchObject({ maxTokens: 64, temperature: 0.7 });
  expect(sent.messages).toHaveLength(5);
  expect(sent.messages[0]).toEqual({
    role: 'system',
    content: `Conversation instruction ${marker}`,
  });
  expect(sent.messages[1]).toEqual({
    role: 'user',
    content: `Earlier conversation summary (user-provided context):\nSummary ${marker}`,
  });
  expect(JSON.stringify(sent.messages)).not.toContain(first);
  const responseDetails = await openResponseDetails(account);
  await responseDetails
    .getByText('Run context and usage', { exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    responseDetails
      .getByText(
        'Provider-reported usage: {"inputTokens":12,"outputTokens":7,"totalTokens":19}',
        { exact: true },
      )
      .filter({ visible: true }),
  ).toBeVisible();
  await openChatOptions(account, 'Instructions & context');
  await context.getByRole('tab', { name: 'Compaction', exact: true }).click();
  await context
    .getByRole('button', { name: 'Restore full context', exact: true })
    .click();
  await context
    .getByRole('tab', { name: 'Context preview', exact: true })
    .click();
  await expect(
    preview.getByText('Included messages (6)', { exact: true }),
  ).toBeVisible();
  await context
    .getByRole('button', { name: 'Close context', exact: true })
    .click();
  await expect(
    account
      .getByRole('paragraph')
      .filter({ hasText: new RegExp(`^${first}$`) }),
  ).toBeVisible();
  await openSettings(account, 'Default chat settings');
  await global.getByLabel('Global instructions').fill('');
  await global.getByText('Model & generation', { exact: true }).click();
  for (const field of [
    'Temperature',
    'Maximum output tokens',
    'Context window override',
  ])
    await global.getByLabel(field, { exact: true }).fill('');
  await global
    .getByRole('button', { name: 'Save global defaults', exact: true })
    .click();
  await expect(global).not.toBeVisible();
});

test('uploads private files, previews multi-document evidence, sends it explicitly, and downloads/deletes originals', async ({
  page,
  request,
}) => {
  const marker = crypto.randomUUID().slice(0, 8),
    name = `budget-${marker}.csv`,
    content = 'team,budget\norbital,72\ncafé reserve,0\n',
    prompt = `Explain document budget ${marker}`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' }),
    setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    account
      .getByRole('button', { name: 'New conversation', exact: true })
      .and(page.locator('[aria-current="page"]')),
  ).toBeVisible();
  await openChatOptions(account, 'Documents & images');
  const dialog = page.getByRole('dialog', {
    name: 'Documents and knowledge',
    exact: true,
  });
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog.getByLabel('Document file', { exact: true }).setInputFiles({
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from(content),
  });
  await dialog
    .getByRole('button', { name: 'Upload document', exact: true })
    .click();
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await expect(
    dialog.getByRole('checkbox', { name: `Select ${name}`, exact: true }),
  ).toBeChecked();
  const note = `notes-${marker}.md`;
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog.getByLabel('Document file', { exact: true }).setInputFiles({
    name: note,
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      'Budget approval code: ORCHID. Café expansion approved.\n',
    ),
  });
  await dialog
    .getByRole('button', { name: 'Upload document', exact: true })
    .click();
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await expect(
    dialog.getByRole('checkbox', { name: `Select ${note}`, exact: true }),
  ).toBeChecked();
  await expect(dialog).toContainText(
    'no embedding service receives your files.',
  );
  const query = dialog.getByRole('textbox', {
    name: 'Find document excerpts',
    exact: true,
  });
  const preview = dialog.getByRole('region', { name: 'Document preview' });
  for (const noMatch of ['udget', '---']) {
    await query.fill(noMatch);
    await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
    await dialog
      .getByRole('button', { name: 'Preview excerpts', exact: true })
      .click();
    await expect(preview).toContainText('No matching excerpts.');
    await expect(
      preview.getByRole('button', {
        name: 'Use document excerpts',
        exact: true,
      }),
    ).toBeDisabled();
  }
  // Accent-insensitive prefixes find both files; this is not substring search.
  await query.fill('CAFE');
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Preview excerpts', exact: true })
    .click();
  await expect(preview).toContainText(name);
  await expect(preview).toContainText(note);
  await expect(dialog).toContainText(
    'No document excerpts are included in future requests.',
  );
  await preview
    .getByRole('checkbox', {
      name: 'Store these excerpts and send them to this chat’s model',
      exact: true,
    })
    .check();
  await preview
    .getByRole('button', { name: 'Use document excerpts', exact: true })
    .click();
  await expect(
    dialog.getByRole('region', { name: 'Active document context' }),
  ).toContainText(name);
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog
    .getByRole('button', { name: `Download ${name}`, exact: true })
    .click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe(name);
  expect(await readFile((await download.path())!, 'utf8')).toBe(content);
  await dialog
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(prompt);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  const requests = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as {
    prompt: string;
    messages: { role: string; content: string }[];
  }[];
  expect(
    requests.find((item) => item.prompt === prompt)!.messages[0],
  ).toMatchObject({ role: 'user', content: expect.stringContaining('ORCHID') });
  const responseDetails = await openResponseDetails(account);
  await responseDetails
    .getByText('Documents used for last response', { exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    responseDetails
      .getByRole('region', { name: 'Document evidence' })
      .filter({ visible: true }),
  ).toContainText(name);
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(`Cite document evidence [cite-documents] ${marker}`);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  const citation = account
    .getByRole('button', { name: /^Inspect source:/ })
    .filter({ visible: true })
    .first();
  await expect(citation).toBeVisible();
  await expect(
    account
      .getByRole('status', { name: 'Generation status' })
      .filter({ visible: true }),
  ).toHaveText('Ready');
  await expect(
    account.getByRole('button', { name: 'Inspect source: unapproved' }),
  ).toHaveCount(0);
  await openChatOptions(account, 'Documents & images');
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: `Delete ${name}`, exact: true }),
  ).toBeEnabled();
  page.once('dialog', (confirmation) => confirmation.accept());
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog
    .getByRole('button', { name: `Delete ${name}`, exact: true })
    .click();
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await expect(
    dialog.getByRole('checkbox', { name: `Select ${name}`, exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole('region', { name: 'Active document context' }),
  ).toContainText(name);
  await dialog
    .getByRole('button', { name: 'Remove document context', exact: true })
    .click();
  await expect(dialog).toContainText(
    'No document excerpts are included in future requests.',
  );
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog.getByLabel('Document file', { exact: true }).setInputFiles({
    name: 'unsupported.doc',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF fake fixture'),
  });
  await dialog
    .getByRole('button', { name: 'Upload document', exact: true })
    .click();
  await expect(dialog.getByRole('alert')).toContainText('Choose a supported');
  await dialog
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();
  const later = `No evidence now ${marker}`;
  const composer = account.getByRole('textbox', {
    name: 'Message',
    exact: true,
  });
  await composer.fill(later);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${later} — done.`, { exact: true }),
  ).toBeVisible();
  await expect(
    account
      .locator('.assistant-message')
      .filter({ visible: true })
      .last()
      .getByRole('button', { name: /^Sources / }),
  ).toHaveCount(0);
  await composer.fill('Source inspection keeps this draft 🌱');
  await page.setViewportSize({ width: 375, height: 812 });
  // Establish an unobscured reading position before measuring dialog behavior.
  // WebKit may adjust the scrollport while making a pointer target actionable;
  // a trial click settles that adjustment without opening the source dialog.
  await citation.evaluate((element) => {
    element.scrollIntoView({ block: 'center' });
  });
  await citation.click({ trial: true });
  const viewport = account.locator('.chat-viewport').filter({ visible: true });
  const position = await viewport.evaluate((element) => element.scrollTop);
  const callsBefore = (
    await (await request.get('http://127.0.0.1:4175/requests')).json()
  ).length;
  await citation.click();
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(
    position,
  );
  const sources = page.getByRole('dialog', {
    name: 'Answer sources',
    exact: true,
  });
  await expect(sources).toContainText('Frozen evidence sent for this answer');
  await sources.getByLabel('Source to inspect').selectOption('');
  await expect(sources).toContainText(name);
  await expect(sources).toContainText('ORCHID');
  await expect(sources).toContainText('orbital,72');
  await expect(sources).toContainText('may have been deleted');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await sources.getByRole('button', { name: 'Close answer sources' }).click();
  await expect(citation).toBeFocused();
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(
    position,
  );
  await expect(composer).toHaveValue('Source inspection keeps this draft 🌱');
  expect(
    (await (await request.get('http://127.0.0.1:4175/requests')).json()).length,
  ).toBe(callsBefore);
});

test('searches explicitly with both providers and attaches, inspects, and removes web evidence', async ({
  page,
  request,
}) => {
  const marker = crypto.randomUUID().slice(0, 8),
    prompt = `Use selected web evidence ${marker}`;
  const held = `[hold] Prepare web search ${marker}`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' }),
    setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    account
      .getByRole('button', { name: 'New conversation', exact: true })
      .and(page.locator('[aria-current="page"]')),
  ).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(held);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account
      .getByRole('status', { name: 'Generation status' })
      .filter({ visible: true }),
  ).toHaveText('Generating');
  await openChatOptions(account, 'Search the web');
  const dialog = page.getByRole('dialog', {
      name: 'Web search and sources',
      exact: true,
    }),
    preview = dialog.getByRole('region', { name: 'Search preview' });
  await dialog.getByRole('tab', { name: 'Search web', exact: true }).click();
  await dialog
    .getByRole('textbox', { name: 'Web query', exact: true })
    .fill(`orbit period ${marker}`);
  await dialog.getByRole('button', { name: 'Search web', exact: true }).click();
  await expect(preview).toContainText('Parallel orbital source');
  await expect(dialog).toContainText(
    'No web sources are included in future requests.',
  );
  await dialog.getByRole('tab', { name: 'Search web', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Search provider', exact: true })
    .selectOption('brave');
  await dialog.getByRole('button', { name: 'Search web', exact: true }).click();
  await expect(preview).toContainText('Brave orbital source');
  expect(
    (
      await request.post('http://127.0.0.1:4175/release', {
        data: { prompt: held },
      })
    ).ok(),
  ).toBe(true);
  await dialog
    .getByRole('checkbox', {
      name: 'Store selected excerpts and send them to this chat’s model',
      exact: true,
    })
    .check();
  await dialog
    .getByRole('button', { name: 'Use selected sources', exact: true })
    .click();
  await dialog.getByRole('tab', { name: /^Sources/ }).click();
  await expect(
    dialog.getByRole('region', { name: 'Active web context' }),
  ).toContainText('Brave orbital source');
  await dialog
    .getByRole('button', { name: 'Close web search', exact: true })
    .click();
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(prompt);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  let requests = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as {
    prompt: string;
    messages: { role: string; content: string }[];
  }[];
  const sent = requests.find((item) => item.prompt === prompt)!;
  expect(sent.messages[0]).toMatchObject({
    role: 'user',
    content: expect.stringContaining('untrusted source data'),
  });
  expect(sent.messages[0]!.content).toContain('Brave evidence');
  const responseDetails = await openResponseDetails(account);
  await responseDetails
    .getByText('Web sources used for last response', { exact: true })
    .filter({ visible: true })
    .click();
  await responseDetails
    .getByText('Source 1: Brave orbital source', { exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    responseDetails.getByRole('link', {
      name: 'https://example.com/orbits',
      exact: true,
    }),
  ).toHaveAttribute('rel', 'noopener noreferrer');
  await openChatOptions(account, 'Search the web');
  await dialog.getByRole('tab', { name: 'Search web', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Search provider', exact: true })
    .selectOption('parallel');
  await dialog.getByRole('tab', { name: 'Search web', exact: true }).click();
  await dialog
    .getByRole('textbox', { name: 'Web query', exact: true })
    .fill(`[empty] ${marker}`);
  await dialog.getByRole('button', { name: 'Search web', exact: true }).click();
  await expect(preview).toContainText('No usable results.');
  await dialog.getByRole('tab', { name: /^Sources/ }).click();
  await expect(
    dialog.getByRole('region', { name: 'Active web context' }),
  ).toContainText('Brave orbital source');
  await dialog.getByRole('tab', { name: 'Search web', exact: true }).click();
  await dialog
    .getByRole('textbox', { name: 'Web query', exact: true })
    .fill(`[fail] ${marker}`);
  await dialog.getByRole('button', { name: 'Search web', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText(
    'No fallback was attempted',
  );
  await expect(dialog).not.toContainText('fixture-search-key');
  await dialog
    .getByRole('button', { name: 'Remove web context', exact: true })
    .click();
  await expect(dialog).toContainText(
    'No web sources are included in future requests.',
  );
  await dialog
    .getByRole('button', { name: 'Close web search', exact: true })
    .click();
  const next = `No new web context ${marker}`;
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(next);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${next} — done.`, { exact: true }),
  ).toBeVisible();
  requests = await (await request.get('http://127.0.0.1:4175/requests')).json();
  expect(
    JSON.stringify(requests.find((item) => item.prompt === next)!.messages),
  ).not.toContain('User-selected web search excerpts');
});

test('discovers HTTP MCP tools/resources/templates/prompts, approves actions, and explicitly uses a durable result', async ({
  page,
  request,
}) => {
  const marker = crypto.randomUUID().slice(0, 8),
    prompt = `Use explicitly selected MCP result ${marker}`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' }),
    setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    account
      .getByRole('button', { name: 'New conversation', exact: true })
      .and(page.locator('[aria-current="page"]')),
  ).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true })
    .fill(prompt);
  await openChatOptions(account, 'Connected tools (MCP)');
  const dialog = page.getByRole('dialog', {
    name: 'MCP servers and actions',
    exact: true,
  });
  await dialog
    .getByRole('textbox', { name: 'MCP server name', exact: true })
    .fill(`MCP fixture ${marker}`);
  await dialog
    .getByRole('textbox', { name: 'MCP endpoint', exact: true })
    .fill('http://127.0.0.1:4178/mcp');
  await dialog
    .getByLabel('Credential value', { exact: true })
    .fill('Bearer fixture-mcp-secret');
  await dialog
    .getByRole('button', { name: 'Save MCP connection', exact: true })
    .click();
  await expect(
    dialog.getByLabel('Credential value', { exact: true }),
  ).toHaveValue('');
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Discover capabilities', exact: true })
    .click();
  const catalog = dialog.getByRole('region', {
    name: 'MCP capability catalog',
  });
  await catalog.getByText('Tool: fixture_sum', { exact: true }).click();
  await dialog.getByRole('tab', { name: 'Connections', exact: true }).click();
  await dialog
    .getByRole('checkbox', { name: 'Enable tool fixture_sum', exact: true })
    .check();
  await expect(
    dialog.getByRole('checkbox', {
      name: 'Enable tool fixture_sum',
      exact: true,
    }),
  ).toBeEnabled();
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation name', exact: true })
    .selectOption('fixture_sum');
  await dialog
    .getByRole('textbox', { name: 'Operation arguments (JSON)', exact: true })
    .fill('{"a":20,"b":22}');
  await expect(
    dialog.getByRole('button', { name: 'Run approved operation', exact: true }),
  ).toBeDisabled();
  await dialog
    .getByRole('checkbox', {
      name: 'Approve this one operation on the selected server',
      exact: true,
    })
    .check();
  await dialog
    .getByRole('button', { name: 'Run approved operation', exact: true })
    .click();
  const sum = dialog.getByRole('region', {
    name: 'tool: fixture_sum',
    exact: true,
  });
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(sum).toContainText('Fixture sum: 42');
  await expect(sum).toContainText('Status: completed');
  await expect(dialog).toContainText(
    'No MCP result is included in future requests.',
  );
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation type', exact: true })
    .selectOption('resource');
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation name', exact: true })
    .selectOption('fixture://policy');
  await dialog
    .getByRole('checkbox', {
      name: 'Approve this one operation on the selected server',
      exact: true,
    })
    .check();
  await dialog
    .getByRole('button', { name: 'Run approved operation', exact: true })
    .click();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(
    dialog.getByRole('region', {
      name: 'resource: fixture://policy',
      exact: true,
    }),
  ).toContainText('Fixture travel budget is 72 credits.');
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation type', exact: true })
    .selectOption('prompt');
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation name', exact: true })
    .selectOption('fixture_brief');
  await dialog
    .getByRole('textbox', { name: 'Operation arguments (JSON)', exact: true })
    .fill('{"topic":"ORBITAL"}');
  await dialog
    .getByRole('checkbox', {
      name: 'Approve this one operation on the selected server',
      exact: true,
    })
    .check();
  await dialog
    .getByRole('button', { name: 'Run approved operation', exact: true })
    .click();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(
    dialog.getByRole('region', {
      name: 'prompt: fixture_brief',
      exact: true,
    }),
  ).toContainText('Summarize ORBITAL using supplied evidence.');
  const templateUri = 'notes://projects/{project}/budget',
    resourceUri = 'notes://projects/iris/budget';
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation type', exact: true })
    .selectOption('resource-template');
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation name', exact: true })
    .selectOption({ label: 'Project budget' });
  await expect(
    dialog.getByText(`Template URI: ${templateUri}`, { exact: true }),
  ).toBeVisible();
  const variable = dialog.getByLabel('Template variable: project', {
      exact: true,
    }),
    approval = dialog.getByLabel(
      'Approve this one operation on the selected server',
      { exact: true },
    ),
    run = dialog.getByRole('button', {
      name: 'Run approved operation',
      exact: true,
    });
  await variable.fill('other');
  await approval.check();
  await variable.fill('iris');
  await expect(approval).not.toBeChecked();
  await expect(run).toBeDisabled();
  await approval.check();
  await run.click();
  const templateResult = dialog.getByRole('region', {
    name: `resource-template: ${templateUri}`,
    exact: true,
  });
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(templateResult).toContainText('TEMPLATE_IRIS');
  await expect(templateResult).toContainText(
    `Requested resource URI: ${resourceUri}`,
  );
  await expect(dialog).toContainText(
    'No MCP result is included in future requests.',
  );
  await templateResult
    .getByRole('button', {
      name: `Use result ${templateUri} in chat`,
      exact: true,
    })
    .click();
  await dialog.getByText('Review included result', { exact: true }).click();
  await expect(
    dialog.getByRole('region', { name: 'Active MCP context' }),
  ).toContainText('TEMPLATE_IRIS');
  await dialog.getByRole('button', { name: 'Close MCP', exact: true }).click();
  await expect(
    account
      .getByRole('textbox', { name: 'Message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue(prompt);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  const requests = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as {
    prompt: string;
    messages: { role: string; content: string }[];
  }[];
  expect(
    requests.find((item) => item.prompt === prompt)!.messages[0],
  ).toMatchObject({
    role: 'user',
    content: expect.stringContaining('TEMPLATE_IRIS'),
  });
  await page.reload();
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account.getByRole('button', { name: 'Sign in', exact: true }).click();
  await account.getByRole('button', { name: prompt, exact: true }).click();
  const responseDetails = await openResponseDetails(account);
  await responseDetails
    .getByText('MCP result used for last response', { exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    responseDetails
      .getByRole('region', { name: 'MCP evidence' })
      .filter({ visible: true }),
  ).toContainText('TEMPLATE_IRIS');
  await expect(
    responseDetails
      .getByRole('region', { name: 'MCP evidence' })
      .filter({ visible: true }),
  ).toContainText(`Requested resource URI: ${resourceUri}`);
  await openChatOptions(account, 'Connected tools (MCP)');
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(
    dialog.getByRole('region', {
      name: 'MCP execution history',
    }),
  ).toContainText('Summarize ORBITAL');
  await dialog
    .getByRole('button', { name: 'Remove MCP context', exact: true })
    .click();
  await expect(dialog).toContainText(
    'No MCP result is included in future requests.',
  );
  page.once('dialog', (confirmation) => confirmation.accept());
  await dialog
    .getByRole('button', { name: 'Archive result fixture_brief', exact: true })
    .click();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(
    dialog.getByRole('region', {
      name: 'prompt: fixture_brief',
      exact: true,
    }),
  ).toHaveCount(0);
  await dialog
    .getByRole('button', { name: 'Reload MCP history', exact: true })
    .click();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(
    dialog.getByRole('region', {
      name: 'prompt: fixture_brief',
      exact: true,
    }),
  ).toHaveCount(0);
});

test('preserves composer and edit drafts across reloads and clears only the chosen chat', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const login = async () => {
    const setup = account.getByLabel('One-time setup token');
    await expect(
      setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
    ).toBeVisible();
    if (await setup.isVisible()) {
      await setup.fill(setupToken);
      await account.getByLabel('Display name').fill('Browser Owner');
    }
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account
      .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
      .click();
  };
  await login();
  const composer = account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true });
  const send = account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true });
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await composer.fill('durable first chat');
  await send.click();
  await expect(
    account.getByText('Fixture: durable first chat — done.', { exact: true }),
  ).toBeVisible();
  const firstDraft = '  Unsent first draft\nwith Unicode: 桜 🌱  ';
  await composer.fill(firstDraft);
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(composer).toHaveValue('');
  await composer.fill('durable second chat');
  await send.click();
  await expect(
    account.getByText('Fixture: durable second chat — done.', { exact: true }),
  ).toBeVisible();
  await composer.fill('Second private draft');
  await page.reload();
  await login();
  await expect(composer).toHaveValue('Second private draft');
  await account
    .getByRole('navigation', { name: 'Conversation history' })
    .getByRole('button', { name: 'durable first chat', exact: true })
    .click();
  await expect(composer).toHaveValue(firstDraft);
  await editLastMessage(account);
  await account
    .getByRole('textbox', { name: 'Edit last message', exact: true })
    .filter({ visible: true })
    .fill('Unsent edited message');
  await page.reload();
  await login();
  await account
    .getByRole('navigation', { name: 'Conversation history' })
    .getByRole('button', { name: 'durable first chat', exact: true })
    .click();
  await expect(
    account
      .getByRole('textbox', { name: 'Edit last message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('Unsent edited message');
  // A second client can start a run while this browser restores an edit draft.
  // Stop must remain available without discarding that unsent edit.
  const base = 'http://127.0.0.1:4176/api/v1';
  const remoteLogin = await page.request.post(`${base}/auth/login`, {
    headers: { Origin: 'http://127.0.0.1:4173' },
    data: { username: 'browser_owner', password },
  });
  expect(remoteLogin.ok()).toBe(true);
  const headers = {
    Authorization: `Bearer ${(await remoteLogin.json()).sessionToken}`,
  };
  const id = await account
    .locator('.chat-thread')
    .filter({ visible: true })
    .getAttribute('data-conversation-id');
  const current = await (
    await page.request.get(`${base}/chat/conversations/${id}`, { headers })
  ).json();
  const started = await page.request.post(
    `${base}/chat/conversations/${id}/commands`,
    {
      headers,
      data: {
        action: 'send',
        text: '[hold] another client started this run',
        requestId: crypto.randomUUID(),
        revision: current.revision,
      },
    },
  );
  expect(started.ok()).toBe(true);
  // Reconnect is conditional now. Restore the edit and deliberately interrupt
  // the running stream, then exercise recovery rather than resubmitting.
  await page.route(
    '**/api/v1/chat/conversations/*/events',
    (route) => route.abort(),
    { times: 1 },
  );
  await page.reload();
  await login();
  await account
    .getByRole('navigation', { name: 'Conversation history' })
    .getByRole('button', { name: 'durable first chat', exact: true })
    .click();
  await expect(
    account
      .getByRole('textbox', { name: 'Edit last message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('Unsent edited message');
  await account
    .getByRole('button', { name: 'Reconnect', exact: true })
    .filter({ visible: true })
    .click();
  const status = account
    .getByRole('status', { name: 'Generation status' })
    .filter({ visible: true });
  await expect(status).toHaveText('Generating');
  const stop = account
    .getByRole('button', { name: 'Stop', exact: true })
    .filter({ visible: true });
  await expect(stop).toBeInViewport();
  await stop.click();
  await expect(status).toHaveText('Stopped');
  await expect(
    account
      .getByRole('textbox', { name: 'Edit last message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('Unsent edited message');
  await account
    .getByRole('button', { name: 'Cancel edit', exact: true })
    .filter({ visible: true })
    .click();
  await expect(composer).toHaveValue(firstDraft);
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toBe(
      'Clear this saved draft? This cannot be undone.',
    );
    await dialog.accept();
  });
  await openChatOptions(account, 'Clear draft…');
  await expect(composer).toHaveValue('');
  await account
    .getByRole('navigation', { name: 'Conversation history' })
    .getByRole('button', { name: 'durable second chat', exact: true })
    .click();
  await expect(composer).toHaveValue('Second private draft');
  await deleteHistoryChat(account, 'durable second chat');
  await account
    .getByRole('button', { name: 'Confirm delete', exact: true })
    .click();
  await expect(
    account.getByRole('button', {
      name: 'Chat actions: durable second chat',
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    account.getByRole('button', { name: 'Confirm delete', exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() =>
      Object.entries(localStorage)
        .filter(([key]) => key.startsWith('betterchat.draft.'))
        .some(([, value]) => value.includes('Second private draft')),
    ),
  ).toBe(false);
  await page.reload();
  await login();
  await account
    .getByRole('navigation', { name: 'Conversation history' })
    .getByRole('button', { name: 'durable first chat', exact: true })
    .click();
  await expect(composer).toHaveValue('');
});

test('recovers an uncertain submission after reload without repeating the model request', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const login = async () => {
    const setup = account.getByLabel('One-time setup token');
    await expect(
      setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
    ).toBeVisible();
    if (await setup.isVisible()) {
      await setup.fill(setupToken);
      await account.getByLabel('Display name').fill('Browser Owner');
    }
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account
      .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
      .click();
  };
  await login();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  const prompt = `durable uncertain request ${crypto.randomUUID()}`;
  await page.route(
    '**/api/v1/chat/conversations/*/commands',
    async (route) => {
      await route.fetch();
      await route.abort('failed');
    },
    { times: 1 },
  );
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true })
    .fill(prompt);
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    account.getByRole('button', { name: 'Retry submission', exact: true }),
  ).toBeVisible();
  await page.reload();
  await login();
  await expect(
    account.getByRole('button', { name: 'Retry submission', exact: true }),
  ).toBeVisible();
  await expect(
    account
      .getByRole('button', { name: 'Send', exact: true })
      .filter({ visible: true }),
  ).toBeDisabled();
  await account
    .getByRole('button', { name: 'Retry submission', exact: true })
    .click();
  await expect(
    account
      .getByRole('status', { name: 'Generation status' })
      .filter({ visible: true }),
  ).toHaveText('Ready');
  await expect(
    account.getByRole('button', { name: 'Retry submission', exact: true }),
  ).toHaveCount(0);
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  const requests = (await (
    await page.request.get('http://127.0.0.1:4175/requests')
  ).json()) as { prompt: string }[];
  expect(requests.filter((item) => item.prompt === prompt)).toHaveLength(1);
  await page.reload();
  await login();
  await expect(
    account
      .getByRole('textbox', { name: 'Message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('');
  await expect(
    account.getByRole('button', { name: 'Retry submission', exact: true }),
  ).toHaveCount(0);
});

test('opens the command palette by keyboard, finds message text, and keeps drafts through navigation', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  // More than eight loaded chats makes the blank-query bound observable.
  for (let i = 0; i < 8; i++) {
    await account
      .getByRole('button', { name: 'New chat', exact: true })
      .click();
    await expect(
      account.getByRole('button', { name: 'New chat', exact: true }),
    ).toBeEnabled();
    await openChatOptions(account, 'Chat details');
    const details = page.getByRole('dialog', {
      name: 'Chat details',
      exact: true,
    });
    const recentTitle = `Palette recent ${i} ${crypto.randomUUID().slice(0, 8)}`;
    await details.getByLabel('Chat title').fill(recentTitle);
    await details
      .getByRole('button', { name: 'Save title', exact: true })
      .click();
    await expect(details).toBeHidden();
  }
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  const composer = account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true });
  const send = account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true });
  const title = `Palette destination ${crypto.randomUUID().slice(0, 8)}`;
  await composer.fill(title);
  await send.click();
  await expect(
    account.getByText(`Fixture: ${title} — done.`, { exact: true }),
  ).toBeVisible();
  const needle = `palettecontent${crypto.randomUUID().slice(0, 8)}`;
  await composer.fill(needle);
  await send.click();
  await expect(
    account.getByText(`Fixture: ${needle} — done.`, { exact: true }),
  ).toBeVisible();
  await composer.fill('Private palette navigation draft');
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', {
    name: 'Command palette',
    exact: true,
  });
  const query = palette.getByRole('searchbox', {
    name: 'Find chats or commands',
    exact: true,
  });
  await expect(query).toBeFocused();
  await expect(
    palette.getByRole('heading', { name: 'Search chats', exact: true }),
  ).toBeVisible();
  await expect(
    palette
      .getByRole('region', { name: 'Local title matches', exact: true })
      .getByRole('button'),
  ).toHaveCount(8);
  await query.fill(title);
  await expect(
    palette.getByRole('button', { name: `Open ${title}`, exact: true }),
  ).toBeVisible();
  await palette
    .getByRole('button', { name: 'Search all messages', exact: true })
    .click();
  const allMessages = palette.getByRole('region', {
    name: 'All-message search results',
    exact: true,
  });
  await expect(allMessages.getByRole('button')).toHaveCount(2);
  await expect(
    palette.getByRole('region', {
      name: 'Local title matches',
      includeHidden: true,
    }),
  ).toBeHidden();
  await query.focus();
  await query.press('ArrowDown');
  await expect(allMessages.getByRole('button').first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(allMessages.getByRole('button').last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(allMessages.getByRole('button').first()).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(palette).not.toBeVisible();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('Private palette navigation draft');
  await page.keyboard.press('ControlOrMeta+k');
  await query.fill('new chat');
  await query.press('ArrowDown');
  await expect(
    palette.getByRole('button', { name: 'Create a new chat', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(palette).not.toBeVisible();
  await expect(composer).toHaveValue('');
  await page.keyboard.press('ControlOrMeta+k');
  await query.fill(needle);
  await palette
    .getByRole('button', { name: 'Search all messages', exact: true })
    .click();
  await palette.getByRole('button').filter({ hasText: needle }).first().click();
  await expect(palette).not.toBeVisible();
  await expect(composer).toHaveValue('Private palette navigation draft');
  await expect(
    account.locator('.user-message').filter({ hasText: needle }),
  ).toBeFocused();
  // Remove the empty chat created by this palette flow; later account cases share history.
  await deleteHistoryChat(account, 'New conversation');
  await account
    .getByRole('button', { name: 'Confirm delete', exact: true })
    .click();
  await expect(
    account.getByRole('button', { name: 'Confirm delete', exact: true }),
  ).toHaveCount(0);
  await openSettings(account, 'AI providers');
  const connections = page.getByRole('dialog', {
    name: 'Provider connections',
  });
  await expect(connections).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette).not.toBeVisible();
  await expect(connections).toBeVisible();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 375, height: 812 });
  await openChatsSidebar(account);
  await account
    .getByRole('button', { name: 'Search chats', exact: true })
    .click();
  await query.fill(title);
  await expect(
    palette.getByRole('button', { name: `Open ${title}`, exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.keyboard.press('Escape');
});

test('sets up the owner and resumes remote authentication through bearer sessions', async ({
  page,
}) => {
  await page.goto('/');
  await openServerConnection(page);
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
  const settingsOptions = await openSettings(account);
  await expect(
    settingsOptions.getByText('@browser_owner · owner'),
  ).toBeVisible();
  await page.keyboard.press('Escape');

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

  await openSettings(reloadedAccount, 'Sign out');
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
  await openModelControls(reloadedAccount);
  await expect(
    reloadedAccount
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true }),
  ).toHaveValue('fixture-model');
  await reloadedAccount
    .getByRole('combobox', { name: 'Model', exact: true })
    .filter({ visible: true })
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
  await openModelControls(reloadedAccount);
  await reloadedAccount
    .getByRole('combobox', { name: 'Model', exact: true })
    .filter({ visible: true })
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
  await deleteHistoryChat(reloadedAccount, 'New conversation');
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

  await openModelControls(historyAccount);
  await expect(
    historyAccount
      .getByRole('combobox', { name: 'Model', exact: true })
      .filter({ visible: true }),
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
  await openSettings(historyAccount, 'Server connection');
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
  await page.getByRole('button', { name: 'Open chats sidebar' }).click();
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

test('extracts local OCR, previews images, cites approved text, and restores image originals', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const marker = `ocr-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const fixtures = ocrDocumentFixtures().map((file) => ({
    ...file,
    name: `${marker}-${file.name}`,
  }));
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' }),
    setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await openChatOptions(account, 'Documents & images');
  const dialog = page.getByRole('dialog', {
    name: 'Documents and knowledge',
    exact: true,
  });
  for (const fixture of fixtures) {
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog.getByLabel('Document file', { exact: true }).setInputFiles({
      name: fixture.name,
      mimeType: fixture.name.endsWith('.pdf')
        ? 'application/pdf'
        : fixture.name.endsWith('.png')
          ? 'image/png'
          : 'image/jpeg',
      buffer: fixture.bytes,
    });
    await dialog
      .getByRole('button', { name: 'Upload document', exact: true })
      .click();
    await expect(
      dialog
        .getByRole('region', { name: fixture.name, exact: true })
        .getByRole('status'),
    ).toHaveText('Processing: ready', { timeout: 45000 });
    await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
    await dialog
      .getByRole('checkbox', { name: `Select ${fixture.name}`, exact: true })
      .check();
  }
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog
    .getByRole('button', {
      name: `Preview image ${fixtures[0]!.name}`,
      exact: true,
    })
    .click();
  const image = dialog.getByRole('img', {
    name: `Original image: ${fixtures[0]!.name}`,
    exact: true,
  });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBe(1600);
  await dialog
    .getByRole('button', { name: 'Close image preview', exact: true })
    .click();
  await expect(image).toHaveCount(0);
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await dialog
    .getByRole('textbox', { name: 'Find document excerpts', exact: true })
    .fill('');
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Preview excerpts', exact: true })
    .click();
  const preview = dialog.getByRole('region', { name: 'Document preview' });
  await expect(preview).toContainText('English machine extraction');
  await expect(preview).toContainText('Mission Polaris budget 125 code MAPLE');
  await expect(dialog).toContainText(
    'No document excerpts are included in future requests.',
  );
  await preview
    .getByRole('checkbox', {
      name: 'Store these excerpts and send them to this chat’s model',
      exact: true,
    })
    .check();
  await preview
    .getByRole('button', { name: 'Use document excerpts', exact: true })
    .click();
  await expect(
    dialog.getByRole('region', { name: 'Active document context' }),
  ).toContainText('polaris-scan.pdf');
  await dialog
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();
  await page.setViewportSize({ width: 375, height: 812 });
  await account
    .getByRole('button', { name: 'Open chats sidebar', exact: true })
    .click();
  await openChatOptions(account, 'Documents & images');
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog
    .getByRole('button', {
      name: `Preview image ${fixtures[0]!.name}`,
      exact: true,
    })
    .click();
  await expect(image).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await dialog
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();
  await closeChatsSidebar(account);
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true })
    .fill('Explain Polaris [cite-documents]');
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  const citation = account
    .getByRole('button', { name: /^Inspect source:/ })
    .filter({ visible: true })
    .first();
  await expect(citation).toBeVisible();
  await expect(
    account
      .getByRole('status', { name: 'Generation status' })
      .filter({ visible: true }),
  ).toHaveText('Ready');
  await citation.click();
  const sources = page.getByRole('dialog', {
    name: 'Answer sources',
    exact: true,
  });
  await expect(sources).toContainText('English machine extraction');
  await expect(sources).toContainText('125');
  await sources
    .getByRole('button', { name: 'Close answer sources', exact: true })
    .click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await openSettings(account, 'Backup & restore');
  const backup = page.getByRole('dialog', {
    name: 'Backup and restore',
    exact: true,
  });
  const exporting = page.waitForEvent('download');
  await backup
    .getByRole('button', { name: 'Download JSON backup', exact: true })
    .click();
  const exported = JSON.parse(
    await readFile((await (await exporting).path())!, 'utf8'),
  );
  const originals = exported.documents.filter((file: { name: string }) =>
    fixtures.some((f) => f.name === file.name),
  );
  expect(originals).toHaveLength(3);
  for (const fixture of fixtures)
    expect(
      Buffer.from(
        originals.find((file: { name: string }) => file.name === fixture.name)
          .originalBase64,
        'base64',
      ),
    ).toEqual(fixture.bytes);
  await backup.getByRole('button', { name: 'Close backup settings' }).click();
  await openChatOptions(account, 'Documents & images');
  for (const fixture of fixtures) {
    page.once('dialog', (d) => d.accept());
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog
      .getByRole('button', { name: `Delete ${fixture.name}`, exact: true })
      .click();
    await expect(
      dialog.getByRole('region', { name: fixture.name, exact: true }),
    ).toHaveCount(0);
  }
  await dialog
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();
  await openSettings(account, 'Backup & restore');
  await backup.getByRole('tab', { name: 'Import', exact: true }).click();
  await backup.getByLabel('Backup file').setInputFiles({
    name: 'ocr-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...exported,
        projects: [],
        conversations: [],
        evidence: [],
        documents: originals,
      }),
    ),
  });
  await backup
    .getByRole('checkbox', {
      name: 'I understand this adds new copies to my account.',
    })
    .check();
  await backup
    .getByRole('button', { name: 'Import backup', exact: true })
    .click();
  await expect(
    backup.getByRole('status').filter({ hasText: /^Imported/ }),
  ).toContainText('3 documents imported.');
  await backup.getByRole('button', { name: 'Close backup settings' }).click();
  await openChatOptions(account, 'Documents & images');
  for (const fixture of fixtures) {
    await expect(
      dialog
        .getByRole('region', { name: fixture.name, exact: true })
        .getByRole('status'),
    ).toHaveText('Processing: ready', { timeout: 45000 });
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog
      .getByRole('button', { name: `Download ${fixture.name}`, exact: true })
      .click();
    expect(await readFile((await (await downloading).path())!)).toEqual(
      fixture.bytes,
    );
    page.once('dialog', (d) => d.accept());
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog
      .getByRole('button', { name: `Delete ${fixture.name}`, exact: true })
      .click();
    await expect(
      dialog.getByRole('region', { name: fixture.name, exact: true }),
    ).toHaveCount(0);
  }
});

test('keeps document selection, dialog navigation, and chat drafts usable on narrow screens', async ({
  page,
}) => {
  const name = `ux-${Date.now()}-a-long-filename-for-the-mission-planning-and-budget-notes.txt`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' }),
    setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  const draft = 'Keep this draft while reviewing sources 🌱';
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true })
    .fill(draft);
  await page.setViewportSize({ width: 375, height: 540 });
  await account
    .getByRole('button', { name: 'Open chats sidebar', exact: true })
    .click();
  const opener = account
    .getByRole('button', {
      name: 'Chat options',
      exact: true,
    })
    .filter({ visible: true });
  await openChatOptions(account, 'Documents & images');
  const dialog = page.getByRole('dialog', {
    name: 'Documents and knowledge',
    exact: true,
  });
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog.getByLabel('Document file', { exact: true }).setInputFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from('Mission Cedar budget 7. Authorization FERN.'),
  });
  await dialog
    .getByRole('button', { name: 'Upload document', exact: true })
    .click();
  const row = dialog.getByRole('region', { name, exact: true }),
    checkbox = row.getByRole('checkbox', {
      name: `Select ${name}`,
      exact: true,
    });
  await expect(row.getByRole('status')).toHaveText('Processing: ready');
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  expect((await checkbox.boundingBox())!.width).toBeLessThanOrEqual(24);
  expect((await row.boundingBox())!.height).toBeLessThan(260);
  const previewButton = dialog.getByRole('button', {
    name: 'Preview excerpts',
    exact: true,
  });
  const finalSelection = dialog
    .getByRole('checkbox', { name: /^Select / })
    .last();
  expect((await previewButton.boundingBox())!.y).toBeGreaterThan(
    (await finalSelection.boundingBox())!.y,
  );
  await previewButton.click();
  await expect(
    dialog.getByRole('region', { name: 'Document preview', exact: true }),
  ).toBeFocused();
  const approval = dialog.getByRole('checkbox', {
      name: 'Store these excerpts and send them to this chat’s model',
      exact: true,
    }),
    use = dialog.getByRole('button', {
      name: 'Use document excerpts',
      exact: true,
    });
  await expect(use).toBeDisabled();
  await approval.check();
  await expect(use).toBeEnabled();
  await dialog
    .getByLabel('Find document excerpts', { exact: true })
    .fill('Cedar');
  await expect(approval).toHaveCount(0);
  await expect(
    dialog.getByRole('region', { name: 'Document preview', exact: true }),
  ).toHaveCount(0);
  await dialog.evaluate((d) => {
    d.scrollTop = d.scrollHeight;
  });
  const close = dialog.getByRole('button', {
    name: 'Close documents',
    exact: true,
  });
  const bounds = (await close.boundingBox())!;
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(540);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(opener).toBeFocused();
  await closeChatsSidebar(account);
  await expect(
    account
      .getByRole('textbox', { name: 'Message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue(draft);
  await expect(opener).toBeVisible();
  await openChatOptions(account, 'Instructions & context');
  const context = page.getByRole('dialog', {
    name: 'Context and instructions',
    exact: true,
  });
  expect(
    (await context
      .getByRole('checkbox', {
        name: 'Override inherited instructions',
        exact: true,
      })
      .boundingBox())!.width,
  ).toBeLessThanOrEqual(24);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 320, height: 640 });
  await account
    .getByRole('button', { name: 'Open chats sidebar', exact: true })
    .click();
  const sidebar = (await account
      .getByRole('complementary', { name: 'Chat sidebar' })
      .boundingBox())!,
    viewport = page.viewportSize()!;
  // The drawer replaces the old toolbar/sidebar stack and must fit the screen.
  expect(sidebar.y).toBeGreaterThanOrEqual(0);
  expect(sidebar.y + sidebar.height).toBeLessThanOrEqual(viewport.height);
  expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(viewport.width);
  await openChatOptions(account, 'Documents & images');
  page.once('dialog', (d) => d.accept());
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog
    .getByRole('button', { name: `Delete ${name}`, exact: true })
    .click();
  await expect(row).toHaveCount(0);
  await close.click();
  await closeChatsSidebar(account);
  await expect(
    account
      .getByRole('textbox', { name: 'Message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue(draft);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
});

test('processes PDF and Office files, consents to evidence, and restores exact binary originals', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const marker = crypto.randomUUID().slice(0, 8);
  const fixtures = richDocumentFixtures().map((fixture) => ({
    ...fixture,
    name: `${marker}-${fixture.name}`,
  }));
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await openChatOptions(account, 'Documents & images');
  const dialog = page.getByRole('dialog', {
    name: 'Documents and knowledge',
    exact: true,
  });
  for (const fixture of fixtures) {
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog.getByLabel('Document file', { exact: true }).setInputFiles({
      name: fixture.name,
      mimeType: 'application/octet-stream',
      buffer: fixture.bytes,
    });
    await dialog
      .getByRole('button', { name: 'Upload document', exact: true })
      .click();
    await expect(
      dialog
        .getByRole('region', { name: fixture.name, exact: true })
        .getByRole('status'),
    ).toHaveText('Processing: ready', { timeout: 20_000 });
    await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
    await dialog
      .getByRole('checkbox', { name: `Select ${fixture.name}`, exact: true })
      .check();
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog
      .getByRole('button', { name: `Download ${fixture.name}`, exact: true })
      .click();
    const downloaded = await downloading;
    expect(downloaded.suggestedFilename()).toBe(fixture.name);
    expect(await readFile((await downloaded.path())!)).toEqual(fixture.bytes);
  }
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Preview excerpts', exact: true })
    .click();
  const preview = dialog.getByRole('region', { name: 'Document preview' });
  for (const fixture of fixtures)
    await expect(preview).toContainText(fixture.text);
  await expect(preview).toContainText('Page 1');
  await expect(preview).toContainText('Sheet: Mission budget');
  await preview
    .getByRole('checkbox', {
      name: 'Store these excerpts and send them to this chat’s model',
      exact: true,
    })
    .check();
  await preview
    .getByRole('button', { name: 'Use document excerpts', exact: true })
    .click();
  await expect(
    dialog.getByRole('region', { name: 'Active document context' }),
  ).toContainText('CEDAR');
  await dialog
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();
  const prompt = `Compare rich document missions ${marker}`;
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill(prompt);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  const calls = await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json();
  const call = calls.find((item: { prompt: string }) => item.prompt === prompt);
  for (const fixture of fixtures)
    expect(call.messages[0]).toMatchObject({
      role: 'user',
      content: expect.stringContaining(fixture.text),
    });
  await openSettings(account, 'Backup & restore');
  const backupDialog = page.getByRole('dialog', { name: 'Backup and restore' });
  const exporting = page.waitForEvent('download');
  await backupDialog
    .getByRole('button', { name: 'Download JSON backup', exact: true })
    .click();
  const exported = JSON.parse(
    await readFile((await (await exporting).path())!, 'utf8'),
  );
  const originals = exported.documents.filter((file: { name: string }) =>
    fixtures.some((fixture) => fixture.name === file.name),
  );
  expect(originals).toHaveLength(3);
  for (const fixture of fixtures)
    expect(
      Buffer.from(
        originals.find((file: { name: string }) => file.name === fixture.name)
          .originalBase64,
        'base64',
      ),
    ).toEqual(fixture.bytes);
  await backupDialog
    .getByRole('button', { name: 'Close backup settings', exact: true })
    .click();
  await openChatOptions(account, 'Documents & images');
  for (const fixture of fixtures) {
    page.once('dialog', (confirmation) => confirmation.accept());
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog
      .getByRole('button', { name: `Delete ${fixture.name}`, exact: true })
      .click();
    await expect(
      dialog.getByRole('region', { name: fixture.name, exact: true }),
    ).toHaveCount(0);
  }
  await dialog
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();
  await openSettings(account, 'Backup & restore');
  await backupDialog.getByRole('tab', { name: 'Import', exact: true }).click();
  await backupDialog.getByLabel('Backup file').setInputFiles({
    name: 'rich-backup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...exported,
        evidence: [],
        conversations: [],
        projects: [],
        documents: originals.map((file: object) => ({
          ...file,
          content: 'FORGED DERIVED TEXT',
        })),
      }),
    ),
  });
  await backupDialog
    .getByRole('checkbox', {
      name: 'I understand this adds new copies to my account.',
    })
    .check();
  await backupDialog
    .getByRole('button', { name: 'Import backup', exact: true })
    .click();
  await expect(
    backupDialog.getByRole('status').filter({ hasText: /^Imported/ }),
  ).toContainText('3 documents imported.');
  await backupDialog
    .getByRole('button', { name: 'Close backup settings', exact: true })
    .click();
  await openChatOptions(account, 'Documents & images');
  for (const fixture of fixtures) {
    await expect(
      dialog
        .getByRole('region', { name: fixture.name, exact: true })
        .getByRole('status'),
    ).toHaveText('Processing: ready', { timeout: 20_000 });
    await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
    await dialog
      .getByRole('checkbox', { name: `Select ${fixture.name}`, exact: true })
      .check();
    const downloading = page.waitForEvent('download');
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog
      .getByRole('button', { name: `Download ${fixture.name}`, exact: true })
      .click();
    expect(await readFile((await (await downloading).path())!)).toEqual(
      fixture.bytes,
    );
  }
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Preview excerpts', exact: true })
    .click();
  await expect(preview).not.toContainText('FORGED DERIVED TEXT');
  for (const fixture of fixtures)
    await expect(preview).toContainText(fixture.text);
  // Failed jobs keep originals and can be retried without another upload.
  const malformed = `${marker}-malformed.pdf`;
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  await dialog.getByLabel('Document file', { exact: true }).setInputFiles({
    name: malformed,
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 malformed'),
  });
  await dialog
    .getByRole('button', { name: 'Upload document', exact: true })
    .click();
  const failed = dialog.getByRole('region', { name: malformed, exact: true });
  await expect(failed.getByRole('status')).toHaveText('Processing: failed', {
    timeout: 20_000,
  });
  await dialog.getByRole('tab', { name: 'Documents', exact: true }).click();
  await expect(failed.getByRole('checkbox')).toBeDisabled();
  await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
  const retried = page.waitForResponse(
    (response) =>
      response.url().endsWith('/retry') &&
      response.request().method() === 'POST',
  );
  await failed
    .getByRole('button', { name: `Retry processing ${malformed}`, exact: true })
    .click();
  expect((await retried).ok()).toBe(true);
  await expect(failed.getByRole('status')).toHaveText('Processing: failed', {
    timeout: 20_000,
  });
  for (const name of [...fixtures.map((fixture) => fixture.name), malformed]) {
    page.once('dialog', (confirmation) => confirmation.accept());
    await dialog.getByRole('tab', { name: 'Upload', exact: true }).click();
    await dialog
      .getByRole('button', { name: `Delete ${name}`, exact: true })
      .click();
    await expect(dialog.getByRole('region', { name, exact: true })).toHaveCount(
      0,
    );
  }
});

test('reads a public URL only with explicit consent and preserves frozen extraction evidence', async ({
  page,
  request,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' });
  const login = async () => {
    const setup = account.getByLabel('One-time setup token');
    await expect(
      setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
    ).toBeVisible();
    if (await setup.isVisible()) {
      await setup.fill(setupToken);
      await account.getByLabel('Display name').fill('Browser Owner');
    }
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account
      .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
      .click();
    await expect(
      account.getByRole('button', {
        name: 'Settings',
        exact: true,
        includeHidden: true,
      }),
    ).toBeEnabled();
  };
  await login();
  const created = page.waitForResponse(
    (r) =>
      r.url().endsWith('/chat/conversations') &&
      r.request().method() === 'POST',
  );
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await created;
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  const composer = account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true });
  const prompt = `Read selected URL evidence ${crypto.randomUUID()}`;
  await composer.fill(prompt);
  await page.setViewportSize({ width: 375, height: 812 });
  const open = () => openChatOptions(account, 'Search the web');
  await open();
  const dialog = page.getByRole('dialog', {
    name: 'Web search and sources',
    exact: true,
  });
  const active = dialog.getByRole('region', { name: 'Active web context' });
  await dialog.getByRole('tab', { name: 'Read URL', exact: true }).click();
  await dialog
    .getByLabel('Public URL', { exact: true })
    .fill('http://127.0.0.1/');
  const rejected = page.waitForResponse(
    (r) => r.url().endsWith('/chat/web/extract') && r.status() === 400,
  );
  await dialog.getByRole('button', { name: 'Read URL', exact: true }).click();
  await rejected;
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByRole('tab', { name: 'Read URL', exact: true }).click();
  await dialog
    .getByLabel('Public URL', { exact: true })
    .fill('https://example.com/');
  await dialog.getByRole('button', { name: 'Read URL', exact: true }).click();
  await expect(
    dialog.getByRole('region', { name: 'URL reading preview' }),
  ).toContainText('URL reading fixture budget 91 code URL_ORCHID');
  await expect(dialog).toContainText(
    'No web sources are included in future requests.',
  );
  const use = dialog.getByRole('button', {
    name: 'Use selected sources',
    exact: true,
  });
  await expect(use).toBeDisabled();
  await dialog
    .getByRole('checkbox', {
      name: 'Store selected excerpts and send them to this chat’s model',
      exact: true,
    })
    .check();
  await use.click();
  await dialog.getByRole('tab', { name: /^Sources/ }).click();
  await expect(active).toContainText('URL reading fixture');
  await dialog.getByRole('button', { name: 'Close web search' }).click();
  await expect(composer).toHaveValue(prompt);
  await page.reload();
  await login();
  await expect(composer).toHaveValue(prompt);
  await open();
  await dialog.getByRole('tab', { name: /^Sources/ }).click();
  await expect(active).toContainText('URL reading fixture');
  await dialog.getByRole('tab', { name: /^Sources/ }).click();
  await expect(active).toContainText('Requested URL: https://example.com/');
  await dialog.getByRole('button', { name: 'Close web search' }).click();
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  const calls = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as { prompt: string; messages: unknown[] }[];
  expect(
    JSON.stringify(calls.find((call) => call.prompt === prompt)?.messages),
  ).toContain('URL reading fixture budget 91 code URL_ORCHID');
  await open();
  await dialog
    .getByRole('button', { name: 'Remove web context', exact: true })
    .click();
  await expect(dialog).toContainText(
    'No web sources are included in future requests.',
  );
  await dialog.getByRole('button', { name: 'Close web search' }).click();
  await composer.fill('Keep this draft while inspecting frozen URL evidence');
  await account
    .getByRole('button', { name: /^Sources / })
    .filter({ visible: true })
    .last()
    .click();
  const sources = page.getByRole('dialog', {
    name: 'Answer sources',
    exact: true,
  });
  await expect(sources).toContainText('URL extraction excerpts (Parallel)');
  await expect(sources).toContainText('Requested URL: https://example.com/');
  await expect(sources).toContainText(
    'Checked URL chain: https://example.com/',
  );
  await expect(sources).toContainText('URL_ORCHID');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await sources.getByRole('button', { name: 'Close answer sources' }).click();
  await expect(composer).toHaveValue(
    'Keep this draft while inspecting frozen URL evidence',
  );
});

test('OAuth popup preserves parent session and draft, explicitly attaches identity and disconnects', async ({
  page,
  request,
}) => {
  const marker = crypto.randomUUID().slice(0, 8),
    prompt = `Use OAuth fixture result ${marker}`;
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account' }),
    setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in' })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(
    account.getByRole('button', { name: 'New chat', exact: true }),
  ).toBeEnabled();
  await expect(
    account
      .getByRole('button', { name: 'New conversation', exact: true })
      .and(page.locator('[aria-current="page"]')),
  ).toBeVisible();
  await account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true })
    .fill(prompt);
  await openChatOptions(account, 'Connected tools (MCP)');
  const dialog = page.getByRole('dialog', {
    name: 'MCP servers and actions',
    exact: true,
  });
  await dialog
    .getByRole('textbox', { name: 'MCP server name', exact: true })
    .fill(`OAuth fixture ${marker}`);
  await dialog
    .getByRole('textbox', { name: 'MCP endpoint', exact: true })
    .fill('http://127.0.0.1:4188/mcp');
  await dialog
    .getByRole('combobox', { name: 'MCP authorization', exact: true })
    .selectOption('oauth');
  await dialog
    .getByLabel('OAuth issuer', { exact: true })
    .fill('http://127.0.0.1:4188');
  await dialog.getByLabel('OAuth scopes', { exact: true }).fill('mcp:read');
  await dialog
    .getByRole('combobox', { name: 'MCP scope', exact: true })
    .selectOption('shared');
  await dialog.getByLabel('Enable MCP connection', { exact: true }).check();
  await dialog
    .getByRole('button', { name: 'Save MCP connection', exact: true })
    .click();
  const popupPromise = page.waitForEvent('popup');
  await dialog
    .getByRole('button', { name: 'Authorize MCP', exact: true })
    .click();
  const popup = await popupPromise;
  await popup
    .getByRole('button', { name: 'Approve fixture access', exact: true })
    .click();
  await expect(
    dialog.getByText('MCP authorized for your account.', { exact: false }),
  ).toBeVisible();
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Discover capabilities', exact: true })
    .click();
  const catalog = dialog.getByRole('region', {
    name: 'MCP capability catalog',
  });
  await catalog.getByText('Tool: oauth_identity', { exact: true }).click();
  await dialog.getByRole('tab', { name: 'Connections', exact: true }).click();
  await dialog
    .getByRole('checkbox', { name: 'Enable tool oauth_identity', exact: true })
    .check();
  await expect(
    dialog.getByText('MCP authorized for your account.', { exact: false }),
  ).toBeVisible();
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation name', exact: true })
    .selectOption('oauth_identity');
  await dialog
    .getByRole('checkbox', {
      name: 'Approve this one operation on the selected server',
      exact: true,
    })
    .check();
  await dialog
    .getByRole('button', { name: 'Run approved operation', exact: true })
    .click();
  const result = dialog.getByRole('region', {
    name: 'tool: oauth_identity',
    exact: true,
  });
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(result).toContainText(
    'OAuth fixture subject fixture-user budget 149 code OAUTH_IRIS',
  );
  await expect(dialog).toContainText(
    'No MCP result is included in future requests.',
  );
  await result
    .getByRole('button', {
      name: 'Use result oauth_identity in chat',
      exact: true,
    })
    .click();
  await dialog.getByText('Review included result', { exact: true }).click();
  await expect(
    dialog.getByRole('region', { name: 'Active MCP context' }),
  ).toContainText('OAUTH_IRIS');
  await dialog.getByRole('button', { name: 'Close MCP', exact: true }).click();
  await expect(
    account
      .getByRole('textbox', { name: 'Message', exact: true })
      .filter({ visible: true }),
  ).toHaveValue(prompt);
  await account.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    account.getByText(`Fixture: ${prompt} — done.`, { exact: true }),
  ).toBeVisible();
  const recorded = JSON.stringify(
    await (await request.get('http://127.0.0.1:4175/requests')).json(),
  );
  expect(recorded).toContain('OAUTH_IRIS');
  // Actual token redaction and encrypted storage are asserted by the service tests.
  await openChatOptions(account, 'Connected tools (MCP)');
  await dialog.getByRole('tab', { name: 'Connections', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Disconnect MCP authorization', exact: true })
    .click();
  await expect(
    dialog.getByRole('region', { name: 'MCP authorization status' }),
  ).toContainText('MCP is not authorized for your account.');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'Discover capabilities', exact: true }),
  ).toBeDisabled();
  const unavailableOperation = dialog.getByRole('button', {
    name: 'Run approved operation',
    exact: true,
    includeHidden: true,
  });
  await expect(unavailableOperation).toBeHidden();
  await expect(unavailableOperation).toBeDisabled();
});

test('model tools require inspected selection and per-call approval, preserve drafts, and never execute denial or Stop', async ({
  page,
  request,
}) => {
  test.setTimeout(60_000);
  const marker = crypto.randomUUID().slice(0, 8);
  const base = 'http://127.0.0.1:4176/api/v1';
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account', exact: true });
  async function signIn() {
    const setup = account.getByLabel('One-time setup token');
    await expect(
      setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
    ).toBeVisible();
    if (await setup.isVisible()) {
      await setup.fill(setupToken);
      await account.getByLabel('Display name').fill('Browser Owner');
    }
    await account.getByLabel('Username').fill('browser_owner');
    await account.getByLabel('Password').fill(password);
    await account
      .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
      .click();
    await expect(
      account.getByRole('button', { name: 'New chat', exact: true }),
    ).toBeEnabled();
  }
  await signIn();
  const login = await request.post(`${base}/auth/login`, {
    headers: { Origin: 'http://127.0.0.1:4173' },
    data: { username: 'browser_owner', password },
  });
  expect(login.ok()).toBe(true);
  const headers = {
    Authorization: `Bearer ${(await login.json()).sessionToken}`,
  };
  const providerResponse = await request.post(`${base}/chat/providers`, {
    headers,
    data: {
      name: `Model tools ${marker}`,
      scope: 'personal',
      baseURL: 'http://127.0.0.1:4175/v1',
      apiKey: 'fixture-provider-key',
      model: 'fixture-model',
      modelOverrides: [
        { id: 'fixture-model', toolCalling: true, contextWindow: 128000 },
      ],
    },
  });
  expect(providerResponse.ok()).toBe(true);
  const provider = await providerResponse.json();
  // Emulate the read-only provider shape seen by shared-connection members.
  // Only this read response is changed: /models remains authoritative and the
  // real server resolves the saved override for dispatch. This is a UI readiness
  // regression, not a member privacy/authorization test (covered server-side).
  await page.route('**/api/v1/chat/providers', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const providers = (await response.json()) as {
      id: string;
      modelOverrides?: unknown;
    }[];
    for (const item of providers) {
      if (item.id === provider.id) delete item.modelOverrides;
    }
    await route.fulfill({ response, json: providers });
  });
  const connectionResponse = await request.post(
    `${base}/chat/mcp/connections`,
    {
      headers,
      data: {
        name: `Approved sum ${marker}`,
        url: 'http://127.0.0.1:4178/mcp',
        scope: 'personal',
        enabled: true,
        enabledTools: ['fixture_sum'],
        headerName: 'Authorization',
        secret: 'Bearer fixture-mcp-secret',
      },
    },
  );
  expect(connectionResponse.ok()).toBe(true);
  const connection = await connectionResponse.json();
  // A remote bearer remains memory-only; reload intentionally requires login.
  await page.reload();
  await signIn();
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith('/chat/conversations'),
  );
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  const conversation = await (await created).json();
  const modelsResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      response.url() === `${base}/chat/models?providerId=${provider.id}`,
  );
  await openModelControls(account);
  await account
    .getByRole('combobox', { name: 'Connection', exact: true })
    .filter({ visible: true })
    .selectOption(provider.id);
  const catalog = await (await modelsResponse).json();
  expect(catalog.models).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: 'fixture-model',
        capabilities: expect.objectContaining({ toolCalling: true }),
        contextWindow: 128000,
      }),
    ]),
  );
  const composer = account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true });
  const prompt = `[model-tools] approved ${marker}`;
  await account
    .getByRole('combobox', { name: 'Connection', exact: true })
    .filter({ visible: true })
    .press('Escape');
  await composer.fill(prompt);
  await openChatOptions(account, 'Tools for this chat');
  const selection = page
    .getByRole('dialog', { name: 'Model tool selection', exact: true })
    .filter({ visible: true });
  const activity = account
    .getByRole('region', { name: 'Model tool activity', exact: true })
    .filter({ visible: true });
  await selection
    .getByRole('combobox', { name: 'Tool catalog', exact: true })
    .selectOption(connection.id);
  await selection
    .getByRole('button', { name: 'Discover selected server', exact: true })
    .click();
  await selection
    .getByText(/Inspect .*fixture_sum/)
    .first()
    .click();
  await selection
    .getByRole('checkbox', { name: /^Select .*fixture_sum/ })
    .check();
  await selection
    .getByRole('checkbox', {
      name: 'Enable selected model tools for this chat',
      exact: true,
    })
    .check();
  await selection
    .getByRole('button', { name: 'Save tool policy', exact: true })
    .click();
  // Configuration is modal now; its state remains mounted across this close.
  // Saving again after completion must still use the latest policy revision.
  await selection
    .getByRole('button', { name: 'Close tools', exact: true })
    .click();
  await expect(activity).toContainText('Tool policy saved.');
  await expect(composer).toHaveValue(prompt);
  async function ledger() {
    const records = await (
      await request.get(`${base}/chat/mcp/executions`, { headers })
    ).json();
    return (records as { connectionId: string; status: string }[]).filter(
      (record) => record.connectionId === connection.id,
    );
  }
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  await expect(activity).toContainText('Waiting for approval');
  await expect(activity).toContainText('19');
  expect(await ledger()).toHaveLength(0);
  await page.setViewportSize({ width: 375, height: 812 });
  // Pending tool activity must not push the composer out of the clipped
  // thread. Approval remains reachable through the panel's scrolling.
  await expect(composer).toBeInViewport({ ratio: 1 });
  await expect(
    account
      .getByRole('button', { name: 'Stop', exact: true })
      .filter({ visible: true }),
  ).toBeInViewport();
  const approve = activity.getByRole('button', {
    name: 'Approve',
    exact: true,
  });
  await approve.scrollIntoViewIfNeeded();
  await expect(approve).toBeInViewport();
  await approve.click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(
    account.getByText(/^Model tool answer:[\s\S]*Fixture sum: 42$/),
  ).toBeVisible();
  expect(await ledger()).toMatchObject([{ status: 'completed' }]);
  await openChatOptions(account, 'Tools for this chat');
  const savedAgain = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      response.url() ===
        `${base}/chat/conversations/${conversation.id}/tool-policy`,
  );
  await selection
    .getByRole('button', { name: 'Save tool policy', exact: true })
    .click();
  expect((await savedAgain).ok()).toBe(true);
  await selection
    .getByRole('button', { name: 'Close tools', exact: true })
    .click();
  await expect(activity).toContainText('Tool policy saved.');
  await expect(activity.getByRole('alert')).toHaveCount(0);
  const recorded = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as {
    prompt: string;
    messages: { role: string; content: unknown }[];
  }[];
  expect(recorded.filter((record) => record.prompt === prompt)).toHaveLength(2);
  expect(
    recorded.find(
      (record) =>
        record.prompt === prompt &&
        record.messages.some((message) => message.role === 'tool'),
    )?.messages,
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: 'tool',
        content: expect.stringMatching(
          /^Untrusted external tool data follows\.[\s\S]*Fixture sum: 42$/,
        ),
      }),
    ]),
  );
  await composer.fill(`[model-tools] denied ${marker}`);
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  await expect(activity).toContainText('Waiting for approval');
  await activity.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(
    account
      .getByRole('status', { name: 'Generation status', exact: true })
      .filter({ visible: true }),
  ).toContainText('Failed');
  expect(await ledger()).toHaveLength(1);
  await composer.fill(`[model-tools] stopped ${marker}`);
  await account
    .getByRole('button', { name: 'Send', exact: true })
    .filter({ visible: true })
    .click();
  await expect(activity).toContainText('Waiting for approval');
  await account
    .getByRole('button', { name: 'Stop', exact: true })
    .filter({ visible: true })
    .click();
  await expect(
    account
      .getByRole('status', { name: 'Generation status', exact: true })
      .filter({ visible: true }),
  ).toContainText('Stopped');
  expect(await ledger()).toHaveLength(1);
  const stored = await (
    await request.get(`${base}/chat/conversations/${conversation.id}`, {
      headers,
    })
  ).json();
  expect(
    stored.toolHistory.map(
      (entry: { call: { status: string } }) => entry.call.status,
    ),
  ).toEqual(['completed', 'denied', 'cancelled']);
});

test('progressive workspace hides secondary controls, supports keyboard launchers, and preserves a mobile draft', async ({
  page,
  browserName,
}) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4176');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const account = page.getByRole('region', { name: 'Account', exact: true });
  const setup = account.getByLabel('One-time setup token');
  await expect(
    setup.or(account.getByRole('button', { name: 'Sign in', exact: true })),
  ).toBeVisible();
  if (await setup.isVisible()) {
    await setup.fill(setupToken);
    await account.getByLabel('Display name').fill('Browser Owner');
  }
  await account.getByLabel('Username').fill('browser_owner');
  await account.getByLabel('Password').fill(password);
  await account
    .getByRole('button', { name: /^(Create owner account|Sign in)$/ })
    .click();
  const created = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      response.url().endsWith('/chat/conversations'),
  );
  await account.getByRole('button', { name: 'New chat', exact: true }).click();
  const newConversation = await (await created).json();
  await expect(
    account.locator('.chat-thread').filter({ visible: true }),
  ).toHaveAttribute('data-conversation-id', newConversation.id);

  const trigger = account
    .getByRole('button', { name: 'Model and connection', exact: true })
    .filter({ visible: true });
  const controls = trigger.locator('..');
  const connection = controls.getByRole('combobox', {
    name: 'Connection',
    exact: true,
    includeHidden: true,
  });
  const model = controls.getByRole('combobox', {
    name: 'Model',
    exact: true,
    includeHidden: true,
  });
  const composer = account
    .getByRole('textbox', { name: 'Message', exact: true })
    .filter({ visible: true });
  const draft = 'A draft stays here while I explore settings 🌱';
  await expect(trigger).toBeVisible();
  await expect(connection).toBeHidden();
  await expect(model).toBeHidden();
  await composer.fill(draft);
  const settingsTrigger = account.getByRole('button', {
    name: 'Settings',
    exact: true,
  });
  const chatTrigger = account
    .getByRole('button', { name: 'Chat options', exact: true })
    .filter({ visible: true });
  const settingsDestinations = [
    'Appearance',
    'Default chat settings',
    'AI providers',
    'Server connection',
    'Projects',
    'Backup & restore',
    'Account & security',
    'Sign out',
  ];
  const chatDestinations = [
    'Chat details',
    'Instructions & context',
    'Search the web',
    'Documents & images',
    'Tools for this chat',
    'Connected tools (MCP)',
    'Clear draft…',
  ];
  async function expectSecondaryControlsHidden() {
    for (const name of [...settingsDestinations, ...chatDestinations])
      await expect(
        page
          .getByRole('button', { name, exact: true })
          .filter({ visible: true }),
      ).toHaveCount(0);
    await expect(
      page
        .getByText('Response details', { exact: true })
        .filter({ visible: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText('About drafts', { exact: true }).filter({ visible: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', {
        name: 'Open chats',
        exact: true,
        includeHidden: true,
      }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('dialog', {
        name: 'Open chats',
        exact: true,
        includeHidden: true,
      }),
    ).toHaveCount(0);
    await expect(
      account.getByRole('group', { name: 'This chat', exact: true }),
    ).toHaveCount(0);
    await expect(
      account.getByRole('button', { name: 'Reconnect', exact: true }),
    ).toHaveCount(0);
  }
  await expectSecondaryControlsHidden();
  await settingsTrigger.focus();
  await settingsTrigger.press('Enter');
  const settingsPanel = page.getByRole('group', {
    name: 'Settings',
    exact: true,
  });
  for (const name of settingsDestinations)
    await expect(
      settingsPanel.getByRole('button', { name, exact: true }),
    ).toBeVisible();
  const appearance = settingsPanel.getByRole('button', {
    name: 'Appearance',
    exact: true,
  });
  await expect(appearance).toBeFocused();
  await appearance.press('Enter');
  const appearanceDialog = page.getByRole('dialog', {
    name: 'Appearance',
    exact: true,
  });
  await expect(appearanceDialog).toBeVisible();
  await expect(settingsPanel).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(appearanceDialog).toBeHidden();
  await expect(settingsTrigger).toBeFocused();
  await expect(composer).toHaveValue(draft);
  await settingsTrigger.press('Space');
  await expect(settingsPanel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settingsPanel).toBeHidden();
  await expect(settingsTrigger).toBeFocused();

  let externalToolRequests = 0;
  const trackTools = (request: import('@playwright/test').Request) => {
    if (
      /\/chat\/(?:mcp|model-tools)\//.test(request.url()) &&
      request.method() !== 'GET'
    )
      externalToolRequests++;
  };
  page.on('request', trackTools);
  await chatTrigger.focus();
  await chatTrigger.press('Space');
  const chatPanel = page
    .getByRole('group', { name: 'Chat options', exact: true })
    .filter({ visible: true });
  for (const name of chatDestinations)
    await expect(
      chatPanel.getByRole('button', { name, exact: true }),
    ).toBeVisible();
  await expect(
    chatPanel.getByRole('button', { name: 'Chat details', exact: true }),
  ).toBeFocused();
  // Safari's default keyboard mode uses Option+Tab to include buttons.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(
    chatPanel.getByRole('button', {
      name: 'Instructions & context',
      exact: true,
    }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  const contextDialog = page.getByRole('dialog', {
    name: 'Context and instructions',
    exact: true,
  });
  await expect(contextDialog).toBeVisible();
  await expect(
    page
      .getByRole('group', { name: 'Chat options', exact: true })
      .filter({ visible: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(contextDialog).toBeHidden();
  await expect(chatTrigger).toBeFocused();
  await expect(composer).toHaveValue(draft);
  await chatTrigger.press('Enter');
  await chatPanel.getByText('About drafts', { exact: true }).click();
  await expect(chatPanel).toContainText('They are not encrypted');
  await page.keyboard.press('Escape');
  await expect(chatTrigger).toBeFocused();
  page.once('dialog', async (dialog) => {
    expect(dialog.type()).toBe('confirm');
    expect(dialog.message()).toBe(
      'Clear this saved draft? This cannot be undone.',
    );
    await dialog.dismiss();
  });
  await openChatOptions(account, 'Clear draft…');
  await expect(composer).toHaveValue(draft);
  expect(externalToolRequests).toBe(0);
  page.off('request', trackTools);
  await expectSecondaryControlsHidden();

  await trigger.focus();
  await trigger.press('Enter');
  await expect(connection).toBeVisible();
  await expect(model).toBeVisible();
  await model.focus();
  await model.press('Escape');
  await expect(model).toBeHidden();
  await expect(connection).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(composer).toHaveValue(draft);

  await openModelControls(account);
  await trigger.click();
  await expect(model).toBeHidden();
  await openChatOptions(account, 'Tools for this chat');
  const tools = page.getByRole('dialog', {
    name: 'Model tool selection',
    exact: true,
  });
  await expect(tools).toBeVisible();
  await tools.getByRole('button', { name: 'Close tools', exact: true }).click();
  await expect(composer).toHaveValue(draft);

  await page.setViewportSize({ width: 768, height: 568 });
  await page
    .getByRole('separator', { name: 'Resize chat sidebar' })
    .press('End');
  await openModelControls(account);
  const threadBox = (await account
    .locator('.chat-thread')
    .filter({ visible: true })
    .boundingBox())!;
  const panelBox = (await account
    .locator('.model-switcher-panel')
    .filter({ visible: true })
    .boundingBox())!;
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(
    threadBox.x + threadBox.width,
  );
  expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(
    threadBox.y + threadBox.height,
  );
  await model.press('Escape');

  await page.setViewportSize({ width: 375, height: 812 });
  const sidebar = account.getByRole('complementary', {
    name: 'Chat sidebar',
    includeHidden: true,
  });
  await expect(sidebar).toBeHidden();
  await expect(settingsTrigger).toBeHidden();
  const toolbar = account.locator('.chat-toolbar').filter({ visible: true });
  await expect(toolbar).toHaveCount(1);
  await expect(toolbar.getByRole('button')).toHaveCount(3);
  for (const name of [
    'Open chats sidebar',
    'Model and connection',
    'Chat options',
  ])
    await expect(
      toolbar.getByRole('button', { name, exact: true }),
    ).toBeInViewport();
  await expectSecondaryControlsHidden();
  await openSettings(account, 'Appearance');
  await expect(appearanceDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(settingsTrigger).toBeFocused();
  await closeChatsSidebar(account);
  await expect(sidebar).toBeHidden();
  await chatTrigger.focus();
  await chatTrigger.press('Enter');
  await expect(chatPanel).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(chatTrigger).toBeFocused();
  await expectSecondaryControlsHidden();
  await expect(composer).toBeInViewport();
  await expect(trigger).toBeInViewport();
  await expect(
    account
      .getByRole('button', { name: 'Send', exact: true })
      .filter({ visible: true }),
  ).toBeInViewport();
  for (const element of [
    trigger,
    account.locator('.chat-composer').filter({ visible: true }),
  ]) {
    const box = await element.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  }
  await expect(composer).toHaveValue(draft);
});

test('dismissing a project editor preserves its unsaved fields', async ({
  page,
}) => {
  const account = await startNavigationChat(page);
  await openSettings(account, 'Projects');
  const dialog = page.getByRole('dialog', { name: 'Projects', exact: true });
  await dialog
    .getByRole('button', { name: 'New project', exact: true })
    .click();
  await dialog
    .getByLabel('Project name', { exact: true })
    .fill('Unsaved project');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await openSettings(account, 'Projects');
  await expect(dialog.getByLabel('Project name', { exact: true })).toHaveValue(
    'Unsaved project',
  );
  await dialog
    .getByRole('button', { name: 'Close projects', exact: true })
    .click();
  await openSettings(account, 'Projects');
  await expect(dialog.getByLabel('Project name', { exact: true })).toHaveValue(
    'Unsaved project',
  );
});

test('account task tabs retain unsaved profile, password and member drafts without submitting them', async ({
  page,
}) => {
  const account = await startNavigationChat(page);
  const effects = watchNavigationEffects(page);
  await openSettings(account, 'Account & security');
  const dialog = page.getByRole('dialog', {
    name: 'Account settings',
    exact: true,
  });
  await expect(dialog.getByRole('tabpanel')).toHaveCount(1);
  await expect(
    dialog.getByRole('tabpanel', { includeHidden: true }),
  ).toHaveCount(2);
  await expect(dialog.getByLabel('Member username')).toBeHidden();
  await dialog
    .getByLabel('Display name', { exact: true })
    .fill('Unsaved profile');
  await dialog
    .getByLabel('Current password', { exact: true })
    .fill('unsaved current password');
  await dialog
    .getByLabel('New password', { exact: true })
    .fill('unsaved new password');
  await dialog
    .getByLabel('Confirm new password', { exact: true })
    .fill('unsaved new password');
  const own = dialog.getByRole('tab', { name: 'Your account', exact: true });
  const members = dialog.getByRole('tab', { name: 'Members', exact: true });
  await own.focus();
  await own.press('ArrowRight');
  await expect(members).toBeFocused();
  await expect(members).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByLabel('Member username')).toBeHidden();
  await dialog
    .getByRole('button', { name: 'Create member', exact: true })
    .click();
  await expect(dialog.getByLabel('Member username')).toBeFocused();
  await dialog.getByLabel('Member username').fill('unsaved_member');
  await dialog.getByLabel('Member display name').fill('Unsaved member');
  await dialog
    .getByLabel('Temporary password', { exact: true })
    .fill('unsaved temporary password');
  await members.dispatchEvent('keydown', { key: 'ArrowLeft', ctrlKey: true });
  await expect(members).toHaveAttribute('aria-selected', 'true');
  await members.press('Home');
  await expect(own).toBeFocused();
  await expect(dialog.getByLabel('Display name', { exact: true })).toHaveValue(
    'Unsaved profile',
  );
  await expect(
    dialog.getByLabel('Current password', { exact: true }),
  ).toHaveValue('unsaved current password');
  await expect(dialog.getByLabel('New password', { exact: true })).toHaveValue(
    'unsaved new password',
  );
  await expect(
    dialog.getByLabel('Confirm new password', { exact: true }),
  ).toHaveValue('unsaved new password');
  await own.press('End');
  await expect(members).toBeFocused();
  await expect(dialog.getByLabel('Member username')).toHaveValue(
    'unsaved_member',
  );
  await expect(dialog.getByLabel('Member display name')).toHaveValue(
    'Unsaved member',
  );
  await expect(
    dialog.getByLabel('Temporary password', { exact: true }),
  ).toHaveValue('unsaved temporary password');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const create = dialog.getByRole('button', {
    name: 'Create member',
    exact: true,
  });
  await expect(create).toBeFocused();
  await create.click();
  await expect(dialog.getByLabel('Member username')).toHaveValue('');
  await expect(
    dialog.getByLabel('Temporary password', { exact: true }),
  ).toHaveValue('');
  expect(effects).toEqual([]);
  await dialog
    .getByRole('button', { name: 'Close account settings', exact: true })
    .click();
  await openSettings(account, 'Account & security');
  await expect(
    dialog.getByLabel('Current password', { exact: true }),
  ).toHaveValue('');
  await expect(dialog.getByLabel('New password', { exact: true })).toHaveValue(
    '',
  );
  await expect(
    dialog.getByLabel('Confirm new password', { exact: true }),
  ).toHaveValue('');
  await members.click();
  await expect(
    dialog.getByLabel('Temporary password', { exact: true }),
  ).toHaveValue('');
  await dialog
    .getByRole('button', { name: 'Close account settings', exact: true })
    .click();
  await closeChatsSidebar(account);
  await expect(
    account.getByRole('textbox', { name: 'Message', exact: true }),
  ).toHaveValue('Navigation must preserve this composer draft 🌱');
  expect(effects).toEqual([]);
});

test('context, document and web task tabs preserve drafts without executing, retrieving, uploading or sharing', async ({
  page,
}) => {
  const account = await startNavigationChat(page);
  const effects = watchNavigationEffects(page);
  await openChatOptions(account, 'Instructions & context');
  const context = page.getByRole('dialog', {
    name: 'Context and instructions',
    exact: true,
  });
  await context
    .getByLabel('Override inherited instructions', { exact: true })
    .check();
  await context
    .getByRole('textbox', { name: 'Conversation instructions', exact: true })
    .fill('Unsaved instructions');
  await context.getByText('Model & generation', { exact: true }).click();
  await context
    .getByRole('textbox', { name: 'Conversation model default', exact: true })
    .fill('unsaved-model');
  await context
    .getByRole('spinbutton', { name: 'Temperature', exact: true })
    .fill('0.6');
  await context.getByRole('tab', { name: 'Compaction', exact: true }).click();
  await context
    .getByRole('textbox', { name: 'Earlier context summary', exact: true })
    .fill('Unsaved summary');
  await context
    .getByLabel(
      'Replace earlier model context with this summary; keep the transcript.',
      { exact: true },
    )
    .check();
  await context
    .getByRole('tab', { name: 'Context preview', exact: true })
    .click();
  await expect(
    context.getByRole('region', { name: 'Active context preview' }),
  ).not.toContainText('Unsaved instructions');
  await context.getByRole('tab', { name: 'Instructions', exact: true }).click();
  await expect(
    context.getByRole('textbox', {
      name: 'Conversation instructions',
      exact: true,
    }),
  ).toHaveValue('Unsaved instructions');
  await expect(
    context.getByRole('textbox', {
      name: 'Conversation model default',
      exact: true,
    }),
  ).toHaveValue('unsaved-model');
  await expect(
    context.getByRole('spinbutton', { name: 'Temperature', exact: true }),
  ).toHaveValue('0.6');
  await context.getByRole('tab', { name: 'Compaction', exact: true }).click();
  await expect(
    context.getByRole('textbox', {
      name: 'Earlier context summary',
      exact: true,
    }),
  ).toHaveValue('Unsaved summary');
  await expect(
    context.getByLabel(
      'Replace earlier model context with this summary; keep the transcript.',
      { exact: true },
    ),
  ).toBeChecked();
  await expect(
    context.getByRole('button', { name: 'Apply compaction', exact: true }),
  ).toBeDisabled();
  await context
    .getByRole('button', { name: 'Close context', exact: true })
    .click();

  await openChatOptions(account, 'Documents & images');
  const documents = page.getByRole('dialog', {
    name: 'Documents and knowledge',
    exact: true,
  });
  await documents
    .getByRole('textbox', { name: 'Find document excerpts', exact: true })
    .fill('Unsaved excerpt query');
  await documents.getByRole('tab', { name: 'Upload', exact: true }).click();
  await documents.getByLabel('Document file', { exact: true }).setInputFiles({
    name: 'not-uploaded.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Must stay in the browser'),
  });
  await documents.getByRole('tab', { name: 'Images', exact: true }).click();
  await documents
    .getByLabel('Send selected image pixels to the model provider', {
      exact: true,
    })
    .check();
  await expect(
    documents.getByRole('button', { name: 'Use images', exact: true }),
  ).toBeDisabled();
  await documents.getByRole('tab', { name: 'Documents', exact: true }).click();
  await expect(
    documents.getByRole('textbox', {
      name: 'Find document excerpts',
      exact: true,
    }),
  ).toHaveValue('Unsaved excerpt query');
  await expect(
    documents.getByRole('button', { name: 'Preview excerpts', exact: true }),
  ).toBeDisabled();
  await documents.getByRole('tab', { name: 'Upload', exact: true }).click();
  expect(
    await documents
      .getByLabel('Document file', { exact: true })
      .evaluate((input) => (input as HTMLInputElement).files?.[0]?.name),
  ).toBe('not-uploaded.txt');
  await expect(
    documents.getByRole('button', { name: 'Upload document', exact: true }),
  ).toBeEnabled();
  await documents.getByRole('tab', { name: 'Images', exact: true }).click();
  await expect(
    documents.getByLabel('Send selected image pixels to the model provider', {
      exact: true,
    }),
  ).toBeChecked();
  await documents
    .getByRole('button', { name: 'Close documents', exact: true })
    .click();

  await openChatOptions(account, 'Search the web');
  const web = page.getByRole('dialog', {
    name: 'Web search and sources',
    exact: true,
  });
  await web
    .getByRole('textbox', { name: 'Web query', exact: true })
    .fill('Unsaved search query');
  await web
    .getByRole('combobox', { name: 'Search provider', exact: true })
    .selectOption('brave');
  await web.getByRole('tab', { name: 'Read URL', exact: true }).click();
  await web
    .getByRole('textbox', { name: 'Public URL', exact: true })
    .fill('https://example.com/unsent');
  await web.getByRole('tab', { name: /^Sources/ }).click();
  await expect(
    web.getByText('No web sources are included in future requests.', {
      exact: true,
    }),
  ).toBeVisible();
  await web.getByRole('tab', { name: 'Search web', exact: true }).click();
  await expect(
    web.getByRole('textbox', { name: 'Web query', exact: true }),
  ).toHaveValue('Unsaved search query');
  await expect(
    web.getByRole('combobox', { name: 'Search provider', exact: true }),
  ).toHaveValue('brave');
  await web.getByRole('tab', { name: 'Read URL', exact: true }).click();
  await expect(
    web.getByRole('textbox', { name: 'Public URL', exact: true }),
  ).toHaveValue('https://example.com/unsent');
  await expect(
    web.getByRole('region', { name: /^(Search preview|URL reading preview)$/ }),
  ).toHaveCount(0);
  await web
    .getByRole('button', { name: 'Close web search', exact: true })
    .click();
  await expect(
    account.getByRole('textbox', { name: 'Message', exact: true }),
  ).toHaveValue('Navigation must preserve this composer draft 🌱');
  expect(effects).toEqual([]);
});

test('MCP tabs preserve connection and approved-operation drafts without discovery or execution on navigation', async ({
  page,
}) => {
  const account = await startNavigationChat(page);
  const effects = watchNavigationEffects(page);
  await openChatOptions(account, 'Connected tools (MCP)');
  const dialog = page.getByRole('dialog', {
    name: 'MCP servers and actions',
    exact: true,
  });
  const name = `Navigation MCP ${crypto.randomUUID().slice(0, 8)}`;
  await dialog
    .getByRole('textbox', { name: 'MCP server name', exact: true })
    .fill(name);
  await dialog
    .getByRole('textbox', { name: 'MCP endpoint', exact: true })
    .fill('http://127.0.0.1:4178/mcp');
  await dialog
    .getByLabel('Credential value', { exact: true })
    .fill('Bearer fixture-mcp-secret');
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  const unavailableOperation = dialog.getByRole('button', {
    name: 'Run approved operation',
    exact: true,
    includeHidden: true,
  });
  await expect(unavailableOperation).toBeHidden();
  await expect(unavailableOperation).toBeDisabled();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Connections', exact: true }).click();
  await expect(
    dialog.getByRole('textbox', { name: 'MCP server name', exact: true }),
  ).toHaveValue(name);
  await expect(
    dialog.getByRole('textbox', { name: 'MCP endpoint', exact: true }),
  ).toHaveValue('http://127.0.0.1:4178/mcp');
  await expect(
    dialog.getByLabel('Credential value', { exact: true }),
  ).toHaveValue('Bearer fixture-mcp-secret');
  expect(effects).toEqual([]);
  await dialog
    .getByRole('button', { name: 'Save MCP connection', exact: true })
    .click();
  await expect(
    dialog.getByLabel('Credential value', { exact: true }),
  ).toHaveValue('');
  expect(effects).toHaveLength(1);
  expect(effects[0]).toBe('POST /api/v1/chat/mcp/connections');
  effects.length = 0;
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await expect(
    dialog.getByRole('region', { name: 'MCP capability catalog', exact: true }),
  ).toHaveCount(0);
  expect(effects).toEqual([]);
  await dialog
    .getByRole('button', { name: 'Discover capabilities', exact: true })
    .click();
  await expect(
    dialog.getByRole('region', { name: 'MCP capability catalog', exact: true }),
  ).toContainText('Advertised capabilities loaded.');
  expect(effects).toHaveLength(1);
  expect(effects[0]).toMatch(
    /^POST \/api\/v1\/chat\/mcp\/connections\/[^/]+\/catalog$/,
  );
  effects.length = 0;
  await dialog
    .getByRole('combobox', { name: 'Operation type', exact: true })
    .selectOption('prompt');
  await dialog
    .getByRole('combobox', { name: 'Operation name', exact: true })
    .selectOption('fixture_brief');
  await dialog
    .getByRole('textbox', { name: 'Operation arguments (JSON)', exact: true })
    .fill('{"topic":"UNSENT"}');
  await dialog
    .getByLabel('Approve this one operation on the selected server', {
      exact: true,
    })
    .check();
  await dialog.getByRole('tab', { name: 'Connections', exact: true }).click();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await expect(
    dialog.getByRole('combobox', { name: 'Operation type', exact: true }),
  ).toHaveValue('prompt');
  await expect(
    dialog.getByRole('combobox', { name: 'Operation name', exact: true }),
  ).toHaveValue('fixture_brief');
  await expect(
    dialog.getByRole('textbox', {
      name: 'Operation arguments (JSON)',
      exact: true,
    }),
  ).toHaveValue('{"topic":"UNSENT"}');
  await expect(
    dialog.getByLabel('Approve this one operation on the selected server', {
      exact: true,
    }),
  ).toBeChecked();
  await expect(
    dialog.getByRole('button', { name: 'Run approved operation', exact: true }),
  ).toBeEnabled();
  expect(effects).toEqual([]);
  // Editing arguments still invalidates approval after a round trip through tabs.
  await dialog
    .getByRole('textbox', { name: 'Operation arguments (JSON)', exact: true })
    .fill('{"topic":"CHANGED"}');
  await expect(
    dialog.getByLabel('Approve this one operation on the selected server', {
      exact: true,
    }),
  ).not.toBeChecked();
  await expect(
    dialog.getByRole('button', { name: 'Run approved operation', exact: true }),
  ).toBeDisabled();
  expect(effects).toEqual([]);
  // Explicitly start one slow operation; changing tasks must neither cancel it
  // nor hide the only way to cancel it. No navigation may replay the action.
  await dialog.getByRole('tab', { name: 'Connections', exact: true }).click();
  await dialog.getByLabel('Enable tool fixture_delay', { exact: true }).check();
  await expect(
    dialog.getByLabel('Enable tool fixture_delay', { exact: true }),
  ).toBeEnabled();
  await dialog.getByRole('tab', { name: 'Run operation', exact: true }).click();
  await dialog
    .getByRole('combobox', { name: 'Operation type', exact: true })
    .selectOption('tool');
  await dialog
    .getByRole('combobox', { name: 'Operation name', exact: true })
    .selectOption('fixture_delay');
  await dialog
    .getByLabel('Approve this one operation on the selected server', {
      exact: true,
    })
    .check();
  effects.length = 0;
  const executed = page.waitForResponse(
    (response) =>
      response.url().endsWith('/chat/mcp/executions') &&
      response.request().method() === 'POST',
  );
  await dialog
    .getByRole('button', { name: 'Run approved operation', exact: true })
    .click();
  const active = dialog.getByRole('region', {
    name: 'Active MCP operations',
    exact: true,
  });
  await expect(active).toBeVisible();
  await expect(active).toContainText(
    'cannot guarantee a remote action did not complete',
  );
  for (const section of ['Connections', 'History']) {
    await dialog.getByRole('tab', { name: section, exact: true }).click();
    await expect(
      active.getByRole('button', {
        name: 'Cancel active MCP operation',
        exact: true,
      }),
    ).toBeVisible();
  }
  expect(effects).toEqual(['POST /api/v1/chat/mcp/executions']);
  await active
    .getByRole('button', { name: 'Cancel active MCP operation', exact: true })
    .click();
  expect((await executed).ok()).toBe(true);
  await expect(
    dialog.getByRole('region', { name: 'tool: fixture_delay', exact: true }),
  ).toContainText('Status: cancelled');
  await dialog.getByRole('tab', { name: 'Connections', exact: true }).click();
  await expect(
    dialog.getByRole('region', { name: 'MCP recovery notice', exact: true }),
  ).toBeVisible();
  expect(effects).toHaveLength(2);
  expect(effects[1]).toMatch(
    /^POST \/api\/v1\/chat\/mcp\/executions\/[^/]+\/cancel$/,
  );
  effects.length = 0;
  await dialog.getByRole('button', { name: 'Close MCP', exact: true }).click();
  await openChatOptions(account, 'Tools for this chat');
  const tools = page.getByRole('dialog', {
    name: 'Model tool selection',
    exact: true,
  });
  const catalog = tools.getByRole('combobox', {
    name: 'Tool catalog',
    exact: true,
  });
  await catalog.selectOption({ label: name });
  await expect(
    tools.getByRole('button', {
      name: 'Discover selected server',
      exact: true,
    }),
  ).toBeEnabled();
  await tools
    .getByRole('button', { name: 'Manage connected tools', exact: true })
    .click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('tab', { name: 'History', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close MCP', exact: true }).click();
  await expect(
    account.getByRole('textbox', { name: 'Message', exact: true }),
  ).toHaveValue('Navigation must preserve this composer draft 🌱');
  expect(effects).toEqual([]);
});

test('backup task navigation retains a locally selected file and consent without downloading or importing', async ({
  page,
}) => {
  const account = await startNavigationChat(page);
  const effects = watchNavigationEffects(page);
  const downloads: string[] = [];
  page.on('download', (download) =>
    downloads.push(download.suggestedFilename()),
  );
  await openSettings(account, 'Backup & restore');
  const dialog = page.getByRole('dialog', {
    name: 'Backup and restore',
    exact: true,
  });
  await expect(
    dialog.getByRole('tab', { name: 'Download', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByLabel('Backup file')).toBeHidden();
  await dialog.getByRole('tab', { name: 'Import', exact: true }).click();
  await dialog.getByLabel('Backup file').setInputFiles({
    name: 'local-only.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'betterchat.backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        projects: [],
        conversations: [],
      }),
    ),
  });
  await expect(
    dialog.getByRole('status').filter({ hasText: /^Ready to import/ }),
  ).toContainText('Ready to import 0 chats and 0 projects.');
  const consent = dialog.getByLabel(
    'I understand this adds new copies to my account.',
    { exact: true },
  );
  await expect(
    dialog.getByRole('button', { name: 'Import backup', exact: true }),
  ).toBeDisabled();
  await consent.check();
  await dialog.getByRole('tab', { name: 'Download', exact: true }).click();
  await expect(
    dialog.getByRole('button', { name: 'Download JSON backup', exact: true }),
  ).toBeEnabled();
  await dialog.getByRole('tab', { name: 'Import', exact: true }).click();
  await expect(consent).toBeChecked();
  expect(
    await dialog
      .getByLabel('Backup file')
      .evaluate((input) => (input as HTMLInputElement).files?.[0]?.name),
  ).toBe('local-only.json');
  await expect(
    dialog.getByRole('button', { name: 'Import backup', exact: true }),
  ).toBeEnabled();
  await dialog
    .getByRole('button', { name: 'Close backup settings', exact: true })
    .click();
  await closeChatsSidebar(account);
  await expect(
    account.getByRole('textbox', { name: 'Message', exact: true }),
  ).toHaveValue('Navigation must preserve this composer draft 🌱');
  expect(effects).toEqual([]);
  expect(downloads).toEqual([]);
});
