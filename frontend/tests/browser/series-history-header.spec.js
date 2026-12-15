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
  await page.route('**/api/ui', (route) =>
    route.fulfill({ json: { providers: {}, aiAnalyticsAvailable: true } }),
  );
  await page.route('**/api/preferences/ai-profile-sharing', (route) =>
    route.fulfill({
      json: { pendingIncomingCount: 0, incoming: [], outgoing: [] },
    }),
  );
  await page.route('**/api/boards/series/mine', (route) =>
    route.fulfill({
      json: {
        series: [{ ...series, boardId: aiBoard, accessibleMeetingCount: 3 }],
      },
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
    refresh: 'Refresh',
    selected: 'Selected meeting',
    count: '3 meetings',
    analytics: 'Analytics',
    unavailable: 'Could not load data',
    close: 'Close',
    next: 'Next page',
    back: 'Previous page',
  },
  {
    language: 'ru',
    theme: 'dark',
    width: 390,
    title: 'Встречи серии',
    refresh: 'Обновить',
    selected: 'Выбранная встреча',
    count: '3 встречи',
    analytics: 'Аналитика',
    unavailable: 'Не удалось загрузить данные',
    close: 'Закрыть',
    next: 'Следующая страница',
    back: 'Предыдущая страница',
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
      series.name.trim(),
    );
    await expect(dialog.locator('.series-history-count')).toHaveText(
      sample.count,
    );
    await expect(dialog.locator('.history-current')).toHaveText(
      sample.selected,
    );
    await expect(rows.first()).toHaveAttribute('aria-current', 'true');
    await expect(rows.first().getByRole('link')).toHaveAttribute(
      'href',
      '/board/' + aiBoard,
    );
    await expect(rows.nth(1).getByRole('link')).toHaveAttribute(
      'href',
      '/board/' + previousBoard,
    );
    const analytics = dialog.getByRole('link', {
      name: sample.analytics,
      exact: true,
    });
    await expect(analytics.locator('svg')).toBeVisible();
    await expect(analytics).toHaveAttribute('href', '/my-series/' + series.id);
    await expect(refresh).toBeEnabled();
    await expect(dialog.locator('.series-history-name')).toHaveCSS(
      'font-size',
      sample.width > 610 ? '15px' : '14px',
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
      const caption = await dialog
        .locator('.series-history-caption')
        .boundingBox();
      const analyticsBox = await analytics.boundingBox();
      const refreshBox = await refresh.boundingBox();
      for (const button of [analyticsBox, refreshBox])
        expect(
          Math.abs(
            caption.y + caption.height / 2 - button.y - button.height / 2,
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
