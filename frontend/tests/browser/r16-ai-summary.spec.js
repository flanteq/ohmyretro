import { test, expect } from '@playwright/test';
import {
  aiFixture,
  aiBoard,
  consentTableValue,
  openAiBoard,
  openAiViewer,
  syntheticKey,
} from './r16-ai-summary-fixture';

// Synthetic credentials only. Do not retain traces/HAR of key-entry workflows.
test.use({ trace: 'off' });
const dialog = (page) => page.locator('.ai-summary-dialog');
const refresh = (page) =>
  page.evaluate(() => window.dispatchEvent(new Event('focus')));
for (const language of ['ru', 'en'])
  for (const limit of [undefined, 1, 3])
    test(`system daily quota consent ${language}/${limit ?? 'legacy'}`, async ({
      page,
    }) => {
      await page.setViewportSize({
        width: limit === 3 ? 390 : 1440,
        height: 1000,
      });
      const mock = await aiFixture(page, {
        language,
        systemDailyLimit: limit,
        theme: limit === 3 ? 'dark' : 'light',
      });
      await openAiBoard(page);
      await openAiViewer(page);
      await dialog(page)
        .getByRole('button', {
          name: language === 'ru' ? 'Создать заново' : 'Create again',
          exact: true,
        })
        .click();
      const details = dialog(page).getByRole('table');
      await expect(details.getByRole('rowheader')).toHaveText(
        language === 'ru'
          ? [
              'Профиль',
              'Владелец профиля',
              'Провайдер',
              'Адрес сервиса',
              'Модель',
              'Соединение',
              'Данные',
              'Квота',
              'ИИ-профили',
            ]
          : [
              'Profile',
              'Profile owner',
              'Provider',
              'Service address',
              'Model',
              'Connection',
              'Data',
              'Quota',
              'AI profiles',
            ],
      );
      const quota = consentTableValue(
        details,
        language === 'ru' ? 'Квота' : 'Quota',
      );
      await expect(quota).toBeVisible();
      await expect(quota).toHaveText(
        language === 'ru'
          ? `Осталось сегодня: ${limit ?? 1}`
          : `${limit ?? 1} remaining today`,
      );
      expect(
        await dialog(page).evaluate(
          (node) => node.scrollWidth <= node.clientWidth,
        ),
      ).toBe(true);
      if (limit === 3)
        await page.screenshot({
          path: test
            .info()
            .outputPath(`quota-consent-${language}-390-dark.png`),
          animations: 'disabled',
        });
      expect(mock.mutations).toHaveLength(0);
      expect(mock.errors).toEqual([]);
    });
