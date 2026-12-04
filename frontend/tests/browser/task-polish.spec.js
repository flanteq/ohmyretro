import { test, expect } from '@playwright/test';
import {
  aiFixture,
  aiActor,
  aiBoard,
  openAiBoard,
} from './r16-ai-summary-fixture';

// The compiled Vue client with synthetic API/Socket.IO; no database or provider.
const rootId = '66666666-6666-4666-8666-666666666666';
const childId = '77777777-7777-4777-8777-777777777777';
const otherId = '88888888-8888-4888-8888-888888888888';
const series = {
  id: '99999999-9999-4999-8999-999999999999',
  name: 'UI series',
};
const card = (id, text, parent = null) => ({
  id,
  text,
  parent,
  author: aiActor,
  column: 'ideas',
  likes: [],
  created_at: '2026-11-26T08:00:00.000Z',
});
const tasks = [rootId, childId].map((sourceCardId, index) => ({
  id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
  boardId: aiBoard,
  sourceCardId,
  title: index ? 'Child obligation' : 'Root obligation',
  description: 'Saved task description',
  assigneeId: null,
  assignee: null,
  dueDate: null,
  status: 'open',
  version: '1',
  capabilities: {
    canEditMetadata: true,
    canDelete: false,
    allowedStatuses: ['open'],
  },
}));
const list = (page) =>
  page.locator('dialog.action-items-dialog:not(.action-items-editor)');
const node = (page, id) => page.locator(`.columns [data-card-id="${id}"]`);

async function fixture(page, sample, withSeries = true) {
  const mock = await aiFixture(page, {
    ...sample,
    phase: 'discussion',
    actionItems: tasks,
    series: withSeries ? series : undefined,
    cards: [
      card(rootId, 'Root source'),
      card(childId, 'Child source', rootId),
      card(otherId, 'Unrelated source'),
    ],
  });
  const reads = [];
  let hold = false,
    release;
  await page.route(
    /\/api\/boards\/[^/]+\/(?:series\/)?action-items(?:[/?]|$)/,
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      expect(route.request().method()).toBe('GET');
      reads.push(path);
      if (path.endsWith('/series/action-items')) {
        if (hold)
          await new Promise((resolve) => {
            release = resolve;
          });
        return route.fulfill({
          json: {
            series,
            items: [],
            today: '2026-11-30',
            pagination: { total: 0, page: 1, pages: 1 },
          },
        });
      }
      const item = tasks.find((item) => path.endsWith(`/${item.id}`));
      if (!item) throw Error(`Unexpected task read ${path}`);
      return route.fulfill({ json: { actionItem: item, today: '2026-11-30' } });
    },
  );
  return {
    ...mock,
    reads,
    hold: () => {
      hold = true;
    },
    release: () => {
      hold = false;
      release?.();
    },
  };
}

for (const sample of [
  { language: 'ru', theme: 'dark', width: 390 },
  { language: 'en', theme: 'light', width: 1440 },
]) {
  const { width, language, theme } = sample;
  test(`task source uses search navigation and header refresh ${language}/${theme}/${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const mock = await fixture(page, sample);
    await openAiBoard(page);
    const trigger = page.locator('.action-items-trigger');
    await expect(node(page, childId)).toHaveCount(0);
    for (const [index, targetId] of [rootId, childId].entries()) {
      if (width < 761) {
        await page.locator('.board-mobile-actions > button').click();
        await page.getByRole('menuitem', { name: /^Задачи:/ }).click();
      } else await trigger.click();
      const dialog = list(page);
      await dialog
        .locator('.action-item-row')
        .filter({ hasText: tasks[index].title })
        .click();
      const refresh = dialog.locator('.action-items-refresh');
      await expect(refresh).toBeEnabled();
      const details = dialog.locator('.action-item-detail');
      await expect(details).toHaveCSS('padding-top', '4px');
      await expect(details).toHaveCSS('padding-bottom', '12px');
      await expect(details.locator('.action-item-source')).toHaveCSS(
        'padding-top',
        '6px',
      );
      await expect(
        dialog.locator('.inherited-action-items button'),
      ).toHaveCount(0);
      if (!index) {
        const heading = dialog.locator(
          '.current-action-items > .action-items-section-heading',
        );
        const geometry = await heading.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          return [...el.querySelectorAll('button')].map((button) => {
            const box = button.getBoundingClientRect();
            return {
              left: box.left - bounds.left,
              right: box.right - bounds.right,
              width: box.width,
            };
          });
        });
        expect(geometry).toHaveLength(2);
        for (const box of geometry) {
          expect(box.left).toBeGreaterThanOrEqual(-1);
          expect(box.right).toBeLessThanOrEqual(1);
          expect(box.width).toBeGreaterThanOrEqual(32);
        }
        await page.screenshot({
          path: test.info().outputPath('task-header.png'),
        });
        const before = mock.reads.length;
        const syncs = mock.commands.filter((p) =>
          ['board:join', 'board:sync'].includes(p.event),
        ).length;
        mock.hold();
        await refresh.click();
        await expect(refresh).toBeDisabled();
        await refresh.evaluate((button) => button.click());
        await expect.poll(() => mock.reads.length).toBe(before + 2);
        mock.release();
        await expect(refresh).toBeEnabled();
        expect(
          mock.commands.filter((p) =>
            ['board:join', 'board:sync'].includes(p.event),
          ),
        ).toHaveLength(syncs);
        expect(
          mock.reads.filter(
            (path) => path === `/api/boards/${aiBoard}/action-items`,
          ),
        ).toHaveLength(0);
      }
      await dialog.locator('button.action-item-source-text').click();
      await expect(dialog).toHaveCount(0);
      await expect(node(page, targetId)).toBeFocused();
      await expect(node(page, targetId)).toHaveClass(/is-search-target/);
      await expect(node(page, otherId)).toHaveCSS('opacity', '0.45');
      if (index) {
        await expect(node(page, rootId)).toHaveClass(/is-search-ancestor/);
        await expect(node(page, rootId)).toHaveCSS('opacity', '1');
      }
      await page.waitForTimeout(250);
      await expect(node(page, targetId)).toBeFocused();
      const bounds = await node(page, targetId).boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: test.info().outputPath(`source-${index}.png`),
      });
      await node(page, otherId).click();
      await expect(page.locator('.has-search-selection')).toHaveCount(0);
      await expect(node(page, otherId)).toHaveCSS('opacity', '1');
    }
    for (const [term, targetId] of [
      ['Root source', rootId],
      ['Child source', childId],
    ]) {
      await page.locator('.board-search-trigger').click();
      await page.getByRole('searchbox').fill(term);
      await page.locator('.board-search-result').click();
      await expect(node(page, targetId)).toBeFocused();
      await expect(node(page, otherId)).toHaveCSS('opacity', '0.45');
      await node(page, otherId).click();
      await expect(page.locator('.has-search-selection')).toHaveCount(0);
    }
    expect(mock.errors).toEqual([]);
  });
}

test('ordinary on-board task list keeps live rows without a new refresh control', async ({
  page,
}) => {
  const mock = await fixture(page, {}, false);
  await openAiBoard(page);
  await page.locator('.action-items-trigger').click();
  await expect(list(page).locator('.action-items-refresh')).toHaveCount(0);
  await expect(list(page).locator('.action-item-row')).toHaveCount(2);
  expect(mock.errors).toEqual([]);
});
