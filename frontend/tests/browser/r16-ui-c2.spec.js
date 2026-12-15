import { test, expect } from '@playwright/test';
import {
  aiFixture,
  aiBoard,
  openAiBoard,
  openAiViewer,
  syntheticKey,
} from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
const personal = (page, language = 'ru') =>
  page.getByRole('tab', {
    name: language === 'ru' ? 'Персонализация' : 'Personalization',
    exact: true,
  });
const aiTab = (page, language = 'ru') =>
  page.getByRole('tab', {
    name: language === 'ru' ? 'ИИ-функции' : 'AI-features',
    exact: true,
  });
const override = {
  provider: 'openai-compatible',
  model: 'synthetic-personal-model',
  baseUrl: 'https://configured.example/v1',
  authMode: 'bearer',
};
async function chooseLavender(page) {
  const trigger = page.getByRole('button', {
    name: 'Палитра: Тёплый лён',
    exact: true,
  });
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await page
    .getByRole('menuitemradio', { name: 'Лаванда', exact: true })
    .click();
}

for (const width of [1440, 390, 320])
  test(`Board has no AI entry in any retained/job/off state at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const mock = await aiFixture(page, { active: 'queued' });
    await openAiBoard(page);
    for (const state of ['queued', 'pending', 'complete', 'stale', 'off']) {
      if (state === 'pending') mock.pending();
      if (state === 'complete') mock.finish();
      if (state === 'stale') mock.stale();
      if (state === 'off') mock.setEnabled(false);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(
        page.locator(
          '.ai-summary-trigger, .ai-mobile-status, .ai-summary-dialog',
        ),
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: /ИИ-сводка|ИИ ·/ }),
      ).toHaveCount(0);
      if (width <= 760) {
        await page.locator('.board-mobile-actions > button').click();
        await expect(
          page.getByRole('menuitem', { name: 'ИИ-сводка', exact: true }),
        ).toHaveCount(0);
        await page.keyboard.press('Escape');
      }
    }
    await page.goto(`/board/${aiBoard}?aiSummary=1#ai-summary`);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(page.locator('.ai-summary-dialog')).toHaveCount(0);
    await expect(
      page.locator('.board-toolbar-export button').first(),
    ).toHaveAccessibleName('Экспорт');
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

test('MyBoards keeps AI entry and gives every context action a decorative icon', async ({
  page,
}) => {
  const mock = await aiFixture(page, { continuation: true });
  await page.goto('/myboards');
  await page.locator('.tile-actions button[aria-label="Действия"]').click();
  const actions = page.getByRole('menu', { name: 'Действия', exact: true });
  const names = [
    'ИИ-сводка',
    'Продолжить серию',
    'Переименовать',
    'Открыть снова',
    'Удалить',
  ];
  const items = actions.getByRole('menuitem');
  await expect(items).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    const item = items.nth(index);
    await expect(item).toHaveAccessibleName(name);
    await expect(item.locator('svg[aria-hidden="true"]')).toHaveCount(1);
  }
  await page.keyboard.press('Escape');
  await expect(
    page.locator('.tile-actions button[aria-label="Действия"]'),
  ).toBeFocused();
  await openAiViewer(page);
  await expect(
    page.locator('.ai-summary-dialog .ai-summary-text'),
  ).toBeVisible();
  expect(mock.connections).toBe(0);
  expect(mock.errors).toEqual([]);
});

