import { test, expect } from '@playwright/test';
import { aiFixture } from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
const paragraph = (text) => ({
  type: 'paragraph',
  runs: [{ type: 'text', text }],
});
const document = {
  version: 'summary-document-v1',
  blocks: [
    'Что помогало',
    'Что мешало',
    'Договорённости',
    'Следующие шаги',
  ].flatMap((title) => [
    { type: 'heading', level: 1, runs: [{ type: 'text', text: title }] },
    paragraph('Синтетическое обсуждение команды. '.repeat(12)),
    {
      type: 'list',
      ordered: false,
      start: 1,
      items: [
        {
          blocks: [
            {
              type: 'paragraph',
              runs: [
                { type: 'strong', text: 'Совместная проверка' },
                { type: 'text', text: ' помогала находить вопросы раньше.' },
              ],
            },
          ],
        },
        {
          blocks: [
            paragraph(
              'Разделять крупные изменения и обсуждать результат вместе. '.repeat(
                4,
              ),
            ),
          ],
        },
      ],
    },
  ]),
};
async function fixture(page, options = {}) {
  const mock = await aiFixture(page, options);
  await page.route('**/api/boards/*/ai-summary', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const snapshot = mock.snapshot();
    snapshot.savedResult = {
      ...snapshot.savedResult,
      text: options.short
        ? 'Короткая сводка. <strong>Буквальный текст</strong>'
        : 'Legacy fallback text',
      ...(options.short ? {} : { contentFormat: 'markdown', document }),
      ...(options.role === 'readonly'
        ? {}
        : {
            provider: 'openai-compatible',
            model: 'synthetic-model-with-a-long-name-'.repeat(
              options.low ? 7 : 2,
            ),
          }),
    };
    return route.fulfill({ json: snapshot });
  });
  await page.goto('/myboards');
  const actions = page.locator('.tile-actions').getByRole('button', {
    name: options.language === 'en' ? 'Actions' : 'Действия',
    exact: true,
  });
  await actions.scrollIntoViewIfNeeded();
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => {})),
    );
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
  await actions.click();
  const summary = page.getByRole('menuitem', {
    name: options.language === 'en' ? 'AI Summary' : 'ИИ-сводка',
    exact: true,
  });
  await expect(summary).toBeVisible();
  await summary.evaluate((node) => node.focus({ preventScroll: true }));
  await page.keyboard.press('Enter');
  await expect(page.locator('.ai-summary-dialog')).toBeVisible();
  return mock;
}
const touchTest = test.extend({ hasTouch: true });
for (const [language, width, theme] of [
  ['ru', 1440, 'light'],
  ['en', 390, 'dark'],
  ['ru', 390, 'light'],
]) {
  const viewerTest = width === 390 ? touchTest : test;
  const scenario = `saved viewer bounds long Markdown and keeps controls visible at ${width}/${theme}`;
  viewerTest(scenario, async ({ page }) => {
    await page.setViewportSize({ width, height: 960 });
    const mock = await fixture(page, { language, theme });
    const ru = language === 'ru',
      dialog = page.locator('.ai-summary-dialog');
    const text = dialog.getByRole('region', {
      name: ru ? 'Текст сохранённой сводки' : 'Saved summary text',
      exact: true,
    });
    await expect(dialog).toHaveClass(/ai-saved-viewer/);
    await expect(
      dialog.locator(
        '.ai-result-heading, .ai-viewer-tools, .ai-previous-result',
      ),
    ).toHaveCount(0);
    await expect(
      dialog.getByRole('button', {
        name: ru ? 'Экспорт' : 'Export',
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(dialog.locator('.ai-saved-metadata')).toContainText(
      'synthetic-model',
    );
    await expect(text.locator('h4')).toHaveCount(4);
    await expect(text.locator('strong')).toHaveCount(4);
    await expect(text.locator('ul')).toHaveCount(4);
    await expect(dialog.locator('.ai-saved-more')).toBeVisible();
    expect(
      await dialog
        .locator('.ai-saved-more')
        .evaluate((node) => getComputedStyle(node).pointerEvents),
    ).toBe('none');
    const actions = dialog.locator('.ai-viewer-actions');
    const metadata = await dialog.locator('.ai-saved-metadata').boundingBox();
    const footer = await actions.boundingBox();
    await text.focus();
    await page.keyboard.press('PageDown');
    await expect
      .poll(() => text.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(0);
    expect((await actions.boundingBox()).y).toBe(footer.y);
    expect((await dialog.locator('.ai-saved-metadata').boundingBox()).y).toBe(
      metadata.y,
    );
    await text.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(dialog.locator('.ai-saved-more')).toHaveCount(0);
    const boxes = await dialog.evaluate((node) => {
      const panel = node.getBoundingClientRect(),
        footer = node
          .querySelector('.ai-viewer-actions')
          .getBoundingClientRect();
      return {
        bottom: panel.bottom,
        top: panel.top,
        footerBottom: footer.bottom,
        overflow: node.scrollWidth - node.clientWidth,
      };
    });
    expect(boxes.top).toBeGreaterThanOrEqual(0);
    expect(boxes.bottom).toBeLessThanOrEqual(960);
    expect(boxes.footerBottom).toBeLessThanOrEqual(boxes.bottom);
    expect(boxes.overflow).toBe(0);
    const buttons = await actions.locator('button').all();
    const first = await buttons[0].boundingBox();
    const second = await buttons[1].boundingBox();
    expect(first.y).toBe(second.y);
    expect(first.x + first.width).toBeLessThanOrEqual(second.x);
    if (width === 390)
      for (const button of buttons)
        expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await dialog.screenshot({
      path: test.info().outputPath(`saved-viewer-${width}-${theme}.png`),
      animations: 'disabled',
    });
    if (width === 390) {
      await page.setViewportSize({ width: 320, height: 960 });
      await expect
        .poll(() =>
          dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
        )
        .toBe(0);
      const panel = await dialog.boundingBox();
      for (const button of buttons) {
        const box = await button.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(panel.x);
        expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
      }
      await dialog.screenshot({
        path: test.info().outputPath(`saved-viewer-320-${theme}.png`),
        animations: 'disabled',
      });
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(
      page.locator('.tile-actions').getByRole('button', {
        name: ru ? 'Действия' : 'Actions',
        exact: true,
      }),
    ).toBeFocused();
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });
}

test('saved viewer keeps short legacy text literal without a scroll hint or owner controls for readers', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const mock = await fixture(page, {
    role: 'readonly',
    short: true,
    theme: 'dark',
  });
  const dialog = page.locator('.ai-summary-dialog');
  await expect(dialog.locator('.ai-summary-text')).toHaveText(
    'Короткая сводка. <strong>Буквальный текст</strong>',
  );
  await expect(dialog.locator('.ai-summary-text strong')).toHaveCount(0);
  await expect(
    dialog.locator('.ai-viewer-actions, .ai-saved-more'),
  ).toHaveCount(0);
  await expect(dialog.locator('.ai-saved-metadata')).toBeVisible();
  expect(
    await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  expect(mock.errors).toEqual([]);
});

test('saved viewer preserves previous stale result and job cancellation with a low-screen fallback', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 460 });
  const mock = await fixture(page, {
    active: 'queued',
    savedState: 'stale',
    low: true,
  });
  const dialog = page.locator('.ai-summary-dialog');
  await expect(dialog).toHaveClass(/ai-saved-compact/);
  await expect(dialog.locator('.ai-previous-result')).toHaveText(
    'Предыдущая сводка',
  );
  await expect(dialog).toContainText(
    'С момента создания сводки данные на доске изменились. Устаревшая версия не будет включена в экспорт.',
  );
  await expect(
    dialog.getByRole('button', { name: 'Отменить запрос', exact: true }),
  ).toBeAttached();
  await expect(dialog.locator('.ai-delete-result')).toBeDisabled();
  await expect(dialog.locator('.ai-result-heading')).toHaveCount(0);
  await dialog.locator('.ai-viewer-actions').scrollIntoViewIfNeeded();
  expect(
    await dialog.evaluate(
      (node) =>
        node.scrollHeight > node.clientHeight &&
        node.scrollWidth <= node.clientWidth,
    ),
  ).toBe(true);
  await expect(dialog.locator('.ai-saved-scroll')).toHaveAttribute(
    'tabindex',
    '0',
  );
  expect(mock.mutations).toEqual([]);
  expect(mock.errors).toEqual([]);
});
