import { test, expect } from '@playwright/test';
import { aiFixture } from './r16-ai-summary-fixture';

async function openDropdown(page, trigger) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await trigger.click();
}
for (const [language, width, theme] of [
  ['ru', 1440, 'light'],
  ['en', 390, 'dark'],
])
  test(`AI summary presence filter sends server queries and resets cleanly at ${width}/${theme}`, async ({
    page,
  }) => {
    const options = { language, theme, tiles: 2 };
    const summaryTitle = language === 'ru' ? 'ИИ-сводка' : 'AI Summary';
    const mock = await aiFixture(page, options);
    const initial = page.waitForRequest(
      (r) => new URL(r.url()).pathname === '/api/boards/my',
    );
    await page.setViewportSize({ width, height: 1100 });
    await page.goto('/myboards');
    expect(new URL((await initial).url()).searchParams.has('aiSummary')).toBe(
      false,
    );
    await page
      .getByRole('button', {
        name: language === 'ru' ? 'Доп. фильтры' : 'More filters',
        exact: true,
      })
      .click();
    const trigger = page.locator('.myboards-ai-summary-filter .choice-trigger');
    await expect(trigger).toHaveAccessibleName(
      `${summaryTitle}: ${language === 'ru' ? 'Неважно' : 'Any'}`,
    );
    for (const [value, label, count] of [
      ['any', language === 'ru' ? 'Есть' : 'Available', 1],
      ['none', language === 'ru' ? 'Нет' : 'None', 2],
    ]) {
      options.tiles = count;
      await openDropdown(page, trigger);
      await expect(page.getByRole('menuitemradio')).toHaveCount(3);
      const read = page.waitForRequest(
        (r) =>
          new URL(r.url()).pathname === '/api/boards/my' &&
          new URL(r.url()).searchParams.get('aiSummary') === value,
      );
      const option = page.getByRole('menuitemradio', {
        name: label,
        exact: true,
      });
      if (width < 540) {
        await option.evaluate((node) => node.focus({ preventScroll: true }));
        await page.keyboard.press('Enter');
      } else await option.click();
      await expect(trigger).toHaveAccessibleName(`${summaryTitle}: ${label}`);
      const query = new URL((await read).url()).searchParams;
      expect(query.get('page')).toBe('1');
      expect(query.get('view')).toBe('all');
      await expect(page.locator('.myboards-title-row .count')).toHaveText(
        `${language === 'ru' ? 'Найдено' : 'Found'} ${count}`,
      );
      await expect(
        page.getByRole('button', {
          name: `${language === 'ru' ? 'Убрать фильтр' : 'Remove filter'}: ${summaryTitle}: ${label}`,
          exact: true,
        }),
      ).toBeVisible();
    }
    const reset = page.waitForRequest(
      (r) =>
        new URL(r.url()).pathname === '/api/boards/my' &&
        !new URL(r.url()).searchParams.has('aiSummary'),
    );
    await page
      .getByRole('button', {
        name: `${language === 'ru' ? 'Убрать фильтр' : 'Remove filter'}: ${summaryTitle}: ${language === 'ru' ? 'Нет' : 'None'}`,
        exact: true,
      })
      .click();
    await reset;
    await expect(trigger).toHaveAccessibleName(
      `${summaryTitle}: ${language === 'ru' ? 'Неважно' : 'Any'}`,
    );
    await openDropdown(page, trigger);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`ai-filter-${width}-${theme}.png`),
      animations: 'disabled',
    });
    expect(mock.errors).toEqual([]);
  });

test('AI summary presence filter stays hidden when AI features are disabled', async ({
  page,
}) => {
  await aiFixture(page, { enabled: false });
  await page.goto('/myboards');
  await page.getByRole('button', { name: 'Доп. фильтры', exact: true }).click();
  await expect(page.locator('.myboards-ai-summary-filter')).toHaveCount(0);
});
