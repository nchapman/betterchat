import { openServerConnection, openDeveloperAccess } from './navigation';
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { FIXTURE_REASONING } from '../fixtures/openai.js';

// One bounded spike backend is shared by these scenarios.
test.describe.configure({ mode: 'default' });

const token = 'test-access-token-with-at-least-32-characters';
async function unlock(page: Page) {
  await openDeveloperAccess(page);
  await page.getByLabel('Spike access token').fill(token);
  await page.getByRole('button', { name: 'Open chat' }).click();
  await expect(
    page.getByRole('status', { name: 'Generation status' }),
  ).toHaveText('Ready');
}
async function openChat(page: Page) {
  await page.goto('/');
  await openServerConnection(page);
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
  await page.locator('.user-message').last().hover();
  await page
    .locator('.user-message')
    .last()
    .getByRole('button', { name: 'Edit last message', exact: true })
    .click();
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
  await send(page, 'Only this latest message is editable');
  await expect(status(page)).toHaveText('Ready');
  const messages = page.locator('.user-message');
  await expect(messages).toHaveCount(2);
  await messages.first().hover();
  await expect(
    messages
      .first()
      .getByRole('button', { name: 'Edit last message', exact: true }),
  ).toHaveCount(0);
  await messages.last().hover();
  await expect(
    messages
      .last()
      .getByRole('button', { name: 'Edit last message', exact: true }),
  ).toBeVisible();
});

test('renders safe rich text and copies/downloads the original code without leaking image requests', async ({
  page,
  context,
  browserName,
}, testInfo) => {
  if (browserName === 'chromium')
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  async function expectClipboard(text: string) {
    if (browserName === 'chromium')
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        text,
      );
    else {
      const input = page.getByRole('textbox', { name: 'Message', exact: true });
      await input.fill('');
      await input.press('ControlOrMeta+v');
      await expect(input).toHaveValue(text);
    }
  }
  await page.setViewportSize({ width: 375, height: 812 });
  let trackingRequests = 0;
  await page.route('https://tracker.invalid/**', (route) => {
    trackingRequests++;
    return route.abort();
  });
  await openChat(page);
  const code = `const message = "${'long '.repeat(35)}";\nconsole.log(message);`;
  const prompt = `Render this:\n\n# Rich response\n\n| Name | Value |\n| --- | --- |\n| stars | 42 |\n\nMath: $$x^2 + y^2$$\n\n\`\`\`javascript\n${code}\n\`\`\`\n\n[Reference](https://example.com) [Unsafe](javascript:alert%281%29)\n\n![Tracker](https://tracker.invalid/pixel)\n\n<script>window.renderedAttack = true</script>`;
  await send(page, prompt);
  const answer = page.locator('.assistant-message');
  await expect(status(page)).toHaveText('Ready');
  await expect(
    answer.getByRole('heading', { name: 'Rich response' }),
  ).toBeVisible();
  await expect(answer.getByRole('table')).toContainText('stars');
  await expect(answer.locator('.katex')).toHaveCount(1);
  await expect(answer.locator('img, script, iframe')).toHaveCount(0);
  await expect(answer.getByRole('link', { name: 'Unsafe' })).toHaveCount(0);
  await expect(answer.getByRole('link', { name: 'Reference' })).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  expect(await page.evaluate(() => 'renderedAttack' in window)).toBe(false);
  expect(trackingRequests).toBe(0);
  const block = answer.getByRole('group', { name: 'Code block (javascript)' });
  await block.getByRole('button', { name: 'Copy code', exact: true }).click();
  await expect(block.getByRole('status')).toHaveText('Copied.');
  await expectClipboard(`${code}\n`);
  const downloading = page.waitForEvent('download');
  await block
    .getByRole('button', { name: 'Download code', exact: true })
    .click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('code.js');
  const path = testInfo.outputPath('code.js');
  await download.saveAs(path);
  expect(await readFile(path, 'utf8')).toBe(`${code}\n`);
  await block.getByRole('button', { name: 'Wrap code', exact: true }).click();
  await expect(
    block.getByRole('button', { name: 'Wrap code', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await block.getByRole('button', { name: 'Expand code', exact: true }).click();
  await expect(block.locator('pre')).toHaveCSS('max-height', 'none');
  await answer
    .getByRole('button', { name: 'Copy message', exact: true })
    .click();
  await expectClipboard(`Fixture: ${prompt} — done.`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('Denied')) },
    }),
  );
  await block.getByRole('button', { name: 'Copy code', exact: true }).click();
  await expect(block.getByRole('status')).toHaveText(
    'Clipboard unavailable. Select and copy the text manually.',
  );
});

