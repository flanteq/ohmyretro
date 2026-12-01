import { test, expect } from '@playwright/test';
import { installComponentHost } from './component-host-fixture';

// Client-only UI regressions. Synthetic reads/status ACKs let the test hold a
// refresh in flight and inspect DOM identity without depending on SQL timing.
const boardId = '22222222-2222-2222-2222-222222222222';
const itemId = '33333333-3333-3333-3333-333333333333';
// Synthetic server-side section projection. Production must receive both
// independent windows from the API, never split/filter one client page.
function personalSections(records, url, todayUtc = '2026-11-18') {
  const overdue = (item) =>
    ['open', 'in_progress'].includes(item.status) &&
    item.dueDate &&
    item.dueDate < todayUtc;
  const filter = url.searchParams.get('tasksFilter') || 'unfinished';
  const window = (items, param) => {
    const pages = Math.max(1, Math.ceil(items.length / 20));
    const page = Math.min(
      pages,
      Math.max(1, Number(url.searchParams.get(param)) || 1),
    );
    return {
      items: items.slice((page - 1) * 20, page * 20),
      pagination: { total: items.length, page, pages },
    };
  };
  return {
    today: todayUtc,
    timeZone: 'UTC',
    todayUtc,
    sections: {
      overdue: window(records.filter(overdue), 'overduePage'),
      tasks: window(
        records.filter(
          (item) =>
            !overdue(item) &&
            (filter === 'all' ||
              (filter === 'unfinished'
                ? ['open', 'in_progress'].includes(item.status)
                : item.status === filter)),
        ),
        'tasksPage',
      ),
    },
  };
}
const taskEditor = (page) => page.locator('dialog.action-items-editor');
const taskList = (page) =>
  page.locator('dialog.action-items-dialog:not(.action-items-editor)');
