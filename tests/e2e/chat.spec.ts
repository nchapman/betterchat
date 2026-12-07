import { expect, test, type Page } from '@playwright/test';

async function send(page: Page, text: string) {
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

const reply = (page: Page) => page.locator('.message.assistant').last();

test('a new chat streams a reply, gets an address, and survives reload', async ({
  page,
}) => {
  await page.goto('/');
  await send(page, 'Hello [think] there');

  await expect(reply(page)).toContainText('Echo: Hello [think] there');
  await expect(page).toHaveURL(/\/c\/[\w-]+$/);
  await expect(page.getByRole('navigation', { name: 'Chats' })).toContainText(
    'Hello [think] there',
  );

  await page.reload();
  await expect(page.locator('.message.user')).toHaveText('Hello [think] there');
  await expect(reply(page)).toContainText('Echo: Hello [think] there');
  const reasoning = reply(page).locator('.reasoning');
  await expect(reasoning.locator('.thinking-label')).toHaveText('Thought');
  await reasoning.locator('summary').click();
  await expect(reasoning).toContainText('Thinking it over.');
});

test('reasoning shows a live Thinking indicator while it streams', async ({
  page,
}) => {
  await page.goto('/');
  await send(page, 'Hello [think-hold]');
  const reasoning = reply(page).locator('.reasoning');
  await expect(reasoning.locator('.thinking-label.active')).toHaveText(
    'Thinking',
  );
  await reasoning.locator('summary').click();
  await expect(reasoning).toContainText('Thinking it over.');

  // Stopping settles the indicator; the partial reasoning stays readable.
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(reasoning.locator('.thinking-label')).toHaveText('Thought');
  await expect(reasoning.locator('.thinking-label.active')).toHaveCount(0);
  await expect(reasoning).toContainText('Thinking it over.');
});

test('a tool call is one line that expands to its input and output', async ({
  page,
}) => {
  await page.goto('/');
  await send(page, 'Use it [tool:fake__echo {"text":"hi"}]');
  await reply(page).getByRole('button', { name: 'Allow' }).click();

  const tool = reply(page).locator('.tool-call');
  await expect(tool.locator('.tool-label')).toHaveText('fake · echo');
  await expect(tool.locator('.tool-call-details')).toHaveCount(0);

  await tool.locator('.tool-call-summary').click();
  const details = tool.locator('.tool-call-details');
  await expect(details).toContainText('Input');
  await expect(details).toContainText('hi');
  await expect(details).toContainText('Output');
});

test('editing a message replaces everything after it', async ({ page }) => {
  await page.goto('/');
  await send(page, 'First version');
  await expect(reply(page)).toContainText('Echo: First version');

  await page.locator('.message.user').hover();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Edit message').fill('Second version');
  await page
    .locator('.edit-composer')
    .getByRole('button', { name: 'Send' })
    .click();

  await expect(reply(page)).toContainText('Echo: Second version');
  await page.reload();
  await expect(page.locator('.message')).toHaveCount(2);
  await expect(page.locator('.message.user')).toHaveText('Second version');
});

test('a running reply resumes after reload and can be stopped', async ({
  page,
}) => {
  await page.goto('/');
  await send(page, 'Wait [hold]');
  await expect(reply(page)).toContainText('Holding…');

  await page.reload();
  await expect(reply(page)).toContainText('Holding…');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();

  await page.reload();
  await expect(reply(page)).toContainText('Holding…');
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
});

test('a reply can be regenerated right after stopping it', async ({ page }) => {
  await page.goto('/');
  await send(page, 'Wait [hold]');
  await expect(reply(page)).toContainText('Holding…');

  await page.getByRole('button', { name: 'Stop' }).click();
  await page.locator('.message.user').hover();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Edit message').fill('Changed my mind');
  await page
    .locator('.edit-composer')
    .getByRole('button', { name: 'Send' })
    .click();

  await expect(reply(page)).toContainText('Echo: Changed my mind');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a rejected message returns to the composer and can be resent', async ({
  page,
}) => {
  await page.goto('/');
  await send(page, 'First');
  await expect(reply(page)).toContainText('Echo: First');
  await page.route(
    '**/api/chats/*/messages',
    (route) =>
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Busy right now.' }),
      }),
    { times: 1 },
  );

  await send(page, 'Second');

  await expect(page.getByRole('alert')).toContainText('Busy right now.');
  await expect(page.locator('.message.user')).toHaveCount(1);
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue(
    'Second',
  );
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(reply(page)).toContainText('Echo: Second');
});

