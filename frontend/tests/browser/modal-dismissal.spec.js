import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard, openAiViewer } from './r16-ai-summary-fixture';

// Actual Vue application, synthetic intercepted API/Socket.IO only. No database,
// auth service or provider is contacted. Run against an isolated static preview.
test.use({ trace: 'off' });
const confirm = (page) => page.locator('dialog.confirmation-dialog');
const closeButton = (dialog) => dialog.locator('.modal-header > button');
async function expectCompactActions(dialog) {
  const footer = dialog.locator('.modal-actions').first();
  await expect(footer).toBeVisible();
  const metrics = await footer.evaluate((element) => {
    const dialog = element.closest('dialog');
    const touch = matchMedia('(pointer: coarse)').matches;
    return {
      padding: getComputedStyle(dialog).paddingTop,
      expectedPadding: matchMedia('(max-width: 600px)').matches
        ? '16px'
        : '24px',
      expectedHeight: touch ? 44 : 36,
      bounds: [...element.querySelectorAll(':scope > .button')].map((button) =>
        button.getBoundingClientRect().toJSON(),
      ),
      overflow: dialog.scrollWidth - dialog.clientWidth,
    };
  });
  expect(metrics.padding).toBe(metrics.expectedPadding);
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  expect(metrics.bounds.length).toBeGreaterThanOrEqual(2);
  for (const [index, button] of metrics.bounds.entries()) {
    expect(button.height).toBeGreaterThanOrEqual(metrics.expectedHeight);
    for (const neighbor of metrics.bounds.slice(0, index)) {
      if (Math.abs(button.y - neighbor.y) < 1)
        expect(button.height).toBeCloseTo(neighbor.height, 0);
    }
  }
}
async function fixture(page, options) {
  const mock = await aiFixture(page, options);
  await page.route('**/api/boards/trash?*', (route) =>
    route.fulfill({
      json: { items: [], pagination: { total: 0, page: 1, pages: 1 } },
    }),
  );
  return mock;
}
async function outside(page) {
  await page.mouse.click(2, 2);
}
async function dragOutside(page, control) {
  const box = await control.boundingBox();
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(2, 2, { steps: 12 });
  await page.mouse.up();
}
async function rejectDiscard(page, dialog, draft, value) {
  await expect(confirm(page)).toBeVisible();
  await expectCompactActions(confirm(page));
  await expect(closeButton(confirm(page))).toHaveCount(0);
  await outside(page);
  await expect(confirm(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirm(page)).toHaveCount(0);
  await expect(dialog).toBeVisible();
  if (draft) await expect(draft).toHaveValue(value);
}
async function openCreate(page, ru) {
  await page
    .getByRole('button', {
      name: ru ? 'Новая доска' : 'New board',
      exact: true,
    })
    .click();
  return page
    .locator('dialog')
    .filter({ has: page.locator('form.form-stack') });
}
const samples = [
  { language: 'en', theme: 'light', width: 1440 },
  { language: 'ru', theme: 'dark', width: 390 },
];
async function inheritedFixture(page, sample) {
  const mock = await fixture(page, sample);
  const reads = [],
    writes = [],
    accepted = new Set();
  let outcome = 'applied',
    holdNext = false,
    releaseWrite;
  const sourceId = '33333333-3333-4333-8333-333333333333',
    itemId = '77777777-7777-4777-8777-777777777777',
    series = {
      id: '55555555-5555-4555-8555-555555555555',
      name: 'Synthetic series',
    },
    pagination = { total: 1, page: 1, pages: 1 },
    board = {
      id: sourceId,
      name: 'Earlier meeting',
      phase: 'closed',
      createdAt: '2026-01-01T00:00:00Z',
    },
    item = {
      id: itemId,
      boardId: sourceId,
      sourceCardId: null,
      title: 'Earlier task',
      description: 'Original task draft',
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
    };
  await page.route('**/api/boards/my?*', (route) =>
    route.fulfill({
      json: {
        columns: [
          {
            id: 'all',
            style: {},
            boards: [
              {
                id: aiBoard,
                name: 'Latest meeting',
                phase: 'closed',
                role: 'owner',
                board_type: 'public',
                isGuest: false,
                members_count: '1',
                cards_count: 0,
                created_at: '2026-11-29T00:00:00Z',
                actionItemsTotal: 1,
                actionItemsOpen: 1,
                actionItemsDone: 0,
                series,
              },
            ],
            pagination,
          },
        ],
        capacity: {
          used: 0,
          max: 8,
          free: 8,
          perBoardMax: 20,
          asOf: Date.now(),
        },
        seriesOptions: [],
      },
    }),
  );
  await page.route(
    /\/api\/boards\/[^/]+\/(?:series\/)?action-items(?:[/?]|$)/,
    async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (route.request().method() !== 'GET') {
        if (
          pathname !== `/api/boards/${sourceId}/action-items/${itemId}` ||
          route.request().method() !== 'PATCH'
        )
          throw new Error('Unexpected inherited fixture mutation');
        const body = route.request().postDataJSON();
        writes.push({ pathname, body });
        if (holdNext) {
          holdNext = false;
          await new Promise((resolve) => {
            releaseWrite = resolve;
          });
        }
        if (outcome === 'unknown')
          return route.fulfill({
            status: 503,
            json: {
              ok: false,
              status: 'unknown',
              code: 'COMMIT_UNKNOWN',
              commandId: body.commandId,
              retryable: true,
            },
          });
        if (!accepted.has(body.commandId)) {
          accepted.add(body.commandId);
          Object.assign(item, body.patch, {
            version: String(Number(item.version) + 1),
          });
        }
        return route.fulfill({
          json: {
            ok: true,
            status: 'applied',
            commandId: body.commandId,
            stream: null,
            result: { refs: { boardId: sourceId, actionItemId: itemId } },
            value: item,
          },
        });
      }
      reads.push(pathname);
      const common = { today: '2026-11-29', timeZone: 'UTC' };
      let json;
      if (pathname.endsWith('/assignee-candidates')) json = { candidates: [] };
      else if (pathname.endsWith('/series/action-items'))
        json = { ...common, series, items: [{ ...item, board }], pagination };
      else if (pathname === `/api/boards/${aiBoard}/action-items`)
        json = {
          ...common,
          board: {
            id: aiBoard,
            name: 'Latest meeting',
            phase: 'closed',
            series,
          },
          items: [],
        };
      else if (pathname === `/api/boards/${sourceId}/action-items`)
        json = { ...common, board, items: [item] };
      else if (pathname === `/api/boards/${sourceId}/action-items/${itemId}`)
        json = { ...common, actionItem: { ...item, sourceCard: null } };
      else throw new Error(`Unexpected inherited fixture path ${pathname}`);
      return route.fulfill({ json });
    },
  );
  return {
    ...mock,
    reads,
    writes,
    sourceId,
    holdWrite() {
      holdNext = true;
    },
    hasHeldWrite: () => Boolean(releaseWrite),
    releaseWrite() {
      releaseWrite?.();
      releaseWrite = null;
    },
    setOutcome(value) {
      outcome = value;
    },
  };
}
async function currentTaskFixture(page, sample) {
  const cardId = '66666666-6666-4666-8666-666666666666',
    itemId = '77777777-7777-4777-8777-777777777777',
    writes = [],
    accepted = new Map(),
    items = [
      {
        id: itemId,
        boardId: aiBoard,
        sourceCardId: cardId,
        title: 'Current task',
        description: 'Saved description',
        assigneeId: null,
        assignee: null,
        dueDate: null,
        status: 'open',
        version: '1',
      },
    ];
  let outcome = 'applied',
    holdNext = false,
    releaseWrite;
  const detail = (item) => ({
    ...item,
    capabilities: {
      canEditMetadata: true,
      canDelete: false,
      allowedStatuses: ['open'],
    },
  });
  const mock = await fixture(page, {
    ...sample,
    phase: 'discussion',
    actionItems: items,
    async taskCommand(packet) {
      const { event, payload } = packet;
      writes.push({ event, payload });
      if (holdNext) {
        holdNext = false;
        await new Promise((resolve) => {
          releaseWrite = resolve;
        });
      }
      if (outcome === 'unknown')
        return { ok: false, status: 'unknown', code: 'COMMIT_UNKNOWN' };
      if (outcome === 'rejected')
        return {
          ok: false,
          status: 'rejected',
          code: 'ACTION_ITEM_CREATE_FORBIDDEN',
        };
      if (outcome === 'gone')
        return {
          ok: true,
          status: 'applied',
          stream: null,
          result: {
            resourceGone: true,
            refs: {
              boardId: aiBoard,
              actionItemId: '99999999-9999-4999-8999-999999999999',
            },
          },
        };
      if (!accepted.has(payload.commandId)) {
        let value;
        if (event === 'action-item:update') {
          value = items.find((item) => item.id === payload.actionItemId);
          Object.assign(value, payload.patch, {
            version: String(Number(value.version) + 1),
          });
        } else if (event === 'action-item:create') {
          value = {
            ...items[0],
            ...payload,
            id: '88888888-8888-4888-8888-888888888888',
            version: '1',
          };
          items.push(value);
        } else throw Error(`Unexpected task event ${event}`);
        accepted.set(payload.commandId, structuredClone(value));
      }
      const value = accepted.get(payload.commandId);
      return {
        ok: true,
        status: 'applied',
        stream: null,
        value,
        result: { refs: { boardId: aiBoard, actionItemId: value.id } },
      };
    },
  });
  await page.route(`**/api/boards/${aiBoard}/action-items/*`, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop();
    if (id === 'assignee-candidates')
      return route.fulfill({ json: { candidates: [] } });
    const item = items.find((item) => item.id === id);
    if (!item) throw Error(`Unexpected task detail ${id}`);
    return route.fulfill({
      json: { actionItem: detail(item), today: '2026-11-29' },
    });
  });
  return {
    ...mock,
    writes,
    cardId,
    setOutcome(value) {
      outcome = value;
    },
    holdWrite() {
      holdNext = true;
    },
    hasHeldWrite: () => Boolean(releaseWrite),
    releaseWrite() {
      releaseWrite?.();
      releaseWrite = null;
    },
  };
}
for (const sample of samples) {
  const { language, theme, width } = sample,
    ru = language === 'ru';
  const cancel = ru ? 'Отмена' : 'Cancel';
  test.describe(`${language}/${theme}/${width}`, () => {
    test.use({ hasTouch: width < 600 });
    test.beforeEach(async ({ page }) =>
      page.setViewportSize({ width, height: 1000 }),
    );
    test('create: clean seed, dropdown Escape first, dirty refusal and initiating focus', async ({
      page,
    }) => {
      const mock = await fixture(page, sample);
      await page.goto('/myboards');
      let dialog = await openCreate(page, ru);
      await expectCompactActions(dialog);
      await dialog.getByRole('button', { name: cancel, exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(confirm(page)).toHaveCount(0);
      dialog = await openCreate(page, ru);
      const dropdown = dialog
        .locator('.select-menu')
        .first()
        .locator('button')
        .first();
      // The shared selection adapter uses Dropdown's trigger in this form.
      const actualDropdown = (await dropdown.count())
        ? dropdown
        : dialog.locator('[aria-haspopup="menu"]').first();
      await actualDropdown.click();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(actualDropdown).toBeFocused();
      const name = dialog.locator('input[autofocus]');
      await name.fill('Unsaved board draft');
      await outside(page);
      await expect(dialog).toBeVisible();
      await expect(confirm(page)).toHaveCount(0);
      await closeButton(dialog).click();
      await rejectDiscard(page, dialog, name, 'Unsaved board draft');
      await expect(closeButton(dialog)).toBeFocused();
      await dialog.getByRole('button', { name: cancel, exact: true }).click();
      await expect(confirm(page)).toBeVisible();
      await confirm(page)
        .getByRole('button', {
          name: ru ? 'Не сохранять' : 'Discard changes',
          exact: true,
        })
        .click();
      await expect(dialog).toHaveCount(0);
      expect(mock.errors).toEqual([]);
    });
    test('create: local validation stays in the dialog and focuses the first invalid control', async ({
      page,
    }) => {
      await fixture(page, sample);
      await page.goto('/myboards');
      const dialog = await openCreate(page, ru);
      const name = dialog.locator('input[autofocus]');
      const submit = dialog.locator('form button.primary');
      await name.fill('   ');
      await submit.click();
      const message = dialog.getByRole('alert');
      await expect(message).toBeVisible();
      await expect(name).toBeFocused();
      await expect(name).toHaveAccessibleDescription(await message.innerText());
      await name.fill('A new retrospective');
      await expect(message).toHaveCount(0);
      const columns = dialog.locator('fieldset[data-form-field="columns"]');
      const remove = columns.getByRole('button', {
        name: ru ? 'Удалить колонку 3' : 'Remove column 3',
      });
      await remove.focus();
      await page.keyboard.press('Enter');
      await expect(columns.getByRole('textbox')).toHaveCount(2);
      await expect(columns.locator('.icon-button').last()).toBeDisabled();
      await page.route('**/api/boards', (route) =>
        route.fulfill({
          status: 400,
          json: { code: 'BOARD_TOO_LESS_COLUMNS' },
        }),
      );
      await submit.click();
      await expect(columns).toBeFocused();
      await expect(columns).toHaveAccessibleDescription(
        await message.innerText(),
      );
      await columns.locator('.text-button').click();
      await expect(message).toHaveCount(0);
      const second = columns.getByRole('textbox').nth(1);
      await columns.getByRole('textbox').last().fill('More');
      await second.fill('   ');
      await submit.click();
      await expect(second).toBeFocused();
      await expect(second).toHaveAccessibleDescription(
        await message.innerText(),
      );
      await second.fill('Next');
      await page.route('**/api/boards', (route) =>
        route.fulfill({ status: 403, json: { code: 'ACCESS_DENIED' } }),
      );
      await submit.click();
      await expect(message).toBeFocused();
      await expect(message).toBeInViewport();
      await expect(name).toHaveValue('A new retrospective');
      await expect(page.locator('.toast-error')).toHaveCount(0);
    });
    test('create: delayed request disables all closing, rejected request releases guard', async ({
      page,
    }) => {
      const mock = await fixture(page, sample);
      let release;
      await page.route('**/api/boards', async (route) => {
        await new Promise((resolve) => {
          release = resolve;
        });
        await route.fulfill({
          status: 400,
          json: { code: 'BOARD_EMPTY_NAME' },
        });
      });
      await page.goto('/myboards');
      const dialog = await openCreate(page, ru);
      await dialog.locator('input[autofocus]').fill('Delayed create');
      await dialog.locator('form button.primary').click();
      await expect(closeButton(dialog)).toBeDisabled();
      await expect(
        dialog.getByRole('button', { name: cancel, exact: true }),
      ).toBeDisabled();
      await page.keyboard.press('Escape');
      await outside(page);
      await expect(dialog).toBeVisible();
      await expect(confirm(page)).toHaveCount(0);
      await expect.poll(() => Boolean(release)).toBe(true);
      release();
      await expect(closeButton(dialog)).toBeEnabled();
      await expect(dialog.locator('input[autofocus]')).toBeFocused();
      await expect(dialog.getByRole('alert')).toBeVisible();
      await page.keyboard.press('Escape');
      await rejectDiscard(
        page,
        dialog,
        dialog.locator('input[autofocus]'),
        'Delayed create',
      );
      expect(mock.errors).toEqual([]);
    });
    test('continue: loaded defaults clean, edited seed guarded with same draft', async ({
      page,
    }) => {
      const mock = await fixture(page, { ...sample, continuation: true });
      await page.route('**/api/boards/*/continuation', (route) =>
        route.fulfill({
          json: {
            boardId: aiBoard,
            lifecycleGeneration: '0',
            series: { id: aiBoard, name: 'Synthetic series' },
            continuation: { canContinue: true, version: '1', mode: 'next' },
            seed: {
              anonymous: true,
              columns: [
                { name: 'Seed A', color: 'green' },
                { name: 'Seed B', color: 'red' },
              ],
            },
          },
        }),
      );
      await page.goto('/myboards');
      async function open() {
        await page
          .locator('.tile-actions')
          .getByRole('button', {
            name: ru ? 'Действия' : 'Actions',
            exact: true,
          })
          .click();
        await page
          .getByRole('menuitem', {
            name: ru ? 'Продолжить серию' : 'Continue series',
            exact: true,
          })
          .click();
        const dialog = page.locator('dialog.continue-retro-dialog');
        await expect(dialog.locator('.column-input input').first()).toHaveValue(
          'Seed A',
        );
        return dialog;
      }
      let dialog = await open();
      await expectCompactActions(dialog);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(confirm(page)).toHaveCount(0);
      dialog = await open();
      const column = dialog.locator('.column-input input').first();
      await dialog.locator('input[autofocus]').fill('Next meeting');
      await column.fill('   ');
      await dialog.locator('form button.primary').click();
      await expect(column).toBeFocused();
      await expect(column).toHaveAccessibleDescription(
        await dialog.getByRole('alert').innerText(),
      );
      await column.fill('Edited seed');
      await dialog.getByRole('button', { name: cancel, exact: true }).click();
      await rejectDiscard(page, dialog, column, 'Edited seed');
      await expect(
        dialog.getByRole('button', { name: cancel, exact: true }),
      ).toBeFocused();
      expect(mock.errors).toEqual([]);
    });
    test('avatar: initial crop clean, zoom/pan guarded, delayed upload blocks Escape', async ({
      page,
    }) => {
      const mock = await fixture(page, sample);
      await page.goto('/profile');
      const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 512;
        canvas.height = 256;
        canvas.getContext('2d').fillRect(0, 0, 512, 256);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      const file = {
        name: 'synthetic.png',
        mimeType: 'image/png',
        buffer: Buffer.from(png, 'base64'),
      };
      const dialog = page
        .locator('dialog')
        .filter({ has: page.locator('.crop-preview') });
      await page.locator('input[type=file]').setInputFiles(file);
      await expect(dialog).toBeVisible();
      if (width < 600) await page.setViewportSize({ width: 320, height: 900 });
      await expectCompactActions(dialog);
      if (width < 600) await page.setViewportSize({ width, height: 1000 });
      await dialog.getByRole('button', { name: cancel, exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(confirm(page)).toHaveCount(0);
      await page.locator('input[type=file]').setInputFiles(file);
      await expect(dialog).toBeVisible();
      await dialog.locator('input[type=range]').fill('2');
      const box = await dialog.locator('canvas').boundingBox();
      await page.mouse.move(box.x + 100, box.y + 100);
      await page.mouse.down();
      await page.mouse.move(box.x + 125, box.y + 115);
      await page.mouse.up();
      await closeButton(dialog).click();
      await rejectDiscard(
        page,
        dialog,
        dialog.locator('input[type=range]'),
        '2',
      );
      let release;
      await page.route('**/api/users/avatar', async (route) => {
        await new Promise((resolve) => {
          release = resolve;
        });
        await route.fulfill({ status: 400, json: { code: 'AVATAR_NO_FILE' } });
      });
      await dialog.locator('button.primary').click();
      await expect(closeButton(dialog)).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect.poll(() => Boolean(release)).toBe(true);
      release();
      await expect(closeButton(dialog)).toBeEnabled();
      await closeButton(dialog).click();
      await expect(confirm(page)).toBeVisible();
      expect(mock.errors).toEqual([]);
    });
    test('task editor: textarea drag, calendar Escape first, native discard preserves draft and focus', async ({
      page,
    }) => {
      const mock = await fixture(page, { ...sample, phase: 'discussion' });
      await page.goto(`/board/${aiBoard}`);
      const trigger =
        width < 760
          ? page.locator('.board-mobile-actions > button')
          : page.locator('.action-items-trigger');
      await trigger.click();
      if (width < 760)
        await page
          .getByRole('menuitem', { name: /Задачи|Action items/ })
          .click();
      const parent = page.locator(
          'dialog.action-items-dialog:not(.action-items-editor)',
        ),
        dialog = page.locator('dialog.action-items-editor'),
        create = parent.getByRole('button', {
          name: ru ? 'Новая задача' : 'New action item',
          exact: true,
        });
      const parentNode = await parent.elementHandle();
      for (const exit of ['cancel', 'cross', 'escape']) {
        await create.click();
        await expect(dialog).toBeVisible();
        await expect(parent.locator('form')).toHaveCount(0);
        if (exit === 'cancel')
          await dialog
            .getByRole('button', { name: cancel, exact: true })
            .click();
        else if (exit === 'cross') await closeButton(dialog).click();
        else await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(parent).toBeVisible();
        await expect(create).toBeFocused();
        expect(
          await parent.evaluate(
            (node, original) => node === original,
            parentNode,
          ),
        ).toBe(true);
      }
      let releaseCandidates;
      await page.route('**/assignee-candidates', async (route) => {
        await new Promise((resolve) => {
          releaseCandidates = resolve;
        });
        await route.fallback();
      });
      await create.click();
      const description = dialog.locator('textarea');
      const assignee = dialog.locator(
        '[data-form-field="assigneeId"] .choice-trigger',
      );
      await expect(assignee).toBeDisabled();
      await description.focus();
      await expect.poll(() => Boolean(releaseCandidates)).toBe(true);
      releaseCandidates();
      await expect(assignee).toBeEnabled();
      await expect(description).toBeFocused();
      await page.keyboard.insertText(
        'A long task draft to select with the mouse.',
      );
      await dragOutside(page, description);
      await expect(dialog).toBeVisible();
      await expect(description).toHaveValue(
        'A long task draft to select with the mouse.',
      );
      await outside(page);
      await expect(confirm(page)).toHaveCount(0);
      const calendar = dialog.locator('.date-range-trigger');
      const [assigneeBox, calendarBox] = await Promise.all([
        assignee.boundingBox(),
        calendar.boundingBox(),
      ]);
      expect(calendarBox.height).toBeCloseTo(assigneeBox.height, 1);
      await calendar.click();
      await expect(page.locator('.date-range-popup')).toBeVisible();
      const calendarArrows = page.locator('.date-range-popup .range-nav');
      await expect(calendarArrows).toHaveCount(2);
      if (width >= 600)
        expect((await calendarArrows.first().boundingBox()).height).toBe(32);
      await page.keyboard.press('Escape');
      await expect(page.locator('.date-range-popup')).toHaveCount(0);
      await expect(confirm(page)).toHaveCount(0);
      await dialog.getByRole('button', { name: cancel, exact: true }).click();
      await expect(confirm(page)).toBeVisible();
      await expect(closeButton(confirm(page))).toHaveCount(0);
      await expect(closeButton(dialog)).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(confirm(page)).toHaveCount(0);
      await expect(description).toHaveValue(
        'A long task draft to select with the mouse.',
      );
      await expect(closeButton(dialog)).toBeVisible();
      await expect(
        dialog.getByRole('button', { name: cancel, exact: true }),
      ).toBeFocused();
      const draftNode = await description.elementHandle();
      await closeButton(dialog).click();
      await expect(confirm(page)).toBeVisible();
      await expect(closeButton(confirm(page))).toHaveCount(0);
      await expect(closeButton(dialog)).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(confirm(page)).toHaveCount(0);
      await expect(closeButton(dialog)).toBeFocused();
      await expect(description).toHaveValue(
        'A long task draft to select with the mouse.',
      );
      expect(
        await description.evaluate(
          (node, original) => node === original,
          draftNode,
        ),
      ).toBe(true);
      await closeButton(dialog).click();
      await confirm(page)
        .getByRole('button', {
          name: ru ? 'Не сохранять' : 'Discard changes',
          exact: true,
        })
        .click();
      await expect(dialog).toHaveCount(0);
      await expect(parent).toBeVisible();
      await expect(create).toBeFocused();
      await closeButton(parent).click();
      await expect(parent).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(mock.errors).toEqual([]);
    });
    test('current task: card shortcut returns to board; list edit/create preserve canonical selection and retry intent', async ({
      page,
    }) => {
      const mock = await currentTaskFixture(page, sample);
      await page.goto(`/board/${aiBoard}`);
      const card = page.locator(`[data-card-id="${mock.cardId}"]`),
        parent = page.locator(
          'dialog.action-items-dialog:not(.action-items-editor)',
        ),
        editor = page.locator('dialog.action-items-editor');
      await card
        .getByRole('button', { name: ru ? 'Действия' : 'Actions', exact: true })
        .click();
      await page
        .getByRole('menuitem', {
          name: ru ? 'Новая задача' : 'New action item',
          exact: true,
        })
        .click();
      await expect(parent).toHaveCount(0);
      await expect(editor.locator('#action-item-title')).toBeFocused();
      expect(
        await editor.locator('#action-item-title').evaluate((node) => {
          const box = node.getBoundingClientRect();
          return document.elementFromPoint(box.x + 8, box.y + 8) === node;
        }),
      ).toBe(true);
      await closeButton(editor).click();
      await expect(editor).toHaveCount(0);
      await expect(card.locator('.card-menu > button')).toBeFocused();
      const linkedMarker = card.locator('.action-item-marker');
      if (await linkedMarker.isVisible()) await linkedMarker.click();
      else {
        await card.locator('.card-menu > button').click();
        await page.locator('.card-linked-items-menu').click();
      }
      await expect(parent).toBeVisible();
      const row = parent
        .locator('.action-item-row')
        .filter({ hasText: 'Current task' });
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      const badge = row.locator('.action-item-status');
      await expect(badge).toHaveAttribute('data-tone', 'open');
      await expect(badge).toHaveCSS(
        'color',
        theme === 'dark' ? 'rgb(172, 212, 242)' : 'rgb(40, 92, 132)',
      );
      const previewNode = await parent
          .locator('.action-item-detail')
          .elementHandle(),
        rowNode = await row.elementHandle(),
        edit = parent.getByRole('button', {
          name: ru ? 'Редактировать задачу' : 'Edit action item',
          exact: true,
        }),
        create = parent.getByRole('button', {
          name: ru ? 'Новая задача' : 'New action item',
          exact: true,
        });
      const assertPreview = async () => {
        await expect(row).toHaveAttribute('aria-expanded', 'true');
        expect(
          await parent
            .locator('.action-item-detail')
            .evaluate((node, original) => node === original, previewNode),
        ).toBe(true);
        expect(
          await row.evaluate((node, original) => node === original, rowNode),
        ).toBe(true);
      };
      // Creating from an existing list does not collapse its prior selection.
      await create.click();
      await assertPreview();
      await expect(parent.locator('.action-item-source-text')).toHaveText(
        'Обычная карточка команды',
      );
      await expect(editor.locator('.action-item-source')).toHaveCount(0);
      await editor.locator('#action-item-title').fill('Unsaved new task');
      await editor.getByRole('button', { name: cancel, exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(editor.locator('#action-item-title')).toHaveValue(
        'Unsaved new task',
      );
      await closeButton(editor).click();
      await confirm(page)
        .getByRole('button', {
          name: ru ? 'Не сохранять' : 'Discard changes',
          exact: true,
        })
        .click();
      await expect(create).toBeFocused();
      await assertPreview();
      await edit.click();
      await assertPreview();
      for (const exit of ['escape', 'cross', 'cancel']) {
        if (exit === 'escape') await page.keyboard.press('Escape');
        else if (exit === 'cross') await closeButton(editor).click();
        else
          await editor
            .getByRole('button', { name: cancel, exact: true })
            .click();
        await expect(editor).toHaveCount(0);
        await expect(edit).toBeFocused();
        await edit.click();
      }
      // A normalized no-op save also closes only the editor without a command.
      await editor.locator('#action-item-title').fill('Current task ');
      await editor
        .getByRole('button', { name: ru ? 'Сохранить' : 'Save', exact: true })
        .click();
      await expect(editor).toHaveCount(0);
      await expect(edit).toBeFocused();
      expect(mock.writes).toHaveLength(0);
      await edit.click();
      await editor
        .locator('#action-item-title')
        .fill('Current canonical title');
      mock.setOutcome('unknown');
      mock.holdWrite();
      await editor
        .getByRole('button', { name: ru ? 'Сохранить' : 'Save', exact: true })
        .click();
      await expect.poll(mock.hasHeldWrite).toBe(true);
      await expect(closeButton(parent)).toBeDisabled();
      await expect(closeButton(editor)).toBeDisabled();
      await expect(
        editor.getByRole('button', { name: cancel, exact: true }),
      ).toBeDisabled();
      mock.releaseWrite();
      const retry = editor.getByRole('button', {
        name: ru ? 'Повторить сохранение' : 'Retry save',
        exact: true,
      });
      await expect(retry).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(editor).toBeVisible();
      await expect(confirm(page)).toHaveCount(0);
      mock.setOutcome('applied');
      await retry.click();
      await expect(editor).toHaveCount(0);
      const savedRow = parent.locator('.action-item-row[aria-expanded="true"]');
      await expect(savedRow).toContainText('Current canonical title');
      await expect(savedRow).toBeFocused();
      expect(mock.writes[0].payload).toEqual(mock.writes[1].payload);
      await create.click();
      await editor.locator('#action-item-title').fill('Created canonical task');
      await editor
        .getByRole('button', { name: ru ? 'Сохранить' : 'Save', exact: true })
        .click();
      await expect(editor).toHaveCount(0);
      await expect(savedRow).toContainText('Created canonical task');
      await expect(savedRow).toBeFocused();
      await expect(
        parent.getByRole('button', {
          name: ru ? 'Все задачи' : 'All action items',
          exact: true,
        }),
      ).toBeVisible();
      await parent.screenshot({
        path: test.info().outputPath('current-persistent-task-list.png'),
      });
      expect(mock.errors).toEqual([]);
    });
    test('card-only create: exits return to board, dirty refusal keeps draft, unknown retry opens list only after applied; gone has no phantom row', async ({
      page,
    }) => {
      const mock = await currentTaskFixture(page, sample);
      await page.goto(`/board/${aiBoard}`);
      const card = page.locator(`[data-card-id="${mock.cardId}"]`),
        trigger = card.locator('.card-menu > button'),
        parent = page.locator(
          'dialog.action-items-dialog:not(.action-items-editor)',
        ),
        editor = page.locator('dialog.action-items-editor'),
        title = editor.locator('#action-item-title');
      const open = async () => {
        await trigger.click();
        await page
          .getByRole('menuitem', {
            name: ru ? 'Новая задача' : 'New action item',
            exact: true,
          })
          .click();
        await expect(parent).toHaveCount(0);
        await expect(page.locator('dialog[open]')).toHaveCount(1);
        await expect(title).toBeFocused();
      };
      const exit = async (intent) => {
        if (intent === 'cancel')
          await editor
            .getByRole('button', { name: cancel, exact: true })
            .click();
        else if (intent === 'cross') await closeButton(editor).click();
        else await page.keyboard.press('Escape');
      };
      for (const intent of ['cancel', 'cross', 'escape']) {
        await open();
        await exit(intent);
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
      for (const intent of ['cancel', 'cross', 'escape']) {
        await open();
        await title.fill('Standalone dirty draft');
        const draftNode = await title.elementHandle();
        await exit(intent);
        await expect(confirm(page)).toBeVisible();
        await expect(closeButton(confirm(page))).toHaveCount(0);
        await expect(page.locator('dialog[open]')).toHaveCount(2);
        await page.keyboard.press('Escape');
        await expect(confirm(page)).toHaveCount(0);
        await expect(title).toHaveValue('Standalone dirty draft');
        expect(
          await title.evaluate(
            (node, original) => node === original,
            draftNode,
          ),
        ).toBe(true);
        await expect(parent).toHaveCount(0);
        await exit(intent);
        await confirm(page)
          .getByRole('button', {
            name: ru ? 'Не сохранять' : 'Discard changes',
            exact: true,
          })
          .click();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
      await open();
      await title.fill('Standalone canonical task');
      const save = editor.getByRole('button', {
        name: ru ? 'Сохранить' : 'Save',
        exact: true,
      });
      mock.setOutcome('rejected');
      await save.click();
      await expect(save).toBeEnabled();
      await expect(title).toHaveValue('Standalone canonical task');
      await expect(parent).toHaveCount(0);
      await expect(closeButton(editor)).toBeEnabled();
      mock.setOutcome('unknown');
      mock.holdWrite();
      await save.click();
      await expect.poll(mock.hasHeldWrite).toBe(true);
      await expect(closeButton(editor)).toBeDisabled();
      await expect(
        editor.getByRole('button', { name: cancel, exact: true }),
      ).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(parent).toHaveCount(0);
      mock.releaseWrite();
      const retry = editor.getByRole('button', {
        name: ru ? 'Повторить сохранение' : 'Retry save',
        exact: true,
      });
      await expect(retry).toBeEnabled();
      await expect(closeButton(editor)).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(1);
      await expect(confirm(page)).toHaveCount(0);
      mock.setOutcome('applied');
      await retry.click();
      await expect(editor).toHaveCount(0);
      await expect(parent).toBeVisible();
      await expect(page.locator('dialog[open]')).toHaveCount(1);
      const saved = parent.locator('.action-item-row[aria-expanded="true"]');
      await expect(saved).toContainText('Standalone canonical task');
      await expect(saved).toBeFocused();
      expect(mock.writes[1].payload).toEqual(mock.writes[2].payload);
      expect(mock.writes[2].payload.sourceCardId).toBe(mock.cardId);
      await expect(page).toHaveURL(/item=88888888-8888-4888-8888-888888888888/);
      await parent.screenshot({
        path: test.info().outputPath('standalone-created-list.png'),
      });
      await closeButton(parent).click();
      await open();
      await title.fill('Resource gone task');
      mock.setOutcome('gone');
      await save.click();
      await expect(editor).toHaveCount(0);
      await expect(parent).toBeVisible();
      await expect(
        parent.locator('.action-item-row[aria-expanded="true"]'),
      ).toHaveCount(0);
      await expect(parent).not.toContainText('Resource gone task');
      expect(mock.errors).toEqual([]);
    });
    test('inherited editor: native nested form preserves preview, refresh dedupes, unknown retry keeps intent', async ({
      page,
    }) => {
      const mock = await inheritedFixture(page, sample);
      await page.goto('/myboards');
      const trigger = page.locator(`[data-action-items-board="${aiBoard}"]`);
      await trigger.click();
      const dialog = page.locator(
        'dialog.action-items-dialog:not(.action-items-editor)',
      );
      const refresh = dialog.locator(
        '.action-items-section-heading .action-items-refresh',
      );
      await expect(refresh).toBeVisible();
      if (width < 600) {
        await expect(
          refresh.locator('.action-items-refresh-label'),
        ).toBeHidden();
        const buttonBox = await refresh.boundingBox(),
          headingBox = await dialog
            .locator('.current-action-items .action-items-section-copy > h3')
            .boundingBox();
        expect(buttonBox.x).toBeGreaterThanOrEqual(
          headingBox.x + headingBox.width,
        );
        expect(Math.abs(buttonBox.y - headingBox.y)).toBeLessThanOrEqual(1);
        await expect(refresh).toHaveAttribute(
          'title',
          ru ? 'Обновить задачи' : 'Refresh action items',
        );
      }
      await expect(
        dialog.getByRole('button', {
          name: ru ? 'Обновить задачи' : 'Refresh action items',
          exact: true,
        }),
      ).toHaveCount(1);
      await expect(
        dialog.locator('.inherited-item-list .action-item-row'),
      ).toHaveCount(1);
      const anchorReads = () =>
        mock.reads.filter(
          (path) => path === `/api/boards/${aiBoard}/action-items`,
        ).length;
      const inheritedReads = () =>
        mock.reads.filter((path) => path.endsWith('/series/action-items'))
          .length;
      const beforeAnchor = anchorReads(),
        beforeInherited = inheritedReads();
      await refresh.click();
      await expect(refresh).toBeEnabled();
      expect(anchorReads()).toBe(beforeAnchor + 1);
      expect(inheritedReads()).toBe(beforeInherited + 1);
      const row = dialog.locator('.inherited-item-list .action-item-row');
      await row.click();
      const embedded = dialog.locator('.inherited-selected'),
        rowNode = await row.elementHandle();
      const edit = embedded.getByRole('button', {
        name: ru ? 'Редактировать задачу' : 'Edit action item',
        exact: true,
      });
      const previewNode = await embedded
        .locator('.action-item-detail')
        .elementHandle();
      await edit.click();
      const editor = page.locator('dialog.action-items-editor');
      await expect(editor).toBeVisible();
      await editor.screenshot({
        path: test.info().outputPath('inherited-native-editor.png'),
      });
      await expect(editor.getByRole('heading', { level: 2 })).toHaveText(
        ru ? 'Редактирование задачи' : 'Edit action item',
      );
      await expect(embedded.locator('form')).toHaveCount(0);
      await expect(embedded.locator('.action-items-editor')).toHaveCount(0);
      expect(
        await embedded
          .locator('.action-item-detail')
          .evaluate((node, original) => node === original, previewNode),
      ).toBe(true);
      await editor.getByRole('button', { name: cancel, exact: true }).click();
      await expect(editor).toHaveCount(0);
      await expect(edit).toBeFocused();
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      await edit.click();
      const draft = editor.locator('#action-item-title');
      await draft.fill('Unsaved inherited title');
      const draftNode = await draft.elementHandle();
      await closeButton(editor).click();
      await expect(confirm(page)).toBeVisible();
      await expect(closeButton(confirm(page))).toHaveCount(0);
      await expect(closeButton(editor)).toBeDisabled();
      await expect(closeButton(dialog)).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(confirm(page)).toHaveCount(0);
      await expect(closeButton(editor)).toBeFocused();
      await expect(draft).toHaveValue('Unsaved inherited title');
      expect(
        await draft.evaluate((node, original) => node === original, draftNode),
      ).toBe(true);
      await editor.getByRole('button', { name: cancel, exact: true }).click();
      await confirm(page)
        .getByRole('button', {
          name: ru ? 'Не сохранять' : 'Discard changes',
          exact: true,
        })
        .click();
      await expect(editor).toHaveCount(0);
      await expect(edit).toBeFocused();
      await expect(row).toContainText('Earlier task');
      await edit.click();
      await editor.locator('#action-item-title').fill('Saved canonical title');
      mock.setOutcome('unknown');
      mock.holdWrite();
      await editor
        .getByRole('button', { name: ru ? 'Сохранить' : 'Save', exact: true })
        .click();
      await expect.poll(mock.hasHeldWrite).toBe(true);
      await expect(closeButton(editor)).toBeDisabled();
      await expect(
        editor.getByRole('button', { name: cancel, exact: true }),
      ).toBeDisabled();
      await expect(closeButton(dialog)).toBeDisabled();
      mock.releaseWrite();
      await expect(
        editor.getByRole('button', {
          name: ru ? 'Повторить сохранение' : 'Retry save',
          exact: true,
        }),
      ).toBeEnabled();
      await expect(
        editor.getByRole('button', { name: cancel, exact: true }),
      ).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(editor).toBeVisible();
      await expect(confirm(page)).toHaveCount(0);
      mock.setOutcome('applied');
      await editor
        .getByRole('button', {
          name: ru ? 'Повторить сохранение' : 'Retry save',
          exact: true,
        })
        .click();
      await expect(editor).toHaveCount(0);
      await expect(row).toContainText('Saved canonical title');
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      await expect(edit).toBeFocused();
      expect(
        await row.evaluate((node, original) => node === original, rowNode),
      ).toBe(true);
      expect(
        new Set(mock.writes.map((write) => write.body.commandId)).size,
      ).toBe(1);
      expect(
        mock.writes.every(
          (write) =>
            write.pathname.startsWith(`/api/boards/${mock.sourceId}/`) &&
            write.body.expectedVersion === '1' &&
            write.body.patch.title === 'Saved canonical title',
        ),
      ).toBe(true);
      await dialog.screenshot({
        path: test.info().outputPath('task-list-refresh-and-preview.png'),
      });
      await closeButton(dialog).click();
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(mock.errors).toEqual([]);
    });
    test('search: only genuine outside click dismisses; selection drag and result/Escape work', async ({
      page,
    }) => {
      const mock = await fixture(page, { ...sample, phase: 'discussion' });
      await page.goto(`/board/${aiBoard}`);
      const trigger = page.locator('.board-search-trigger'),
        dialog = page.locator('dialog.board-search-popover');
      await trigger.click();
      const search = dialog.getByRole('searchbox');
      await search.fill('карточка');
      await dragOutside(page, search);
      await expect(dialog).toBeVisible();
      await expect(search).toHaveValue('карточка');
      await outside(page);
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await trigger.click();
      await dialog.getByRole('searchbox').fill('карточка');
      await dialog.locator('.board-search-result').click();
      await expect(dialog).toHaveCount(0);
      await expect(
        page.locator('[data-card-id="66666666-6666-4666-8666-666666666666"]'),
      ).toBeFocused();
      await trigger.click();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(mock.errors).toEqual([]);
    });
    test('AI: rich-text/code drag preserves draft, refusal keeps editor, save error releases guard', async ({
      page,
    }) => {
      const mock = await fixture(page, sample);
      const snapshot = () => ({
        ...mock.snapshot(),
        lifecycleGeneration: '0',
        freshnessConfirmationVersion: 1,
        currentSourceDigest: 'a'.repeat(64),
        savedResult: {
          ...mock.snapshot().savedResult,
          contentRevision: '1',
          edited: false,
        },
        capabilities: {
          ...mock.snapshot().capabilities,
          canEditResult: true,
          canRevertResult: true,
        },
      });
      await page.route('**/api/boards/*/ai-summary', (route) =>
        route.fulfill({ json: snapshot() }),
      );
      await page.route('**/api/boards/*/ai-summary/result/source', (route) =>
        route.fulfill({
          json: {
            protocol: 'ai-summary-v1',
            boardId: aiBoard,
            revision: snapshot().revision,
            lifecycleGeneration: '0',
            freshnessConfirmationVersion: 1,
            currentSourceDigest: 'a'.repeat(64),
            generationId: snapshot().savedResult.generationId,
            contentRevision: '1',
            sourceText: 'Original synthetic summary',
            sourceFormat: 'plain_text',
            edited: false,
            editedAt: null,
          },
        }),
      );
      await page.goto('/myboards');
      await openAiViewer(page);
      const dialog = page.locator('dialog.ai-summary-dialog');
      await dialog
        .getByRole('button', {
          name: ru ? 'Редактировать ИИ-сводку' : 'Edit summary',
          exact: true,
        })
        .click();
      const editor = dialog.locator('[contenteditable=true]');
      await editor.fill('Unsaved rich text draft');
      await dragOutside(page, editor);
      await expect(editor).toContainText('Unsaved rich text draft');
      await expect(dialog).toBeVisible();
      await dialog
        .getByRole('button', { name: ru ? 'Как код' : 'As code', exact: true })
        .click();
      const code = dialog.locator('.ai-code-field textarea');
      await code.fill('Unsaved code draft');
      await dragOutside(page, code);
      await outside(page);
      await expect(confirm(page)).toHaveCount(0);
      await closeButton(dialog).click();
      await rejectDiscard(page, dialog, code, 'Unsaved code draft');
      await expect(closeButton(dialog)).toBeFocused();
      const codeNode = await code.elementHandle();
      await code.focus();
      await page.keyboard.press('Escape');
      await rejectDiscard(page, dialog, code, 'Unsaved code draft');
      await expect(code).toBeFocused();
      expect(
        await code.evaluate((node, original) => node === original, codeNode),
      ).toBe(true);
      let release;
      await page.route(
        '**/api/boards/*/ai-summary/result/edit',
        async (route) => {
          await new Promise((resolve) => {
            release = resolve;
          });
          await route.fulfill({
            status: 409,
            json: { code: 'AI_RESULT_CHANGED' },
          });
        },
      );
      await dialog
        .getByRole('button', { name: ru ? 'Сохранить' : 'Save', exact: true })
        .click();
      await expect(closeButton(dialog)).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect.poll(() => Boolean(release)).toBe(true);
      release();
      await expect(closeButton(dialog)).toBeEnabled();
      await closeButton(dialog).click();
      await expect(confirm(page)).toBeVisible();
      expect(mock.errors).toEqual([]);
    });
    test('AI: queued viewer closes without cancellation and delete refusal has no X', async ({
      page,
    }) => {
      const mock = await fixture(page, { ...sample, active: 'queued' });
      await page.goto('/myboards');
      await openAiViewer(page);
      const dialog = page.locator('dialog.ai-summary-dialog');
      await expect(closeButton(dialog)).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(mock.mutations).toEqual([]);
      mock.finish();
      await openAiViewer(page);
      await dialog
        .getByRole('button', {
          name: ru ? 'Удалить ИИ-сводку' : 'Delete AI Summary',
          exact: true,
        })
        .click();
      await expect(closeButton(confirm(page))).toHaveCount(0);
      await expect(
        confirm(page).getByRole('button', {
          name: ru ? 'Не удалять' : 'Do not delete',
          exact: true,
        }),
      ).toBeFocused();
      await outside(page);
      await expect(confirm(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirm(page)).toHaveCount(0);
      await expect(dialog).toBeVisible();
      expect(mock.mutations).toEqual([]);
      expect(mock.errors).toEqual([]);
    });
  });
}
