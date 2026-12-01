import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
const previousBoard = '99999999-9999-4999-8999-999999999999';
const series = {
  id: '77777777-7777-4777-8777-777777777777',
  name: 'Platform — ' + 'Long series title '.repeat(5),
};
async function fixture(page, options) {
  const mock = await aiFixture(page, { ...options, series, enabled: false });
  await page.route('**/api/boards/trash?*', (route) =>
    route.fulfill({
      json: { items: [], pagination: { total: 0, page: 1, pages: 1 } },
    }),
  );
  const reads = [],
    held = [];
  let hold = true,
    fail = false,
    paged = true;
  await page.route('**/api/boards/*/series/history?*', async (route) => {
    const number = Number(
      new URL(route.request().url()).searchParams.get('page'),
    );
    reads.push(number);
    if (hold) await new Promise((resolve) => held.push(resolve));
    if (fail) {
      fail = false;
      return route.fulfill({
        status: 500,
        json: { message: 'INTERNAL_ERROR' },
      });
    }
    await route.fulfill({
      json: {
        series,
        items:
          number === 1
            ? [
                {
                  id: aiBoard,
                  name: 'Current synthetic meeting',
                  phase: 'discussion',
                  createdAt: '2026-11-30T10:00:00Z',
                },
                {
                  id: previousBoard,
                  name: 'Previous synthetic meeting',
                  phase: 'closed',
                  createdAt: '2026-11-23T10:00:00Z',
                },
              ]
            : [
                {
                  id: previousBoard,
                  name: 'Earlier synthetic meeting',
                  phase: 'closed',
                  createdAt: '2026-11-16T10:00:00Z',
                },
              ],
        pagination: {
          total: paged ? 3 : 2,
          page: number,
          pages: paged ? 2 : 1,
        },
      },
    });
  });
  return {
    mock,
    reads,
    release() {
      hold = false;
      held.splice(0).forEach((resolve) => resolve());
    },
    hold() {
      hold = true;
    },
    fail() {
      fail = true;
    },
    singlePage() {
      paged = false;
    },
  };
}
for (const sample of [
  {
    language: 'en',
    theme: 'light',
    width: 1440,
    title: 'Series meetings',
    seriesLabel: 'Series',
    refresh: 'Refresh',
    current: 'Current meeting',
    unavailable: 'Could not load data',
    close: 'Close',
    next: 'Continue',
    back: 'Back',
  },
  {
    language: 'ru',
    theme: 'dark',
    width: 390,
    title: 'Встречи серии',
    seriesLabel: 'Серия',
    refresh: 'Обновить',
    current: 'Текущая встреча',
    unavailable: 'Не удалось загрузить данные',
    close: 'Закрыть',
    next: 'Продолжить',
    back: 'Назад',
  },
]) {
  test(`series history stable header refresh ${sample.language}/${sample.theme}/${sample.width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: sample.width, height: 1000 });
    const state = await fixture(page, sample);
    await page.goto('/myboards');
    const trigger = page.locator('.board-tile .series-link');
    await trigger.click();
    const dialog = page.getByRole('dialog', {
      name: sample.title,
      exact: true,
    });
    const refresh = dialog.getByRole('button', {
      name: sample.refresh,
      exact: true,
    });
    const rows = dialog.locator('.series-history-list > li');
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(
      sample.title,
    );
    await expect(refresh).toHaveClass(/button secondary/);
    await expect(refresh.locator('.lucide-refresh-cw')).toBeVisible();
    await expect(refresh).toBeDisabled();
    await expect(dialog.locator('.series-history-footer')).toHaveCount(0);
    state.release();
    await expect(rows).toHaveCount(2);
    await expect(dialog.locator('.series-history-name')).toHaveText(
      `${sample.seriesLabel}: ${series.name.trim()}`,
    );
    await expect(dialog.locator('.history-current')).toHaveText(sample.current);
    const currentBadge = dialog.locator('.history-current');
    const phaseBadge = currentBadge
      .locator('..')
      .locator('.phase-label')
      .first();
    const badgeStyles = await Promise.all(
      [phaseBadge, currentBadge].map((badge) =>
        badge.evaluate((node) => {
          const style = getComputedStyle(node);
          return {
            height: node.getBoundingClientRect().height,
            padding: style.padding,
            border: style.borderTopWidth,
            background: style.backgroundColor,
            color: style.color,
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
          };
        }),
      ),
    );
    expect(badgeStyles[1]).toEqual(badgeStyles[0]);
    expect(badgeStyles[1].border).toBe('0px');
    await expect(refresh).toBeEnabled();
    await expect(dialog.locator('.series-history-name')).toHaveCSS(
      'font-size',
      '15px',
    );
    await expect(dialog.locator('.series-history-name')).toHaveCSS(
      'font-weight',
      '500',
    );
    await expect(dialog.locator('.series-history-name')).toHaveCSS(
      'margin-top',
      '0px',
    );
    if (sample.width > 600) {
      const nameBox = await dialog
        .locator('.series-history-name')
        .boundingBox();
      const refreshBox = await refresh.boundingBox();
      expect(
        Math.abs(
          nameBox.y + nameBox.height / 2 - refreshBox.y - refreshBox.height / 2,
        ),
      ).toBeLessThanOrEqual(1);
    }
    const firstTop = (await rows.first().boundingBox()).y;
    await rows.first().evaluate((node) => {
      window.seriesFirstRow = node;
    });
    state.hold();
    await refresh.focus();
    await page.keyboard.press('Enter');
    await expect(refresh).toBeDisabled();
    await expect(rows).toHaveCount(2);
    expect(
      Math.abs((await rows.first().boundingBox()).y - firstTop),
    ).toBeLessThanOrEqual(0.5);
    expect(
      await rows.first().evaluate((node) => node === window.seriesFirstRow),
    ).toBe(true);
    state.release();
    await expect(refresh).toBeEnabled();
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(
      sample.title,
    );
    await expect(
      dialog.locator('.series-history-footer .text-button'),
    ).toHaveCount(0);
    await expect(dialog.locator('.series-history-footer')).toHaveCSS(
      'border-top-width',
      '0px',
    );
    await page.screenshot({
      path: test.info().outputPath('series-header.png'),
      animations: 'disabled',
    });
    state.fail();
    await refresh.click();
    await expect(dialog.getByRole('status')).toContainText(sample.unavailable);
    await expect(rows).toHaveCount(2);
    await refresh.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await expect(rows).toHaveCount(2);
    await dialog
      .getByRole('button', { name: sample.next, exact: true })
      .click();
    await expect(rows).toHaveCount(1);
    await expect(dialog.locator('.pagination')).toContainText('2 / 2');
    await dialog
      .getByRole('button', { name: sample.back, exact: true })
      .click();
    await expect(rows).toHaveCount(2);
    expect(state.reads).toContain(2);
    state.singlePage();
    await refresh.click();
    await expect(dialog.locator('.series-history-footer')).toHaveCount(0);
    if (sample.width === 390)
      await page.setViewportSize({ width: 320, height: 1000 });
    for (const target of [
      refresh,
      dialog.locator('.series-history-name'),
      dialog.locator('.modal-header'),
    ]) {
      const box = await target.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
    }
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await page.mouse.click(2, 2);
    await expect(dialog).toBeVisible();
    await refresh.focus();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(state.mock.errors).toEqual([]);
  });
}