for (const [width, theme] of [
  [320, 'dark'],
  [1440, 'light'],
])
  for (const [state, options, label, icon] of [
    ['queued', { active: 'queued', notice: 'failed' }, 'В очереди', 'clock'],
    ['pending', { active: 'pending' }, 'Генерация', 'clock'],
    ['complete', {}, 'Готова', 'sparkles'],
    ['stale', { savedState: 'stale' }, 'Устарела', 'sparkles'],
    ['failed', { notice: 'failed' }, 'Не удалось создать', 'triangle-alert'],
    ['expired', { notice: 'expired' }, 'Срок запроса истёк', 'triangle-alert'],
    [
      'stopped',
      { notice: 'stopped' },
      'Генерация остановлена',
      'triangle-alert',
    ],
    ['cancelled', { notice: 'cancelled' }, 'Запрос отменён', 'sparkles'],
  ])
    test(`MyBoards passive ${state} status at ${width}/${theme}`, async ({
      page,
    }) => {
      const mock = await aiFixture(page, { ...options, theme });
      await page.setViewportSize({ width, height: 1000 });
      await page.goto('/myboards');
      const status = page.locator(
        `.tile-ai-status[data-ai-board="${aiBoard}"]`,
      );
      await expect(status).toHaveAttribute('role', 'img');
      await expect(status).toHaveAttribute('data-ai-state', state);
      await expect(status).toHaveAttribute('title', new RegExp(label));
      await expect(status).toHaveAccessibleName(
        new RegExp(`ИИ-сводка: ${label}`),
      );
      await expect(status.locator('.lucide-sparkles')).toBeVisible();
      expect(
        await status
          .locator('.tile-ai-symbol')
          .evaluate((node) => node.getBoundingClientRect().width),
      ).toBe(20);
      if (icon !== 'sparkles')
        await expect(status.locator(`.lucide-${icon}`)).toBeVisible();
      else if (state === 'complete' || state === 'cancelled')
        await expect(
          status.locator('.lucide-clock, .lucide-triangle-alert'),
        ).toHaveCount(0);
      expect(await status.getAttribute('tabindex')).toBeNull();
      await expect(page.locator('button.ai-status-chip')).toHaveCount(0);
      await expect(page.locator('.phase-label')).toHaveText('Завершено');
      if (state === 'stale') {
        await expect(status).toHaveAttribute(
          'title',
          /не будет включена в экспорт/,
        );
        await expect(status.locator('.tile-ai-stale-clock')).toBeVisible();
      }
      if (['failed', 'expired', 'stopped', 'cancelled'].includes(state))
        await expect(status).toHaveAttribute(
          'title',
          /Предыдущая сохранённая сводка: Готова/,
        );
      await status.click();
      await expect(dialog(page)).toHaveCount(0);
      expect(
        mock.requests.filter(({ path }) => /\/ai-summary$/.test(path)),
      ).toHaveLength(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (state === 'stale')
        await page.screenshot({
          path: test.info().outputPath(`passive-status-${width}-${theme}.png`),
          animations: 'disabled',
        });
      if (['queued', 'failed', 'complete'].includes(state))
        await page.locator('.board-tile').screenshot({
          path: test
            .info()
            .outputPath(`status-native20-${state}-${width}-${theme}.png`),
          animations: 'disabled',
        });
      expect(mock.errors).toEqual([]);
    });

test('demotion removes owner-only failure details and readers open a saved nonclosed result through Actions', async ({
  page,
}) => {
  const mock = await aiFixture(page, { notice: 'failed', phase: 'discussion' });
  await page.goto('/myboards');
  const status = page.locator('.tile-ai-status');
  await expect(status).toHaveAttribute('data-ai-state', 'failed');
  mock.setRole('readonly');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(status).toHaveAttribute('data-ai-state', 'complete');
  await expect(status).not.toHaveAttribute('title', /Не удалось|Предыдущий/);
  await openAiViewer(page);
  await expect(dialog(page).locator('.ai-saved-result')).toBeVisible();
  await expect(dialog(page).locator('.ai-delete-result')).toHaveCount(0);
  await expect(dialog(page)).not.toContainText('Не удалось создать ИИ-сводку');
  await page.keyboard.press('Escape');
  await expect(
    page.locator('.tile-actions button[aria-label="Действия"]'),
  ).toBeFocused();
  expect(mock.errors).toEqual([]);
});

test('a saved result on a reopened board explains why regeneration is disabled', async ({
  page,
}) => {
  const mock = await aiFixture(page, { phase: 'discussion' });
  await page.goto('/myboards');
  await openAiViewer(page);
  const viewer = dialog(page);
  const reason = 'Новая генерация будет доступна после завершения ретро.';
  const regenerate = viewer.getByRole('button', {
    name: 'Создать заново',
    exact: true,
  });
  const tooltip = viewer.getByRole('tooltip');

  await expect(viewer.locator('.ai-saved-result')).toBeVisible();
  await expect(regenerate).toBeDisabled();
  await expect(
    viewer.getByRole('link', { name: 'Настроить в профиле', exact: true }),
  ).toHaveCount(0);
  await expect(viewer.getByText(reason, { exact: true })).toBeHidden();

  await regenerate.hover();
  await expect(tooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tooltip).toBeHidden();

  await regenerate.focus();
  await expect(tooltip).toBeVisible();
  await expect(regenerate).toHaveAccessibleDescription(reason);
  await regenerate.press('Enter');
  await regenerate.press('Space');
  await expect(viewer).not.toHaveClass(/ai-consent-dialog/);

  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(viewer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  expect(mock.mutations).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test.describe('disabled summary action on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('a tap shows the reason without starting a request', async ({
    page,
  }) => {
    const mock = await aiFixture(page, { phase: 'discussion' });
    await page.goto('/myboards');
    await openAiViewer(page);
    const viewer = dialog(page);
    const regenerate = viewer.getByRole('button', { name: 'Создать заново' });
    await regenerate.tap({ force: true });
    await expect(regenerate).toHaveAccessibleDescription(
      'Новая генерация будет доступна после завершения ретро.',
    );
    const tooltip = viewer.getByRole('tooltip');
    await expect(tooltip).toBeVisible();
    await viewer.getByRole('heading', { name: 'ИИ-сводка' }).tap();
    await expect(tooltip).toBeHidden();
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });
});