const pageErrors = new WeakMap();
test.beforeEach(({ page }) => {
  const errors = [];
  pageErrors.set(page, errors);
  page.on('pageerror', (error) => errors.push(error.message));
});
test.afterEach(({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
});
async function fixture(page) {
  let item = {
    id: itemId,
    boardId,
    sourceCardId: '55555555-5555-5555-5555-555555555555',
    title: 'Synthetic commitment',
    description: 'Independent detail for a stable expanded item.\n'.repeat(20),
    assigneeId: '11111111-1111-1111-1111-111111111111',
    assignee: {
      id: '11111111-1111-1111-1111-111111111111',
      name: 'Example',
      discriminator: '11111111-1111-1111-1111-111111111111',
    },
    dueDate: '2099-12-31',
    status: 'open',
    version: '1',
    capabilities: {
      canEditMetadata: true,
      canDelete: true,
      allowedStatuses: ['open', 'in_progress', 'done', 'cancelled'],
    },
    board: {
      id: boardId,
      name: 'Synthetic board',
      phase: 'discussion',
      createdAt: '2026-11-18T12:00:00Z',
    },
  };
  let holding = false,
    holdingBoards = false,
    assigned = true,
    boardReadable = true,
    sourceText = 'Actual source preview\n<script>plain text only</script>';
  let holdingDetail = false;
  let itemExists = true,
    today = '2026-11-18';
  const unknownOps = new Set(),
    eraseOps = new Set(),
    receipts = new Set();
  const pending = [],
    pendingBoards = [],
    commands = [],
    writes = [],
    reads = [];
  const common = () => {
    const { board, ...value } = item;
    return value;
  };
  const ack = (command) => ({
    ok: true,
    status: 'applied',
    commandId: command.commandId,
    stream: null,
    result: {
      refs: { boardId, actionItemId: itemId },
      ...(!itemExists ? { resourceGone: true } : {}),
    },
    value: itemExists ? common() : null,
  });
  const unknown = (command) => ({
    ok: false,
    status: 'unknown',
    code: 'COMMIT_UNKNOWN',
    commandId: command.commandId,
  });
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/preferences') {
      await route.fulfill({
        json: {
          revision: '0',
          palette: 'default',
          timeZone: null,
          effectiveTimeZone: 'UTC',
          applicationTimeZone: 'UTC',
        },
      });
      return;
    }
    const request = route.request(),
      url = new URL(request.url());
    let status = 200,
      body = {};
    if (url.pathname === '/api/auth/me')
      body = {
        sessionId: 'synthetic-ui-session',
        user: { sub: item.assigneeId, name: 'Example', type: 'ldap' },
      };
    else if (url.pathname === '/api/ui')
      body = {
        providers: {},
        policies: {},
        displayTimeZone: 'UTC',
        serverTime: Date.parse(`${today}T12:00:00Z`),
      };
    else if (url.pathname === '/api/boards/my') {
      reads.push(url.searchParams.get('actionItems'));
      body = {
        columns: [
          {
            id: 'all',
            boards: boardReadable
              ? [
                  {
                    id: boardId,
                    name: 'Synthetic board',
                    phase: 'discussion',
                    board_type: 'public',
                    role: 'owner',
                    owner_name: 'Example',
                    cards_count: 5,
                    created_at: '2026-11-18T12:00:00Z',
                    actionItemsTotal: itemExists ? 5 : 4,
                    // One other open + one done + two cancelled decisions.
                    actionItemsOpen:
                      1 +
                      (itemExists &&
                      ['open', 'in_progress'].includes(item.status)
                        ? 1
                        : 0),
                    actionItemsDone:
                      1 + (itemExists && item.status === 'done' ? 1 : 0),
                  },
                ]
              : [],
            pagination: { total: 1, page: 1, pages: 1 },
          },
        ],
        capacity: {
          used: 1,
          max: 8,
          free: 7,
          perBoardMax: 20,
          asOf: Date.now(),
        },
      };
    } else if (url.pathname === `/api/boards/${boardId}/action-items`) {
      status = boardReadable ? 200 : 403;
      body = boardReadable
        ? {
            board: {
              id: boardId,
              name: 'Synthetic board',
              phase: 'discussion',
            },
            items: itemExists ? [common()] : [],
            today: today,
            timeZone: 'UTC',
            todayUtc: today,
          }
        : { code: 'ACCESS_DENIED' };
    } else if (url.pathname.endsWith('/assignee-candidates')) {
      body = { candidates: [item.assignee] };
    } else if (
      url.pathname === `/api/boards/${boardId}/action-items/${itemId}`
    ) {
      if (['PATCH', 'DELETE'].includes(request.method())) {
        const command = request.postDataJSON(),
          op = request.method() === 'DELETE' ? 'delete' : 'metadata';
        writes.push({ method: request.method(), body: command });
        if (receipts.has(command.commandId)) body = ack(command);
        else if (!itemExists) {
          status = 404;
          body = {
            ok: false,
            status: 'rejected',
            code: 'ACTION_ITEM_NOT_FOUND',
            commandId: command.commandId,
          };
        } else if (
          !(op === 'delete'
            ? item.capabilities.canDelete
            : item.capabilities.canEditMetadata)
        ) {
          status = 403;
          body = {
            ok: false,
            status: 'rejected',
            code:
              op === 'delete'
                ? 'ACTION_ITEM_DELETE_FORBIDDEN'
                : 'ACTION_ITEM_UPDATE_FORBIDDEN',
            commandId: command.commandId,
          };
        } else {
          if (op === 'delete') {
            itemExists = false;
            assigned = false;
          } else
            item = {
              ...item,
              ...command.patch,
              version: String(BigInt(item.version) + 1n),
            };
          receipts.add(command.commandId);
          if (eraseOps.has(op)) {
            itemExists = false;
            assigned = false;
          }
          body = ack(command);
        }
        if (receipts.has(command.commandId) && unknownOps.has(op)) {
          status = 503;
          body = unknown(command);
        }
      } else {
        status = boardReadable ? (itemExists ? 200 : 404) : 403;
        body = !boardReadable
          ? { code: 'ACCESS_DENIED' }
          : !itemExists
            ? { code: 'ACTION_ITEM_NOT_FOUND' }
            : {
                actionItem: {
                  ...common(),
                  sourceCard: { id: item.sourceCardId, text: sourceText },
                },
                today: today,
                timeZone: 'UTC',
                todayUtc: today,
              };
      }
    } else if (
      request.method() === 'POST' &&
      url.pathname.endsWith('/status')
    ) {
      const command = request.postDataJSON();
      commands.push(command);
      writes.push({ method: 'POST', body: command });
      if (receipts.has(command.commandId)) body = ack(command);
      else if (!itemExists) {
        status = 404;
        body = {
          ok: false,
          status: 'rejected',
          code: 'ACTION_ITEM_NOT_FOUND',
          commandId: command.commandId,
        };
      } else {
        item = {
          ...item,
          status: command.status,
          version: String(BigInt(item.version) + 1n),
        };
        receipts.add(command.commandId);
        if (eraseOps.has('status')) {
          itemExists = false;
          assigned = false;
        }
        body = ack(command);
      }
      if (receipts.has(command.commandId) && unknownOps.has('status')) {
        status = 503;
        body = unknown(command);
      }
    } else if (url.pathname.startsWith('/api/action-items/my')) {
      if (holding) await new Promise((resolve) => pending.push(resolve));
      if (url.pathname === '/api/action-items/my')
        body = personalSections(assigned ? [item] : [], url, today);
      else {
        status = assigned ? 200 : 404;
        body = assigned
          ? {
              actionItem: {
                ...item,
                sourceCard: { id: item.sourceCardId, text: sourceText },
              },
              today: today,
              timeZone: 'UTC',
              todayUtc: today,
            }
          : { code: 'ACTION_ITEM_NOT_FOUND' };
      }
    }
    if (url.pathname === '/api/boards/my' && holdingBoards)
      await new Promise((resolve) => pendingBoards.push(resolve));
    if (
      holdingDetail &&
      request.method() === 'GET' &&
      url.pathname === `/api/boards/${boardId}/action-items/${itemId}`
    )
      await new Promise((resolve) => pending.push(resolve));
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return {
    commands,
    pendingBoards,
    writes,
    reads,
    pending,
    holdDetail: () => {
      holdingDetail = true;
    },
    resumeDetail: () => {
      holdingDetail = false;
      pending.splice(0).forEach((resolve) => resolve());
    },
    hold: () => {
      holding = true;
    },
    resume: () => {
      holding = false;
      pending.splice(0).forEach((resolve) => resolve());
    },
    revoke: () => {
      assigned = false;
    },
    denyMetadata: () => {
      item.capabilities = { ...item.capabilities, canEditMetadata: false };
    },
    denyBoard: () => {
      boardReadable = false;
    },
    sourceText: (value) => {
      sourceText = value;
    },
    item: () => item,
    unknown: (op, enabled = true) => {
      if (enabled) unknownOps.add(op);
      else unknownOps.delete(op);
    },
    eraseOnWrite: (op) => eraseOps.add(op),
    disappear: () => {
      itemExists = false;
      assigned = false;
    },
    setItem: (patch) => {
      item = { ...item, ...patch };
    },
    setToday: (value) => {
      today = value;
    },
    holdBoards: () => {
      holdingBoards = true;
    },
    resumeBoards: () => {
      holdingBoards = false;
      pendingBoards.splice(0).forEach((resolve) => resolve());
    },
    grantBoard: () => {
      boardReadable = true;
    },
  };
}

test('R7 status refresh retains expanded row, detail, control, focus and scroll until authoritative response', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/my-action-items');
  const row = page.locator('.action-item-row');
  await row.click();
  const detail = page.locator(`[data-action-item-id="${itemId}"]`);
  const trigger = detail.getByRole('button', { name: /^Статус:/ });
  await expect(trigger).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('.action-item-expansion-enter-active')).toHaveCount(
    0,
  );
  await trigger.scrollIntoViewIfNeeded();
  const handles = [
    await row.elementHandle(),
    await detail.elementHandle(),
    await trigger.elementHandle(),
  ];
  const before = await detail.boundingBox(),
    scroll = await page.evaluate(() => scrollY);
  mock.hold();
  try {
    await trigger.click();
    await page
      .getByRole('menuitemradio', { name: 'В работе', exact: true })
      .click();
    await expect.poll(() => mock.pending.length).toBeGreaterThan(0);
    await expect(trigger).toHaveAttribute('aria-disabled', 'true');
    for (const handle of handles)
      expect(await handle.evaluate((node) => node.isConnected)).toBe(true);
    expect(
      await trigger.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(await detail.boundingBox()).toEqual(before);
    expect(await page.evaluate(() => scrollY)).toBe(scroll);
    mock.resume();
    await expect(trigger).toHaveAccessibleName('Статус: В работе');
    await expect(trigger).not.toHaveAttribute('aria-disabled', 'true');
    for (const handle of handles)
      expect(await handle.evaluate((node) => node.isConnected)).toBe(true);
    expect(
      await trigger.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(await detail.boundingBox()).toEqual(before);
    expect(await page.evaluate(() => scrollY)).toBe(scroll);
    expect(mock.commands).toHaveLength(1);
    expect(mock.commands[0].expectedVersion).toBe('1');
    mock.revoke();
    await page
      .getByRole('button', { name: 'Обновить задачи', exact: true })
      .click();
    await expect(detail).toHaveCount(0);
    await expect(
      page.getByText('Задача недоступна или больше не назначена вам.'),
    ).toBeVisible();
  } finally {
    mock.resume();
  }
});

