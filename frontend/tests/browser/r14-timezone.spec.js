import { test, expect } from '@playwright/test';

// Synthetic read-only fixtures against the compiled client. No database writes.
test.use({ timezoneId: 'Pacific/Kiritimati' });
const actorId = '11111111-1111-4111-8111-111111111111';
const boardId = '22222222-2222-4222-8222-222222222222';
const itemId = '33333333-3333-4333-8333-333333333333';
const zone = 'America/Los_Angeles';
const boundary = Date.parse('2026-11-19T08:00:00Z');

async function fixture(page, { delayedUi = false, theme = 'light' } = {}) {
  await page.clock.install({ time: new Date(boundary - 300000) });
  await page.addInitScript(
    ({ theme }) => {
      document.cookie = 'lang=en;path=/';
      localStorage.setItem('retro-theme', theme);
    },
    { theme },
  );
  const errors = [],
    writes = [],
    reads = { personal: 0, board: 0 };
  let releaseUi,
    uiRequested = false;
  const ui = delayedUi
    ? new Promise((resolve) => {
        releaseUi = resolve;
      })
    : Promise.resolve();
  page.on('pageerror', (error) => errors.push(error.message));
  const board = { id: boardId, name: 'Calendar retro', phase: 'discussion' };
  const item = {
    id: itemId,
    boardId,
    title: 'Due on global today',
    status: 'open',
    description: 'Persisted description',
    dueDate: '2026-11-18',
    version: '1',
    assigneeId: actorId,
    assignee: { id: actorId, name: 'Example' },
    board: { ...board, createdAt: '2026-11-19T00:30:00Z' },
    sourceCard: null,
    capabilities: {
      canEditMetadata: true,
      canDelete: false,
      allowedStatuses: ['open', 'done'],
    },
  };
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (path === '/api/boards/series/mine' && request.method() === 'GET')
      return route.fulfill({ json: { series: [] } });
    if (request.method() !== 'GET') writes.push(path);
    const now = await page.evaluate(() => Date.now());
    const calendar = {
      today: now < boundary ? '2026-11-18' : '2026-11-19',
      timeZone: zone,
      todayUtc: '2026-11-19',
    };
    let body;
    if (path === '/api/boards/trash')
      body = { items: [], pagination: { total: 0, page: 1, pages: 1 } };
    else if (path === '/api/auth/me')
      body = {
        sessionId: 'r14-calendar-session',
        user: { sub: actorId, name: 'Example', type: 'ldap' },
      };
    else if (path === '/api/preferences')
      body = {
        revision: '0',
        palette: 'default',
        timeZone: null,
        effectiveTimeZone: zone,
        applicationTimeZone: zone,
      };
    else if (path === '/api/ui') {
      uiRequested = true;
      await ui;
      body = {
        providers: {},
        policies: {},
        displayTimeZone: zone,
        serverTime: await page.evaluate(() => Date.now()),
      };
    } else if (path === '/api/boards/my')
      body = {
        columns: [
          {
            id: 'all',
            style: {},
            boards: [
              {
                ...board,
                role: 'owner',
                board_type: 'public',
                created_at: '2026-11-19T00:30:00Z',
                expires_at: '2026-11-19T00:30:00Z',
                cards_count: 0,
                members_count: '1',
                actionItemsTotal: 1,
                actionItemsOpen: 1,
                actionItemsDone: 0,
              },
            ],
            pagination: { total: 1, page: 1, pages: 1 },
          },
        ],
        capacity: {
          used: 1,
          max: 8,
          free: 7,
          perBoardMax: 20,
          asOf: Date.parse('2026-11-19T00:30:00Z'),
        },
        seriesOptions: [],
      };
    else if (path === '/api/action-items/my') {
      reads.personal++;
      const overdue = Number(item.dueDate < calendar.today);
      const filter = url.searchParams.get('filter');
      const items = filter === 'overdue' && !overdue ? [] : [item];
      body = {
        ...calendar,
        items,
        pagination: { total: items.length, page: 1, pages: 1 },
        counts: {
          all: 1,
          open: 1,
          in_progress: 0,
          done: 0,
          overdue,
          cancelled: 0,
        },
      };
    } else if (
      path === `/api/action-items/my/${itemId}` ||
      path === `/api/boards/${boardId}/action-items/${itemId}`
    )
      body = { ...calendar, actionItem: item };
    else if (path === `/api/boards/${boardId}/action-items`) {
      reads.board++;
      body = { ...calendar, board, items: [item] };
    } else if (path.endsWith('/action-items/assignee-candidates'))
      body = { ...calendar, candidates: [item.assignee] };
    else if (path.endsWith('/series/action-items'))
      body = {
        ...calendar,
        series: null,
        items: [],
        pagination: { total: 0, page: 1, pages: 1 },
      };
    else if (path.endsWith('/export/status'))
      body = { available: false, authorsAllowed: false, formats: [] };
    else throw new Error(`Unexpected calendar fixture request: ${path}`);
    await route.fulfill({ json: body });
  });
  return {
    errors,
    writes,
    reads,
    releaseUi: () => releaseUi?.(),
    uiRequested: () => uiRequested,
  };
}

