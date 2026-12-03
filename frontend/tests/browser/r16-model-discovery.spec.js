import { test, expect } from '@playwright/test';
import { aiFixture, openAiBoard, syntheticKey } from './r16-ai-summary-fixture';
const override = {
  provider: 'openai-compatible',
  baseUrl: 'https://own.example/v1',
  authMode: 'bearer',
  model: 'saved-alias',
};
const model = (page) => page.getByLabel('Модель', { exact: true });
const connection = (page) => page.locator('.ai-save-connection');
const catalog = (page) => page.locator('.ai-model-catalog .choice-trigger');
const modelSave = (page) => page.locator('.ai-save-model');
const reads = (mock) =>
  mock.requests.filter(
    ({ path }) => path === '/api/preferences/ai-summary/models',
  );

for (const [width, theme] of [
  [390, 'dark'],
  [1440, 'light'],
])
  test(`Cloudflare paid models keep their literal ID at ${width}/${theme}`, async ({
    page,
  }) => {
    const paidId = '@cf/example/paid-model';
    const freeId = '@cf/example/free-model';
    const mock = await aiFixture(page, {
      theme,
      override: {
        provider: 'cloudflare-workers-ai',
        baseUrl:
          'https://api.cloudflare.com/client/v4/accounts/own-account/ai/run',
        accountId: 'own-account',
        authMode: 'bearer',
        model: 'saved-alias',
      },
      catalogModels: [
        { id: paidId, label: 'Paid model', requiresPaid: true },
        { id: freeId, label: 'Free model', requiresPaid: false },
      ],
    });
    await page.setViewportSize({ width, height: 1100 });
    await open(page);
    await openCatalog(page);
    const paid = page.getByRole('menuitemradio', {
      name: `Paid model · ${paidId} ($$$)`,
      exact: true,
    });
    await expect(paid).toBeVisible();
    await expect(
      page.getByRole('menuitemradio', {
        name: `Free model · ${freeId}`,
        exact: true,
      }),
    ).toBeVisible();
    await page.screenshot({
      path: test.info().outputPath(`cf-models-${width}-${theme}.png`),
    });
    await paid.click();
    await expect(model(page)).toHaveValue(paidId);
    await modelSave(page).click();
    await expect(modelSave(page)).toBeDisabled();
    expect(mock.profileMutations[0].route.model).toBe(paidId);
    expect(mock.previews).toEqual([]);
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });
async function openCatalog(page) {
  // A real click follows scrolling the control into view. Drain that frame so
  // an already queued scroll event does not dismiss the newly opened menu.
  await catalog(page).scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await catalog(page).click();
}
async function open(page) {
  await page.goto('/profile');
  await page.getByRole('tab', { name: 'ИИ-функции', exact: true }).click();
}
async function choose(page, label, value) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page.getByRole('menuitemradio', { name: value, exact: true }).click();
}