test('R7 uses one accessible dropdown pattern and compact board marker; desktop nav stays horizontal', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/myboards');
  await expect(page.locator('select')).toHaveCount(0);
  const nav = page.locator('.main-nav a');
  const first = await nav.nth(0).boundingBox(),
    second = await nav.nth(1).boundingBox();
  expect(first.y).toBe(second.y);
  expect(second.x).toBeGreaterThan(first.x + first.width);
  const marker = page.locator('.tile-meta .board-item-summary');
  // Five raw decisions include two cancelled; the visible ratio excludes them.
  await expect(marker).toHaveText('1/3');
  await expect(marker).toHaveAccessibleName(/Готово 1.*Задач 3/);
  await expect(page.locator('.board-item-summary')).toHaveCount(1);
  const filters = page.locator('.myboards-search-panel');
  async function openFilters() {
    if (
      (await page
        .locator('.myboards-filters-trigger')
        .getAttribute('aria-expanded')) !== 'true'
    )
      await page.locator('.myboards-filters-trigger').click();
    await expect(filters.locator('.myboards-filter-expansion')).toBeVisible();
    await expect(page.locator('.myboards-filters-enter-active')).toHaveCount(0);
  }
  await openFilters();
  const trigger = page
    .locator('.myboards-action-item-filter')
    .getByRole('button', { name: /^Задачи:/ });
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await trigger.press('ArrowDown');
  await page
    .getByRole('menuitemradio', { name: 'Неважно', exact: true })
    .press('End');
  await page
    .getByRole('menuitemradio', { name: 'Есть незавершённые', exact: true })
    .press('Enter');
  await expect(trigger).toHaveAccessibleName('Задачи: Есть незавершённые');
  expect(
    await trigger.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  expect(mock.reads).toContain('open');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(nav.nth(0)).toBeVisible();
    await expect(nav.nth(1)).toBeVisible();
    expect((await nav.nth(0).boundingBox()).y).toBe(
      (await nav.nth(1).boundingBox()).y,
    );
    await openFilters();
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await trigger.click();
    const menu = page.getByRole('menu', { name: /^Задачи:/ });
    const box = await menu.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(7);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 7);
    await page
      .getByRole('menuitemradio', { name: 'Неважно', exact: true })
      .press('Escape');
    await expect(menu).toHaveCount(0);
    expect(
      await trigger.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await trigger.click();
    const theme = page.getByRole('button', {
      name: 'Сменить тему',
      exact: true,
    });
    await theme.click();
    await expect(menu).toHaveCount(0);
    expect(
      await theme.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

test('R7 board summaries and assignments remain readable in both themes on desktop and narrow screens', async ({
  page,
}) => {
  await fixture(page);
  for (const width of [1440, 390])
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto('/myboards');
      await page.evaluate(
        (theme) => localStorage.setItem('retro-theme', theme),
        theme,
      );
      await page.reload();
      await expect(page.locator('.board-item-summary')).toHaveText('1/3');
      await page.screenshot({
        path: test.info().outputPath(`myboards-${width}-${theme}.png`),
        fullPage: true,
      });
      await page.goto(`/my-action-items?item=${itemId}`);
      await expect(
        page.locator(`[data-action-item-id="${itemId}"] .choice-trigger`),
      ).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`personal-${width}-${theme}.png`),
        fullPage: true,
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
});

test('R7 dropdown consumes Escape only while open and lets a closed trigger cancel its native dialog', async ({
  page,
}) => {
  await fixture(page);
  await page.goto(`/my-action-items?item=${itemId}`);
  const trigger = page
    .locator('.action-item-status-control')
    .getByRole('button', { name: /^Статус:/ });
  await expect(trigger).not.toHaveAttribute('aria-disabled', 'true');
  // Reparent the real mounted choice control into a native modal. No client
  // events/handlers are replaced: this isolates browser Escape routing.
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.id = 'escape-routing-dialog';
    dialog.append(document.querySelector('.action-item-status-control'));
    dialog.addEventListener('cancel', () => {
      dialog.dataset.cancelled = 'true';
    });
    document.body.append(dialog);
    dialog.showModal();
  });
  await trigger.click();
  const menu = page.getByRole('menu', { name: /^Статус:/ });
  await expect(menu).toBeVisible();
  await page
    .getByRole('menuitemradio', { name: 'Открыта', exact: true })
    .press('Escape');
  await expect(menu).toHaveCount(0);
  expect(
    await page
      .locator('#escape-routing-dialog')
      .evaluate((dialog) => dialog.open),
  ).toBe(true);
  expect(
    await trigger.evaluate((element) => element === document.activeElement),
  ).toBe(true);
  await trigger.press('Escape');
  await expect(page.locator('#escape-routing-dialog')).toHaveAttribute(
    'data-cancelled',
    'true',
  );
  expect(
    await page
      .locator('#escape-routing-dialog')
      .evaluate((dialog) => dialog.open),
  ).toBe(false);
});