test('MCP tools ask for approval before running', async ({ page }) => {
  await page.goto('/');
  await send(page, 'Use it [tool:fake__echo {"text":"hi"}]');

  await expect(reply(page).getByText('Allow this tool to run?')).toBeVisible();
  await reply(page).getByRole('button', { name: 'Allow' }).click();

  await expect(reply(page)).toContainText('echo: hi');
});

test('a reply that continues after a tool approval resumes after reload', async ({
  page,
}) => {
  await page.goto('/');
  await send(page, 'Use it [tool:fake__echo {"text":"hi"}] [hold]');
  await reply(page).getByRole('button', { name: 'Allow' }).click();
  await expect(reply(page)).toContainText('Holding…');

  await page.reload();

  await expect(reply(page)).toContainText('Holding…');
  await expect(reply(page).locator('.message-error')).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  await expect(reply(page)).toContainText('fake · echo');
});

test('an unanswered tool approval is skipped by a new message', async ({
  page,
}) => {
  await page.goto('/');
  await send(page, 'Use it [tool:fake__echo {"text":"hi"}]');
  await expect(reply(page).getByText('Allow this tool to run?')).toBeVisible();

  await send(page, 'Never mind');
  await expect(reply(page)).toContainText('Echo: Never mind');
  await page.reload();

  await expect(reply(page)).toContainText('Echo: Never mind');
  await expect(page.getByText('Allow this tool to run?')).toHaveCount(0);
});

async function openUploadPicker(page: Page) {
  await page.getByRole('button', { name: 'Attach files' }).click();
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: /Add photos & files/ }).click();
  return picker;
}

test('the attachment menu supports keyboard selection, cancel, and reselect', async ({
  page,
}) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Attach files' });
  const upload = page.getByRole('menuitem', {
    name: 'Add photos & files Upload from computer',
  });
  await trigger.press('ArrowDown');
  await expect(upload).toBeFocused();
  await expect(page.getByRole('menuitem')).toHaveCount(1);
  await upload.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  const picker = page.waitForEvent('filechooser');
  await upload.press('Enter');
  // Playwright intercepts the OS dialog. Dispatch the native cancellation
  // event on its input, just as the browser does when no file is chosen.
  await (await picker).element().dispatchEvent('cancel');
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  const chips = page.locator('.composer .attachment-chip');
  await expect(chips).toHaveCount(0);
  const file = {
    name: 'repeat.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('same file'),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    await (await openUploadPicker(page)).setFiles(file);
    await expect(chips).toHaveCount(1);
    await expect(chips).toContainText(file.name);
    await expect(chips).not.toContainText('uploading');
    await chips.getByRole('button', { name: 'Remove attachment' }).click();
    await expect(chips).toHaveCount(0);
  }
});

test('attached files reach the model', async ({ page }) => {
  await page.goto('/');
  await (
    await openUploadPicker(page)
  ).setFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('The secret word is banana.'),
  });
  await expect(page.locator('.composer .attachment-chip')).toContainText(
    'notes.txt',
  );
  await expect(page.locator('.composer .attachment-chip')).not.toContainText(
    'uploading',
  );

  await send(page, 'What does the file say?');

  await expect(reply(page)).toContainText('The secret word is banana.');
  await expect(page.locator('.message.user .attachment-chip')).toContainText(
    'notes.txt',
  );
});

test('a failed upload says why', async ({ page }) => {
  await page.goto('/');
  await (
    await openUploadPicker(page)
  ).setFiles({
    name: 'huge.txt',
    mimeType: 'text/plain',
    buffer: Buffer.alloc(26 * 1024 * 1024),
  });

  await expect(page.locator('.composer .attachment-chip')).toContainText(
    'larger than 25 MB',
  );
});

test('model errors are shown on the reply and kept', async ({ page }) => {
  await page.goto('/');
  await send(page, 'boom [error]');
  await expect(reply(page).locator('.message-error')).toBeVisible();

  await page.reload();
  await expect(reply(page).locator('.message-error')).toBeVisible();
});
