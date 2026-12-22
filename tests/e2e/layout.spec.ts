import { expect, test } from '@playwright/test';

test('theme selection changes the rendered colors and survives reload', async ({
  page,
}) => {
  await page.goto('/settings/account');
  await page.getByRole('radio', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(23, 23, 23)',
  );
  await page.reload();
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(23, 23, 23)',
  );
  await page.getByRole('radio', { name: 'Light', exact: true }).click();
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(252, 252, 252)',
  );
});

test('an owner can keep a draft and reach provider setup without a model', async ({
  page,
}) => {
  await page.route('**/api/models', (route) =>
    route.fulfill({ json: { models: [], errors: [], defaultModel: null } }),
  );
  await page.goto('/');
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill('Keep this draft');
  await input.press('Enter');
  await expect(input).toHaveValue('Keep this draft');
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();
  await page.getByRole('button', { name: 'Choose model' }).click();
  await page.getByRole('link', { name: 'Open model settings' }).click();
  await expect(page).toHaveURL('/settings/models');
  await expect(
    page.getByRole('button', { name: 'Add provider' }),
  ).toBeVisible();
});

test('the owner default is used by a fresh chat without recent models', async ({
  page,
}) => {
  await page.goto('/settings/models');
  await page
    .locator('.default-model')
    .getByRole('button', { name: 'Choose model' })
    .click();
  try {
    await page
      .getByRole('button', { name: 'fake-vision', exact: true })
      .click();
    await expect(page.locator('.default-model')).toContainText('fake-vision');
    // A full navigation reads the persisted setting.
    await page.goto('/');
    await expect(page.locator('.composer')).toContainText('fake-vision');
  } finally {
    const reset = await page.request.put('/api/models/default', {
      headers: { Origin: new URL(page.url()).origin },
      data: { model: null },
    });
    expect(reset.ok()).toBe(true);
  }
});

test('the thread contains scroll chaining and uses a thin scrollbar', async ({
  page,
}) => {
  await page.goto('/');
  // Synthetic wheel events don't expose the OS rubber-band animation.
  await expect(page.locator('.thread-viewport')).toHaveCSS(
    'overscroll-behavior-y',
    'contain',
  );
  await expect(page.locator('html')).toHaveCSS('overscroll-behavior-y', 'auto');
  // Headless Firefox can suppress native scrollbars entirely.
  await expect(page.locator('.thread-viewport')).toHaveCSS(
    'scrollbar-width',
    /^(thin|none)$/,
  );
});

test('only messages scroll and the last reply clears the anchored composer', async ({
  page,
}) => {
  await page.goto('/');
  const paragraphs = Array.from(
    { length: 30 },
    (_, i) => `Paragraph ${i + 1}.`,
  );
  await page
    .getByLabel('Message', { exact: true })
    .fill(paragraphs.join('\n\n'));
  await page.getByRole('button', { name: 'Send' }).click();
  const reply = page.locator('.message.assistant');
  await expect(reply).toContainText('Paragraph 30.');
  const viewport = page.locator('.thread-viewport');
  await viewport.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const actions = await reply.locator('.action-bar').boundingBox();
  const composer = await page.locator('.composer').boundingBox();
  const scrollArea = (await viewport.boundingBox())!;
  expect(scrollArea.y + scrollArea.height).toBeLessThanOrEqual(composer!.y);
  expect(composer!.y - (actions!.y + actions!.height)).toBeGreaterThanOrEqual(
    45,
  );
  await viewport.evaluate((el) => {
    el.scrollTop = 0;
  });
  const jump = page.getByRole('button', { name: 'Scroll to bottom' });
  await jump.click();
  await expect(jump).toBeHidden();
  expect((await page.locator('.composer').boundingBox())!.y).toBe(composer!.y);
});