test('Profile tabs preserve both drafts, use independent saves and keep a keyboard path', async ({
  page,
}) => {
  const mock = await aiFixture(page, { override });
  await page.goto('/profile');
  const personalization = personal(page);
  await expect(personalization).toHaveAttribute('aria-selected', 'true');
  await expect(aiTab(page)).toHaveAttribute('tabindex', '-1');
  await chooseLavender(page);
  await personalization.focus();
  await page.keyboard.press('ArrowRight');
  await expect(aiTab(page)).toBeFocused();
  await expect(aiTab(page)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.ai-settings-form').first()).toBeVisible();
  await expect(page.locator('.ai-section-toggle')).toHaveCount(0);
  await page
    .getByLabel('Модель', { exact: true })
    .fill('Unsaved provider draft');
  await page
    .getByRole('button', { name: 'Заменить ключ', exact: true })
    .click();
  await page.getByLabel('Новый API-ключ', { exact: true }).fill(syntheticKey);
  await aiTab(page).focus();
  await page.keyboard.press('Home');
  await expect(personalization).toBeFocused();
  await expect(
    page.getByRole('button', { name: 'Палитра: Лаванда', exact: true }),
  ).toBeVisible();
  await page.locator('.profile-personalization button[type="submit"]').click();
  await expect.poll(() => mock.preferenceMutations.length).toBe(1);
  expect(mock.profileMutations).toHaveLength(0);
  await personalization.focus();
  await page.keyboard.press('End');
  await expect(aiTab(page)).toBeFocused();
  await expect(page.getByLabel('Модель', { exact: true })).toHaveValue(
    'Unsaved provider draft',
  );
  await expect(page.getByLabel('Новый API-ключ', { exact: true })).toHaveValue(
    syntheticKey,
  );
  await page
    .getByRole('button', { name: 'Сохранить подключение', exact: true })
    .click();
  await expect.poll(() => mock.profileMutations.length).toBe(1);
  expect(mock.preferenceMutations).toHaveLength(1);
  await aiTab(page).focus();
  await page.keyboard.press('ArrowRight');
  await expect(personalization).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(aiTab(page)).toBeFocused();
  expect(
    await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    ),
  ).not.toContain(syntheticKey);
  expect(mock.errors).toEqual([]);
});

for (const options of [{ enabled: false, override }, { registered: false }])
  test(`Profile hides AI tab without provider reads for ${options.enabled === false ? 'global OFF despite override' : 'guest'}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, options);
    await page.goto('/profile');
    await expect(personal(page)).toBeVisible();
    await expect(aiTab(page)).toHaveCount(0);
    await expect(page.locator('.ai-settings-form')).toHaveCount(0);
    expect(
      mock.requests.filter(
        ({ path }) => path === '/api/preferences/ai-summary',
      ),
    ).toHaveLength(0);
    if (options.registered === false)
      await expect(page.locator('input[type="file"]')).toHaveCount(0);
    expect(mock.errors).toEqual([]);
  });

test('Profile moves focus back to personalization and preserves its draft when AI is disabled', async ({
  page,
}) => {
  const mock = await aiFixture(page, { override });
  await page.goto('/profile');
  await chooseLavender(page);
  await aiTab(page).click();
  await page
    .getByLabel('Модель', { exact: true })
    .fill('Unsaved provider draft');
  mock.setEnabled(false);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(aiTab(page)).toHaveCount(0);
  await expect(personal(page)).toBeFocused();
  await expect(
    page.getByRole('button', { name: 'Палитра: Лаванда', exact: true }),
  ).toBeVisible();
  await expect(page.locator('.ai-settings-form')).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('Profile keeps avatar crop, upload and removal within personalization', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  await page.goto('/profile');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#548c65';
    ctx.fillRect(0, 0, 120, 180);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.route('**/avatars/synthetic-avatar.png', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(png, 'base64'),
    }),
  );
  await page.getByLabel('Загрузить фото', { exact: true }).setInputFiles({
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  const crop = page.getByRole('dialog');
  await expect(crop.locator('canvas')).toBeVisible();
  await crop.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(crop).toHaveCount(0);
  await expect(page.locator('.profile-identity img')).toHaveAttribute(
    'src',
    '/avatars/synthetic-avatar.png',
  );
  await aiTab(page).click();
  await personal(page).click();
  await page.getByRole('button', { name: 'Удалить фото', exact: true }).click();
  await expect(page.locator('.profile-identity img')).toHaveCount(0);
  expect(mock.avatarMutations).toEqual(['POST', 'DELETE']);
  expect(mock.errors).toEqual([]);
});

for (const width of [1440, 390, 320])
  for (const palette of ['default', 'lavender'])
    for (const theme of ['light', 'dark'])
      test(`Profile tabs fit ${width}/${palette}/${theme}`, async ({
        page,
      }) => {
        const language = theme === 'light' ? 'ru' : 'en';
        const mock = await aiFixture(page, {
          palette,
          theme,
          language,
          override,
        });
        await page.setViewportSize({ width, height: 1000 });
        await page.goto('/profile');
        for (const tab of [personal(page, language), aiTab(page, language)]) {
          await tab.click();
          await expect(tab).toHaveAttribute('aria-selected', 'true');
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          expect(
            await page
              .locator('.profile-panel')
              .evaluate((node) => node.scrollWidth <= node.clientWidth),
          ).toBe(true);
        }
        await page.screenshot({
          path: test
            .info()
            .outputPath(`profile-tabs-${width}-${palette}-${theme}.png`),
          animations: 'disabled',
          fullPage: true,
        });
        expect(mock.errors).toEqual([]);
      });
