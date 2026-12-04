import { test, expect } from '@playwright/test';

test.setTimeout(30000);
const actorId = '11111111-1111-4111-8111-111111111111';
const boardId = '22222222-2222-4222-8222-222222222222';
const id = (n) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const todayUtc = '2030-01-10';
async function fixture(
  page,
  { paged = false, language = 'ru', theme = 'light', legacy = false } = {},
) {
  await page.addInitScript(
    ({ language, theme }) => {
      document.cookie = `lang=${language};path=/`;
      localStorage.setItem('retro-theme', theme);
    },
    { language, theme },
  );
  const record = (number, status, dueDate) => ({
    id: id(number),
    boardId,
    title: `Task ${number}`,
    status,
    dueDate,
    description: `Private description ${number}\nSecond line`,
    assigneeId: actorId,
    assignee: { id: actorId, name: 'Example' },
    version: '1',
    board: {
      id: boardId,
      name: 'Long retrospective name that wraps without hiding its full meaning',
      phase: 'discussion',
      createdAt: '2026-11-20T00:00:00Z',
    },
    capabilities: {
      canEditMetadata: false,
      canDelete: false,
      allowedStatuses: [],
    },
    sourceCard:
      number === 1 || number === 3
        ? {
            id: id(99),
            text: 'Real source first line\nReal source second line',
          }
        : null,
  });
  let records = [
    record(1, 'open', '2030-01-08'),
    record(2, 'in_progress', '2030-01-09'),
    record(3, 'open', '2030-01-12'),
    record(4, 'in_progress', null),
    record(5, 'done', '2030-01-01'),
    record(6, 'cancelled', null),
  ];
  if (paged)
    for (let n = 10; n < 30; n++)
      records.push(
        record(n, 'open', '2030-01-09'),
        record(n + 30, 'open', '2030-01-15'),
      );
  const queries = [],
    errors = [],
    pending = [];
  let heldList = false,
    heldDetail = null,
    failed = false;
  page.on('pageerror', (error) => errors.push(error.message));
  const overdue = (item) =>
    ['open', 'in_progress'].includes(item.status) &&
    item.dueDate &&
    item.dueDate < todayUtc;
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
    const url = new URL(route.request().url());
    let body,
      status = 200;
    if (url.pathname === '/api/auth/me')
      body = {
        sessionId: 'my-tasks-b-session',
        user: { sub: actorId, name: 'Example', type: 'ldap' },
      };
    else if (url.pathname === '/api/ui')
      body = {
        providers: {},
        policies: {},
        displayTimeZone: 'UTC',
        serverTime: Date.parse(`${todayUtc}T12:00:00Z`),
      };
    else if (url.pathname === '/api/action-items/my') {
      const query = Object.fromEntries(url.searchParams);
      queries.push(query);
      if (failed) {
        status = 503;
        body = { code: 'SERVER_ERROR' };
      } else {
        const window = (rows, requested) => {
          const pages = Math.max(1, Math.ceil(rows.length / 20));
          const page = Math.min(pages, Math.max(1, Number(requested) || 1));
          return {
            items: rows.slice((page - 1) * 20, page * 20),
            pagination: { total: rows.length, page, pages },
          };
        };
        const urgent = records
          .filter(overdue)
          .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
        let normal = records.filter(
          (item) =>
            !overdue(item) &&
            (query.tasksFilter === 'all' ||
              (query.tasksFilter === 'unfinished'
                ? ['open', 'in_progress'].includes(item.status)
                : item.status === query.tasksFilter)),
        );
        if (query.sort === 'deadline')
          normal.sort((a, b) =>
            (a.dueDate || '9999').localeCompare(b.dueDate || '9999'),
          );
        body = {
          today: todayUtc,
          timeZone: 'UTC',
          todayUtc,
          ...(!legacy && {
            activeTotal: records.filter((item) =>
              ['open', 'in_progress'].includes(item.status),
            ).length,
          }),
          sections: {
            overdue: window(urgent, query.overduePage),
            tasks: window(normal, query.tasksPage),
          },
        };
      }
      if (heldList) await new Promise((resolve) => pending.push(resolve));
    } else if (url.pathname.startsWith('/api/action-items/my/')) {
      const item = records.find((row) => url.pathname.endsWith('/' + row.id));
      status = item ? 200 : 404;
      body = item
        ? { actionItem: item, today: todayUtc, timeZone: 'UTC', todayUtc }
        : { code: 'ACTION_ITEM_NOT_FOUND' };
      if (heldDetail && url.pathname.endsWith('/' + heldDetail))
        await new Promise((resolve) => pending.push(resolve));
    } else
      throw new Error(
        `Unexpected MyTasks fixture request ${route.request().method()} ${url.pathname}`,
      );
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return {
    queries,
    errors,
    pending,
    holdList() {
      heldList = true;
    },
    holdDetail(value) {
      heldDetail = value;
    },
    release() {
      heldList = false;
      heldDetail = null;
      pending.splice(0).forEach((resolve) => resolve());
    },
    fail(value = true) {
      failed = value;
    },
    clearOverdue() {
      records = records.filter((item) => !overdue(item));
    },
    clearActive() {
      records = records.filter((item) =>
        ['done', 'cancelled'].includes(item.status),
      );
    },
  };
}
const upper = (page) => page.locator('.personal-section-overdue');
const lower = (page) => page.locator('.personal-section-tasks');
const row = (section, number) =>
  section.locator('.action-item-row').filter({
    has: section.page().getByText(`Task ${number}`, { exact: true }),
  });