test('renders bounded diagrams only on request without network activity or losing source code', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  let trackingRequests = 0;
  await page.route('https://tracker.invalid/**', (route) => {
    trackingRequests++;
    return route.abort();
  });
  await openChat(page);
  const flow = `flowchart TD\nA[Draft 🪐] -->|approve| B[Publish]\nB --> A\nC[${'🪐'.repeat(100)}]`;
  const sequence = `sequenceDiagram\nparticipant Reader\nparticipant API as Service\nReader->>API: Fetch https://tracker.invalid/pixel\nAPI-->>Reader: Ready\nAPI->>API: ${'界'.repeat(100)}`;
  const unsupported =
    'flowchart TD\nA[Start] --> B[End]\nclick A "https://tracker.invalid/escape"';
  await send(
    page,
    `Diagram examples:\n\n\`\`\`mermaid\n${flow}\n\`\`\`\n\n\`\`\`mermaid\n${sequence}\n\`\`\`\n\n\`\`\`mermaid\n${unsupported}\n\`\`\`\n\nEnd diagrams.`,
  );
  await expect(status(page)).toHaveText('Ready');
  const answer = page.locator('.assistant-message');
  const blocks = answer.getByRole('group', {
    name: 'Code block (mermaid)',
    exact: true,
  });
  await expect(blocks).toHaveCount(3);
  await expect(answer.getByRole('img')).toHaveCount(0);
  const first = blocks.nth(0);
  await first
    .getByRole('button', { name: 'Render diagram', exact: true })
    .focus();
  await page.keyboard.press('Enter');
  await expect(
    first.getByRole('img', { name: 'Flowchart', exact: true }),
  ).toBeVisible();
  await expect(first.locator('pre')).toHaveText(`${flow}\n`);
  await first
    .getByRole('button', { name: 'Hide diagram', exact: true })
    .click();
  await expect(first.getByRole('img')).toHaveCount(0);
  await first
    .getByRole('button', { name: 'Render diagram', exact: true })
    .click();
  await blocks
    .nth(1)
    .getByRole('button', { name: 'Render diagram', exact: true })
    .click();
  await expect(
    blocks.nth(1).getByRole('img', { name: 'Sequence diagram', exact: true }),
  ).toBeVisible();
  await blocks
    .nth(2)
    .getByRole('button', { name: 'Render diagram', exact: true })
    .click();
  await expect(blocks.nth(2).getByRole('alert')).toContainText(
    'Diagram unavailable:',
  );
  await expect(blocks.nth(2).getByRole('img')).toHaveCount(0);
  await expect(blocks.nth(2).locator('pre')).toHaveText(`${unsupported}\n`);
  await expect(
    answer.locator('svg a, svg image, svg foreignObject, svg script'),
  ).toHaveCount(0);
  expect(trackingRequests).toBe(0);
  const clippedLabels = await answer
    .locator('svg[role="img"]')
    .evaluateAll((elements) => {
      const outside = (
        a: DOMRect,
        b: { x: number; y: number; width: number; height: number },
      ) =>
        a.x < b.x - 1 ||
        a.y < b.y - 1 ||
        a.x + a.width > b.x + b.width + 1 ||
        a.y + a.height > b.y + b.height + 1;
      return elements.flatMap((element) => {
        const svg = element as SVGSVGElement;
        const clipped = [...svg.querySelectorAll('text')].filter((text) =>
          outside(text.getBBox(), svg.viewBox.baseVal),
        );
        const overflowingNodes = [...svg.querySelectorAll('g')].filter(
          (group) => {
            const box = group.querySelector(
              ':scope > rect',
            ) as SVGRectElement | null;
            const text = group.querySelector(
              ':scope > text',
            ) as SVGTextElement | null;
            return box && text && outside(text.getBBox(), box.getBBox());
          },
        );
        return [...clipped, ...overflowingNodes].map(
          (element) => element.textContent,
        );
      });
    });
  expect(clippedLabels).toEqual([]);
  const downloadEvent = page.waitForEvent('download');
  await first
    .getByRole('button', { name: 'Download code', exact: true })
    .click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('code.mmd');
  const path = testInfo.outputPath('diagram.mmd');
  await download.saveAs(path);
  expect(await readFile(path, 'utf8')).toBe(`${flow}\n`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});