for (const width of [1280, 390]) {
  test(`composer wraps at full width and shrinks again at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    const input = page.getByLabel('Message', { exact: true });
    const attach = page.getByRole('button', { name: 'Attach files' });
    const picker = page.getByRole('button', { name: 'Choose model' });
    const send = page.getByRole('button', { name: 'Send' });
    await expect(picker).toBeVisible();
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const checkLayout = async (lines: number) => {
      await expect
        .poll(() =>
          input.evaluate((el) => {
            const style = getComputedStyle(el);
            const padding =
              parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
            return {
              lines: Math.round(
                (el.clientHeight - padding) / parseFloat(style.lineHeight),
              ),
              clipped: el.scrollHeight > el.clientHeight + 1,
            };
          }),
        )
        .toEqual({ lines, clipped: false });
      const [text, add, model, submit] = await Promise.all([
        input.boundingBox(),
        attach.boundingBox(),
        picker.boundingBox(),
        send.boundingBox(),
      ]);
      if (!text || !add || !model || !submit) {
        throw new Error('The composer input and controls must all be visible');
      }
      expect(text.x).toBeLessThanOrEqual(add.x);
      expect(text.x + text.width).toBeGreaterThanOrEqual(
        submit.x + submit.width,
      );
      expect(model.x).toBeGreaterThanOrEqual(add.x + add.width);
      expect(submit.x).toBeGreaterThanOrEqual(model.x + model.width);
      for (const button of [add, model, submit]) {
        expect(button.y).toBeGreaterThanOrEqual(text.y + text.height);
        expect(
          Math.abs(button.y + button.height / 2 - (add.y + add.height / 2)),
        ).toBeLessThan(2);
      }
    };

    await checkLayout(1);
    // Use the rendered font's metrics instead of assuming how many characters
    // fit at each width. System fonts differ across browser runners.
    const { short, long } = await input.evaluate((el) => {
      const style = getComputedStyle(el);
      const width =
        el.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      const probe = document.createElement('span');
      probe.style.cssText =
        'position: fixed; visibility: hidden; white-space: pre';
      probe.style.fontFamily = style.fontFamily;
      probe.style.fontSize = style.fontSize;
      probe.style.fontWeight = style.fontWeight;
      probe.textContent = 'x'.repeat(20);
      document.body.append(probe);
      const glyphWidth = probe.getBoundingClientRect().width / 20;
      probe.remove();
      const capacity = width / glyphWidth;
      return {
        short: Math.floor(capacity * 0.85),
        long: Math.ceil(capacity * 1.2),
      };
    });
    await input.fill('x'.repeat(short));
    await checkLayout(1);
    await input.pressSequentially('x'.repeat(long - short));
    await checkLayout(2);
    await input.fill('x'.repeat(short));
    await checkLayout(1);
    await input.fill('Hello\nsecond line\nthird line');
    await checkLayout(3);
    await input.clear();
    await checkLayout(1);
  });
}

for (const width of [1280, 390]) {
  test(`new chat centers the greeting and composer at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    await expect(page.locator('.greeting')).toBeVisible();
    await expect(page.getByLabel('Scroll to bottom')).toBeHidden();
    const greeting = await page.locator('.greeting').boundingBox();
    const composer = await page.locator('.composer').boundingBox();
    expect(greeting).not.toBeNull();
    expect(composer).not.toBeNull();
    expect(greeting!.y + greeting!.height).toBeLessThan(composer!.y);
    const middle = (greeting!.y + composer!.y + composer!.height) / 2;
    expect(middle).toBeGreaterThan(300);
    expect(middle).toBeLessThan(500);
    expect(composer!.x).toBeGreaterThanOrEqual(0);
    expect(composer!.x + composer!.width).toBeLessThanOrEqual(width);

    const input = page.getByLabel('Message', { exact: true });
    await input.fill('Hello');
    await page.getByRole('button', { name: 'Send' }).click();
    await expect(page.locator('.message.assistant')).toContainText(
      'Echo: Hello',
    );
    await expect(page.locator('.greeting')).toHaveCount(0);
    const header = (await page.locator('.conversation-header').boundingBox())!;
    const viewport = (await page.locator('.thread-viewport').boundingBox())!;
    const firstMessage = (await page.locator('.message.user').boundingBox())!;
    expect(header.height).toBe(52);
    expect(viewport.y).toBe(header.y);
    expect(firstMessage.y).toBeGreaterThanOrEqual(header.y + 80);
    const activeComposer = await page.locator('.composer').boundingBox();
    expect(activeComposer!.y + activeComposer!.height).toBeGreaterThan(750);
    const reply = page.locator('.message.assistant .markdown');
    await expect(reply).toHaveCSS('font-size', '16px');
    await expect(reply).toHaveCSS('line-height', '26px');
    const column = await reply.boundingBox();
    expect(column!.x).toBeCloseTo(activeComposer!.x, 0);
    expect(column!.width).toBeCloseTo(activeComposer!.width, 0);
    if (width === 1280) {
      expect(column!.width).toBe(672);
      await expect(page.getByRole('navigation', { name: 'Chats' })).toHaveCSS(
        'width',
        '288px',
      );
    }
  });
}
