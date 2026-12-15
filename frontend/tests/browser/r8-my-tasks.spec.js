import { test, expect } from '@playwright/test';

test.setTimeout(30000);
const actorId = '11111111-1111-4111-8111-111111111111';
const boardId = '22222222-2222-4222-8222-222222222222';
const id = (n) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const todayUtc = '2030-01-10';
const sampleTitles = {
  ru: [
    'Согласовать порядок передачи задач на ревью',
    'Проверить сборку перед демонстрацией',
    'Обновить памятку дежурного',
    'Собрать вопросы к следующей встрече',
    'Назначить ведущего ретро',
    'Обновить шаблон доски',
  ],
  en: [
    'Agree on the review handoff',
    'Check the build before the demo',
    'Update the on-call guide',
    'Collect questions for the next retro',
    'Choose the next facilitator',
    'Update the board template',
  ],
};
const unscheduledTitles = {
  ru: 'Собрать вопросы к следующей встрече и передать команде подробный список решений, которые осталось проверить',
  en: 'Collect questions for the next retrospective and share a detailed list of the decisions the team still needs to verify',
};
async function fixture(
  page,
  {
    paged = false,
    language = 'ru',
    theme = 'light',
    visualStyle = 'classic',
    editable = false,
    metadataEditable = false,
    samples = false,
  } = {},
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
    title: samples
      ? (number === 4 && unscheduledTitles[language]) ||
        sampleTitles[language][number - 1] ||
        sampleTitles[language][number % 6] + ' · ' + number
      : `Task ${number}`,
    status,
    dueDate,
    description: samples
      ? language === 'ru'
        ? 'Договориться, кто берёт изменения на проверку и когда автору напомнить о запросе.'
        : 'Agree on who reviews a change and when the author should follow up.'
      : `Private description ${number}\nSecond line`,
    assigneeId: actorId,
    assignee: { id: actorId, name: 'Example' },
    version: '1',
    board: {
      id: boardId,
      name: samples
        ? language === 'ru'
          ? 'Ретроспектива команды продукта'
          : 'Product team retrospective'
        : 'Long retrospective name that wraps without hiding its full meaning',
      phase: 'discussion',
      createdAt: '2026-11-20T00:00:00Z',
    },
    capabilities: {
      canEditMetadata: metadataEditable && number === 1,
      canDelete: false,
      allowedStatuses: editable
        ? ['open', 'in_progress', 'done', 'cancelled']
        : [],
    },
    sourceCard:
      number === 1 || number === 3
        ? {
            id: id(99),
            columnName:
              language === 'ru'
                ? 'Что стоит обсудить на следующей встрече'
                : 'What to discuss at the next meeting',
            columnColor: 'mint',
            text: samples
              ? language === 'ru'
                ? 'Два изменения ждали ревью до следующего планирования. Хочется видеть, кто уже взял запрос.'
                : 'Two changes waited for review until planning. It would help to see who has picked up each request.'
              : 'Real source first line\nReal source second line',
          }
        : null,
  });
  let records = [
    record(1, 'open', '2030-01-08'),
    record(2, 'in_progress', '2030-01-09'),
    record(3, 'open', '2030-01-12'),
    record(4, 'in_progress', null),
    record(5, 'done', '2030-01-09'),
    record(6, 'cancelled', null),
  ];
  if (paged)
    for (let n = 10; n < 30; n++)
      records.push(
        record(n, 'open', '2030-01-09'),
        record(n + 30, 'open', '2030-01-15'),
      );
  const queries = [],
    statusWrites = [],
    metadataWrites = [],
    errors = [],
    pending = [];
  let heldList = false,
    heldDetail = null,
    failedDetail = null,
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
          visualStyle,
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
    else if (url.pathname === '/api/boards/series/mine') body = { series: [] };
    else if (url.pathname === '/api/preferences/ai-profile-sharing')
      body = { pendingIncomingCount: 0, incoming: [], outgoing: [] };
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
        const counts = {
          all: records.length,
          overdue: records.filter(overdue).length,
        };
        for (const status of ['open', 'in_progress', 'done', 'cancelled'])
          counts[status] = records.filter(
            (row) => row.status === status,
          ).length;
        const chosen = records.filter(
          (row) =>
            query.filter === 'all' ||
            (query.filter === 'overdue'
              ? overdue(row)
              : row.status === query.filter),
        );
        if (query.sort === 'deadline')
          chosen.sort((a, b) =>
            (a.dueDate || '9999').localeCompare(b.dueDate || '9999'),
          );
        const slice = window(chosen, query.page);
        body = {
          today: todayUtc,
          todayUtc,
          timeZone: 'UTC',
          counts,
          ...slice,
          items: slice.items.map(({ sourceCard, ...row }) => row),
        };
      }
      if (heldList) await new Promise((resolve) => pending.push(resolve));
    } else if (
      route.request().method() === 'POST' &&
      url.pathname.endsWith('/status')
    ) {
      const row = records.find(
        (item) =>
          url.pathname ===
          '/api/boards/' + boardId + '/action-items/' + item.id + '/status',
      );
      const command = route.request().postDataJSON();
      statusWrites.push({ itemId: row.id, command });
      expect(
        editable && row.capabilities.allowedStatuses.includes(command.status),
      ).toBe(true);
      expect(command.expectedVersion).toBe(row.version);
      row.status = command.status;
      row.version = String(BigInt(row.version) + 1n);
      body = {
        ok: true,
        status: 'applied',
        commandId: command.commandId,
        stream: null,
        result: { refs: { boardId, actionItemId: row.id } },
        value: row,
      };
    } else if (url.pathname === `/api/boards/${boardId}/action-items`) {
      body = {
        board: records[0].board,
        items: records.map(({ sourceCard, ...row }) => row),
        today: todayUtc,
        timeZone: 'UTC',
      };
    } else if (
      url.pathname === `/api/boards/${boardId}/action-items/assignee-candidates`
    ) {
      body = { candidates: [{ id: actorId, name: 'Example' }] };
    } else if (
      url.pathname.startsWith(`/api/boards/${boardId}/action-items/`)
    ) {
      const item = records.find((row) => url.pathname.endsWith('/' + row.id));
      if (route.request().method() === 'PATCH') {
        const command = route.request().postDataJSON();
        metadataWrites.push(command);
        expect(item.capabilities.canEditMetadata).toBe(true);
        expect(command.expectedVersion).toBe(item.version);
        Object.assign(item, command.patch);
        item.version = String(BigInt(item.version) + 1n);
        body = {
          ok: true,
          status: 'applied',
          commandId: command.commandId,
          stream: null,
          result: { refs: { boardId, actionItemId: item.id } },
          value: item,
        };
      } else {
        status = item ? 200 : 404;
        body = item
          ? { actionItem: item, today: todayUtc, timeZone: 'UTC' }
          : { code: 'ACTION_ITEM_NOT_FOUND' };
      }
    } else if (url.pathname.startsWith('/api/action-items/my/')) {
      const item = records.find((row) => url.pathname.endsWith('/' + row.id));
      if (failedDetail && url.pathname.endsWith('/' + failedDetail)) {
        status = 503;
        body = { code: 'SERVER_ERROR' };
      } else {
        status = item ? 200 : 404;
        body = item
          ? { actionItem: item, today: todayUtc, timeZone: 'UTC', todayUtc }
          : { code: 'ACTION_ITEM_NOT_FOUND' };
      }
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
    statusWrites,
    metadataWrites,
    errors,
    pending,
    holdList() {
      heldList = true;
    },
    holdDetail(value) {
      heldDetail = value;
    },
    failDetail(value) {
      failedDetail = value;
    },
    release() {
      heldList = false;
      heldDetail = null;
      pending.splice(0).forEach((resolve) => resolve());
    },
    fail(value = true) {
      failed = value;
    },
    revokeMetadata() {
      records[0].capabilities.canEditMetadata = false;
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
const list = (page) => page.getByRole('navigation', { name: 'Все задачи' });
const row = (page, number) =>
  list(page).getByRole('button', {
    name: new RegExp('^Task ' + number + '\\b'),
  });
const radio = (page, label) =>
  page.getByRole('radio', { name: new RegExp(label + '$') });
const details = (page) => page.locator('.task-details');
test('the task menu opens the existing editor only for an editable task and refreshes the dashboard on save', async ({
  page,
}) => {
  const mock = await fixture(page, { metadataEditable: true });
  await page.goto('/my-action-items?item=' + id(1));
  const actions = details(page).getByRole('button', {
    name: 'Действия с задачей',
  });
  await actions.click();
  await page.getByRole('menuitem', { name: 'Редактировать' }).click();
  const editor = page.getByRole('dialog', { name: 'Редактирование задачи' });
  const title = editor.getByRole('textbox', { name: 'Заголовок' });
  await expect(title).toBeFocused();
  await title.fill('Обновлённая задача');
  await editor.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(
    details(page).getByRole('heading', { name: 'Обновлённая задача' }),
  ).toBeVisible();
  await expect(actions).toBeFocused();
  await expect(page).toHaveURL(new RegExp('/my-action-items\\?item=' + id(1)));
  expect(mock.metadataWrites).toEqual([
    expect.objectContaining({
      expectedVersion: '1',
      patch: { title: 'Обновлённая задача' },
    }),
  ]);
  await row(page, 2).click();
  await actions.click();
  await expect(
    page.getByRole('menuitem', { name: 'Редактировать' }),
  ).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('the task editor rechecks metadata permissions before opening', async ({
  page,
}) => {
  const mock = await fixture(page, { metadataEditable: true });
  await page.goto('/my-action-items?item=' + id(1));
  const actions = details(page).getByRole('button', {
    name: 'Действия с задачей',
  });
  await actions.click();
  const edit = page.getByRole('menuitem', { name: 'Редактировать' });
  await expect(edit).toBeVisible();
  mock.revokeMetadata();
  const fresh = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/boards/${boardId}/action-items/${id(1)}`,
  );
  await edit.click();
  await fresh;
  await expect(
    page.getByRole('dialog', { name: 'Редактирование задачи' }),
  ).toHaveCount(0);
  await actions.click();
  await expect(edit).toHaveCount(0);
  expect(mock.metadataWrites).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test('dashboard counts all matching assignments once, overdue overlaps active states and filtering resets the page', async ({
  page,
}) => {
  const mock = await fixture(page, { paged: true });
  await page.goto('/my-action-items');
  await expect(
    page.getByRole('status', { name: 'Активные задачи: 44' }),
  ).toHaveText('44');
  const group = page.getByRole('radiogroup', { name: 'Фильтр задач' });
  await expect(group.locator('label')).toHaveText([
    '46Все',
    '42Открытые',
    '2В работе',
    '1Выполненные',
    '22Просроченные',
    '1Отменённые',
  ]);
  await expect(radio(page, 'Все')).toBeChecked();
  expect(mock.queries[0]).toEqual({
    view: 'dashboard',
    filter: 'all',
    sort: 'deadline',
    page: '1',
  });
  await expect(
    details(page).getByRole('heading', { name: 'Task 1' }),
  ).toBeVisible();
  await group.getByRole('radio', { name: /Открытые$/ }).check();
  await expect(row(page, 1)).toContainText('Просрочена');
  await list(page).getByRole('button', { name: 'Следующая страница' }).click();
  await expect.poll(() => mock.queries.at(-1)?.page).toBe('2');
  await radio(page, 'Просроченные').check();
  await expect.poll(() => mock.queries.at(-1)?.filter).toBe('overdue');
  await expect(list(page).locator('.task-row')).toHaveCount(20);
  expect(mock.queries.at(-1)?.page).toBe('1');
  await radio(page, 'Выполненные').check();
  await expect(list(page).locator('.task-row')).toHaveCount(1);
  await expect(row(page, 5)).not.toContainText('Просрочена');
  await expect(
    details(page).getByRole('heading', { name: 'Task 5' }),
  ).toBeVisible();
  await group.locator('input:checked').press('End');
  await expect(radio(page, 'Отменённые')).toBeChecked();
  await expect(row(page, 6)).toBeVisible();
  await expect(row(page, 6).locator('.task-due')).toHaveText('Срок: —');
  await expect(row(page, 6).locator('.task-due time')).toHaveCount(0);
  await group.locator('input:checked').press('Home');
  await expect(radio(page, 'Все')).toBeChecked();
  expect(mock.errors).toEqual([]);
});

for (const [width, theme] of [
  [1440, 'light'],
  [390, 'dark'],
]) {
  test(`switching filters keeps the filter row in place while results load at ${width}px`, async ({
    page,
  }) => {
    const mock = await fixture(page, { theme });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/my-action-items');
    const workspace = page.locator('.my-action-items-page');
    await expect(row(page, 1)).toBeVisible();
    await expect(workspace).toHaveAttribute('aria-busy', 'false');
    const filters = page.getByRole('radiogroup', { name: 'Фильтр задач' });
    const top = () =>
      filters.evaluate((node) => node.getBoundingClientRect().top + scrollY);
    const before = await top();

    mock.holdList();
    await radio(page, 'Выполненные').check();
    await expect.poll(() => mock.pending.length).toBe(1);
    await expect(workspace).toHaveAttribute('aria-busy', 'true');
    await expect(
      page.getByRole('status').filter({ hasText: /^Загрузка/ }),
    ).toHaveCount(0);
    await expect(workspace.locator('.task-frame')).toBeAttached();
    await expect(row(page, 1)).toHaveCount(0);
    expect(await top()).toBeCloseTo(before, 0);

    mock.release();
    await expect(row(page, 5)).toBeVisible();
    await expect(workspace).toHaveAttribute('aria-busy', 'false');
    expect(await top()).toBeCloseTo(before, 0);
    expect(mock.errors).toEqual([]);
  });
}

test('switching tasks keeps the previous details readable until the response and shows a retryable error on failure', async ({
  page,
}) => {
  const mock = await fixture(page, { editable: true });
  await page.goto('/my-action-items');
  const pane = details(page);
  const title = pane.getByRole('heading', { level: 2 });
  const actions = pane.getByRole('button', { name: 'Действия с задачей' });
  const control = pane.getByRole('button', { name: /^Статус:/ });
  await expect(title).toHaveText('Task 1');
  mock.holdDetail(id(2));
  await row(page, 2).click();
  await expect.poll(() => mock.pending.length).toBe(1);
  await expect(row(page, 2)).toHaveAttribute('aria-pressed', 'true');
  await expect(title).toHaveText('Task 1');
  await expect(pane).not.toContainText('Загружаем задачу…');
  await expect(actions).toBeDisabled();
  await expect(control).toBeDisabled();
  mock.release();
  await expect(title).toHaveText('Task 2');
  await expect(actions).toBeEnabled();
  await expect(control).toBeEnabled();
  mock.failDetail(id(3));
  await row(page, 3).click();
  await expect(pane.getByRole('alert')).toHaveText(
    'Не удалось загрузить задачу.',
  );
  await expect(title).toHaveCount(0);
  await expect(actions).toHaveCount(0);
  await expect(row(page, 3)).toBeVisible();
  mock.failDetail(null);
  await row(page, 3).click();
  await expect(title).toHaveText('Task 3');
  expect(mock.errors).toEqual([]);
});

test('late detail never replaces the selected task, and a denied fresh read removes its source', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/my-action-items');
  await expect(
    details(page).getByRole('heading', { name: 'Task 1' }),
  ).toBeVisible();
  await expect(list(page).locator('.task-row strong')).toHaveText([
    'Task 1',
    'Task 2',
    'Task 5',
    'Task 3',
    'Task 4',
    'Task 6',
  ]);
  mock.holdDetail(id(3));
  await row(page, 3).click();
  await expect.poll(() => mock.pending.length).toBe(1);
  await row(page, 1).click();
  await expect(
    details(page).getByRole('heading', { name: 'Task 1' }),
  ).toBeVisible();
  mock.release();
  await expect(details(page).locator('.analytics-card-text')).toHaveText(
    'Real source first line\nReal source second line',
  );
  const taskActions = details(page).getByRole('button', {
    name: 'Действия с задачей',
  });
  await expect(
    details(page).getByRole('link', { name: 'Перейти к доске' }),
  ).toHaveCount(0);
  await taskActions.click();
  const menu = page.getByRole('menu');
  await expect(
    menu.getByRole('menuitem', { name: 'Перейти к доске' }),
  ).toHaveAttribute('href', '/board/' + boardId + '?item=' + id(1));
  await expect(menu.getByRole('menuitem', { name: 'Удалить' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(taskActions).toBeFocused();
  await expect(
    details(page).locator('.action-item-status-control'),
  ).toHaveCount(0);
  mock.clearOverdue();
  await page.getByRole('button', { name: 'Обновить задачи' }).click();
  await expect(details(page).getByRole('status')).toContainText(
    'Задача недоступна',
  );
  await expect(details(page).locator('.analytics-card-text')).toHaveCount(0);
  await expect(row(page, 1)).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});
test('mobile task list stays reachable during a pending detail and after access is lost', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const mock = await fixture(page);
  await page.goto('/my-action-items');
  const back = details(page).getByRole('button', { name: 'К списку задач' });
  mock.holdDetail(id(1));
  await row(page, 1).click();
  await expect.poll(() => mock.pending.length).toBe(1);
  await expect(details(page).getByRole('status')).toHaveText(
    'Загружаем задачу…',
  );
  await back.press('Enter');
  await expect(row(page, 1)).toBeFocused();
  mock.release();
  await expect(details(page)).toHaveCount(0);

  mock.clearOverdue();
  await row(page, 1).click();
  await expect(details(page).getByRole('status')).toContainText(
    'Задача недоступна',
  );
  await back.press('Enter');
  await expect(details(page)).toHaveCount(0);
  await expect(row(page, 1)).toHaveCount(0);
  await expect(list(page).getByRole('button').first()).toBeFocused();
  expect(mock.errors).toEqual([]);
});
test('initial load and failure give one status and one route to a successful retry', async ({
  page,
}) => {
  const mock = await fixture(page);
  mock.fail();
  mock.holdList();
  await page.goto('/my-action-items');
  await expect(
    page.getByRole('status').filter({ hasText: 'Загрузка' }),
  ).toBeVisible();
  await expect(page.locator('.task-frame')).toHaveCount(0);
  await expect.poll(() => mock.pending.length).toBe(1);
  mock.release();
  await expect(
    page.getByText('Не удалось загрузить данные', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.connection-banner')).toHaveCount(0);
  await expect(
    page.getByText('Не удалось выполнить действие. Повторите позже.', {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Повторить', exact: true }),
  ).toHaveCount(0);
  mock.fail(false);
  await page.getByRole('button', { name: 'Обновить задачи' }).click();
  await expect(row(page, 1)).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test('refresh failure keeps the last page read-only and a fresh response recovers exact counts', async ({
  page,
}) => {
  const mock = await fixture(page, { editable: true });
  await page.goto('/my-action-items');
  await expect(row(page, 1)).toBeVisible();
  const control = details(page).getByRole('button', { name: /^Статус:/ });
  await expect(control).toBeEnabled();
  mock.fail();
  await page.getByRole('button', { name: 'Обновить задачи' }).click();
  await expect(page.locator('.connection-banner')).toBeVisible();
  await expect(row(page, 1)).toBeVisible();
  await expect(control).toBeDisabled();
  await expect(page.locator('.toast-error')).toHaveCount(0);
  await expect(
    page.getByRole('status', { name: /Активные задачи/ }),
  ).toHaveCount(0);
  await expect(radio(page, 'Все')).toHaveAccessibleName(/…\s*Все/);
  mock.fail(false);
  await page.getByRole('button', { name: 'Обновить задачи' }).click();
  await expect(radio(page, 'Все')).toHaveAccessibleName(/6\s*Все/);
  await expect(control).toBeEnabled();
  expect(mock.errors).toEqual([]);
});
test('a status draft survives same-version refresh, stays with its task and updates the filter only on Save', async ({
  page,
}) => {
  const mock = await fixture(page, { editable: true });
  await page.goto('/my-action-items?item=' + id(1));
  await radio(page, 'Просроченные').check();
  const control = details(page).getByRole('button', { name: /^Статус:/ });
  const save = details(page).getByRole('button', {
    name: 'Сохранить',
    exact: true,
  });
  const savedBadge = details(page).locator('.task-heading .action-item-status');
  const choose = async (label) => {
    await control.click();
    await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  };
  const expectAlignedControls = async () => {
    const [statusBox, saveBox] = await Promise.all([
      control.boundingBox(),
      save.boundingBox(),
    ]);
    expect(saveBox.height).toBeCloseTo(statusBox.height, 1);
    expect(saveBox.y).toBeCloseTo(statusBox.y, 1);
  };
  await expect(control).toHaveAccessibleName('Статус: Открыта');
  await expect(save).toBeDisabled();
  await expectAlignedControls();
  await choose('Выполнена');
  await expect(control).toHaveAccessibleName('Статус: Выполнена');
  await expect(save).toBeEnabled();
  await expectAlignedControls();
  await expect(savedBadge).toHaveText('Открыта');
  await expect(row(page, 1)).toContainText('Просрочена');
  await expect(radio(page, 'Просроченные')).toHaveAccessibleName(
    /2\s*Просроченные/,
  );
  await expect(radio(page, 'Просроченные')).toBeChecked();
  expect(mock.statusWrites).toEqual([]);
  await choose('Открыта');
  await expect(save).toBeDisabled();
  await choose('Выполнена');
  const refreshed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/action-items/my/' + id(1),
  );
  await page.getByRole('button', { name: 'Обновить задачи' }).click();
  await refreshed;
  await expect(save).toBeEnabled();
  await expect(control).toHaveAccessibleName('Статус: Выполнена');
  await expect(savedBadge).toHaveText('Открыта');
  await row(page, 2).click();
  await expect(control).toHaveAccessibleName('Статус: В работе');
  await expect(save).toBeDisabled();
  await row(page, 1).click();
  await expect(control).toHaveAccessibleName('Статус: Открыта');
  await expect(save).toBeDisabled();
  expect(mock.statusWrites).toEqual([]);

  await choose('Выполнена');
  await save.click();
  await expect(row(page, 1)).toHaveCount(0);
  await expect(
    details(page).getByRole('heading', { name: 'Task 2' }),
  ).toBeVisible();
  await expect(row(page, 2)).toBeFocused();
  await expect(radio(page, 'Просроченные')).toHaveAccessibleName(
    /1\s*Просроченные/,
  );
  await expect(radio(page, 'Выполненные')).toHaveAccessibleName(
    /2\s*Выполненные/,
  );
  await radio(page, 'Выполненные').check();
  await expect(row(page, 1)).toBeVisible();
  await expect(row(page, 1)).not.toContainText('Просрочена');
  expect(mock.statusWrites).toEqual([
    {
      itemId: id(1),
      command: expect.objectContaining({
        expectedVersion: '1',
        status: 'done',
      }),
    },
  ]);
  expect(mock.errors).toEqual([]);
});
for (const [width, language, theme, visualStyle] of [
  [1440, 'ru', 'light', 'classic'],
  [1440, 'en', 'dark', 'folio'],
  [1440, 'ru', 'dark', 'alloy'],
  [761, 'ru', 'light', 'classic'],
  [390, 'ru', 'dark', 'classic'],
  [390, 'en', 'light', 'alloy'],
  [320, 'en', 'dark', 'folio'],
]) {
  test(
    'list and detail at ' + width + ' ' + visualStyle + ' ' + language,
    async ({ page }) => {
      const mock = await fixture(page, {
        language,
        theme,
        visualStyle,
        paged: true,
        editable: true,
        samples: true,
      });
      await page.setViewportSize({ width, height: 900 });
      await page.goto('/my-action-items');
      const group = page.getByRole('radiogroup');
      await expect(group.getByRole('radio')).toHaveCount(6);
      for (const [filter, icon] of [
        ['all', 'checklist'],
        ['done', 'check'],
        ['overdue', 'warning'],
      ])
        await expect(
          group.locator(
            `[data-tone="${filter}"] .filter-value [data-icon="${icon}"]`,
          ),
        ).toBeVisible();
      await expect(group.locator('.filter-label').first()).toHaveCSS(
        'font-weight',
        '600',
      );
      const labelLineCounts = await group
        .locator('.filter-label')
        .evaluateAll((labels) =>
          labels.map((label) => {
            const text = document.createRange();
            text.selectNodeContents(label);
            return text.getClientRects().length;
          }),
        );
      expect(labelLineCounts).toEqual([1, 1, 1, 1, 1, 1]);
      await expect(page.locator('html')).toHaveAttribute(
        'data-visual-style',
        visualStyle,
      );
      const taskList = page.locator('.task-list');
      await expect(taskList).toHaveClass(/\bpanel\b/);
      const target = page.locator('.task-row').filter({
        has: page.getByText(sampleTitles[language][0], { exact: true }),
      });
      await expect(target).toHaveCSS('padding-inline-start', '12px');
      const deadline = target.locator('.task-due');
      await expect(deadline).toHaveText(
        language === 'ru' ? /^Срок:/ : /^Due date:/,
      );
      await expect(deadline.locator('time')).toHaveAttribute(
        'datetime',
        '2030-01-08',
      );
      await expect(
        page.locator('.task-row .action-item-status[data-tone="in_progress"]'),
      ).toBeVisible();
      const palette = await page
        .locator('.my-action-items-page')
        .evaluate((workspace) =>
          ['open', 'in_progress'].map((status) => {
            const tone = `[data-tone="${status}"]`;
            const filter = workspace.querySelector(
              '.filter-card' + tone + ' .filter-value',
            );
            const badge = workspace.querySelector(
              '.task-row .action-item-status' + tone,
            );
            return {
              filter: getComputedStyle(filter).color,
              badge: getComputedStyle(badge).color,
            };
          }),
        );
      expect(palette[0].filter).not.toBe(palette[1].filter);
      expect(palette.map(({ filter }) => filter)).toEqual(
        palette.map(({ badge }) => badge),
      );
      const ordered = await target.evaluate((node) => {
        const [title, due, badges] = [
          'strong',
          '.task-due',
          '.task-badges',
        ].map((selector) =>
          node.querySelector(selector).getBoundingClientRect(),
        );
        return due.top >= title.bottom && badges.top >= due.bottom;
      });
      expect(ordered).toBe(true);
      if (width < 760) {
        await expect(details(page)).toHaveCount(0);
        await page.screenshot({
          path: test.info().outputPath('tasks-' + width + '-list.png'),
        });
      }
      await target.focus();
      await target.press('Enter');
      await expect(
        details(page).getByRole('heading', { name: sampleTitles[language][0] }),
      ).toBeVisible();
      await expect(details(page)).toHaveClass(/\bpanel\b/);
      await expect(details(page).locator('.analytics-card-text')).toBeVisible();
      await expect(
        details(page).locator('.analytics-source-card'),
      ).toHaveAttribute('data-color', 'mint');
      const sourceColumn = details(page).locator('.analytics-card-column');
      await expect(sourceColumn).toHaveText(
        language === 'ru'
          ? 'Что стоит обсудить на следующей встрече'
          : 'What to discuss at the next meeting',
      );
      await expect(
        sourceColumn.locator('.analytics-column-marker'),
      ).toBeVisible();
      const detailDue = details(page).locator('.action-item-meta');
      await expect(detailDue).toHaveText(
        language === 'ru' ? /^Срок:/ : /^Due date:/,
      );
      const dueStyle = await detailDue.locator('time').evaluate((date) => {
        const { color, fontWeight } = getComputedStyle(date);
        const reference = document.createElement('span');
        reference.style.color = 'var(--danger)';
        date.append(reference);
        const danger = getComputedStyle(reference).color;
        reference.remove();
        return { color, danger, fontWeight: Number(fontWeight) };
      });
      expect(dueStyle.color).toBe(dueStyle.danger);
      expect(dueStyle.fontWeight).toBeGreaterThanOrEqual(700);
      const retro = details(page).locator('.task-retro');
      const miniTitle = details(page).locator('.task-source h3');
      const titleStyle = (item) =>
        item.evaluate((element) => {
          const { fontSize, fontWeight } = getComputedStyle(element);
          return { fontSize, fontWeight };
        });
      expect(await titleStyle(retro)).toEqual(await titleStyle(miniTitle));
      await expect(
        details(page).locator('.task-heading .action-item-status'),
      ).toHaveAttribute('data-status', 'open');
      await expect(
        details(page).getByText('Example', { exact: true }),
      ).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp('item=' + id(1)));
      if (width < 760) {
        await expect(details(page)).toBeFocused();
        await expect(page.locator('.task-list')).toHaveCount(0);
      } else {
        await expect(details(page).locator('.task-back')).toHaveCount(0);
        const [leftPanel, rightPanel] = await Promise.all([
          taskList.boundingBox(),
          details(page).boundingBox(),
        ]);
        expect(rightPanel.x - leftPanel.x - leftPanel.width).toBeCloseTo(16, 0);
        expect(leftPanel.y).toBeCloseTo(rightPanel.y, 0);
        expect(leftPanel.height).toBeCloseTo(rightPanel.height, 0);
        await expect(target).toHaveAttribute('aria-pressed', 'true');
        await expect(target).toHaveCSS('padding-inline-start', '12px');
        await expect(
          taskList.locator('.task-row[aria-pressed="false"]').first(),
        ).toHaveCSS('padding-inline-start', '12px');
        expect(
          await taskList.evaluate((e) => e.clientHeight < e.scrollHeight),
        ).toBe(true);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollHeight <= innerHeight + 1,
          ),
        ).toBe(true);
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath('tasks-' + width + '-detail.png'),
        fullPage: true,
      });
      if (width < 760) {
        const actions = details(page).getByRole('button', {
          name: language === 'ru' ? 'Действия с задачей' : 'Task actions',
        });
        await actions.press('ArrowDown');
        const menu = page.getByRole('menu');
        const boardLink = menu.getByRole('menuitem', {
          name: language === 'ru' ? 'Перейти к доске' : 'Go to board',
        });
        await expect(boardLink).toBeFocused();
        const touch = await page.evaluate(
          () => matchMedia('(pointer: coarse)').matches,
        );
        expect((await boardLink.boundingBox()).height).toBe(touch ? 44 : 36);
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(actions).toBeFocused();
        const back = details(page).getByRole('button', {
          name: language === 'ru' ? 'К списку задач' : 'Back to action items',
        });
        await expect(back).toHaveText('');
        await expect(back.locator('[data-icon="back"]')).toBeVisible();
        const arrow = await back.boundingBox();
        const heading = await details(page)
          .getByRole('heading', { name: sampleTitles[language][0] })
          .boundingBox();
        expect(arrow.width).toBeGreaterThanOrEqual(44);
        expect(arrow.height).toBeGreaterThanOrEqual(44);
        expect(arrow.x + arrow.width).toBeLessThanOrEqual(heading.x + 1);
        expect(arrow.y).toBeLessThan(heading.y + heading.height);
        expect(arrow.y + arrow.height).toBeGreaterThan(heading.y);
        await back.press('Enter');
        await expect(target).toBeFocused();
        await expect(details(page)).toHaveCount(0);
        await target.press('Enter');
        await expect(details(page)).toBeFocused();
        await page.goBack();
        await expect(target).toBeFocused();
        await page.goto('/my-action-items?item=' + id(1));
        await expect(
          details(page).getByRole('heading', {
            name: sampleTitles[language][0],
          }),
        ).toBeVisible();
        await back.press('Enter');
      }
      await radio(page, language === 'ru' ? 'В работе' : 'In progress').check();
      const unscheduled = page.locator('.task-row').filter({
        has: page.getByText(unscheduledTitles[language], { exact: true }),
      });
      const noDeadline = language === 'ru' ? 'Срок: —' : 'Due date: —';
      await expect(unscheduled.locator('.task-due')).toHaveText(noDeadline);
      await expect(unscheduled.locator('time')).toHaveCount(0);
      const unscheduledGeometry = await unscheduled.evaluate((node) => {
        const title = node.querySelector('strong').getBoundingClientRect();
        const due = node.querySelector('.task-due').getBoundingClientRect();
        const badges = node
          .querySelector('.task-badges')
          .getBoundingClientRect();
        return {
          titleGap: due.top - title.bottom,
          badgesGap: badges.top - due.bottom,
        };
      });
      expect(unscheduledGeometry.titleGap).toBeGreaterThanOrEqual(0);
      expect(unscheduledGeometry.badgesGap).toBeGreaterThanOrEqual(0);
      await unscheduled.click();
      await expect(
        details(page).getByRole('heading', {
          name: unscheduledTitles[language],
        }),
      ).toBeVisible();
      await expect(details(page).locator('.action-item-meta')).toHaveText(
        noDeadline,
      );
      if (width < 760) {
        await details(page)
          .getByRole('button', {
            name: language === 'ru' ? 'К списку задач' : 'Back to action items',
          })
          .click();
      }
      mock.clearOverdue();
      await radio(page, language === 'ru' ? 'Просроченные' : 'Overdue').check();
      await expect(page.locator('.filtered-empty-state')).toHaveText(
        language === 'ru'
          ? 'Нет задач по выбранному фильтру'
          : 'No items match this filter',
      );
      await page.screenshot({
        path: test.info().outputPath(`tasks-${width}-empty.png`),
      });
      expect(mock.errors).toEqual([]);
    },
  );
}
