import { test, expect } from '@playwright/test';
import {
  taskHttpFixture,
  parentId,
  sourceId,
  childId,
} from './task-card-entry-http-fixture';
import {
  taskBoardFixture,
  aiBoard,
  openTimerBoard,
} from './task-card-entry-board-fixture';

// Actual immutable compiled Vue client, synthetic local transport only.
const createdId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const dialogs = (page) => page.locator('dialog[open]');
const x = (scope) => scope.locator(':scope > .modal-header button');
const title = (scope) => scope.getByLabel(/^(Title|Заголовок)$/);
const description = (scope) => scope.getByLabel(/^(Description|Описание)$/);
const cancel = (scope) =>
  scope.getByRole('button', { name: /^(Cancel|Отмена)$/ });
const save = (scope) =>
  scope.getByRole('button', { name: /^(Save|Сохранить)$/ });
const editButton = (scope) =>
  scope.getByRole('button', {
    name: /^(Edit action item|Редактировать задачу)$/,
  });
const createButton = (scope) =>
  scope.getByRole('button', { name: /^(Create action item|Создать задачу)$/ });
const currentRows = (page) =>
  page.locator('.current-action-items .action-item-row');
const taskSeed = {
  id: childId,
  boardId: parentId,
  sourceCardId: null,
  title: 'Current obligation',
  description: 'Current source description',
  assigneeId: null,
  assignee: null,
  dueDate: null,
  status: 'open',
  version: '1',
  createdAt: '2026-11-26T08:00:00.000Z',
  updatedAt: '2026-11-26T08:00:00.000Z',
  capabilities: {
    canEditMetadata: true,
    canDelete: true,
    allowedStatuses: ['open', 'in_progress', 'done', 'cancelled'],
  },
};
function applied(input, id, value) {
  return {
    ok: true,
    status: 'applied',
    commandId: input.commandId,
    result: { refs: { boardId: value.boardId, actionItemId: id } },
    stream: null,
    needsSync: false,
    value,
    serverTime: Date.now(),
  };
}
async function preferences(page, language = 'en', narrow = false) {
  await page.setViewportSize({ width: narrow ? 390 : 1280, height: 820 });
  await page.addInitScript(
    ({ language, theme }) => {
      document.cookie = `lang=${language};path=/`;
      localStorage.setItem('retro-theme', theme);
    },
    { language, theme: narrow ? 'dark' : 'light' },
  );
}
async function setupHttp(
  page,
  { language = 'en', narrow = false, many = false } = {},
) {
  await preferences(page, language, narrow);
  const socketRequests = [];
  await page.route('**/socket.io/**', (route) => {
    socketRequests.push(route.request().url());
    return route.abort();
  });
  const mock = await taskHttpFixture(page);
  const own = Array.from({ length: many ? 18 : 1 }, (_, n) => ({
    ...taskSeed,
    id: n ? `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}` : childId,
    title: n ? `Current obligation ${n}` : taskSeed.title,
  }));
  const writes = [];
  let commandHandler;
  await page.route(
    `**/api/boards/${parentId}/action-items**`,
    async (route) => {
      const request = route.request(),
        path = new URL(request.url()).pathname;
      if (path.endsWith('/assignee-candidates')) return route.fallback();
      if (request.method() === 'GET') {
        const found = own.find((item) => path.endsWith('/' + item.id));
        if (found)
          return route.fulfill({
            json: {
              actionItem: { ...found, sourceCard: null },
              today: '2026-11-29',
              timeZone: 'UTC',
              todayUtc: '2026-11-29',
            },
          });
        if (path.endsWith('/action-items'))
          return route.fulfill({
            json: {
              board: { id: parentId, name: 'Latest meeting', phase: 'closed' },
              items: own,
              today: '2026-11-29',
              timeZone: 'UTC',
              todayUtc: '2026-11-29',
            },
          });
        return route.fallback();
      }
      const body = request.postDataJSON();
      writes.push({ path, body });
      const result = commandHandler ? await commandHandler(body) : null;
      if (result) return route.fulfill(result);
      const item = own.find((item) => path.endsWith('/' + item.id));
      if (!item) throw Error(`Unexpected own task writer ${path}`);
      Object.assign(item, body.patch, {
        version: String(Number(item.version) + 1),
      });
      return route.fulfill({ json: applied(body, item.id, item) });
    },
  );
  await page.goto('/myboards');
  await page.locator(`[data-action-items-board="${parentId}"]`).click();
  await expect(dialogs(page)).toHaveCount(1);
  await expect(currentRows(page)).toHaveCount(own.length);
  return {
    mock,
    socketRequests,
    writes,
    own,
    outer: dialogs(page).first(),
    setHandler(value) {
      commandHandler = value;
    },
  };
}
async function openOwn(page, index = 0) {
  const row = currentRows(page).nth(index);
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  await editButton(
    page.locator('.current-action-items'),
  ).scrollIntoViewIfNeeded();
  await markList(dialogs(page).first());
  await editButton(page.locator('.current-action-items')).click();
  await expect(dialogs(page)).toHaveCount(2);
  const child = dialogs(page).nth(1);
  await expect(title(child)).toHaveValue(
    index ? `Current obligation ${index}` : taskSeed.title,
  );
  await expect(title(child)).toBeFocused();
  return { child, row };
}
async function question(page) {
  await expect(dialogs(page)).toHaveCount(3);
  const top = dialogs(page).nth(2);
  await expect(top).toHaveClass(/confirmation-dialog/);
  await expect(x(top)).toHaveCount(0);
  await expect(x(dialogs(page).nth(0))).toBeDisabled();
  await expect(x(dialogs(page).nth(1))).toBeDisabled();
  await expect(top.getByRole('button')).toHaveCount(2);
  await expect(
    top.getByRole('button', {
      name: /^(Keep editing|Продолжить редактирование)$/,
    }),
  ).toBeFocused();
  return top;
}
async function refuse(page, origin) {
  await question(page);
  await page.keyboard.press('Escape');
  await expect(dialogs(page)).toHaveCount(2);
  await expect(origin).toBeFocused();
}
async function discard(page) {
  const top = await question(page);
  await top
    .getByRole('button', {
      name: /^(Discard changes|Отбросить изменения|Не сохранять|Discard)$/,
    })
    .click();
  await expect(dialogs(page)).toHaveCount(1);
}
async function guards(page, outer, child) {
  await expect(x(outer)).toBeDisabled();
  await expect(x(child)).toBeDisabled();
  await expect(cancel(child)).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialogs(page)).toHaveCount(2);
  await x(outer).evaluate((button) => button.click());
  await x(child).evaluate((button) => button.click());
  await expect(dialogs(page)).toHaveCount(2);
}
async function markList(outer) {
  await outer.evaluate((el) => {
    window.qaList = el.querySelector('.current-action-items');
    window.qaScroll = el.scrollTop;
    window.qaPreview = el.querySelector(
      '.current-action-items .action-item-detail',
    );
  });
}
async function sameList(outer, checkScroll = true) {
  expect(
    await outer.evaluate(
      (el) => window.qaList === el.querySelector('.current-action-items'),
    ),
  ).toBe(true);
  if (checkScroll)
    expect(
      await outer.evaluate((el) => Math.abs(el.scrollTop - window.qaScroll)),
    ).toBeLessThanOrEqual(2);
  expect(
    await outer.evaluate(
      (el) =>
        !window.qaPreview ||
        window.qaPreview ===
          el.querySelector('.current-action-items .action-item-detail'),
    ),
  ).toBe(true);
  await expect(outer).not.toHaveClass(/action-items-editor/);
  await expect(outer.locator('form.action-item-form')).toHaveCount(0);
}
async function geometry(page, child) {
  const box = await child.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      left: r.left,
      right: r.right,
      bottom: r.bottom,
      overflow: el.scrollWidth - el.clientWidth,
      width: innerWidth,
      height: innerHeight,
    };
  });
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(box.width);
  expect(box.bottom).toBeLessThanOrEqual(box.height);
  expect(box.overflow).toBeLessThanOrEqual(1);
  await cancel(child).scrollIntoViewIfNeeded();
  await expect(cancel(child)).toBeInViewport();
  expect(
    await cancel(child).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const h = document.elementFromPoint(
        r.x + r.width / 2,
        r.y + r.height / 2,
      );
      return el === h || el.contains(h);
    }),
  ).toBe(true);
}
async function popupEscape(page, child) {
  await child
    .getByRole('button', { name: /^(Assignee|Ответственный):/ })
    .click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(dialogs(page)).toHaveCount(2);
  await child.locator('[data-test="range-trigger"]').click();
  await expect(page.locator('.date-range-popup')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.date-range-popup')).toHaveCount(0);
  await expect(dialogs(page)).toHaveCount(2);
}
async function setupBoard(
  page,
  { language = 'en', narrow = false, empty = false, taskCommand } = {},
) {
  await preferences(page, language, narrow);
  const tasks = empty
    ? []
    : [
        { ...taskSeed, boardId: aiBoard },
        ...Array.from({ length: 14 }, (_, n) => ({
          ...taskSeed,
          boardId: aiBoard,
          id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`,
          title: `Other task ${n}`,
        })),
      ];
  const mock = await taskBoardFixture(page, {
    language,
    theme: narrow ? 'dark' : 'light',
    phase: 'closed',
    enabled: false,
    tasks,
    taskSeed: { ...taskSeed, boardId: aiBoard },
    createdId,
    taskCommand,
    continuation: true,
  });
  await openTimerBoard(page);
  return { mock, tasks };
}
async function openBoardList(page) {
  if (page.viewportSize().width < 760) {
    await page.locator('.board-mobile-actions > button').click();
    await page.getByRole('menuitem', { name: /Задачи|Action items/ }).click();
  } else await page.locator('.action-items-trigger').click();
}
async function listCreate(page) {
  await openBoardList(page);
  await expect(dialogs(page)).toHaveCount(1);
  const outer = dialogs(page).first();
  await createButton(outer).click();
  await expect(dialogs(page)).toHaveCount(2);
  return { outer, child: dialogs(page).nth(1) };
}

const cardId = '66666666-6666-4666-8666-666666666666';
const goneId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
async function fromCard(page) {
  await page.locator('.card-menu > button').first().click();
  await page
    .getByRole('menuitem', { name: /^(Make an action item|Создать задачу)$/ })
    .click();
  await expect(dialogs(page)).toHaveCount(1);
  const editor = dialogs(page).first();
  await expect(editor).toHaveClass(/action-items-editor/);
  await expect(title(editor)).toBeFocused();
  expect(
    await title(editor).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return (
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el
      );
    }),
  ).toBe(true);
  return editor;
}
async function standalone(page, mock) {
  await expect(dialogs(page)).toHaveCount(1);
  await expect(dialogs(page).first()).toHaveClass(/action-items-editor/);
  await expect(page.locator('.current-action-items')).toHaveCount(0);
  expect(
    mock.requests.filter((request) =>
      request.path.endsWith('/series/action-items'),
    ),
  ).toEqual([]);
}
async function boardFocus(page) {
  await expect(dialogs(page)).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const el = document.activeElement;
        if (
          !el?.isConnected ||
          el === document.body ||
          el.closest('dialog') ||
          el.matches(':disabled')
        )
          return false;
        if (!el.matches('button,a[href],input,textarea,[tabindex="0"]'))
          return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }),
    )
    .toBe(true);
}
async function cardQuestion(page) {
  await expect(dialogs(page)).toHaveCount(2);
  const top = dialogs(page).nth(1);
  await expect(top).toHaveClass(/confirmation-dialog/);
  await expect(x(top)).toHaveCount(0);
  await expect(top.getByRole('button')).toHaveCount(2);
  await expect(x(dialogs(page).first())).toBeDisabled();
  await expect(
    top.getByRole('button', {
      name: /^(Keep editing|Продолжить редактирование)$/,
    }),
  ).toBeFocused();
  return top;
}
async function cardRefuse(page, origin) {
  await cardQuestion(page);
  await page.keyboard.press('Escape');
  await expect(dialogs(page)).toHaveCount(1);
  await expect(origin).toBeFocused();
}
async function cardDiscard(page) {
  const top = await cardQuestion(page);
  await top
    .getByRole('button', {
      name: /^(Discard changes|Не сохранять|Отбросить изменения)$/,
    })
    .click();
  await boardFocus(page);
}
async function cardGuards(page, editor, mock) {
  await expect(x(editor)).toBeDisabled();
  await expect(cancel(editor)).toBeDisabled();
  await page.keyboard.press('Escape');
  await x(editor).evaluate((el) => el.click());
  await standalone(page, mock);
}

test('C01 direct card clean Cancel/X/Escape returns board, one interactive editor, no inherited reads EN desktop', async ({
  page,
}) => {
  const { mock } = await setupBoard(page);
  for (const exit of ['cancel', 'x', 'escape']) {
    const editor = await fromCard(page);
    await standalone(page, mock);
    await expect(description(editor)).toHaveValue('Обычная карточка команды');
    await expect(title(editor)).toHaveValue('');
    if (exit === 'cancel') await cancel(editor).click();
    else if (exit === 'x') await x(editor).click();
    else await page.keyboard.press('Escape');
    await boardFocus(page);
    await expect(page.locator('.current-action-items')).toHaveCount(0);
  }
  expect(
    mock.commands.filter((packet) => packet.event === 'action-item:create'),
  ).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test('C02 direct dirty has two native layers, popup first Escape, refusal draft/focus and discard to board RU390 dark', async ({
  page,
}) => {
  const { mock } = await setupBoard(page, { language: 'ru', narrow: true });
  const editor = await fromCard(page);
  await title(editor).fill('Несохранённое обязательство');
  await editor.getByRole('button', { name: /^Ответственный:/ }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await standalone(page, mock);
  await editor.locator('[data-test="range-trigger"]').click();
  await expect(page.locator('.date-range-popup')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.date-range-popup')).toHaveCount(0);
  await standalone(page, mock);
  await geometry(page, editor);
  await page.screenshot({
    path: test.info().outputPath('mobile-standalone-editor.png'),
  });
  await x(editor).click();
  await cardRefuse(page, x(editor));
  await expect(title(editor)).toHaveValue('Несохранённое обязательство');
  await title(editor).focus();
  await page.keyboard.press('Escape');
  await cardRefuse(page, title(editor));
  await cancel(editor).click();
  await cardQuestion(page);
  await page.screenshot({
    path: test.info().outputPath('mobile-standalone-confirmation.png'),
  });
  await cardDiscard(page);
  expect(mock.errors).toEqual([]);
});

test('C03 direct successful create opens canonical list once; source and focus; resourceGone has no phantom detail EN desktop', async ({
  page,
}) => {
  let gone = false;
  const { mock } = await setupBoard(page, {
    empty: true,
    taskCommand: async (packet) => {
      const outcome = applied(packet.payload, gone ? goneId : createdId, {
        boardId: aiBoard,
      });
      if (gone) outcome.result.resourceGone = true;
      return outcome;
    },
  });
  let editor = await fromCard(page);
  await title(editor).fill('Canonical card commitment');
  await standalone(page, mock);
  await page.screenshot({
    path: test.info().outputPath('desktop-standalone-editor.png'),
  });
  await save(editor).click();
  await expect(dialogs(page)).toHaveCount(1);
  let list = dialogs(page).first();
  await expect(list).not.toHaveClass(/action-items-editor/);
  const row = currentRows(page).filter({
    hasText: 'Canonical card commitment',
  });
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(row).toBeFocused();
  await expect(list).toContainText('Обычная карточка команды');
  const writes = mock.commands.filter(
    (packet) => packet.event === 'action-item:create',
  );
  expect(writes).toHaveLength(1);
  expect(writes[0].payload.sourceCardId).toBe(cardId);
  expect(writes[0].payload.description).toBe('Обычная карточка команды');
  expect(
    mock.requests.some((request) =>
      request.path.endsWith('/action-items/' + createdId),
    ),
  ).toBe(true);
  expect(
    mock.requests.filter((request) =>
      request.path.endsWith('/series/action-items'),
    ),
  ).toHaveLength(1);
  await page.screenshot({
    path: test.info().outputPath('desktop-canonical-list.png'),
  });
  await x(list).click();
  await boardFocus(page);
  gone = true;
  editor = await fromCard(page);
  await title(editor).fill('Gone after accepted create');
  await save(editor).click();
  await expect(dialogs(page)).toHaveCount(1);
  list = dialogs(page).first();
  await expect(list).not.toHaveClass(/action-items-editor/);
  await expect(currentRows(page)).toHaveCount(1);
  await expect(
    currentRows(page).filter({ hasText: 'Gone after accepted create' }),
  ).toHaveCount(0);
  await expect(list.locator('.action-item-expansion')).toHaveCount(0);
  expect(
    mock.requests.some((request) =>
      request.path.endsWith('/action-items/' + goneId),
    ),
  ).toBe(false);
  expect(mock.errors).toEqual([]);
});

test('C04 direct delayed rejection and unknown preserve standalone, same intent retry then canonical list RU390 dark', async ({
  page,
}) => {
  let outcome = 'rejected',
    release,
    sent = false,
    hold = true;
  const writes = [];
  const { mock } = await setupBoard(page, {
    language: 'ru',
    narrow: true,
    taskCommand: async (packet) => {
      writes.push(structuredClone(packet.payload));
      if (hold) {
        hold = false;
        sent = true;
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      if (outcome === 'rejected')
        return {
          ok: false,
          status: 'rejected',
          code: 'ACTION_ITEM_CREATE_FORBIDDEN',
          commandId: packet.payload.commandId,
        };
      if (outcome === 'unknown')
        return {
          ok: false,
          status: 'unknown',
          code: 'COMMIT_UNKNOWN',
          commandId: packet.payload.commandId,
          retryable: true,
        };
      return applied(packet.payload, createdId, { boardId: aiBoard });
    },
  });
  const editor = await fromCard(page);
  await title(editor).fill('Черновик с неизвестным результатом');
  await save(editor).click();
  await expect.poll(() => sent).toBe(true);
  await cardGuards(page, editor, mock);
  release();
  await expect(x(editor)).toBeEnabled();
  await standalone(page, mock);
  await expect(title(editor)).toHaveValue('Черновик с неизвестным результатом');
  await x(editor).click();
  await cardRefuse(page, x(editor));
  outcome = 'unknown';
  await save(editor).click();
  const retry = editor.getByRole('button', {
    name: /Повторить сохранение|Retry save/,
  });
  await expect(retry).toBeEnabled();
  await cardGuards(page, editor, mock);
  await expect(title(editor)).toHaveValue('Черновик с неизвестным результатом');
  const unknownWrites = writes.slice(1);
  expect(unknownWrites.length).toBeGreaterThanOrEqual(1);
  outcome = 'applied';
  await retry.click();
  await expect(dialogs(page)).toHaveCount(1);
  const row = currentRows(page).filter({
    hasText: 'Черновик с неизвестным результатом',
  });
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(row).toBeFocused();
  const retried = writes.slice(1);
  expect(
    retried.every(
      (body) => JSON.stringify(body) === JSON.stringify(retried[0]),
    ),
  ).toBe(true);
  expect(retried[0].sourceCardId).toBe(cardId);
  expect(mock.errors).toEqual([]);
});

test('C05 direct cancel resets origin; list current edit/create keep parent and three-layer dirty confirmation EN desktop', async ({
  page,
}) => {
  const { mock } = await setupBoard(page);
  const standaloneEditor = await fromCard(page);
  await cancel(standaloneEditor).click();
  await boardFocus(page);
  await openBoardList(page);
  const outer = dialogs(page).first();
  const row = currentRows(page).first();
  await row.click();
  await editButton(outer).click();
  await expect(dialogs(page)).toHaveCount(2);
  let child = dialogs(page).nth(1);
  await markList(outer);
  await cancel(child).click();
  await expect(dialogs(page)).toHaveCount(1);
  await sameList(outer);
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(editButton(outer)).toBeFocused();
  await createButton(outer).click();
  await expect(dialogs(page)).toHaveCount(2);
  child = dialogs(page).nth(1);
  await markList(outer);
  await title(child).fill('List-origin draft');
  await x(child).click();
  await refuse(page, x(child));
  await cancel(child).click();
  await discard(page);
  await sameList(outer);
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await createButton(outer).click();
  child = dialogs(page).nth(1);
  await title(child).fill('List-origin canonical create');
  await save(child).click();
  await expect(dialogs(page)).toHaveCount(1);
  const created = currentRows(page).filter({
    hasText: 'List-origin canonical create',
  });
  await expect(created).toHaveAttribute('aria-expanded', 'true');
  await expect(created).toBeFocused();
  const command = mock.commands.find(
    (packet) => packet.event === 'action-item:create',
  );
  expect(command.payload.sourceCardId).toBeNull();
  expect(mock.errors).toEqual([]);
});

test('C06 inherited U1 regression keeps native parent/editor/global confirmation and canonical source save RU390 dark', async ({
  page,
}) => {
  const { mock, outer, socketRequests } = await setupHttp(page, {
    language: 'ru',
    narrow: true,
  });
  const past = page.locator('.inherited-action-items'),
    row = past.locator('.action-item-row').first();
  await row.click();
  await editButton(past).click();
  await expect(dialogs(page)).toHaveCount(2);
  let child = dialogs(page).nth(1);
  await cancel(child).click();
  await expect(dialogs(page)).toHaveCount(1);
  await expect(editButton(past)).toBeFocused();
  await editButton(past).click();
  child = dialogs(page).nth(1);
  await title(child).fill('Каноническое унаследованное обязательство');
  await x(child).click();
  await refuse(page, x(child));
  await expect(title(child)).toHaveValue(
    'Каноническое унаследованное обязательство',
  );
  await geometry(page, child);
  await save(child).click();
  await expect(dialogs(page)).toHaveCount(1);
  await expect(row).toContainText('Каноническое унаследованное обязательство');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect
    .poll(() =>
      page.evaluate(
        () => !!document.activeElement?.closest('.inherited-action-items'),
      ),
    )
    .toBe(true);
  expect(mock.commands).toHaveLength(1);
  expect(mock.commands[0].path).toContain(
    `/api/boards/${sourceId}/action-items/`,
  );
  expect(socketRequests).toEqual([]);
  expect(mock.errors).toEqual([]);
});
