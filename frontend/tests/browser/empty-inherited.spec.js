import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard, openAiBoard } from './r16-ai-summary-fixture';

// Compiled Vue client; every API/Socket.IO request uses synthetic local state.
const sourceId = '33333333-3333-4333-8333-333333333333';
const series = {
  id: '55555555-5555-4555-8555-555555555555',
  name: 'UI series',
};
const sourceBoard = { id: sourceId, name: 'Earlier meeting', phase: 'closed' };
const task = (id, boardId, title) => ({
  id,
  boardId,
  title,
  sourceCardId: null,
  description: 'Saved description',
  status: 'open',
  assignee: null,
  assigneeId: null,
  dueDate: null,
  version: '1',
  capabilities: {
    canEditMetadata: true,
    canDelete: false,
    allowedStatuses: ['open'],
  },
});
const own = task(
  '77777777-7777-4777-8777-777777777777',
  aiBoard,
  'Current obligation',
);
const inherited = task(
  '88888888-8888-4888-8888-888888888888',
  sourceId,
  'Earlier obligation',
);
const dialog = (page) =>
  page.locator('dialog.action-items-dialog:not(.action-items-editor)');
const section = (page) => dialog(page).locator('.inherited-action-items');
const current = (page) => dialog(page).locator('.current-action-items');
const refresh = (page) => dialog(page).locator('.action-items-refresh');
const editor = (page) => page.locator('dialog.action-items-editor');

async function fixture(page, sample, options = {}) {
  const mock = await aiFixture(page, {
    ...sample,
    phase: 'discussion',
    series,
    actionItems: options.currentRows || [own],
  });
  let rows = options.rows || [],
    total = rows.length,
    pages = 1;
  let hold = Boolean(options.hold),
    release,
    fail = false,
    unknown = false;
  const reads = [],
    writes = [];
  const sourceTask = structuredClone(inherited);
  await page.route(
    /\/api\/boards\/[^/]+\/(?:series\/)?action-items(?:[/?]|$)/,
    async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
      if (request.method() === 'PATCH') {
        expect(path).toBe(
          `/api/boards/${sourceId}/action-items/${inherited.id}`,
        );
        writes.push(request.postDataJSON());
        if (unknown)
          return route.fulfill({
            status: 503,
            json: {
              ok: false,
              status: 'unknown',
              code: 'COMMIT_UNKNOWN',
              retryable: true,
              commandId: writes.at(-1).commandId,
            },
          });
        Object.assign(sourceTask, writes.at(-1).patch, { version: '2' });
        return route.fulfill({
          json: {
            ok: true,
            status: 'applied',
            commandId: writes.at(-1).commandId,
            result: { refs: { boardId: sourceId, actionItemId: inherited.id } },
            stream: null,
            needsSync: false,
            value: sourceTask,
          },
        });
      }
      expect(request.method()).toBe('GET');
      reads.push(path);
      const common = { today: '2026-11-30', timeZone: 'UTC' };
      if (path.endsWith('/series/action-items')) {
        if (hold)
          await new Promise((resolve) => {
            release = resolve;
          });
        if (fail)
          return route.fulfill({
            status: 503,
            json: { code: 'SERVICE_UNAVAILABLE' },
          });
        return route.fulfill({
          json: {
            ...common,
            series,
            items: rows.map((item) => ({ ...item, board: sourceBoard })),
            pagination: { total, page: 1, pages },
          },
        });
      }
      if (path.endsWith('/assignee-candidates'))
        return route.fulfill({ json: { candidates: [] } });
      if (path === `/api/boards/${sourceId}/action-items`)
        return route.fulfill({
          json: { ...common, board: sourceBoard, items: [sourceTask] },
        });
      const item = [own, sourceTask].find((item) =>
        path.endsWith(`/${item.id}`),
      );
      if (!item) throw Error(`Unexpected synthetic task read ${path}`);
      return route.fulfill({
        json: { ...common, actionItem: { ...item, sourceCard: null } },
      });
    },
  );
  return {
    ...mock,
    reads,
    writes,
    aggregateReads: () =>
      reads.filter((path) => path.endsWith('/series/action-items')).length,
    setRows(value, count = value.length, pageCount = 1) {
      rows = value;
      total = count;
      pages = pageCount;
    },
    fail(value) {
      fail = value;
    },
    unknown(value) {
      unknown = value;
    },
    hold() {
      hold = true;
    },
    release() {
      hold = false;
      release?.();
      release = null;
    },
  };
}
async function open(page, sample) {
  await openAiBoard(page);
  if (sample.width < 760) {
    await page.locator('.board-mobile-actions > button').click();
    await page.getByRole('menuitem', { name: /Задачи:|Action items:/ }).click();
  } else await page.locator('.action-items-trigger').click();
  await expect(dialog(page)).toBeVisible();
}
async function update(page) {
  await refresh(page).click();
  await expect(refresh(page)).toBeEnabled();
}