test('R7 known strict denials fence an earlier list200 for all removed items and allow a fresh regrant read', async ({
  page,
}) => {
  await fixture(page);
  const ids = [itemId, '44444444-4444-4444-4444-444444444444'];
  const records = ids.map((id, index) => ({
    id,
    boardId,
    title: `Synthetic item ${index + 1}`,
    description: 'Private synthetic detail',
    sourceCardId: null,
    status: 'open',
    dueDate: null,
    version: '1',
    assigneeId: '11111111-1111-1111-1111-111111111111',
    assignee: null,
    capabilities: { canEditMetadata: false, allowedStatuses: ['open', 'done'] },
    board: { id: boardId, name: 'Synthetic board', phase: 'discussion' },
  }));
  let granted = true,
    holdNextList = false,
    releaseOldList,
    capturedOldList = false;
  await page.route('**/api/action-items/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/action-items/my') {
      const rows = granted ? records : [];
      if (holdNextList) {
        holdNextList = false;
        capturedOldList = true;
        await new Promise((resolve) => {
          releaseOldList = resolve;
        });
      }
      await route.fulfill({
        json: personalSections(rows, url),
      });
    } else {
      const item = records.find((record) =>
        url.pathname.endsWith(`/${record.id}`),
      );
      await route.fulfill({
        status: granted ? 200 : 404,
        json: granted
          ? { actionItem: item }
          : { code: 'ACTION_ITEM_NOT_FOUND' },
      });
    }
  });
  await page.goto('/my-action-items');
  await expect(page.locator('.action-item-row')).toHaveCount(2);
  holdNextList = true;
  await page
    .getByRole('button', { name: 'Обновить задачи', exact: true })
    .click();
  await expect.poll(() => capturedOldList).toBe(true);
  granted = false;
  try {
    await page.getByRole('button', { name: /Synthetic item 2/ }).click();
    await expect(
      page.getByRole('button', { name: /Synthetic item 2/ }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: /Synthetic item 1/ }).click();
    await expect(page.locator('.action-item-row')).toHaveCount(0);
    await page.evaluate(() => {
      window.resurrectedRows = [];
      window.denialObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations)
          for (const node of mutation.addedNodes)
            if (
              node instanceof Element &&
              (node.matches('.action-item-row') ||
                node.querySelector('.action-item-row'))
            )
              window.resurrectedRows.push(node.textContent);
      });
      window.denialObserver.observe(
        document.querySelector('.my-action-items-page'),
        { childList: true, subtree: true },
      );
    });
    releaseOldList();
    releaseOldList = null;
    await expect(
      page.getByRole('button', { name: 'Обновить задачи', exact: true }),
    ).toBeEnabled();
    await expect(page.locator('.action-item-row')).toHaveCount(0);
    expect(await page.evaluate(() => window.resurrectedRows)).toEqual([]);
    await page.evaluate(() => window.denialObserver.disconnect());
    granted = true;
    await page
      .getByRole('button', { name: 'Обновить задачи', exact: true })
      .click();
    await expect(page.locator('.action-item-row')).toHaveCount(2);
    await expect(
      page.locator(`[data-action-item-id="${itemId}"]`),
    ).toBeVisible();
  } finally {
    releaseOldList?.();
  }
});