test('invalidates a diagram preview when the streamed source changes and preserves unsupported code', async ({
  page,
  request,
}) => {
  await openChat(page);
  const prompt = '[hold]\n\n```mermaid\nflowchart LR\nA[Before] --> B[After]';
  await send(page, prompt);
  await expect(status(page)).toHaveText('Generating');
  const block = page
    .locator('.assistant-message')
    .getByRole('group', { name: 'Code block (mermaid)', exact: true });
  await block
    .getByRole('button', { name: 'Render diagram', exact: true })
    .click();
  await expect(
    block.getByRole('img', { name: 'Flowchart', exact: true }),
  ).toBeVisible();
  expect(
    (
      await request.post('http://127.0.0.1:4175/release', { data: { prompt } })
    ).ok(),
  ).toBe(true);
  await expect(status(page)).toHaveText('Ready');
  await expect(block.getByRole('img')).toHaveCount(0);
  await block
    .getByRole('button', { name: 'Render diagram', exact: true })
    .click();
  await expect(block.getByRole('alert')).toContainText('Diagram unavailable:');
  await expect(block.locator('pre')).toContainText('B[After] — done.');
});

test('shows explicit reasoning separately, reconnects during reasoning, and never resends it as context', async ({
  page,
  request,
  context,
  browserName,
}) => {
  if (browserName === 'chromium')
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 375, height: 812 });
  let tracking = 0;
  await page.route('https://tracker.invalid/**', (route) => {
    tracking++;
    return route.abort();
  });
  await openChat(page);
  const prompt = `[reasoning] [hold] ${crypto.randomUUID()}`;
  await send(page, prompt);
  await expect(status(page)).toHaveText('Receiving reasoning');
  let pending = page.getByRole('region', {
    name: 'Pending provider reasoning',
  });
  await expect(pending.locator('pre')).toBeHidden();
  await pending.locator('summary').click();
  await expect(pending.locator('pre')).toHaveText(FIXTURE_REASONING);
  await expect(pending.locator('script, img, a')).toHaveCount(0);
  await page.reload();
  await openDeveloperAccess(page);
  await page.getByLabel('Spike access token').fill(token);
  await page.getByRole('button', { name: 'Open chat' }).click();
  await expect(status(page)).toHaveText('Receiving reasoning');
  pending = page.getByRole('region', { name: 'Pending provider reasoning' });
  await expect(pending.locator('pre')).toHaveText(FIXTURE_REASONING);
  await expect(pending.locator('pre')).toBeHidden();
  expect(
    (
      await request.post('http://127.0.0.1:4175/release', { data: { prompt } })
    ).ok(),
  ).toBe(true);
  await expect(status(page)).toHaveText('Ready');
  await expect(pending).toHaveCount(0);
  const answer = page.locator('.assistant-message').last();
  const reasoning = answer.locator('.provider-reasoning');
  await expect(reasoning.locator('pre')).toBeHidden();
  await reasoning.locator('summary').click();
  await expect(reasoning.locator('pre')).toHaveText(FIXTURE_REASONING);
  await answer
    .getByRole('button', { name: 'Copy message', exact: true })
    .click();
  if (browserName === 'chromium')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      `Fixture: ${prompt} — done.`,
    );
  else {
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    await input.press('ControlOrMeta+v');
    await expect(input).toHaveValue(`Fixture: ${prompt} — done.`);
  }
  expect(tracking).toBe(0);
  expect(await page.evaluate(() => 'reasoningAttack' in window)).toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  const followup = `follow-up ${crypto.randomUUID()}`;
  await send(page, followup);
  await expect(status(page)).toHaveText('Ready');
  const calls = (await (
    await request.get('http://127.0.0.1:4175/requests')
  ).json()) as { prompt: string; messages: { content: string }[] }[];
  const call = calls.findLast((entry) => entry.prompt === followup);
  expect(call).toBeDefined();
  expect(JSON.stringify(call!.messages)).not.toContain(
    'Provider-only analysis',
  );
  expect(JSON.stringify(call!.messages)).toContain(
    `Fixture: ${prompt} — done.`,
  );
});

