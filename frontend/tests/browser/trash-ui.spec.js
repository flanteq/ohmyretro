import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';
test.use({ trace: 'off' });
const boardId = (n) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`;
async function fixture(page, options = {}) {
  const base = await aiFixture(page, {
    enabled: false,
    result: false,
    language: 'en',
    ...options,
  });
  let rows = Array.from({ length: options.count ?? 13 }, (_, n) => ({
    id: boardId(n),
    name:
      n === 0
        ? 'A very long retrospective name that wraps safely on a narrow screen '.repeat(
            2,
          )
        : `Deleted retrospective ${n + 1}`,
    phase: n % 2 ? 'discussion' : 'closed',
    lifecycleGeneration: '1',
    revision: '3',
    trashedAt: '2026-11-27T08:00:00.000Z',
    purgeAfter: '2026-12-11T08:00:00.000Z',
    canRestore: n !== 1,
  }));
  const commands = [],
    reads = [],
    receipts = new Map();
  let normalReads = 0,
    effects = 0,
    holdRead = false,
    releaseRead,
    pendingBoardRead;
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (path === '/api/boards/my') {
      normalReads++;
      await pendingBoardRead;
      return route.fallback();
    }
    if (path === '/api/boards/trash' && request.method() === 'GET') {
      const pages = Math.max(1, Math.ceil(rows.length / 12)),
        pageNumber = Math.min(pages, Number(url.searchParams.get('page')) || 1);
      reads.push(pageNumber);
      const json = {
        items: rows.slice((pageNumber - 1) * 12, pageNumber * 12),
        pagination: { total: rows.length, pages, page: pageNumber },
      };
      if (holdRead) {
        holdRead = false;
        await new Promise((resolve) => {
          releaseRead = resolve;
        });
      }
      return route.fulfill({ json });
    }
    if (
      options.deleteFlow &&
      path === `/api/boards/${aiBoard}/delete-confirmation`
    )
      return route.fulfill({
        json: { commitRevision: '1', actionItemsTotal: 7, actionItemsOpen: 3 },
      });
    if (
      options.deleteFlow &&
      path === `/api/boards/${aiBoard}` &&
      request.method() === 'DELETE'
    ) {
      const body = request.postDataJSON();
      rows.push({
        id: aiBoard,
        name: 'Deleted board',
        phase: 'closed',
        lifecycleGeneration: '1',
        revision: '3',
        trashedAt: '2026-11-27T08:00:00.000Z',
        purgeAfter: '2026-12-11T08:00:00.000Z',
        canRestore: true,
      });
      commands.push({ path, method: request.method(), body });
      return route.fulfill({
        json: {
          ok: true,
          status: 'applied',
          boardId: aiBoard,
          commandId: body.commandId,
          message: 'BOARD_DELETED',
        },
      });
    }
    const restore = path.match(/^\/api\/boards\/([^/]+)\/restore$/),
      purge = path.match(/^\/api\/boards\/trash\/([^/]+)$/);
    if (!restore && !purge) return route.fallback();
    const body = request.postDataJSON(),
      id = (restore || purge)[1];
    commands.push({ path, method: request.method(), body });
    let reply = receipts.get(body.commandId);
    if (!reply) {
      const row = rows.find((row) => row.id === id);
      if (
        !row ||
        row.lifecycleGeneration !== body.expectedLifecycleGeneration ||
        row.revision !== body.expectedRevision
      )
        return route.fulfill({
          status: 409,
          json: {
            ok: false,
            status: 'rejected',
            commandId: body.commandId,
            code: 'BOARD_LIFECYCLE_STALE',
          },
        });
      effects++;
      rows = rows.filter((row) => row.id !== id);
      reply = {
        ok: true,
        status: 'applied',
        commandId: body.commandId,
        boardId: id,
        replayed: false,
        message: restore ? 'BOARD_RESTORED' : 'BOARD_PURGED',
        ...(restore
          ? {
              lifecycleGeneration: '2',
              lifecycle: {
                state: 'active',
                generation: '2',
                revision: '4',
                trashedAt: null,
                purgeAfter: null,
              },
              result: { refs: { boardId: id } },
            }
          : {
              lifecycle: { state: 'purged' },
              result: { refs: {}, resourceGone: true },
            }),
      };
      receipts.set(body.commandId, reply);
    }
    if (options.lostAck && commands.length <= 2) return route.abort('failed');
    return route.fulfill({ json: { ...reply, replayed: commands.length > 1 } });
  });
  await page.goto('/myboards');
  await expect(page.locator('.page-heading h1')).toBeVisible();
  return {
    commands,
    reads,
    get normalReads() {
      return normalReads;
    },
    get effects() {
      return effects;
    },
    get connections() {
      return base.connections;
    },
    holdNextRead() {
      holdRead = true;
    },
    releaseRead() {
      releaseRead?.();
    },
    holdBoardReads() {
      let releaseBoardReads;
      pendingBoardRead = new Promise((release) => {
        releaseBoardReads = release;
      });
      return releaseBoardReads;
    },
    cycle() {
      rows = rows.map((row) => ({
        ...row,
        lifecycleGeneration: '3',
        revision: '7',
      }));
    },
    setCount(count) {
      rows = Array.from({ length: count }, (_, n) => ({
        id: boardId(n),
        name: `Deleted retrospective ${n + 1}`,
        phase: 'closed',
        lifecycleGeneration: '1',
        revision: '3',
        trashedAt: '2026-11-27T08:00:00.000Z',
        purgeAfter: '2026-12-11T08:00:00.000Z',
        canRestore: true,
      }));
    },
  };
}
async function open(page) {
  await page.locator('.board-trash-entry').focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('.board-trash-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.board-trash-row').first()).toBeVisible();
  return dialog;
}
for (const [width, theme] of [
  [1440, 'light'],
  [1440, 'dark'],
  [390, 'light'],
  [390, 'dark'],
]) {
  test(`Trash sits immediately below five boards at the left edge ${width}/${theme}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 900 });
    await fixture(page, { count: 1, tiles: 5, theme });
    await expect(page.locator('.board-tile')).toHaveCount(5);
    const entry = page.locator('.board-trash-entry');
    await expect(entry).toBeVisible();
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter(
            (animation) =>
              animation.effect?.getTiming().iterations !== Infinity,
          )
          .map((animation) => animation.finished.catch(() => {})),
      );
    });
    const geometry = await page.evaluate(() => {
      const grid = document
        .querySelector('.boards-grid')
        .getBoundingClientRect();
      const block = document
        .querySelector('.board-trash-entry-footer')
        .getBoundingClientRect();
      const button = document
        .querySelector('.board-trash-entry')
        .getBoundingClientRect();
      return {
        gridLeft: grid.left,
        gridBottom: grid.bottom,
        blockTop: block.top,
        buttonLeft: button.left,
        blockBottom: block.bottom,
        documentHeight: document.documentElement.scrollHeight,
        viewportHeight: innerHeight,
        horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(geometry.buttonLeft).toBeCloseTo(geometry.gridLeft, 0);
    expect(geometry.blockTop - geometry.gridBottom).toBeCloseTo(12, 0);
    expect(geometry.horizontalOverflow).toBe(false);
    if (width === 1440)
      expect(geometry.documentHeight).toBeLessThanOrEqual(
        geometry.viewportHeight,
      );
    else
      expect(geometry.documentHeight).toBeGreaterThan(geometry.viewportHeight);
    await entry.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`trash-below-cards-${width}-${theme}.png`),
    });
    await entry.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.board-trash-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(entry).toBeFocused();
  });
}
for (const [width, theme, language] of [
  [1440, 'light', 'en'],
  [1440, 'dark', 'ru'],
  [390, 'light', 'ru'],
  [390, 'dark', 'en'],
]) {
  test(`trash rows, pagination and keyboard fit ${width}/${theme}/${language}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    const mock = await fixture(page, { theme, language });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const dialog = await open(page);
    await expect(page.locator('.page-heading .board-trash-entry')).toHaveCount(
      0,
    );
    await expect(
      page.locator('.board-trash-entry-footer .board-trash-entry'),
    ).toHaveCount(1);
    await expect(
      dialog.locator('.board-trash-intro .board-trash-refresh'),
    ).toHaveClass(/button secondary/);
    await expect(dialog.locator('.board-trash-row')).toHaveCount(12);
    await expect(
      dialog.locator('.board-trash-row').nth(1).getByRole('button').first(),
    ).toBeDisabled();
    await expect(dialog.locator('time').first()).not.toHaveText('');
    await expect(dialog.locator('.board-trash-list')).not.toContainText(
      'UI fixture owner',
    );
    const boxes = await dialog.evaluate((element) => ({
      scroll: element.scrollWidth,
      client: element.clientWidth,
      right: element.getBoundingClientRect().right,
      width: innerWidth,
    }));
    expect(boxes.scroll).toBeLessThanOrEqual(boxes.client + 1);
    expect(boxes.right).toBeLessThanOrEqual(boxes.width);
    await page.screenshot({ path: testInfo.outputPath('trash.png') });
    await dialog.locator('.board-trash-page-jump input').fill('2');
    await dialog.locator('.board-trash-page-jump input').press('Enter');
    await expect(dialog.locator('.board-trash-row')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('trash-last-page.png') });
    expect(mock.reads).toContain(2);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.board-trash-entry')).toBeFocused();
    expect(mock.commands).toHaveLength(0);
  });
}
test('registered owner restores and purges only after confirmation, refreshes normal lists and never joins', async ({
  page,
}, testInfo) => {
  const mock = await fixture(page, { count: 2 }),
    dialog = await open(page);
  const reads = mock.normalReads;
  const restore = dialog
    .locator('.board-trash-row')
    .first()
    .getByRole('button', { name: /^Restore:/ });
  await expect(restore).toHaveClass('button secondary');
  await restore.click();
  const confirmation = page.locator('.confirmation-dialog');
  await expect(confirmation).toContainText('at the time of deletion');
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  expect(mock.commands).toHaveLength(0);
  await restore.click();
  await confirmation
    .getByRole('button', { name: 'Restore', exact: true })
    .click();
  await expect(dialog.locator('.board-trash-row')).toHaveCount(1);
  await expect(dialog.locator('.board-trash-footer')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('trash-single-page.png') });
  await expect.poll(() => mock.normalReads).toBeGreaterThan(reads);
  await expect(page).toHaveURL(/\/myboards$/);
  expect(mock.commands[0].body).toMatchObject({
    expectedRevision: '3',
    expectedLifecycleGeneration: '1',
    confirmed: true,
  });
  const purge = dialog.getByRole('button', { name: /^Delete permanently:/ });
  await expect(purge).toHaveClass('button danger-outline');
  await purge.click();
  await expect(confirmation).toContainText('cannot be undone');
  await expect(
    confirmation.getByRole('button', {
      name: 'Delete permanently',
      exact: true,
    }),
  ).toHaveClass(/danger/);
  await confirmation
    .getByRole('button', { name: 'Delete permanently', exact: true })
    .click();
  await expect(dialog).toContainText('There are no boards in Trash.');
  await expect(dialog.locator('.board-trash-refresh')).toBeFocused();
  await expect(dialog.locator('.board-trash-footer')).toHaveCount(0);
  await expect(page.locator('.board-trash-entry')).toHaveCount(0);
  expect(mock.effects).toBe(2);
  expect(mock.connections).toBe(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.myboards-refresh')).toBeFocused();
});
test('empty trash stays quiet; manual and foreground refresh reveal and hide its footer entry without filter reads', async ({
  page,
}) => {
  const mock = await fixture(page, { count: 0 });
  await expect.poll(() => mock.reads.length).toBeGreaterThan(0);
  await expect(page.locator('.board-trash-entry')).toHaveCount(0);
  const reads = mock.reads.length;
  await page
    .locator('.myboards-search-panel input[type="search"]')
    .fill('team');
  await expect.poll(() => mock.normalReads).toBeGreaterThan(1);
  expect(mock.reads.length).toBe(reads);
  mock.setCount(1);
  await page.locator('.myboards-refresh').click();
  await expect(
    page.locator('.board-trash-entry-footer .board-trash-entry'),
  ).toBeVisible();
  mock.setCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.board-trash-entry')).toHaveCount(0);
  expect(mock.commands).toHaveLength(0);
  expect(mock.connections).toBe(0);
});
test('guest has no trash entry and sends no trash reads', async ({ page }) => {
  const mock = await fixture(page, { registered: false });
  await expect(page.locator('.board-trash-entry')).toHaveCount(0);
  expect(mock.reads).toHaveLength(0);
});
test('deleting an ordinary board shows total tasks and reveals Trash without joining', async ({
  page,
}) => {
  const mock = await fixture(page, { count: 0, deleteFlow: true });
  await expect(page.locator('.board-trash-entry')).toHaveCount(0);
  await page.locator(`[data-board-actions="${aiBoard}"] > button`).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const confirmation = page.locator('.confirmation-dialog');
  await expect(confirmation).toContainText('all linked action items (7)');
  await expect(confirmation).not.toContainText('unfinished');
  await expect(confirmation).toContainText('permanently deleted');
  await confirmation
    .getByRole('button', { name: 'Move to Trash', exact: true })
    .click();
  await expect(
    page.locator('.board-trash-entry-footer .board-trash-entry'),
  ).toBeVisible();
  expect(mock.commands).toHaveLength(1);
  expect(mock.connections).toBe(0);
});
test('fresh empty dialog total wins over an older positive availability response', async ({
  page,
}) => {
  const mock = await fixture(page, { count: 1 });
  await expect(page.locator('.board-trash-entry')).toBeVisible();
  const reads = mock.reads.length;
  mock.holdNextRead();
  await page.locator('.myboards-refresh').click();
  await expect.poll(() => mock.reads.length).toBeGreaterThan(reads);
  const dialog = await open(page);
  const releaseBoardReads = mock.holdBoardReads();
  const refresh = page.locator('.myboards-refresh');
  try {
    await dialog.getByRole('button', { name: /^Restore:/ }).click();
    await page
      .locator('.confirmation-dialog')
      .getByRole('button', { name: 'Restore', exact: true })
      .click();
    await expect(dialog).toContainText('There are no boards in Trash.');
    await expect(refresh).toBeDisabled();
    mock.releaseRead();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.board-trash-entry')).toHaveCount(0);
  } finally {
    releaseBoardReads();
  }
  await expect(refresh).toBeFocused();
});
test('lost ACK locks close and retries the exact command after recovery', async ({
  page,
}) => {
  const mock = await fixture(page, { count: 1, lostAck: true }),
    dialog = await open(page);
  await dialog.getByRole('button', { name: /^Restore:/ }).click();
  await page
    .locator('.confirmation-dialog')
    .getByRole('button', { name: 'Restore', exact: true })
    .click();
  await expect(dialog).toContainText('outcome');
  await expect.poll(() => mock.commands.length).toBe(2);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.modal-header button')).toBeDisabled();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(dialog).toContainText('Board restored.');
  await expect(dialog.locator('.board-trash-refresh')).toBeFocused();
  expect(mock.commands).toHaveLength(3);
  expect(mock.commands[1].body).toEqual(mock.commands[0].body);
  expect(mock.commands[2].body).toEqual(mock.commands[0].body);
  expect(mock.effects).toBe(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
test('confirmation from an earlier cycle is rejected safely without retargeting', async ({
  page,
}) => {
  const mock = await fixture(page, { count: 1 }),
    dialog = await open(page);
  await dialog.getByRole('button', { name: /^Delete permanently:/ }).click();
  mock.cycle();
  await page
    .locator('.confirmation-dialog')
    .getByRole('button', { name: 'Delete permanently', exact: true })
    .click();
  await expect(dialog).toContainText('The board has changed.');
  expect(mock.commands).toHaveLength(1);
  expect(mock.commands[0].body.expectedLifecycleGeneration).toBe('1');
  expect(mock.effects).toBe(0);
  await expect(dialog.locator('.board-trash-row')).toHaveCount(1);
});