test('a reader retains the saved-summary action when continuation is no longer permitted', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    role: 'moderator',
    continuation: true,
    continuationDenied: true,
  });
  await page.goto('/myboards');
  await openAiViewer(page);
  await expect(dialog(page).locator('.ai-saved-result')).toBeVisible();
  await expect(dialog(page).locator('.ai-delete-result')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(
    page.locator(`[data-board-actions="${aiBoard}"] > button`),
  ).toBeFocused();
  expect(mock.errors).toEqual([]);
});

async function stored(page) {
  return page.evaluate(() =>
    JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
    }),
  );
}

test('same-input regeneration requires fresh consent, preserves old text and keeps job busy local', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openAiBoard(page);
  await openAiViewer(page);
  await expect(dialog(page).locator('.ai-summary-text')).toContainText(
    'Сохранённый итог команды.',
  );
  await expect(dialog(page).locator('iframe')).toHaveCount(0);
  await dialog(page)
    .getByRole('button', { name: 'Создать заново', exact: true })
    .click();
  await expect(dialog(page)).toContainText('https://configured.example');
  const quota = consentTableValue(dialog(page).getByRole('table'), 'Квота');
  await expect(quota).toHaveText('Осталось сегодня: 1');
  await expect(dialog(page)).toContainText('Маршрут не использует API-ключ');
  expect(mock.mutations).toHaveLength(0);
  mock.bumpUnrelated();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    dialog(page).getByRole('button', {
      name: 'Передать данные и создать',
      exact: true,
    }),
  ).toBeEnabled();
  await page.screenshot({
    path: test.info().outputPath('confirmation-1440-light.png'),
    animations: 'disabled',
  });
  await dialog(page)
    .getByRole('button', { name: 'Передать данные и создать', exact: true })
    .click();
  await expect(
    dialog(page).getByRole('heading', { name: 'В очереди', exact: true }),
  ).toBeVisible();
  expect(mock.mutations[0].body.commandId).toBe(mock.previews[0].commandId);
  await expect(dialog(page).locator('.ai-summary-text')).toContainText(
    'Сохранённый итог команды.',
  );
  expect(
    await page
      .locator('.myboards-page')
      .evaluate((node) => getComputedStyle(node).opacity),
  ).toBe('1');
  await expect(page.locator('.toast-error')).toHaveCount(0);
  mock.pending();
  await refresh(page);
  await expect(
    dialog(page).getByRole('heading', { name: 'Генерация', exact: true }),
  ).toBeVisible();
  await expect(
    dialog(page).getByRole('button', { name: 'Отменить запрос', exact: true }),
  ).toHaveCount(0);
  mock.fail();
  await refresh(page);
  await expect(dialog(page)).toContainText('Не удалось создать ИИ-сводку');
  await expect(dialog(page).locator('.ai-summary-text')).toContainText(
    'Сохранённый итог команды.',
  );
  await dialog(page)
    .getByRole('button', { name: 'Создать заново', exact: true })
    .click();
  expect(mock.previews).toHaveLength(2);
  expect(mock.previews[1].commandId).not.toBe(mock.previews[0].commandId);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  expect(mock.mutations).toHaveLength(1);
  expect(await stored(page)).not.toContain('synthetic-preview');
  expect(mock.errors).toEqual([]);
});