for (const [width, theme] of [
  [320, 'dark'],
  [1440, 'light'],
])
  test(`new none-auth connection saves before model with local searchable manual selection at ${width}/${theme}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, { theme });
    await page.setViewportSize({ width, height: 1100 });
    await open(page);
    await choose(page, 'Подключение к ИИ: Настройки сервера', 'Мои настройки');
    await expect(page.getByLabel('Endpoint', { exact: true })).toHaveValue('');
    await expect(model(page)).toHaveCount(0);
    await page
      .getByLabel('Endpoint', { exact: true })
      .fill('https://own.example/v1');
    await choose(
      page,
      'Авторизация: API-ключ',
      'Без ключа (если разрешено сервером)',
    );
    expect(reads(mock)).toHaveLength(0);
    await connection(page).click();
    await expect(model(page)).toBeVisible();
    await expect.poll(() => reads(mock).length).toBe(1);
    expect(mock.profileMutations[0].route).not.toHaveProperty('model');
    await expect(model(page)).toHaveValue('');
    await openCatalog(page);
    const search = page.getByRole('searchbox', {
      name: 'Поиск моделей',
      exact: true,
    });
    await search.fill('model-b');
    await search.press('Enter');
    await expect(model(page)).toHaveValue('synthetic-model-b');
    await openCatalog(page);
    await search.fill('not-in-list');
    await search.press('ArrowDown');
    await expect(
      page.getByRole('menuitem', { name: 'Задать вручную', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(model(page)).toBeFocused();
    await model(page).fill('my-private-alias');
    await modelSave(page).click();
    await expect(modelSave(page)).toBeDisabled();
    expect(mock.profileMutations[1].route.model).toBe('my-private-alias');
    expect(mock.profileMutations[1].apiKey).toEqual({ operation: 'keep' });
    expect(reads(mock)).toHaveLength(1);
    expect(mock.previews).toEqual([]);
    expect(mock.mutations).toEqual([]);
    await openCatalog(page);
    await page.keyboard.press('Escape');
    await expect(catalog(page)).toBeFocused();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`models-${width}-${theme}.png`),
      animations: 'disabled',
    });
    expect(mock.errors).toEqual([]);
  });

test('legacy model is visible without discovery; dirty credentials keep drafts and only save the saved ID', async ({
  page,
}) => {
  const mock = await aiFixture(page, { override });
  await open(page);
  await expect(model(page)).toHaveValue('saved-alias');
  expect(reads(mock)).toHaveLength(0);
  await model(page).fill('unsaved-new-alias');
  await page
    .getByRole('button', { name: 'Заменить ключ', exact: true })
    .click();
  await page.getByLabel('Новый API-ключ', { exact: true }).fill(syntheticKey);
  await page.getByRole('tab', { name: 'Персонализация', exact: true }).click();
  await page.getByRole('tab', { name: 'ИИ-функции', exact: true }).click();
  await expect(model(page)).toHaveValue('unsaved-new-alias');
  await expect(page.getByLabel('Новый API-ключ', { exact: true })).toHaveValue(
    syntheticKey,
  );
  await expect(modelSave(page)).toBeDisabled();
  await connection(page).click();
  await expect.poll(() => reads(mock).length).toBe(1);
  expect(mock.profileMutations[0].route.model).toBe('saved-alias');
  await expect(model(page)).toHaveValue('unsaved-new-alias');
  await page.getByRole('button', { name: 'Удалить ключ', exact: true }).click();
  await expect(model(page)).toBeVisible();
  await page
    .locator('.confirmation-dialog')
    .getByRole('button', { name: 'Удалить ключ', exact: true })
    .click();
  await expect.poll(() => mock.profileMutations.length).toBe(2);
  expect(mock.profileMutations[1].apiKey).toEqual({ operation: 'remove' });
  await expect(model(page)).toHaveCount(0);
  await expect(connection(page)).toBeDisabled();
  await expect(model(page)).toHaveCount(0);
  expect(reads(mock)).toHaveLength(1);
  expect(mock.errors).toEqual([]);
});

test('none-auth key removal immediately keeps the model step without a connection save', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    override: { ...override, authMode: 'none' },
    keyConfigured: true,
  });
  await open(page);
  await page.getByRole('button', { name: 'Удалить ключ', exact: true }).click();
  await expect(model(page)).toBeVisible();
  await page
    .locator('.confirmation-dialog')
    .getByRole('button', { name: 'Удалить ключ', exact: true })
    .click();
  await expect.poll(() => mock.profileMutations.length).toBe(1);
  await expect(connection(page)).toBeDisabled();
  await expect(model(page)).toBeEnabled();
  await expect(model(page)).toHaveValue('saved-alias');
  expect(mock.profileMutations[0].apiKey).toEqual({ operation: 'remove' });
  await expect.poll(() => reads(mock).length).toBe(1);
  expect(mock.errors).toEqual([]);
});

for (const error of ['AI_CATALOG_UNAVAILABLE', 'AI_CATALOG_RATE_LIMITED'])
  test(`catalog ${error} keeps manual alias and never rolls back the connection`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, { override, catalogError: error });
    await open(page);
    await openCatalog(page);
    await expect(
      page.getByRole('menuitem', { name: 'Задать вручную', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('menuitem', { name: 'Задать вручную', exact: true })
      .click();
    await expect(model(page)).toBeFocused();
    await model(page).fill('manual-after-error');
    await modelSave(page).click();
    await expect(modelSave(page)).toBeDisabled();
    expect(reads(mock)).toHaveLength(1);
    expect(mock.profileMutations[0].route.model).toBe('manual-after-error');
    expect(mock.errors).toEqual([]);
  });

test('provider change drops saved model, Anthropic prefills and Cloudflare has no Endpoint', async ({
  page,
}) => {
  const mock = await aiFixture(page, { override });
  const setKey = page.getByRole('button', {
    name: 'Установить ключ',
    exact: true,
  });
  const apiKey = page.getByLabel('API-ключ', { exact: true });
  const anthropicKey = `${syntheticKey}-anthropic`;
  const cloudflareKey = `${syntheticKey}-cloudflare`;
  await open(page);
  await choose(page, 'Провайдер: OpenAI-compatible', 'Anthropic');
  await expect(page.getByLabel('Endpoint', { exact: true })).toHaveValue(
    'https://api.anthropic.com/v1',
  );
  await expect(
    page.getByRole('status').filter({ hasText: 'Провайдер изменился.' }),
  ).toContainText('При сохранении прежний API-ключ будет удалён.');
  await setKey.click();
  await expect(apiKey).toHaveValue('');
  await apiKey.fill(anthropicKey);
  await connection(page).click();
  await expect(model(page)).toBeEnabled();
  await expect(model(page)).toHaveValue('');
  expect(mock.profileMutations[0].route).not.toHaveProperty('model');
  expect(mock.profileMutations[0].apiKey).toEqual({
    operation: 'replace',
    value: anthropicKey,
  });
  await choose(page, 'Провайдер: Anthropic', 'Cloudflare Workers AI');
  await expect(page.getByLabel('Endpoint', { exact: true })).toHaveCount(0);
  await page
    .getByLabel('Cloudflare Account ID', { exact: true })
    .fill('own-account');
  await setKey.click();
  await expect(apiKey).toHaveValue('');
  await apiKey.fill(cloudflareKey);
  await connection(page).click();
  await expect.poll(() => reads(mock).length).toBe(2);
  expect(mock.profileMutations[1].route).toEqual({
    provider: 'cloudflare-workers-ai',
    accountId: 'own-account',
    authMode: 'bearer',
  });
  expect(mock.profileMutations[1].apiKey).toEqual({
    operation: 'replace',
    value: cloudflareKey,
  });
  expect(mock.errors).toEqual([]);
});

test('an existing custom Anthropic endpoint is never overwritten by initial reset', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    override: {
      ...override,
      provider: 'anthropic',
      authMode: 'api_key',
      baseUrl: 'https://own-anthropic.example/custom',
    },
  });
  await open(page);
  await expect(page.getByLabel('Endpoint', { exact: true })).toHaveValue(
    'https://own-anthropic.example/custom',
  );
  expect(reads(mock)).toHaveLength(0);
  expect(mock.errors).toEqual([]);
});

test('a late catalog for the old endpoint cannot reappear after saving a new connection', async ({
  page,
}) => {
  const mock = await aiFixture(page, { override });
  let release, started;
  const barrier = new Promise((resolve) => {
    started = resolve;
  });
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  let first = true;
  await page.route('**/api/preferences/ai-summary/models?**', async (route) => {
    if (!first) return route.fallback();
    first = false;
    started();
    await hold;
    await route
      .fulfill({
        json: {
          profileRevision: '1',
          models: [{ id: 'OLD_ONLY' }],
          complete: true,
          cached: false,
        },
      })
      .catch(() => {});
  });
  await open(page);
  await openCatalog(page);
  await barrier;
  await page.keyboard.press('Escape');
  await page
    .getByLabel('Endpoint', { exact: true })
    .fill('https://new-own.example/v1');
  await expect(modelSave(page)).toBeDisabled();
  await connection(page).click();
  await expect.poll(() => reads(mock).length).toBe(1);
  release();
  await openCatalog(page);
  await expect(
    page.getByRole('menuitemradio', { name: /synthetic-model-a/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitemradio', { name: 'OLD_ONLY', exact: true }),
  ).toHaveCount(0);
  await expect(model(page)).toHaveValue('');
  expect(mock.profileMutations[0].route).not.toHaveProperty('model');
  expect(mock.errors).toEqual([]);
});

test('an empty catalog retains keyboard-accessible manual entry and a saved alias', async ({
  page,
}) => {
  const mock = await aiFixture(page, { override, catalogModels: [] });
  await open(page);
  await openCatalog(page);
  const search = page.getByRole('searchbox', {
    name: 'Поиск моделей',
    exact: true,
  });
  await expect(
    page.getByText('Модели не найдены. ID можно задать вручную.', {
      exact: true,
    }),
  ).toBeVisible();
  await search.press('Enter');
  await expect(model(page)).toHaveValue('saved-alias');
  await search.press('ArrowDown');
  await page.keyboard.press('Home');
  await expect(
    page.getByRole('menuitem', { name: 'Задать вручную', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(model(page)).toBeFocused();
  expect(reads(mock)).toHaveLength(1);
  expect(mock.errors).toEqual([]);
});

test('a held automatic catalog never blocks manual model save and its late response is discarded', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    override: { ...override, model: undefined },
  });
  let release, started;
  const barrier = new Promise((resolve) => {
    started = resolve;
  });
  const hold = new Promise((resolve) => {
    release = resolve;
  });
  let count = 0;
  await page.route('**/api/preferences/ai-summary/models?**', async (route) => {
    count++;
    started();
    await hold;
    await route
      .fulfill({
        json: {
          profileRevision: '2',
          models: [{ id: 'LATE_ONLY' }],
          complete: true,
          cached: false,
        },
      })
      .catch(() => {});
  });
  await open(page);
  await page
    .getByLabel('Endpoint', { exact: true })
    .fill('https://new-own.example/v1');
  await connection(page).click();
  await barrier;
  await expect(model(page)).toBeEnabled();
  await model(page).fill('manual-without-waiting');
  await expect(modelSave(page)).toBeEnabled();
  await modelSave(page).click();
  await expect(modelSave(page)).toBeDisabled();
  expect(mock.profileMutations[1].route.model).toBe('manual-without-waiting');
  release();
  await expect(model(page)).toHaveValue('manual-without-waiting');
  expect(count).toBe(1);
  expect(mock.previews).toEqual([]);
  expect(mock.mutations).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test('the shared palette and timezone dropdown retain keyboard selection and focus at 390/dark', async ({
  page,
}) => {
  const mock = await aiFixture(page, { language: 'en', theme: 'dark' });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/profile');
  const palette = page.getByRole('button', { name: /^Palette:/ });
  const zone = page.getByRole('button', { name: /^Time zone:/ });
  async function visibleTrigger(trigger) {
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
  }
  await visibleTrigger(palette);
  await expect(page.getByRole('menuitemradio')).toHaveCount(6);
  await expect(
    page.locator('[role="menu"] .palette-swatch[aria-hidden="true"]'),
  ).toHaveCount(6);
  await page.getByRole('menu').screenshot({
    path: test.info().outputPath('compatibility-palette-menu.png'),
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(palette).toBeFocused();
  await visibleTrigger(palette);
  await page
    .getByRole('menuitemradio', { name: 'Rosewood', exact: true })
    .click();
  await expect(palette).toBeFocused();
  await expect(palette).toHaveAccessibleName('Palette: Rosewood');
  await visibleTrigger(zone);
  const search = page.getByRole('searchbox', {
    name: 'Find a time zone',
    exact: true,
  });
  await expect(search).toBeFocused();
  await search.fill('Asia/Tokyo');
  await search.press('Enter');
  await expect(zone).toBeFocused();
  await expect(zone).toHaveAccessibleName('Time zone: Asia/Tokyo');
  await visibleTrigger(zone);
  await search.fill('not-a-zone');
  await expect(page.getByRole('menuitemradio')).toHaveCount(0);
  await expect(
    page.getByRole('menuitem', { name: 'Enter manually', exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(zone).toBeFocused();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(mock.errors).toEqual([]);
});

for (const theme of ['light', 'dark'])
  test(`board preparation and empty columns use distinct non-AI glyphs in ${theme}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, {
      theme,
      phase: 'created',
      icebreakers: ['Синтетический вопрос команды'],
    });
    await page.setViewportSize({ width: 390, height: 1000 });
    await openAiBoard(page);
    const warmup = page.locator('.warmup');
    await expect(warmup).toContainText('Синтетический вопрос команды');
    await expect(
      warmup.locator('h2 .lucide-message-circle-question-mark'),
    ).toBeVisible();
    await expect(warmup.locator('.lucide-sparkles')).toHaveCount(0);
    await expect(
      page.locator('.empty-column .lucide-sticky-note'),
    ).toBeVisible();
    await expect(page.locator('.empty-column .lucide-sparkles')).toHaveCount(0);
    await warmup.screenshot({
      path: test.info().outputPath(`icebreaker-native18-${theme}.png`),
      animations: 'disabled',
    });
    expect(mock.mutations).toEqual([]);
    expect(
      mock.commands.filter(
        ({ event }) => !['board:join', 'board:sync'].includes(event),
      ),
    ).toEqual([]);
    expect(mock.errors).toEqual([]);
  });