test('R7 expanded assignment toggles closed with height motion and ignores a late collapsed detail read', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/my-action-items');
  const row = page.locator('.action-item-row');
  const handle = await row.elementHandle();
  await row.click();
  await expect(page.locator('.action-item-detail')).toBeVisible();
  await expect(page.locator('.action-item-expansion-enter-active')).toHaveCount(
    0,
  );
  const fullHeight = (
    await page.locator('.action-item-expansion').boundingBox()
  ).height;
  await page.evaluate(() => {
    const panel = document.querySelector('.action-item-expansion');
    window.collapseHeights = [];
    const sample = () => {
      if (!panel.isConnected) return;
      window.collapseHeights.push(panel.getBoundingClientRect().height);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.action-item-expansion')).toHaveCount(0);
  const samples = await page.evaluate(() => window.collapseHeights);
  expect(
    samples.some((height) => height > 0 && height < fullHeight - 1),
    JSON.stringify({ fullHeight, samples }),
  ).toBe(true);
  expect(
    await handle.evaluate(
      (node) => node.isConnected && node === document.activeElement,
    ),
  ).toBe(true);
  mock.hold();
  try {
    await row.click();
    await expect.poll(() => mock.pending.length).toBeGreaterThan(0);
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    const late = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/action-items/my/${itemId}`,
    );
    mock.resume();
    await late;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await expect(page.locator('.action-item-detail')).toHaveCount(0);
    await row.click();
    await expect(page.locator('.action-item-detail')).toBeVisible();
    await expect(
      page.locator('.action-item-expansion-enter-active'),
    ).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await row.click();
    await expect(page.locator('.action-item-expansion')).toHaveCount(0);
    expect(
      await handle.evaluate(
        (node) => node.isConnected && node === document.activeElement,
      ),
    ).toBe(true);
  } finally {
    mock.resume();
  }
});

test('C7 MyBoards opens an HTTP metadata/status dialog without Create, joining or fake source links', async ({
  page,
}) => {
  const mock = await fixture(page),
    socketRequests = [];
  page.on('request', (request) => {
    if (request.url().includes('/socket.io'))
      socketRequests.push(request.url());
  });
  await page.goto('/myboards');
  const marker = page.locator('.board-item-summary');
  await marker.click();
  const dialog = taskList(page);
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Создать задачу', exact: true }),
  ).toHaveCount(0);
  await dialog.locator('.action-item-row').click();
  const preview = dialog.locator('.action-item-source-text');
  await expect(preview).toHaveText(
    'Actual source preview\n<script>plain text only</script>',
  );
  expect(await preview.evaluate((node) => node.childElementCount)).toBe(0);
  await expect(dialog.locator('.action-item-source button')).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath('http-dialog-preview.png'),
  });
  await expect(
    dialog.getByRole('link', { name: 'Открыть доску' }),
  ).toHaveAttribute('href', `/board/${boardId}?item=${itemId}`);
  await dialog
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('HTTP revised commitment');
  await taskEditor(page)
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  await expect(dialog.locator('.action-item-row strong')).toHaveText(
    'HTTP revised commitment',
  );
  expect(mock.writes[0]).toMatchObject({
    method: 'PATCH',
    body: { expectedVersion: '1', patch: { title: 'HTTP revised commitment' } },
  });
  expect(mock.writes[0].body).not.toHaveProperty('actionItemId');
  await dialog
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('Own retained draft');
  mock.denyMetadata();
  await taskEditor(page)
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  await expect(
    taskEditor(page).getByLabel('Заголовок', { exact: true }),
  ).toHaveValue('Own retained draft');
  await expect(
    taskEditor(page).getByRole('button', { name: 'Сохранить', exact: true }),
  ).toBeDisabled();
  await expect(page.locator('.board-tile')).toHaveCount(1);
  await page.screenshot({
    path: test.info().outputPath('http-dialog-readonly-draft.png'),
  });
  await taskEditor(page)
    .getByRole('button', { name: 'Отмена', exact: true })
    .click();
  await page
    .locator('.confirmation-dialog')
    .getByRole('button', { name: 'Не сохранять', exact: true })
    .click();
  // Rights revocation removes Edit. Native close may retain the parent's X;
  // otherwise the selected row is the scoped fallback, never BODY/the board.
  await expect
    .poll(() =>
      dialog.evaluate((node) => {
        const active = document.activeElement;
        return (
          active ===
            node.querySelector('.action-item-row[aria-expanded="true"]') ||
          active === node.querySelector('.modal-header > button')
        );
      }),
    )
    .toBe(true);
  const statusControl = dialog.getByRole('button', { name: /^Статус:/ });
  await expect(statusControl).not.toHaveAttribute('aria-disabled', 'true');
  await statusControl.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await statusControl.click();
  await page
    .getByRole('menuitemradio', { name: 'В работе', exact: true })
    .click();
  await expect(
    dialog.getByRole('button', { name: /^Статус:/ }),
  ).toHaveAccessibleName('Статус: В работе');
  await expect(
    dialog.getByRole('button', { name: /^Статус:/ }),
  ).not.toHaveAttribute('aria-disabled', 'true');
  await dialog.getByRole('button', { name: /^Статус:/ }).press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await marker.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );
  await expect(page).toHaveURL(/\/myboards$/);
  expect(socketRequests).toEqual([]);
});

test('C7 personal filter/sort use server queries and UTC day, keep returned order and plain source preview', async ({
  page,
}) => {
  const mock = await fixture(page),
    queries = [];
  const todayUtc = '2030-01-10'; // Deliberately different from the browser's current date.
  mock.setToday(todayUtc);
  const records = [
    { title: 'Overdue active', status: 'open', dueDate: '2030-01-09' },
    { title: 'Due today', status: 'in_progress', dueDate: todayUtc },
    { title: 'Finished earlier', status: 'done', dueDate: '2030-01-08' },
    { title: 'No deadline', status: 'open', dueDate: null },
  ].map((fields, index) => ({
    ...mock.item(),
    ...fields,
    id: `44444444-4444-4444-4444-${String(index + 1).padStart(12, '0')}`,
  }));
  await page.route('**/api/action-items/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/action-items/my') {
      const sort = url.searchParams.get('sort');
      queries.push(Object.fromEntries(url.searchParams));
      const rows =
        sort === 'deadline'
          ? [records[0], records[2], records[1], records[3]]
          : [records[0], records[3], records[1], records[2]];
      await route.fulfill({ json: personalSections(rows, url, todayUtc) });
    } else {
      const item = records.find((record) =>
        url.pathname.endsWith(`/${record.id}`),
      );
      await route.fulfill({
        json: {
          actionItem: {
            ...item,
            sourceCard: {
              id: item.sourceCardId,
              text: 'Actual source with\nplain lines',
            },
          },
        },
      });
    }
  });
  await page.goto('/my-action-items');
  await expect(page.locator('.action-item-row strong')).toHaveText([
    'Overdue active',
    'No deadline',
    'Due today',
  ]);
  await expect(
    page.locator('li.is-overdue .action-item-row strong'),
  ).toHaveText(['Overdue active']);
  await expect(page.locator('.personal-section-overdue h2')).toContainText(
    'Просроченные',
  );
  await expect(page.locator('.personal-section-tasks h2')).toContainText(
    'Задачи',
  );
  await expect(page.locator('.personal-section-count')).toHaveCount(0);
  await page.getByRole('button', { name: /Overdue active/ }).click();
  await expect(page.locator('.action-item-source-text')).toHaveText(
    'Actual source with\nplain lines',
  );
  await expect(page.locator('.action-item-source button')).toHaveCount(0);
  // Overdue metadata lives in the expanded row; its former body duplicate is hidden.
  const overdueDate = page.locator(
    '.personal-action-item-list .action-item-row[aria-expanded="true"] time',
  );
  await expect(overdueDate).toHaveAttribute('datetime', '2030-01-09');
  await expect(overdueDate).toHaveClass(/action-item-due-overdue/);
  await expect(overdueDate).toHaveCSS('font-weight', '700');
  await expect(
    page.locator('.action-item-detail .action-item-meta time'),
  ).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath('personal-server-utc-overdue.png'),
    fullPage: true,
  });
  const openPersonalChoice = async (name) => {
    const trigger = page
      .locator('.personal-action-item-tools')
      .getByRole('button', { name });
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  };
  await openPersonalChoice(/^Статус:/);
  await page.getByRole('menuitemradio', { name: 'Любой', exact: true }).click();
  await expect(page.locator('.action-item-row strong')).toHaveText([
    'Overdue active',
    'No deadline',
    'Due today',
    'Finished earlier',
  ]);
  await openPersonalChoice(/^Сортировка:/);
  await page
    .getByRole('menuitemradio', { name: 'По сроку', exact: true })
    .click();
  await expect(page.locator('.action-item-row strong')).toHaveText([
    'Overdue active',
    'Finished earlier',
    'Due today',
    'No deadline',
  ]);
  expect(queries.at(-1)).toEqual({
    view: 'sections',
    tasksFilter: 'all',
    sort: 'deadline',
    overduePage: '1',
    tasksPage: '1',
  });
  await openPersonalChoice(/^Статус:/);
  await page
    .getByRole('menuitemradio', { name: 'Выполнена', exact: true })
    .click();
  await expect(
    page.locator('.personal-section-overdue .action-item-row strong'),
  ).toHaveText(['Overdue active']);
  await expect(
    page.locator('.personal-section-tasks .action-item-row strong'),
  ).toHaveText(['Finished earlier']);
  expect(queries.at(-1)).toEqual({
    view: 'sections',
    tasksFilter: 'done',
    sort: 'deadline',
    overduePage: '1',
    tasksPage: '1',
  });
});

test('C7 unknown status A survives collapse, selection and strict404 B, then retries the original intent', async ({
  page,
}) => {
  const mock = await fixture(page),
    writes = [];
  let a = mock.item(),
    deniedB = false,
    unknown = true;
  const b = {
    ...a,
    id: '44444444-4444-4444-4444-444444444444',
    title: 'Other item B',
  };
  await page.route('**/api/action-items/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/action-items/my')
      await route.fulfill({
        json: personalSections(deniedB ? [a] : [a, b], url),
      });
    else if (url.pathname.endsWith(`/${b.id}`))
      await route.fulfill({
        status: deniedB ? 404 : 200,
        json: deniedB
          ? { code: 'ACTION_ITEM_NOT_FOUND' }
          : { actionItem: { ...b, sourceCard: null } },
      });
    else
      await route.fulfill({ json: { actionItem: { ...a, sourceCard: null } } });
  });
  await page.route(
    `**/api/boards/${boardId}/action-items/${itemId}/status`,
    async (route) => {
      const body = route.request().postDataJSON();
      writes.push(body);
      if (unknown)
        await route.fulfill({
          status: 503,
          json: {
            ok: false,
            status: 'unknown',
            code: 'COMMIT_UNKNOWN',
            commandId: body.commandId,
          },
        });
      else {
        a = { ...a, status: body.status, version: '2' };
        await route.fulfill({
          json: {
            ok: true,
            status: 'applied',
            commandId: body.commandId,
            result: { refs: { boardId, actionItemId: itemId } },
            value: a,
            stream: null,
          },
        });
      }
    },
  );
  await page.goto('/my-action-items');
  const rowA = page.getByRole('button', { name: /Synthetic commitment/ });
  await rowA.click();
  const expansion = page.locator(
    `.action-item-expansion[data-leaving-item-id="${itemId}"]`,
  );
  await expect(expansion).toBeVisible();
  // The detail control can be stable while the clipping ancestor still expands.
  // Finish that transition before scrolling, which intentionally closes Dropdown.
  await expect(expansion).not.toHaveClass(/action-item-expansion-enter-active/);
  const statusControl = page
    .locator('.action-item-detail')
    .getByRole('button', { name: /^Статус:/ });
  await statusControl.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await statusControl.click();
  await expect(page.getByRole('menu', { name: /^Статус:/ })).toBeVisible();
  await page
    .getByRole('menuitemradio', { name: 'В работе', exact: true })
    .click();
  const retry = page.getByRole('button', {
    name: 'Повторить сохранение',
    exact: true,
  });
  await expect(retry).toBeEnabled();
  await rowA.click();
  await expect(rowA).toHaveAttribute('aria-expanded', 'false');
  deniedB = true;
  await page.getByRole('button', { name: /Other item B/ }).click();
  await expect(page.getByRole('button', { name: /Other item B/ })).toHaveCount(
    0,
  );
  await expect(retry).toBeEnabled();
  unknown = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  expect(writes.length).toBeGreaterThanOrEqual(3);
  for (const write of writes) expect(write).toEqual(writes[0]);
});

test('C7 board read denial closes HTTP dialog and fences an earlier MyBoards200; a fresh regrant can reopen', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await expect(page.locator('.board-tile')).toHaveCount(1);
  mock.holdBoards();
  try {
    await page.locator('.myboards-refresh').click();
    await expect.poll(() => mock.pendingBoards.length).toBeGreaterThan(0);
    mock.denyBoard();
    await page.locator('.board-item-summary').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('.board-tile')).toHaveCount(0);
    const oldResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/boards/my',
    );
    mock.resumeBoards();
    await oldResponse;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await expect(page.locator('.board-tile')).toHaveCount(0);
    mock.grantBoard();
    await page.locator('.myboards-refresh').click();
    await expect(page.locator('.board-tile')).toHaveCount(1);
    await page.locator('.board-item-summary').click();
    await expect(
      page.getByRole('dialog').locator('.action-item-row'),
    ).toHaveCount(1);
  } finally {
    mock.resumeBoards();
  }
});

async function openFollowupSurface(page, surface) {
  if (surface === 'personal') await page.goto('/my-action-items');
  else {
    await page.goto('/myboards');
    await page.locator('.board-item-summary').click();
  }
  const host =
    surface === 'personal'
      ? page.locator('.my-action-items-page')
      : taskList(page);
  await host.locator('.action-item-row').first().click();
  await expect(host.locator('.action-item-source-text')).toBeVisible();
  return host;
}
const deletionConfirm = (page) =>
  page.getByRole('dialog', { name: 'Удалить задачу?', exact: true });

test('AF explicit Delete snapshots target/version, cancellation writes nothing and changed version reconfirms', async ({
  page,
}) => {
  const mock = await fixture(page);
  const host = await openFollowupSurface(page, 'http');
  await host.getByRole('button', { name: 'Удалить', exact: true }).click();
  const confirm = deletionConfirm(page);
  await expect(confirm).toBeVisible();
  expect(mock.writes).toEqual([]);
  await expect(
    confirm.getByRole('button', { name: 'Не удалять', exact: true }),
  ).toBeFocused();
  await confirm
    .getByRole('button', { name: 'Не удалять', exact: true })
    .click();
  expect(mock.writes).toEqual([]);
  await host.getByRole('button', { name: 'Удалить', exact: true }).click();
  mock.setItem({ version: '2', title: 'Changed before confirmation' });
  await confirm.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(confirm).toContainText('Changed before confirmation');
  expect(mock.writes).toEqual([]);
  await confirm.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(host.locator('.action-item-row')).toHaveCount(0);
  expect(mock.writes).toHaveLength(1);
  expect(mock.writes[0]).toMatchObject({
    method: 'DELETE',
    body: { expectedVersion: '2', confirmed: true },
  });
  await expect(page.locator('.board-tile')).toHaveCount(1);
  await expect(page.locator('.board-item-summary')).toHaveText('1/2');
});

for (const surface of ['personal', 'http'])
  test(`AF unknown DELETE survives missing A and canonical retry without private body ${surface}`, async ({
    page,
  }) => {
    const mock = await fixture(page);
    const host = await openFollowupSurface(page, surface);
    mock.unknown('delete');
    await host.getByRole('button', { name: 'Удалить', exact: true }).click();
    await deletionConfirm(page)
      .getByRole('button', { name: 'Удалить', exact: true })
      .click();
    const retry = page.getByRole('button', {
      name: 'Повторить удаление',
      exact: true,
    });
    await expect(retry).toBeVisible();
    await expect(host.locator('.action-item-detail')).toHaveCount(0);
    await expect(host.locator('.action-item-row')).toHaveCount(0);
    expect(mock.writes.length).toBe(2);
    const original = mock.writes[0].body;
    expect(Object.keys(original).sort()).toEqual([
      'commandId',
      'confirmed',
      'expectedVersion',
      'issuedAt',
    ]);
    mock.unknown('delete', false);
    await retry.click();
    await expect(retry).toHaveCount(0);
    expect(mock.writes).toHaveLength(3);
    for (const write of mock.writes) expect(write.body).toEqual(original);
    if (surface === 'http')
      await expect(page.locator('.board-tile')).toHaveCount(1);
  });

test('AF unknown metadata keeps original sparse payload after A disappears and B404', async ({
  page,
}) => {
  const mock = await fixture(page),
    otherId = '44444444-4444-4444-4444-444444444444';
  let showB = true;
  await page.route(`**/api/boards/${boardId}/action-items`, (route) => {
    const { board, ...common } = mock.item();
    return route.fulfill({
      json: {
        board: { id: boardId, name: 'Synthetic board', phase: 'discussion' },
        today: '2026-11-18',
        timeZone: 'UTC',
        todayUtc: '2026-11-18',
        items: [
          ...(!mock.writes.length ? [common] : []),
          ...(showB
            ? [
                {
                  ...common,
                  id: otherId,
                  title: 'Other B',
                  capabilities: {
                    canEditMetadata: false,
                    canDelete: false,
                    allowedStatuses: [],
                  },
                },
              ]
            : []),
        ],
      },
    });
  });
  await page.route(
    `**/api/boards/${boardId}/action-items/${otherId}`,
    (route) => {
      showB = false;
      return route.fulfill({
        status: 404,
        json: { code: 'ACTION_ITEM_NOT_FOUND' },
      });
    },
  );
  const host = await openFollowupSurface(page, 'http');
  await host
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('Immutable submitted A');
  mock.unknown('metadata');
  mock.eraseOnWrite('metadata');
  await taskEditor(page)
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  const retry = host.getByRole('button', {
    name: 'Повторить сохранение',
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(taskEditor(page).locator('form')).toHaveCount(0);
  await expect(host.locator('.action-item-detail')).toHaveCount(0);
  await host.locator('.action-item-row').filter({ hasText: 'Other B' }).click();
  await expect(host.locator('.action-item-row')).toHaveCount(0);
  await expect(retry).toBeVisible();
  const original = mock.writes[0].body;
  mock.unknown('metadata', false);
  await retry.click();
  await expect(retry).toHaveCount(0);
  for (const write of mock.writes) expect(write.body).toEqual(original);
  expect(original.patch).toEqual({ title: 'Immutable submitted A' });
  expect(original.expectedVersion).toBe('1');
});

test('AF unknown status retains original payload after the same assignment is deleted', async ({
  page,
}) => {
  const mock = await fixture(page);
  const host = await openFollowupSurface(page, 'personal');
  const expansion = host.locator(
    `.action-item-expansion[data-leaving-item-id="${itemId}"]`,
  );
  await expect(expansion).toBeVisible();
  // The detail text is visible before its clipping ancestor finishes expanding.
  // Wait before scrolling and opening the status menu.
  await expect(expansion).not.toHaveClass(/action-item-expansion-enter-active/);
  mock.unknown('status');
  mock.eraseOnWrite('status');
  const statusControl = host
    .locator('.action-item-detail')
    .getByRole('button', { name: /^Статус:/ });
  await statusControl.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await statusControl.click();
  await expect(page.getByRole('menu', { name: /^Статус:/ })).toBeVisible();
  await page
    .getByRole('menuitemradio', { name: 'В работе', exact: true })
    .click();
  const retry = page.getByRole('button', {
    name: 'Повторить сохранение',
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(host.locator('.action-item-detail')).toHaveCount(0);
  const original = mock.writes[0].body;
  mock.unknown('status', false);
  await retry.click();
  await expect(retry).toHaveCount(0);
  for (const write of mock.writes) expect(write.body).toEqual(original);
  expect(original).toMatchObject({
    expectedVersion: '1',
    status: 'in_progress',
  });
});

test('AF single calendar preserves stored past dates, applies an allowed date and clears only after Apply', async ({
  page,
}) => {
  const mock = await fixture(page);
  mock.setItem({ dueDate: '2000-01-01' });
  mock.setToday('2000-01-02');
  const host = await openFollowupSurface(page, 'http');
  await host
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  const due = page.locator('.action-item-form .date-range-trigger'),
    popup = page.locator('.date-range-popup');
  await expect(page.locator('input[type=date]')).toHaveCount(0);
  await expect(due).toHaveText('2000-01-01');
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('Unrelated metadata edit');
  await taskEditor(page)
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  expect(mock.writes[0].body.patch).toEqual({
    title: 'Unrelated metadata edit',
  });
  await host
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await due.click();
  await popup.locator('[data-date="2000-01-02"]').click();
  await popup.locator('[data-test="cancel-range"]').click();
  await expect(due).toHaveText('2000-01-01');
  expect(mock.writes).toHaveLength(1);
  await due.click();
  await popup.locator('[data-date="2000-01-02"]').click();
  await popup.locator('[data-test="apply-range"]').click();
  await expect(due).toHaveText('2000-01-02');
  expect(mock.writes).toHaveLength(1);
  await taskEditor(page)
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  await expect(taskEditor(page).locator('form')).toHaveCount(0);
  expect(mock.writes[1].body.patch).toEqual({ dueDate: '2000-01-02' });
  await host
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await due.click();
  await popup.locator('[data-test="clear-dates"]').click();
  await popup.locator('[data-test="apply-range"]').click();
  await expect(due).toHaveText('Без срока');
  await taskEditor(page)
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  await expect(taskEditor(page).locator('form')).toHaveCount(0);
  expect(mock.writes[2].body.patch).toEqual({ dueDate: null });
});

test('AF legacy due dates outside UI years survive picker open/Cancel and unrelated saves', async ({
  page,
}) => {
  const mock = await fixture(page);
  for (const dueDate of ['0001-01-01', '9999-12-31']) {
    mock.setItem({ dueDate });
    const host = await openFollowupSurface(page, 'http');
    await host
      .getByRole('button', { name: 'Редактировать задачу', exact: true })
      .click();
    const due = page.locator('.action-item-form .date-range-trigger');
    await expect(due).toHaveText(dueDate);
    await due.click();
    await expect(page.locator('.date-range-error')).toContainText('2000–2199');
    await page.locator('.date-range-popup [data-test="cancel-range"]').click();
    await expect(due).toHaveText(dueDate);
    const before = mock.writes.length;
    await taskEditor(page)
      .getByLabel('Заголовок', { exact: true })
      .fill(`Legacy ${dueDate}`);
    await taskEditor(page)
      .getByRole('button', { name: 'Сохранить', exact: true })
      .click();
    await expect(taskEditor(page).locator('form')).toHaveCount(0);
    expect(mock.writes[before].body.patch).toEqual({
      title: `Legacy ${dueDate}`,
    });
    expect(mock.item().dueDate).toBe(dueDate);
  }
});

test('AF disabling the task editor closes its single-date draft without applying it', async ({
  page,
}) => {
  const mock = await fixture(page);
  mock.setItem({ dueDate: '2000-01-01' });
  const host = await openFollowupSurface(page, 'http');
  await host
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  const due = page.locator('.action-item-form .date-range-trigger');
  await due.click();
  await page.locator('.date-range-popup [data-date="2000-01-02"]').click();
  mock.denyMetadata();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.date-range-popup')).toHaveCount(0);
  await expect(due).toHaveText('2000-01-01');
  await expect(due).toBeDisabled();
  expect(mock.writes).toHaveLength(0);
});

for (const width of [1440, 320])
  for (const theme of ['light', 'dark'])
    test(`AF layout and neutral completed deadline ${width} ${theme}`, async ({
      page,
    }) => {
      const mock = await fixture(page);
      mock.setItem({ dueDate: '2000-01-01' });
      await page.setViewportSize({ width, height: 950 });
      const host = await openFollowupSurface(page, 'personal');
      // Keep completed rows in scope to verify their neutral deadline after the
      // status mutation; the production default is now unfinished.
      const scope = page
        .locator('.personal-action-item-tools')
        .getByRole('button', { name: /^Статус:/ });
      await scope.scrollIntoViewIfNeeded();
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      await scope.click();
      await page
        .getByRole('menuitemradio', { name: 'Любой', exact: true })
        .click();
      await expect(scope).toHaveAccessibleName('Статус: Любой');
      await expect(
        host.locator('.action-item-detail .choice-trigger'),
      ).not.toHaveAttribute('aria-disabled', 'true');
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        theme,
      );
      await expect(
        page.locator('.action-item-expansion-enter-active'),
      ).toHaveCount(0);
      const metrics = await page.evaluate(() => {
        const box = (s) => document.querySelector(s).getBoundingClientRect(),
          date = document.querySelector(
            '.personal-action-item-list .action-item-row .action-item-calendar-date',
          );
        const r = document.createRange();
        r.selectNodeContents(date);
        const t = box('.action-item-status-control .choice-trigger'),
          l = box('.action-item-open-board'),
          i = box('.action-item-source svg'),
          sr = document.createRange();
        sr.selectNodeContents(
          document.querySelector('.action-item-source-heading strong'),
        );
        const line = sr.getClientRects()[0];
        return {
          dateLines: r.getClientRects().length,
          centers: Math.abs(t.y + t.height / 2 - l.y - l.height / 2),
          below: l.y >= t.bottom,
          left: Math.abs(l.x - t.x),
          source: Math.abs(i.y + i.height / 2 - line.y - line.height / 2),
          sourceTextLeft: Math.abs(box('.action-item-source-text').x - line.x),
          sourceBelowHeading:
            box('.action-item-source-text').y >=
            box('.action-item-source-heading').bottom,
          overflow: document.documentElement.scrollWidth - innerWidth,
        };
      });
      expect(metrics.dateLines).toBe(1);
      expect(metrics.source).toBeLessThanOrEqual(2);
      expect(metrics.sourceTextLeft).toBeLessThanOrEqual(1);
      expect(metrics.sourceBelowHeading).toBe(true);
      await expect(
        host.locator(
          '.action-item-detail .action-item-meta .action-item-status, .action-item-detail .action-item-meta time',
        ),
      ).toHaveCount(0);
      await expect(host.locator('.action-item-meta')).toHaveCount(0);
      expect(metrics.overflow).toBeLessThanOrEqual(0);
      if (width > 760) expect(metrics.centers).toBeLessThanOrEqual(1);
      else {
        expect(metrics.below).toBe(true);
        expect(metrics.left).toBeLessThanOrEqual(1);
      }
      await page.screenshot({
        path: test.info().outputPath(`followups-${width}-${theme}.png`),
      });
      const statusControl = host
        .locator('.action-item-detail')
        .getByRole('button', { name: /^Статус:/ });
      await statusControl.scrollIntoViewIfNeeded();
      await statusControl.click();
      await page
        .getByRole('menuitemradio', { name: 'Выполнена', exact: true })
        .click();
      await expect(host.locator('.action-item-due-overdue')).toHaveCount(0);
      await expect(
        host.locator('.personal-section-tasks .action-item-row time'),
      ).toHaveAttribute('datetime', '2000-01-01');
      await page.goto('/myboards');
      await expect(page.locator('.myboards-action-items-tools a')).toHaveCount(
        0,
      );
      await expect(page.locator('.board-item-summary')).toHaveText('2/3');
    });

test('AF board component clears deleted private draft, fences old detail and updates root/child done counters', async ({
  page,
}) => {
  test.skip(
    !process.env.R7_AF_COMPONENT_HOST,
    'Requires the isolated board component host.',
  );
  const mock = await fixture(page);
  mock.setItem({ sourceCardId: 'child' });
  await installComponentHost(page, 'af');
  await page.goto('/author-board');
  const root = page.locator('[data-card-id="source"]');
  await expect(
    root.locator(':scope > .card-face > .card-footer .action-item-marker'),
  ).toHaveText('1/2');
  await root.locator(':scope > .card-face > .card-footer .group-count').click();
  const child = page.locator('[data-card-id="child"]'),
    marker = child.locator('.action-item-marker');
  await expect(marker).toHaveText('0/1');
  await marker.click();
  const dialog = taskList(page);
  await dialog
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('Private unsaved draft');
  mock.holdDetail();
  await page.evaluate(() => (window.r7g.board.state.actionItemAuthority = 1));
  await expect.poll(() => mock.pending.length).toBeGreaterThan(0);
  await page.evaluate((id) => window.r7g.erase(id), itemId);
  await expect(taskEditor(page).locator('form')).toHaveCount(0);
  await expect(dialog.locator('.action-item-detail')).toHaveCount(0);
  const late = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname ===
      `/api/boards/${boardId}/action-items/${itemId}`,
  );
  mock.resumeDetail();
  await late;
  await expect(dialog.locator('.action-item-detail')).toHaveCount(0);
  await expect(marker).toHaveCount(0);
  await expect(page.locator('.action-items-trigger')).toContainText('1/2');
  expect(await page.evaluate(() => window.r7g.commands)).toEqual([]);
  await page.goto('/author-board');
  await page
    .locator('[data-card-id="source"] > .card-face > .card-footer .group-count')
    .click();
  await page.locator('[data-card-id="child"] .action-item-marker').click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Удалить', exact: true })
    .click();
  await deletionConfirm(page)
    .getByRole('button', { name: 'Удалить', exact: true })
    .click();
  await expect(
    page.locator('[data-card-id="child"] .action-item-marker'),
  ).toHaveCount(0);
  expect(await page.evaluate(() => window.r7g.commands)).toEqual([
    {
      event: 'action-item:delete',
      payload: {
        boardId,
        actionItemId: itemId,
        expectedVersion: '1',
        confirmed: true,
      },
    },
  ]);
});