test('queued cancellation and pending race preserve the previous summary and server freeze', async ({
  page,
}) => {
  const mock = await aiFixture(page, { active: 'queued' });
  await openAiBoard(page);
  await openAiViewer(page);
  await dialog(page)
    .getByRole('button', { name: 'Отменить запрос', exact: true })
    .click();
  await expect(dialog(page)).toContainText('Запрос отменён');
  await expect(dialog(page).locator('.ai-summary-text')).toContainText(
    'Сохранённый итог команды.',
  );
  expect(mock.mutations[0].suffix).toContain('/cancel');
  await dialog(page)
    .getByRole('button', { name: 'Создать заново', exact: true })
    .click();
  await dialog(page)
    .getByRole('button', { name: 'Передать данные и создать', exact: true })
    .click();
  mock.pending();
  await dialog(page)
    .getByRole('button', { name: 'Отменить запрос', exact: true })
    .click();
  await expect(dialog(page)).toContainText(
    'Генерация уже началась, отмена недоступна.',
  );
  await page.keyboard.press('Escape');
  await openAiBoard(page);
  await page.locator('.controls-toggle').click();
  await expect(
    page.getByRole('button', { name: 'Открыть снова', exact: true }),
  ).toBeDisabled();
  expect(mock.errors).toEqual([]);
});

test('MyBoards uses one page projection for twelve passive icons and its viewer never joins a board socket', async ({
  page,
}) => {
  await page.clock.install();
  const mock = await aiFixture(page, { tiles: 12, active: 'queued' });
  await page.goto('/myboards');
  await expect(page.locator('.tile-ai-status')).toHaveCount(12);
  expect(
    mock.requests.filter(({ path }) => /\/ai-summary$/.test(path)),
  ).toHaveLength(0);
  await openAiViewer(page);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).locator('.ai-summary-text')).toBeVisible();
  expect(mock.connections).toBe(0);
  expect(mock.commands).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(
    page.locator('.tile-actions button[aria-label="Действия"]').first(),
  ).toBeFocused();
  const boardReads = () =>
    mock.requests.filter(({ path }) => path === '/api/boards/my').length;
  const before = boardReads();
  await mock.setOnline(false);
  await page.clock.runFor(16000);
  expect(boardReads()).toBe(before);
  await mock.setOnline(true);
  await expect.poll(boardReads).toBe(before + 1);
  // The next poll is scheduled after the reconnect response has been applied.
  await expect(page.locator('.myboards-refresh')).toBeEnabled();
  mock.pending();
  await page.clock.runFor(8100);
  await expect(
    page.locator('.tile-ai-status[data-ai-state="pending"]'),
  ).toHaveCount(12);
  expect(boardReads()).toBe(before + 2);
  mock.finish();
  await page.clock.runFor(8100);
  await expect(
    page.locator('.tile-ai-status[data-ai-state="complete"]'),
  ).toHaveCount(12);
  const idle = boardReads();
  expect(idle).toBe(before + 3);
  await page.clock.runFor(24000);
  expect(boardReads()).toBe(idle);
  expect(
    mock.requests.filter(({ path }) => /\/ai-summary$/.test(path)),
  ).toHaveLength(1);
  expect(mock.errors).toEqual([]);
});

test('unknown enqueue ACK reload keeps the same identity; lookup 404 never creates another paid request', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  mock.loseAck();
  await openAiBoard(page);
  await openAiViewer(page);
  await dialog(page)
    .getByRole('button', { name: 'Создать заново', exact: true })
    .click();
  await dialog(page)
    .getByRole('button', { name: 'Передать данные и создать', exact: true })
    .click();
  await expect(dialog(page)).toContainText(
    'Результат отправки пока неизвестен',
  );
  expect(mock.mutations).toHaveLength(2);
  expect(mock.mutations[1].body).toEqual(mock.mutations[0].body);
  const original = mock.mutations[0].body.commandId;
  const storage = await stored(page);
  expect(storage).toContain(original);
  expect(storage).not.toContain('synthetic-preview');
  expect(storage).not.toContain('Сохранённый итог');
  mock.lookupMissing();
  await page.reload();
  await openAiViewer(page);
  await expect(dialog(page)).toContainText(
    'Результат отправки пока неизвестен',
  );
  expect(mock.previews).toHaveLength(1);
  expect(mock.mutations).toHaveLength(2);
  mock.lookupMissing(false);
  mock.loseAck(false);
  mock.finish('Recovered CURRENT success');
  await dialog(page)
    .getByRole('button', { name: 'Проверить снова', exact: true })
    .click();
  await expect(dialog(page).locator('.ai-summary-text')).toHaveText(
    'Recovered CURRENT success',
  );
  expect(await stored(page)).not.toContain(original);
  expect(mock.mutations).toHaveLength(2);
  expect(mock.errors).toEqual([]);
});