for (const [width, theme] of [
  [1440, 'light'],
  [390, 'dark'],
]) {
  test(`global dates wait for UI config and retain the calendar label ${width}/${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const mock = await fixture(page, { delayedUi: true, theme });
    await page.goto('/myboards');
    await expect.poll(mock.uiRequested).toBe(true);
    await expect(page.locator('.board-tile')).toHaveCount(0);
    mock.releaseUi();
    await expect(page.locator('.board-tile time')).toHaveText('11/18/2026');
    await expect(page.locator('.board-tile')).toContainText('Nov 18, 2026');
    const capacityHint = page.getByRole('button', {
      name: 'How this is counted',
    });
    await capacityHint.click();
    const tooltip = page.getByRole('tooltip');
    await expect(tooltip).toContainText(
      'Includes boards open for participants',
    );
    await expect(tooltip).not.toContainText('Server data as of');
    await capacityHint.press('Escape');
    await page.locator('.myboards-filters-trigger').click();
    const picker = page.locator('[data-test="range-trigger"]');
    await expect(picker).toHaveAccessibleName(
      `Created date (${zone}): All dates`,
    );
    await expect(picker).toContainText(`Created (${zone})`);
    await picker.click();
    await expect(page.locator('.date-range-popup')).toContainText(
      `Created date (${zone})`,
    );
    await page.locator('.date-range-popup').press('Escape');
    await expect(picker).toBeFocused();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    ).toBe(true);
    expect(mock.errors).toEqual([]);
    expect(mock.writes).toEqual([]);
  });
}

test('global midnight refreshes authoritative dashboard overdue without changing DATE', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/my-action-items');
  const row = page.locator('.task-list .task-row');
  const date = page.locator('.task-details .action-item-meta time');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.task-overdue')).toHaveCount(0);
  await expect(
    page.getByRole('radio', { name: /^0\s*Overdue$/ }),
  ).toBeVisible();
  await expect(date.locator('.action-item-calendar-date')).toHaveText(
    'Nov 18, 2026',
  );
  await expect(date).toHaveAttribute('datetime', '2026-11-18');
  const previous = mock.reads.personal;
  await page.clock.fastForward(
    await page.evaluate((end) => end - Date.now() + 10, boundary),
  );
  await expect.poll(() => mock.reads.personal).toBeGreaterThan(previous);
  await expect(row).toHaveCount(1);
  await expect(row.locator('.task-overdue')).toHaveText('Overdue');
  const overdue = page.getByRole('radio', { name: /^1\s*Overdue$/ });
  await expect(overdue).toBeVisible();
  await expect(date).toHaveClass(/action-item-due-overdue/);
  await overdue.check();
  await expect(row).toHaveCount(1);
  await expect(date).toHaveAttribute('datetime', '2026-11-18');
  expect(mock.errors).toEqual([]);
  expect(mock.writes).toEqual([]);
});

test('global midnight preserves an open HTTP task editor and its unsaved draft', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await page.locator('.board-item-summary').click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.action-item-row').click();
  await dialog
    .getByRole('button', { name: 'Edit action item', exact: true })
    .click();
  const title = dialog.locator('#action-item-title');
  await title.fill('Unsaved calendar draft');
  const handle = await title.elementHandle();
  const previous = mock.reads.board;
  await page.clock.fastForward(
    await page.evaluate((end) => end - Date.now() + 10, boundary),
  );
  await expect.poll(() => mock.reads.board).toBeGreaterThan(previous);
  await expect(title).toHaveValue('Unsaved calendar draft');
  expect(
    await handle.evaluate(
      (element) => element === document.querySelector('#action-item-title'),
    ),
  ).toBe(true);
  await expect(
    dialog.locator('.action-item-form .date-range-trigger'),
  ).toHaveText('2026-11-18');
  expect(mock.errors).toEqual([]);
  expect(mock.writes).toEqual([]);
});
