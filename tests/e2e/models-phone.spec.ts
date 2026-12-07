import { expect, test } from '@playwright/test';

test('phone model settings fit long names and validate context on blur', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const provider = { id: 'local', name: 'Provider'.repeat(11) };
  const model = {
    providerId: provider.id,
    providerName: provider.name,
    id: 'local-model',
    name: 'LongModel'.repeat(14),
    vision: false,
    tools: true,
    contextWindow: 8192,
    overrides: { contextWindow: 8192 },
  };
  await page.route('**/api/providers', (route) =>
    route.fulfill({ json: [provider] }),
  );
  await page.route('**/api/models', (route) =>
    route.fulfill({
      json: {
        models: [model],
        defaultModel: { providerId: provider.id, modelId: model.id },
        errors: [],
      },
    }),
  );
  const writes: unknown[] = [];
  await page.route('**/api/models/settings', (route) => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/settings/models');
  for (const label of ['Vision', 'Tools', 'Context window']) {
    await expect(
      page.getByText(label, { exact: true }).and(page.locator('label')),
    ).toBeVisible();
    const role = label === 'Context window' ? 'spinbutton' : 'combobox';
    await expect(
      page.getByRole(role, {
        name: `${model.name} (${provider.name}) ${label}`,
      }),
    ).toBeVisible();
  }
  for (const container of ['.page', 'html']) {
    expect(
      await page
        .locator(container)
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  const context = page.getByRole('spinbutton');
  for (const invalid of ['511', '1024.5', '10000001']) {
    await context.fill(invalid);
    await page.getByRole('searchbox', { name: 'Filter models' }).click();
    await expect(context).toHaveAccessibleDescription(/whole number/i);
  }
  await context.fill('16384');
  await page.getByRole('searchbox', { name: 'Filter models' }).click();
  await expect
    .poll(() => writes)
    .toEqual([
      {
        providerId: provider.id,
        modelId: model.id,
        vision: null,
        tools: null,
        contextWindow: 16384,
      },
    ]);
});