test('profile AI settings have independent CAS, explicit synthetic key replacement and transport-preserving delete', async ({
  page,
}) => {
  const override = {
    provider: 'openai-compatible',
    model: 'personal-fixture',
    baseUrl: 'https://configured.example/v1',
    authMode: 'bearer',
  };
  const mock = await aiFixture(page, { override });
  await page.goto('/profile');
  await page.getByRole('tab', { name: 'ИИ-функции', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Заменить ключ', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Заменить ключ', exact: true })
    .click();
  await page.getByLabel('Новый API-ключ', { exact: true }).fill(syntheticKey);
  await page
    .getByRole('button', { name: 'Сохранить подключение', exact: true })
    .click();
  await expect(page.getByLabel('Новый API-ключ', { exact: true })).toHaveCount(
    0,
  );
  expect(mock.profileMutations[0].apiKey.operation).toBe('replace');
  expect(mock.profileMutations[0].apiKey.value === syntheticKey).toBe(true);
  expect(await stored(page)).not.toContain(syntheticKey);
  await page
    .getByLabel('Модель', { exact: true })
    .fill('Unsaved personal draft');
  mock.conflictSettings();
  await page
    .getByRole('button', { name: 'Сохранить модель', exact: true })
    .click();
  await expect(page.locator('.ai-profile')).toContainText(
    'ИИ-настройки изменились в другой вкладке',
  );
  await expect(page.getByLabel('Модель', { exact: true })).toHaveValue(
    'Unsaved personal draft',
  );
  await page
    .getByRole('button', { name: 'Загрузить текущие настройки', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Соединение: Напрямую', exact: true })
    .click();
  await page
    .getByRole('menuitemradio', { name: 'Глобальный прокси', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Сохранить подключение', exact: true })
    .click();
  await page
    .getByRole('button', {
      name: 'Удалить личные ИИ-настройки и ключ',
      exact: true,
    })
    .click();
  await page
    .locator('.confirmation-dialog')
    .getByRole('button', {
      name: 'Удалить личные ИИ-настройки и ключ',
      exact: true,
    })
    .click();
  await expect(
    page.getByRole('button', {
      name: 'Подключение к ИИ: Настройки сервера',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', {
      name: 'Соединение: Глобальный прокси',
      exact: true,
    }),
  ).toBeVisible();
  expect(await stored(page)).not.toContain(syntheticKey);
  expect(mock.errors).toEqual([]);
});

for (const role of ['moderator', 'participant', 'readonly'])
  test(`AI OFF keeps retained summary readable to ${role} without owner controls`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, { enabled: false, role });
    await openAiBoard(page);
    await openAiViewer(page);
    await expect(dialog(page).locator('.ai-summary-text')).toBeVisible();
    await expect(
      dialog(page).getByRole('button', { name: 'Создать заново', exact: true }),
    ).toHaveCount(0);
    await expect(dialog(page).locator('.ai-summary-text')).not.toContainText(
      'fixture-model',
    );
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

test('nested mount keeps the same UI-only consent workflow and export never enqueues', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    prefix: '/tools/retro',
    savedState: 'stale',
  });
  await openAiBoard(page, '/tools/retro');
  await openAiViewer(page);
  await expect(dialog(page)).toContainText(
    'С момента создания сводки данные на доске изменились. Устаревшая версия не будет включена в экспорт.',
  );
  await expect(
    dialog(page).getByRole('button', { name: 'Экспорт', exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  const exportButton = page
    .locator('.tile-actions')
    .getByRole('button', { name: 'Экспорт', exact: true });
  await exportButton.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await exportButton.click();
  await expect(
    page.getByRole('menu', { name: 'Экспорт', exact: true }),
  ).toContainText('Устаревшая ИИ-сводка не включена в отчёт');
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click();
  await downloading;
  expect(mock.mutations).toEqual([]);
  expect(mock.previews).toEqual([]);
  expect(mock.errors).toEqual([]);
});
