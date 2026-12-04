import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';

async function setup(
  page,
  { language = 'en', saved = false, reason = 'AI_EMPTY_BOARD' } = {},
) {
  const fixture = await aiFixture(page, {
    language,
    result: saved,
    theme: language === 'ru' ? 'dark' : 'light',
  });
  await page.route('**/api/boards/trash?*', (route) =>
    route.fulfill({
      json: { items: [], pagination: { total: 0, pages: 1, page: 1 } },
    }),
  );
  await page.route('**/api/boards/*/ai-summary', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const value = fixture.snapshot();
    value.lifecycleGeneration = '0';
    value.freshnessConfirmationVersion = 1;
    value.currentSourceDigest = 'a'.repeat(64);
    if (value.savedResult)
      value.savedResult = {
        ...value.savedResult,
        contentRevision: '1',
        edited: false,
      };
    value.capabilities = {
      ...value.capabilities,
      canGenerate: reason === null,
      unavailableReason: reason,
      canEditResult: saved,
      canConfirmFreshness: false,
      canRevertResult: false,
    };
    return route.fulfill({ json: value });
  });
  await page.route('**/api/boards/*/ai-summary/result/source', (route) =>
    route.fulfill({
      json: {
        protocol: 'ai-summary-v1',
        boardId: aiBoard,
        revision: fixture.snapshot().revision,
        lifecycleGeneration: '0',
        freshnessConfirmationVersion: 1,
        currentSourceDigest: 'a'.repeat(64),
        generationId: fixture.snapshot().savedResult?.generationId,
        contentRevision: '1',
        sourceText: 'Existing saved summary',
        sourceFormat: 'plain_text',
        edited: false,
        editedAt: null,
      },
    }),
  );
  await page.goto('/myboards');
  await page
    .locator('.tile-actions')
    .getByRole('button', {
      name: language === 'ru' ? 'Действия' : 'Actions',
      exact: true,
    })
    .click();
  await page
    .getByRole('menuitem', {
      name: language === 'ru' ? 'ИИ-сводка' : 'AI Summary',
      exact: true,
    })
    .click();
  const dialog = page.locator('.ai-summary-dialog');
  await expect(dialog).toBeVisible();
  return { fixture, dialog };
}
async function tooltipBounds(page) {
  const tip = page.getByRole('tooltip', {
    name: /This board has no cards|На доске нет карточек/,
  });
  await expect(tip).toBeVisible();
  const bounds = await tip.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(8);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(
    page.viewportSize().width - 8,
  );
  expect(bounds.y).toBeGreaterThanOrEqual(8);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(
    page.viewportSize().height - 8,
  );
  expect(
    await tip.evaluate(
      (node) =>
        node.closest('dialog') === document.querySelector('.ai-summary-dialog'),
    ),
  ).toBe(true);
  return tip;
}
function noRequests(fixture) {
  expect(fixture.previews).toHaveLength(0);
  expect(fixture.mutations).toHaveLength(0);
  expect(fixture.errors).toEqual([]);
}
test('EN desktop empty create tooltip only; hover, keyboard, blur and Escape preserve modal and disabled request', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { fixture, dialog } = await setup(page);
  const trigger = dialog.locator('.ai-empty-request-hint');
  await expect(trigger).toHaveAttribute('aria-disabled', 'true');
  await expect(
    dialog.getByRole('button', { name: 'Create AI Summary', exact: true }),
  ).toHaveCount(1);
  expect(
    await trigger.locator('button').evaluate((node) => node.disabled),
  ).toBe(true);
  await expect(trigger).not.toHaveAttribute('title');
  await expect(trigger.locator('button')).not.toHaveAttribute('title');
  await expect(
    dialog
      .locator('p.hint')
      .filter({ hasText: 'This board has no cards to analyze.' }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole('link', { name: 'Configure in profile' }),
  ).toHaveCount(0);
  await trigger.hover();
  await tooltipBounds(page);
  await page.screenshot({
    path: test.info().outputPath('empty-create-en-hover.png'),
  });
  await page.mouse.move(0, 0);
  await expect(
    page.getByRole('tooltip', { name: 'This board has no cards to analyze.' }),
  ).toBeHidden();
  await dialog.locator('.modal-header button').focus();
  await page.keyboard.press('Tab');
  await expect(trigger).toBeFocused();
  await tooltipBounds(page);
  const described = await trigger.getAttribute('aria-describedby');
  expect(await page.locator(`[id="${described}"]`).textContent()).toBe(
    'This board has no cards to analyze.',
  );
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('tooltip', { name: 'This board has no cards to analyze.' }),
  ).toBeHidden();
  await expect(dialog).toBeVisible();
  await dialog.locator('.modal-header button').focus();
  await trigger.focus();
  await tooltipBounds(page);
  await dialog.locator('.modal-header button').focus();
  await expect(
    page.getByRole('tooltip', { name: 'This board has no cards to analyze.' }),
  ).toBeHidden();
  noRequests(fixture);
});
test('RU touch empty regenerate tooltip repeats after outside dismissal and fits390/320 inside native dialog', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 900 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    const { fixture, dialog } = await setup(page, {
      language: 'ru',
      saved: true,
    });
    const trigger = dialog.locator('.ai-empty-request-hint');
    await expect(
      dialog.getByRole('button', { name: 'Создать заново', exact: true }),
    ).toHaveCount(1);
    expect(
      await trigger.locator('button').evaluate((node) => node.disabled),
    ).toBe(true);
    await expect(
      dialog
        .locator('p.hint')
        .filter({ hasText: 'На доске нет карточек для анализа.' }),
    ).toHaveCount(0);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      const readingHeight = await dialog
        .locator('.ai-saved-scroll')
        .evaluate((node) => node.clientHeight);
      const box = await trigger.boundingBox();
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await tooltipBounds(page);
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await expect
        .poll(() =>
          dialog
            .locator('.ai-saved-scroll')
            .evaluate((node) => node.clientHeight),
        )
        .toBe(readingHeight);
      await page.screenshot({
        path: test.info().outputPath(`empty-regenerate-ru${width}-touch.png`),
      });
      const outside = await dialog.locator('.ai-board-name').boundingBox();
      await page.touchscreen.tap(
        outside.x + outside.width / 2,
        outside.y + outside.height / 2,
      );
      await expect(
        page.getByRole('tooltip', {
          name: 'На доске нет карточек для анализа.',
        }),
      ).toBeHidden();
    }
    const box = await trigger.boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tooltipBounds(page);
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('tooltip', { name: 'На доске нет карточек для анализа.' }),
    ).toBeHidden();
    await expect(dialog).toBeVisible();
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    noRequests(fixture);
  } finally {
    await context.close();
  }
});
test('ordinary route failure retains standalone explanation and profile guidance', async ({
  page,
}) => {
  const { fixture, dialog } = await setup(page, {
    reason: 'AI_ROUTE_UNAVAILABLE',
  });
  await expect(dialog.locator('.ai-empty-request-hint')).toHaveCount(0);
  await expect(
    dialog.getByRole('link', { name: 'Configure in profile', exact: true }),
  ).toBeVisible();
  await expect(
    dialog.locator('p.hint').filter({ hasText: 'Check the provider settings' }),
  ).toBeVisible();
  noRequests(fixture);
});
test('nonempty enabled request has no empty tooltip or wrapper', async ({
  page,
}) => {
  const { fixture, dialog } = await setup(page, { reason: null });
  await expect(dialog.locator('.ai-empty-request-hint')).toHaveCount(0);
  const button = dialog.getByRole('button', {
    name: 'Create AI Summary',
    exact: true,
  });
  await expect(button).toBeEnabled();
  await button.hover();
  await expect(
    page.getByRole('tooltip', { name: 'This board has no cards to analyze.' }),
  ).toHaveCount(0);
  noRequests(fixture);
});

test('saved empty summary keeps manual editing available at RU320 without generation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const { fixture, dialog } = await setup(page, {
    language: 'ru',
    saved: true,
  });
  await dialog
    .getByRole('button', { name: 'Редактировать ИИ-сводку', exact: true })
    .click();
  const editor = page.getByRole('textbox', {
    name: 'Редактируемая сводка',
    exact: true,
  });
  await expect(editor).toBeVisible();
  await editor.fill('Ручная редакция разрешена');
  await expect(
    dialog.getByRole('button', { name: 'Сохранить', exact: true }),
  ).toBeEnabled();
  expect(
    await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBe(0);
  noRequests(fixture);
});