test('keeps reasoning-only failures inspectable and explicitly retries for an answer', async ({
  page,
}) => {
  await openChat(page);
  const prompt = `[reasoning-only] ${crypto.randomUUID()}`;
  await send(page, prompt);
  await expect(status(page)).toHaveText('Failed');
  await expect(page.getByRole('alert')).toContainText(
    'reasoning but no answer',
  );
  const pending = page.getByRole('region', {
    name: 'Pending provider reasoning',
  });
  await pending.locator('summary').click();
  await expect(pending.locator('pre')).toHaveText(FIXTURE_REASONING);
  await expect(page.locator('.assistant-message')).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry failed response' }).click();
  await expect(status(page)).toHaveText('Ready');
  await expect(pending).toHaveCount(0);
  await expect(page.locator('.user-message')).toHaveCount(1);
  await expect(page.locator('.assistant-message')).toHaveCount(1);
  await expect(page.locator('.assistant-message .rich-text')).toHaveText(
    `Fixture: ${prompt} — done.`,
  );
  await expect(
    page.locator('.assistant-message .provider-reasoning pre'),
  ).toHaveText(FIXTURE_REASONING);
});

test('keeps an incomplete streamed code fence readable and copyable after Stop', async ({
  page,
}) => {
  await openChat(page);
  await send(page, '[hold]\n\n```javascript\nconst partial = 42;');
  const block = page
    .locator('.assistant-message')
    .getByRole('group', { name: 'Code block (javascript)' });
  await expect(block.locator('code')).toHaveText('const partial = 42;');
  await expect(status(page)).toHaveText('Generating');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(status(page)).toHaveText('Stopped');
  await expect(
    block.getByRole('button', { name: 'Copy code', exact: true }),
  ).toBeEnabled();
  await expect(block.locator('code')).toHaveText('const partial = 42;');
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
  await openDeveloperAccess(page);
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
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .getByRole('button', { name: 'Dismiss retained submission', exact: true })
    .click();
  await expect(
    page.getByRole('button', { name: 'Retry submission', exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('A separate new draft');
  await expect(
    page.getByRole('button', { name: 'Send', exact: true }),
  ).toBeEnabled();
  expect(attempts).toBe(2);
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
  request,
}) => {
  await openChat(page);
  await expect(
    page.getByRole('button', { name: 'Reconnect', exact: true }),
  ).toHaveCount(0);
  // An interrupted running stream exposes recovery; idle chats no longer have
  // an always-visible Reconnect button.
  await page.route(
    '**/api/v1/spike/conversations/*/events',
    (route) => route.abort(),
    { times: 1 },
  );
  const interrupted = `[hold] forgotten conversation ${crypto.randomUUID()}`;
  await send(page, interrupted);
  await expect(status(page)).toHaveText('Disconnected');
  expect(
    (
      await request.post('http://127.0.0.1:4175/release', {
        data: { prompt: interrupted },
      })
    ).ok(),
  ).toBe(true);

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
  await expect(page.getByRole('alert')).toContainText(
    'Conversation not found after restart.',
  );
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
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText('Developer access', { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Chat could not load');
  await openServerConnection(page);
  await expect(page.getByLabel('Server URL')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Reload app' })).toBeVisible();
});

test('rejects a wrong spike token without opening a chat', async ({ page }) => {
  await page.goto('/');
  await openServerConnection(page);
  await page.getByLabel('Server URL').fill('http://127.0.0.1:4174');
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await openDeveloperAccess(page);
  await page.getByLabel('Spike access token').fill('wrong-token');
  await page.getByRole('button', { name: 'Open chat' }).click();
  await expect(page.getByRole('alert')).toContainText('spike access token');
  await expect(
    page.getByRole('textbox', { name: 'Message', exact: true }),
  ).toHaveCount(0);
});