for (const sample of [
  { language: 'ru', theme: 'dark', width: 390 },
  { language: 'en', theme: 'light', width: 1440 },
]) {
  const label = `${sample.language}/${sample.theme}/${sample.width}`;
  test.describe(label, () => {
    test.beforeEach(async ({ page }) =>
      page.setViewportSize({ width: sample.width, height: 900 }),
    );

    test('empty inherited: mounted resource restores rows and removes empty section and divider', async ({
      page,
    }) => {
      const second = task(
        '99999999-9999-4999-8999-999999999999',
        aiBoard,
        'Second current obligation',
      );
      const mock = await fixture(page, sample, {
        hold: true,
        currentRows: [own, second],
      });
      await open(page, sample);
      await expect.poll(mock.aggregateReads).toBe(1);
      await expect(section(page)).toBeVisible();
      mock.release();
      await expect(section(page)).toHaveCount(0);
      await expect(current(page)).not.toHaveClass(
        /current-action-items-with-inherited/,
      );
      await expect(refresh(page)).toBeEnabled();
      const frame = current(page).locator(':scope > .action-item-group');
      await expect(frame).toHaveCSS('border-bottom-width', '1px');
      const list = frame.locator(':scope > .action-item-list');
      const rows = list.locator(':scope > li');
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toHaveCSS('border-bottom-width', '1px');
      await expect(rows.last()).toHaveCSS('border-bottom-width', '0px');
      await expect(rows.last()).toHaveCSS('padding-bottom', '2px');
      await expect(list).toHaveCSS('margin-bottom', '0px');
      await page.screenshot({
        path: test.info().outputPath('known-empty.png'),
      });
      mock.hold();
      mock.setRows([inherited]);
      await refresh(page).click();
      await expect.poll(mock.aggregateReads).toBe(2);
      await expect(refresh(page)).toBeDisabled();
      await expect(section(page)).toHaveCount(0);
      await expect(current(page)).not.toHaveClass(
        /current-action-items-with-inherited/,
      );
      mock.release();
      await expect(section(page).locator('.action-item-row')).toHaveText(
        /Earlier obligation/,
      );
      await expect(current(page)).toHaveClass(
        /current-action-items-with-inherited/,
      );
      await page.screenshot({
        path: test.info().outputPath('restored-nonempty.png'),
      });
      mock.setRows([], 1, 2);
      await update(page);
      await expect(section(page)).toBeVisible();
      await expect(section(page).locator('.pagination')).toBeVisible();
      mock.setRows([]);
      await update(page);
      await expect(section(page)).toHaveCount(0);
      await expect(current(page)).not.toHaveClass(
        /current-action-items-with-inherited/,
      );
      expect(mock.errors).toEqual([]);
      await page.keyboard.press('Escape');
      const sort = page.locator('.sort-dropdown [aria-haspopup="menu"]');
      await sort.click();
      const menu = page.locator('.sort-menu[role="menu"]');
      const options = menu.locator(':scope > button');
      const gaps = await options.evaluateAll((buttons) =>
        buttons
          .slice(1)
          .map(
            (button, index) =>
              button.getBoundingClientRect().top -
              buttons[index].getBoundingClientRect().bottom,
          ),
      );
      expect(gaps.length).toBeGreaterThan(0);
      for (const gap of gaps) expect(gap).toBeCloseTo(2, 1);
      await page.keyboard.press('Home');
      await expect(options.first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(options.nth(1)).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(sort).toBeFocused();
    });

    test('empty inherited: read error stays visible and top refresh retries from confirmed empty', async ({
      page,
    }) => {
      const mock = await fixture(page, sample);
      await open(page, sample);
      await expect(refresh(page)).toBeEnabled();
      await expect(section(page)).toHaveCount(0);
      mock.fail(true);
      await update(page);
      await expect(section(page).locator('.action-item-notice')).toBeVisible();
      await expect(current(page)).toHaveClass(
        /current-action-items-with-inherited/,
      );
      await expect(refresh(page)).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('read-error.png') });
      mock.fail(false);
      await update(page);
      await expect(section(page)).toHaveCount(0);
      await expect(current(page)).not.toHaveClass(
        /current-action-items-with-inherited/,
      );
      expect(mock.errors).toEqual([]);
    });

    test('empty inherited: current editor and pinned inherited dirty and unknown recovery survive empty aggregate', async ({
      page,
    }) => {
      const mock = await fixture(page, sample, { rows: [inherited] });
      await open(page, sample);
      const edit = (scope) =>
        scope.getByRole('button', {
          name: /^(Edit action item|Редактировать задачу)$/,
        });
      await current(page).locator('.action-item-row').click();
      await edit(current(page)).click();
      await expect(editor(page).locator('#action-item-title')).toHaveValue(
        own.title,
      );
      await page.keyboard.press('Escape');
      await expect(editor(page)).toHaveCount(0);
      await expect(current(page).locator('.action-item-row')).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      await section(page).locator('.action-item-row').click();
      await edit(section(page)).click();
      await editor(page)
        .locator('#action-item-title')
        .fill('Pinned inherited draft');
      const originalEditor = await editor(page).elementHandle();
      mock.setRows([]);
      const reads = mock.aggregateReads();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect.poll(mock.aggregateReads).toBeGreaterThan(reads);
      await expect(section(page)).toBeVisible();
      await expect(current(page)).toHaveClass(
        /current-action-items-with-inherited/,
      );
      await expect(editor(page).locator('#action-item-title')).toHaveValue(
        'Pinned inherited draft',
      );
      mock.unknown(true);
      await editor(page)
        .getByRole('button', { name: /^(Save|Сохранить)$/ })
        .click();
      await expect(editor(page)).toContainText(
        sample.language === 'ru' ? 'Повторить сохранение' : 'Retry save',
      );
      expect(mock.writes.length).toBeGreaterThan(0);
      // boardApi may automatically retry an unknown outcome. Every delivery
      // must preserve the same command, expected version and complete payload.
      expect(
        new Set(mock.writes.map((body) => JSON.stringify(body))).size,
      ).toBe(1);
      expect(mock.writes[0].patch.title).toBe('Pinned inherited draft');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(section(page)).toBeVisible();
      await expect(editor(page).locator('#action-item-title')).toHaveValue(
        'Pinned inherited draft',
      );
      await expect(section(page).locator('.action-item-row')).toHaveCount(1);
      expect(
        await editor(page).evaluate(
          (node, original) => node === original,
          originalEditor,
        ),
      ).toBe(true);
      mock.unknown(false);
      await editor(page)
        .getByRole('button', { name: /^(Retry save|Повторить сохранение)$/ })
        .click();
      await expect(editor(page)).toHaveCount(0);
      await expect(section(page)).toHaveCount(0);
      await expect(current(page)).not.toHaveClass(
        /current-action-items-with-inherited/,
      );
      await expect(refresh(page)).toBeEnabled();
      expect(
        new Set(mock.writes.map((body) => JSON.stringify(body))).size,
      ).toBe(1);
      expect(mock.errors).toEqual([]);
    });
  });
}