async function clickControl(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await locator.click();
}
async function choose(page, label, value) {
  await clickControl(
    page,
    lower(page)
      .locator('.personal-action-item-tools')
      .getByRole('button', { name: new RegExp(`^${label}:`) }),
  );
  await page.getByRole('menuitemradio', { name: value, exact: true }).click();
}
async function settled(page) {
  await expect(
    page.locator(
      '.action-item-expansion-enter-active, .action-item-expansion-leave-active',
    ),
  ).toHaveCount(0);
}

test('MyTasks B independent pages, lower-only status/sort and exact section query', async ({
  page,
}) => {
  const mock = await fixture(page, { paged: true });
  await page.goto('/my-action-items');
  const active = page.getByRole('status', { name: 'Активные задачи: 44' });
  await expect(active).toHaveText('44');
  await expect(upper(page).locator('.action-item-row')).toHaveCount(20);
  await expect(lower(page).locator('.action-item-row')).toHaveCount(20);
  expect(mock.queries[0]).toEqual({
    view: 'sections',
    tasksFilter: 'unfinished',
    sort: 'retro_date',
    overduePage: '1',
    tasksPage: '1',
  });
  const upperTitles = await upper(page)
    .locator('.action-item-row strong')
    .allTextContents();
  await clickControl(
    page,
    lower(page).getByRole('button', { name: 'Продолжить', exact: true }),
  );
  await expect(lower(page).locator('.pagination span')).toHaveText('2 / 2');
  expect(mock.queries.at(-1).overduePage).toBe('1');
  await expect(upper(page).locator('.action-item-row strong')).toHaveText(
    upperTitles,
  );
  await choose(page, 'Статус', 'Выполнена');
  await expect(lower(page).locator('.action-item-row strong')).toHaveText([
    'Task 5',
  ]);
  await expect(active).toHaveText('44');
  await choose(page, 'Сортировка', 'По сроку');
  await clickControl(
    page,
    upper(page).getByRole('button', { name: 'Продолжить', exact: true }),
  );
  await expect(upper(page).locator('.pagination span')).toHaveText('2 / 2');
  expect(mock.queries.at(-1)).toEqual({
    view: 'sections',
    tasksFilter: 'done',
    sort: 'deadline',
    overduePage: '2',
    tasksPage: '1',
  });
  await expect(lower(page).locator('.action-item-row strong')).toHaveText([
    'Task 5',
  ]);
  await expect(
    page.locator('.my-action-items-page > a[href="/myboards"]'),
  ).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('active task count reaches zero without counting finished tasks', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/my-action-items');
  await expect(
    page.getByRole('status', { name: 'Активные задачи: 4' }),
  ).toHaveText('4');
  await choose(page, 'Статус', 'Любой');
  await expect(lower(page).locator('.action-item-row strong')).toContainText([
    'Task 5',
    'Task 6',
  ]);
  mock.clearActive();
  await page.getByRole('button', { name: 'Обновить задачи' }).click();
  await expect(
    page.getByRole('status', { name: 'Активные задачи: 0' }),
  ).toHaveText('0');
  await expect(lower(page).locator('.action-item-row')).toHaveCount(2);
  await expect(upper(page)).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('legacy section totals are used only for the unfinished filter', async ({
  page,
}) => {
  const mock = await fixture(page, { legacy: true, language: 'en' });
  await page.goto('/my-action-items');
  const active = page.getByRole('status', { name: /^Active tasks:/ });
  await expect(active).toHaveText('4');
  await choose(page, 'Status', 'Done');
  await expect(lower(page).locator('.action-item-row strong')).toHaveText([
    'Task 5',
  ]);
  await expect(active).toHaveCount(0);
  expect(mock.queries).toHaveLength(2);
  expect(mock.errors).toEqual([]);
});

test('MyTasks B lower criteria preserve an open overdue detail and normal filter closes after leave without hanging', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/my-action-items');
  await row(upper(page), 1).click();
  await expect(page.locator('.action-item-detail')).toHaveAttribute(
    'data-action-item-id',
    id(1),
  );
  await settled(page);
  const detail = await page.locator('.action-item-detail').elementHandle();
  mock.holdList();
  try {
    await choose(page, 'Статус', 'Выполнена');
    await expect.poll(() => mock.pending.length).toBe(1);
    expect(await detail.evaluate((node) => node.isConnected)).toBe(true);
    await expect(upper(page).locator('.action-item-row')).toHaveCount(2);
    mock.release();
    await expect(lower(page).locator('.action-item-row strong')).toHaveText([
      'Task 5',
    ]);
    await choose(page, 'Статус', 'Незавершённые');
    await row(lower(page), 3).click();
    await expect(page.locator('.action-item-detail')).toHaveAttribute(
      'data-action-item-id',
      id(3),
    );
    await settled(page);
    await choose(page, 'Статус', 'Выполнена');
    await expect(lower(page).locator('.action-item-row strong')).toHaveText([
      'Task 5',
    ]);
    await expect(page.locator('.action-item-detail')).toHaveCount(0);
    await expect(upper(page).locator('.action-item-row')).toHaveCount(2);
    expect(mock.errors).toEqual([]);
  } finally {
    mock.release();
  }
});

for (const first of ['overdue', 'tasks'])
  test(`MyTasks B one accordion after-leave then enter, latest click and late read first=${first}`, async ({
    page,
  }) => {
    const mock = await fixture(page);
    await page.goto('/my-action-items');
    const a = first === 'overdue' ? 1 : 3,
      b = first === 'overdue' ? 3 : 1;
    const aSection = first === 'overdue' ? upper(page) : lower(page),
      bSection = first === 'overdue' ? lower(page) : upper(page);
    await row(aSection, a).click();
    await expect(page.locator('.action-item-detail')).toHaveAttribute(
      'data-action-item-id',
      id(a),
    );
    await settled(page);
    await page.evaluate(() => {
      const outgoing = document.querySelector('.action-item-expansion');
      window.myTasksFrames = [];
      window.myTasksSampling = true;
      const sample = () => {
        if (!window.myTasksSampling) return;
        window.myTasksFrames.push({
          old: outgoing.isConnected
            ? outgoing.getBoundingClientRect().height
            : null,
          next: [...document.querySelectorAll('.action-item-expansion')]
            .filter((node) => node !== outgoing)
            .map((node) => node.getBoundingClientRect().height),
        });
        requestAnimationFrame(sample);
      };
      sample();
    });
    await row(bSection, b).click();
    await expect(page.locator('.action-item-detail')).toHaveAttribute(
      'data-action-item-id',
      id(b),
    );
    await settled(page);
    const frames = await page.evaluate(() => {
      window.myTasksSampling = false;
      return window.myTasksFrames;
    });
    expect(
      frames.some((frame) => frame.old > 0 && frame.old < frames[0].old - 1),
      JSON.stringify(frames),
    ).toBe(true);
    expect(
      frames.every(
        (frame) => !frame.next.some((h) => h > 0) || frame.old === null,
      ),
      JSON.stringify(frames),
    ).toBe(true);
    await row(aSection, a).evaluate((node) => node.click());
    await row(bSection, b).evaluate((node) => node.click());
    await row(aSection, a).evaluate((node) => node.click());
    await expect(page.locator('.action-item-detail')).toHaveAttribute(
      'data-action-item-id',
      id(a),
    );
    await settled(page);
    mock.holdDetail(id(b));
    try {
      await row(bSection, b).click();
      await expect.poll(() => mock.pending.length).toBe(1);
      await row(aSection, a).click();
      await expect(page.locator('.action-item-detail')).toHaveAttribute(
        'data-action-item-id',
        id(a),
      );
      mock.release();
      await settled(page);
      await expect(page.locator('.action-item-detail')).toHaveCount(1);
      await expect(page.locator('.action-item-detail')).toHaveAttribute(
        'data-action-item-id',
        id(a),
      );
      expect(mock.errors).toEqual([]);
    } finally {
      mock.release();
    }
  });

test('MyTasks B read error retains overdue, authoritative zero hides it and a fresh read recovers', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/my-action-items');
  await expect(upper(page).locator('.action-item-row')).toHaveCount(2);
  const active = page.getByRole('status', { name: /^Активные задачи:/ });
  await expect(active).toHaveText('4');
  mock.fail();
  await page
    .getByRole('button', { name: 'Обновить задачи', exact: true })
    .click();
  await expect(page.locator('.connection-banner')).toBeVisible();
  await expect(active).toHaveCount(0);
  await expect(upper(page).locator('.action-item-row')).toHaveCount(2);
  await expect(upper(page).locator('.personal-section-count')).toHaveCount(0);
  mock.fail(false);
  mock.clearOverdue();
  await page
    .getByRole('button', { name: 'Обновить задачи', exact: true })
    .click();
  await expect(upper(page)).toHaveCount(0);
  await expect(lower(page).locator('.action-item-row')).toHaveCount(2);
  await expect(active).toHaveText('2');
  expect(mock.errors).toEqual([]);
});

test('MyTasks B off-page selected fallback keeps retrospective/status/due and the actual source preview', async ({
  page,
}) => {
  const mock = await fixture(page, { paged: true });
  await page.goto('/my-action-items');
  await row(lower(page), 3).click();
  await expect(page.locator('.action-item-detail')).toHaveAttribute(
    'data-action-item-id',
    id(3),
  );
  await settled(page);
  await clickControl(
    page,
    lower(page).getByRole('button', { name: 'Продолжить', exact: true }),
  );
  const fallback = page.locator('.personal-action-item-fallback');
  await expect(fallback.locator('.action-item-detail')).toHaveAttribute(
    'data-action-item-id',
    id(3),
  );
  await expect(fallback.locator('.action-item-retro')).toHaveText(
    'Long retrospective name that wraps without hiding its full meaning',
  );
  await expect(
    fallback.locator('.action-item-meta .action-item-status'),
  ).toHaveText('Открыта');
  await expect(fallback.locator('.action-item-meta time')).toHaveAttribute(
    'datetime',
    '2030-01-12',
  );
  await expect(fallback.locator('.action-item-source-text')).toHaveText(
    'Real source first line\nReal source second line',
  );
  await expect(fallback.locator('.action-item-source button')).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('MyTasks B aligned columns, full-height red marker, accessible local filters and narrow themes', async ({
  browser,
  baseURL,
}) => {
  for (const [width, language, theme] of [
    [1440, 'ru', 'light'],
    [390, 'ru', 'dark'],
    [320, 'ru', 'light'],
    [320, 'en', 'dark'],
  ]) {
    const context = await browser.newContext({
      baseURL,
      viewport: { width, height: 1000 },
      hasTouch: width < 600,
    });
    const page = await context.newPage();
    const mock = await fixture(page, { language, theme });
    await page.goto('/my-action-items');
    const heading = page.locator('.my-action-items-page .page-heading');
    const refresh = heading.getByRole('button', {
      name: language === 'ru' ? 'Обновить задачи' : 'Refresh action items',
    });
    await expect(refresh).toBeVisible();
    expect((await refresh.boundingBox()).height).toBe(width < 600 ? 44 : 36);
    await expect(
      heading.getByRole('status', {
        name: language === 'ru' ? 'Активные задачи: 4' : 'Active tasks: 4',
      }),
    ).toHaveText('4');
    await row(upper(page), 1).click();
    await expect(page.locator('.action-item-detail')).toHaveAttribute(
      'data-action-item-id',
      id(1),
    );
    await settled(page);
    await expect(page.locator('.action-item-detail')).toHaveCSS(
      'padding-top',
      '4px',
    );
    await expect(page.locator('.action-item-detail')).toHaveCSS(
      'padding-bottom',
      '12px',
    );
    const metrics = await page.evaluate(() => {
      const urgent = document.querySelector(
          '.personal-section-overdue .action-item-row',
        ),
        normal = document.querySelector(
          '.personal-section-tasks .action-item-row',
        );
      const marker = getComputedStyle(urgent.parentElement, '::before');
      const markerAlignment = [
        ...document.querySelectorAll('.personal-section-overdue li.is-overdue'),
      ].map((item) => {
        const marker = getComputedStyle(item, '::before');
        const row = item.querySelector('.action-item-row');
        const detail = item.querySelector('.action-item-expansion');
        const contentTop = item.getBoundingClientRect().top + item.clientTop;
        const markerTop = contentTop + parseFloat(marker.top);
        const markerBottom =
          contentTop + item.clientHeight - parseFloat(marker.bottom);
        return {
          top: markerTop - row.getBoundingClientRect().top,
          bottom: markerBottom - (detail || row).getBoundingClientRect().bottom,
        };
      });
      const headings = [
        ...document.querySelectorAll('.personal-action-items-columns > span'),
      ]
        .slice(0, 4)
        .map((node) => node.getBoundingClientRect());
      const cells = [...urgent.children]
        .slice(1)
        .map((node) => node.getBoundingClientRect());
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        markerWidth: marker.borderLeftWidth,
        markerColor: marker.borderLeftColor,
        markerPosition: marker.position,
        markerAlignment,
        rowHeight: urgent.getBoundingClientRect().height,
        rowMinimum: getComputedStyle(urgent).minHeight,
        danger: getComputedStyle(document.documentElement)
          .getPropertyValue('--danger')
          .trim(),
        titleDelta: Math.abs(
          urgent.querySelector('strong').getBoundingClientRect().x -
            normal.querySelector('strong').getBoundingClientRect().x,
        ),
        columnDeltas: cells.map((box, i) => Math.abs(box.x - headings[i].x)),
        retroTitle: normal
          .querySelector('.action-item-retro')
          .getAttribute('title'),
        nestedLinks: document.querySelectorAll('.action-item-row a').length,
        filterHeight: document
          .querySelector('.personal-action-item-tools .choice-trigger')
          .getBoundingClientRect().height,
        controlSize: parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            '--control-size',
          ),
        ),
        coarsePointer: matchMedia('(pointer: coarse)').matches,
      };
    });
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.titleDelta).toBeLessThan(0.1);
    expect(metrics.markerWidth).toBe('2px');
    expect(metrics.markerPosition).toBe('absolute');
    expect(metrics.markerAlignment).toHaveLength(2);
    for (const { top, bottom } of metrics.markerAlignment) {
      expect(Math.abs(top)).toBeLessThanOrEqual(1);
      expect(Math.abs(bottom)).toBeLessThanOrEqual(1);
    }
    if (width > 760) {
      expect(metrics.rowMinimum).toBe('44px');
      expect(metrics.rowHeight).toBeGreaterThan(44);
      for (const delta of metrics.columnDeltas) expect(delta).toBeLessThan(0.1);
    }
    expect(metrics.retroTitle).toBe(
      'Long retrospective name that wraps without hiding its full meaning',
    );
    expect(metrics.nestedLinks).toBe(0);
    // Shared controls use the accepted 36px fine-pointer / 40px touch token.
    // Require exact consistency, rather than the legacy standalone 43px size.
    expect(metrics.controlSize).toBe(metrics.coarsePointer ? 40 : 36);
    expect(metrics.filterHeight).toBe(metrics.controlSize);
    await expect(
      page.locator('.action-item-detail .action-item-meta'),
    ).toHaveCount(0);
    await expect(page.locator('.action-item-source-text')).toHaveText(
      'Real source first line\nReal source second line',
    );
    await expect(
      lower(page).locator('.personal-action-item-tools strong'),
    ).toHaveText(
      language === 'ru' ? ['Статус:', 'Сортировка:'] : ['Status:', 'Sort:'],
    );
    const sortOverflow = await lower(page)
      .locator('.personal-sort .choice-label')
      .evaluate((label) => label.scrollWidth - label.clientWidth);
    expect(sortOverflow).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: test
        .info()
        .outputPath(`my-tasks-b-${width}-${language}-${theme}.png`),
      fullPage: true,
    });
    expect(mock.errors).toEqual([]);
    await context.close();
  }
});
