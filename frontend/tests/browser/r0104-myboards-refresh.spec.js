import { expect, test } from '@playwright/test';
import { aiBoard, aiFixture, openAiViewer } from './r16-ai-summary-fixture';

const listPath = (url) => url.pathname === '/api/boards/my';
const summaryPath = (url) =>
  url.pathname === `/api/boards/${aiBoard}/ai-summary`;

for (const scenario of [
  'summary first',
  'list first',
  'list error',
  'same generation',
  'quiet only',
]) {
  test(`My Boards refresh with an open summary: ${scenario}`, async ({
    page,
  }) => {
    const fixture = await aiFixture(page, { language: 'en' });
    const initial = page.waitForResponse((response) =>
      listPath(new URL(response.url())),
    );
    await page.goto('/myboards');
    const list = await (await initial).json();
    const column = list.columns[0];
    column.pagination = { page: 1, total: 15, pages: 2 };
    const refresh = page.locator('.myboards-refresh');
    const actions = page.locator(`[data-board-actions="${aiBoard}"] > button`);
    const next = page.locator('.myboards-pagination > button').last();
    const jump = page.locator('.myboards-pagination input');
    const dialog = page.locator('.ai-summary-dialog');
    let active = false;
    const pendingList = Promise.withResolvers();
    const pendingSummary = Promise.withResolvers();
    const seenList = Promise.withResolvers();
    const seenSummary = Promise.withResolvers();
    const generation = () =>
      active && scenario !== 'same generation' ? '2' : '0';
    await page.route(listPath, async (route) => {
      if (active) {
        seenList.resolve();
        await pendingList.promise;
        if (scenario === 'list error')
          return route.fulfill({
            status: 503,
            json: { code: 'NETWORK_ERROR' },
          });
      }
      column.boards[0].lifecycleGeneration = generation();
      return route.fulfill({ json: list });
    });
    await page.route(summaryPath, async (route) => {
      if (active) {
        seenSummary.resolve();
        await pendingSummary.promise;
      }
      const snapshot = fixture.snapshot();
      snapshot.lifecycleGeneration = generation();
      snapshot.savedResult.text = active
        ? 'Refreshed summary'
        : 'Initial summary';
      return route.fulfill({ json: snapshot });
    });
    await refresh.click();
    await expect(jump).toBeEnabled();
    if (scenario === 'quiet only') {
      active = true;
      await openAiViewer(page);
    } else {
      await openAiViewer(page);
      await expect(dialog.locator('.ai-saved-scroll')).toContainText(
        'Initial summary',
      );
      active = true;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await seenList.promise;
      await expect(refresh).toBeDisabled();
    }
    await seenSummary.promise;
    if (scenario === 'list first') {
      pendingList.resolve();
      await expect(dialog).toBeHidden();
      pendingSummary.resolve();
    } else {
      pendingSummary.resolve();
      await expect(dialog.locator('.ai-saved-scroll')).toContainText(
        'Refreshed summary',
      );
      await seenList.promise;
      if (scenario === 'quiet only') await expect(refresh).toBeEnabled();
      else await expect(refresh).toBeDisabled();
      pendingList.resolve();
    }
    for (const control of [refresh, actions, next, jump])
      await expect(control).toBeEnabled();
    if (scenario === 'same generation' || scenario === 'list error') {
      if (scenario === 'list error')
        await expect(page.locator('.toast-error')).toBeVisible();
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
    }
    await expect(dialog).toBeHidden();
    await expect(actions).toBeFocused();
    expect(fixture.errors).toEqual([]);
  });
}
