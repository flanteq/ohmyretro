import { test, expect } from '@playwright/test';
import { parseSocketPacket } from './r3-helpers';

// Compiled App, synthetic HTTP/Engine.IO only; no database or server mutations.
const boardId = '22222222-2222-2222-2222-222222222222';
const actorId = '11111111-1111-1111-1111-111111111111';
const childId = '44444444-4444-4444-4444-444444444444';
const series = {
  id: '55555555-5555-5555-5555-555555555555',
  name: 'Long series name '.repeat(10),
};
const item = {
  id: '77777777-7777-7777-7777-777777777777',
  boardId,
  title: 'Current obligation',
  description: 'Synthetic detail',
  status: 'open',
  version: '1',
  assigneeId: null,
  assignee: null,
  dueDate: null,
  sourceCardId: null,
  createdAt: '2026-11-19T00:00:00Z',
  updatedAt: '2026-11-19T00:00:00Z',
  capabilities: {
    canEditMetadata: true,
    canDelete: true,
    allowedStatuses: ['open', 'in_progress', 'done'],
  },
};

async function fixture(page, options = {}) {
  const requests = [],
    writes = [],
    downloads = [],
    errors = [];
  let occupied = false,
    childReadable = true,
    statusCode = 200,
    exportAllowed = true,
    contextCode = 200,
    holdContext = false;
  const heldContext = [];
  const phase = options.phase || 'closed',
    role = options.role || 'owner';
  const board = {
    id: boardId,
    name: 'Long meeting title '.repeat(10),
    phase,
    max_likes: 5,
    isGuest: false,
    series,
    continuation: {
      canContinue: ['owner', 'moderator'].includes(role),
      unavailableReason: null,
    },
    actionItemCapabilities: { canCreate: true },
    timers:
      options.timer === false
        ? null
        : { duration_minutes: 15, is_running: false, started_at: null },
  };
  const snapshot = (payload) => ({
    ...payload,
    boardProtocol: 'anonymous-v3',
    presentation: {
      version: 0,
      sessionId: null,
      targetCardId: null,
      leaderLostDeadline: null,
      targetGeneration: null,
      visitedRootCardIds: [],
    },
    presentationHands: {
      sessionId: null,
      version: 0,
      entries: [],
      ownHand: null,
    },
    boardId,
    subscriptionId: 'synthetic-toolbar-subscription',
    epoch: 'synthetic-toolbar-epoch',
    revision: 0,
    board,
    columns: [{ id: 'ideas', name: 'Ideas', color: 'mint' }],
    cards: [],
    comments: [],
    users: Array.from({ length: options.people || 1 }, (_, index) => ({
      id:
        index === 0
          ? actorId
          : `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`,
      name: `Example ${index + 1}`,
      role: index === 0 ? role : 'participant',
      status: 'online',
    })),
    icebreakers: [],
    edits: [],
    actionItems: [item],
    today: '2026-11-19',
    timeZone: 'UTC',
    todayUtc: '2026-11-19',
    serverTime: Date.now(),
  });
  // Engine.IO polling transport avoids a real Socket.IO server and preserves the
  // normal join/snapshot/query flow in the compiled Vue Board.
  let packets = [],
    waiting = [];
  function send(packet) {
    packets.push(packet);
    waiting.splice(0).forEach((resolve) => resolve());
  }
  await page.route('**/socket.io/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    let body = 'ok';
    if (request.method() === 'POST') {
      for (const raw of (request.postData() || '').split('\x1e')) {
        if (raw.startsWith('40'))
          send('40' + JSON.stringify({ sid: 'toolbar-socket' }));
        const packet = parseSocketPacket(raw);
        if (!packet?.event) continue;
        const ack = {
          ok: true,
          ...packet.payload,
          epoch: 'synthetic-toolbar-epoch',
          revision: 0,
          serverTime: Date.now(),
        };
        if (packet.ack) send(`43${packet.ack}${JSON.stringify([ack])}`);
        if (['board:join', 'board:sync'].includes(packet.event))
          send(
            '42' + JSON.stringify(['board:state', snapshot(packet.payload)]),
          );
      }
    } else if (!url.searchParams.has('sid')) {
      body =
        '0' +
        JSON.stringify({
          sid: 'toolbar-engine',
          upgrades: [],
          pingInterval: 60000,
          pingTimeout: 60000,
        });
    } else {
      if (!packets.length)
        await new Promise((resolve) => waiting.push(resolve));
      body = packets.splice(0).join('\x1e');
    }
    await route.fulfill({ status: 200, contentType: 'text/plain', body });
  });
  await page.addInitScript(() => {
    const nativeFetch = window.fetch;
    window.toolbarDownload = { hold: false, pending: [] };
    window.toolbarStatus = { hold: false, pending: [] };
    window.fetch = async (...args) => {
      const response = await nativeFetch(...args);
      if (
        window.toolbarDownload.hold &&
        new URL(args[0], location.href).pathname.endsWith('/export')
      )
        await new Promise((resolve) =>
          window.toolbarDownload.pending.push(resolve),
        );
      if (
        window.toolbarStatus.hold &&
        new URL(args[0], location.href).pathname.endsWith('/export/status')
      )
        await new Promise((resolve) =>
          window.toolbarStatus.pending.push(resolve),
        );
      return response;
    };
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('download', (download) => downloads.push(download));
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
      path = new URL(request.url()).pathname;
    if (path === '/api/boards/series/mine' && request.method() === 'GET')
      return route.fulfill({ json: { series: [] } });
    requests.push({ path, method: request.method() });
    let code = 200,
      body = {};
    if (path === '/api/boards/trash')
      body = { items: [], pagination: { total: 0, page: 1, pages: 1 } };
    else if (path === '/api/auth/me')
      body = {
        sessionId: 'synthetic-toolbar-session',
        user: {
          sub: actorId,
          name: 'Example',
          type: options.guest ? 'guest' : 'ldap',
        },
      };
    else if (path === '/api/ui')
      body = {
        providers: {},
        displayTimeZone: 'UTC',
        serverTime: Date.parse('2026-11-19T12:00:00Z'),
        policies: {
          global: { 'board:manage': ['owner', 'moderator'] },
          board: {},
          phase: {},
        },
      };
    else if (path === `/api/boards/${boardId}/view`)
      body = { board: { name: board.name }, needsAccess: false };
    else if (path === '/api/boards/my')
      body = {
        columns: [
          {
            id: 'all',
            boards: [
              {
                ...board,
                name: 'Synthetic latest meeting',
                board_type: 'public',
                role,
                owner_name: 'Example',
                cards_count: 0,
                created_at: '2026-11-19T00:00:00Z',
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
          asOf: Date.now(),
        },
        seriesOptions: [series],
      };
    else if (path.endsWith('/continuation'))
      body = {
        boardId,
        phase,
        isGuest: false,
        series,
        continuation: {
          canContinue: !occupied && phase === 'closed',
          unavailableReason: occupied
            ? 'occupied'
            : phase !== 'closed'
              ? 'phase'
              : null,
          mode: 'next',
          version: '1',
          ...(occupied && childReadable
            ? {
                existingBoard: {
                  id: childId,
                  name: 'First LIVE successor after deleted middle',
                  url: `/board/${childId}`,
                },
              }
            : {}),
        },
        seed: {
          columns: [{ name: 'Ideas', color: 'mint' }],
          accessMode: 'public',
        },
      };
    else if (path.endsWith('/series/history'))
      body = {
        series,
        items: [
          {
            id: boardId,
            name: 'Latest meeting',
            phase,
            createdAt: '2026-11-19T00:00:00Z',
          },
        ],
        pagination: { total: 1, page: 1, pages: 1 },
      };
    else if (path.endsWith('/series/action-items'))
      body = {
        series,
        items: [],
        today: '2026-11-19',
        timeZone: 'UTC',
        todayUtc: '2026-11-19',
        pagination: { total: 0, page: 1, pages: 1 },
      };
    else if (path.endsWith('/action-items'))
      body = { board, items: [item], todayUtc: '2026-11-19' };
    else if (path.endsWith('/export/status')) {
      code = statusCode;
      body = {
        canExport: exportAllowed,
        closed: true,
        authorsAllowed: options.authors !== false,
        formats: ['pdf', 'markdown'],
      };
    } else if (path.endsWith('/export')) {
      writes.push(request.postDataJSON());
      const format = request.postDataJSON().format;
      await route.fulfill({
        status: 200,
        contentType: format === 'pdf' ? 'application/pdf' : 'text/markdown',
        headers: {
          'Content-Disposition': `attachment; filename="synthetic.${format === 'pdf' ? 'pdf' : 'md'}"`,
        },
        body:
          format === 'pdf'
            ? '%PDF-1.4\nsynthetic\n%%EOF'
            : '# Synthetic report',
      });
      return;
    } else throw new Error(`Unexpected toolbar fixture request ${path}`);
    if (path.endsWith('/continuation')) {
      code = contextCode;
      if (holdContext)
        await new Promise((resolve) => heldContext.push(resolve));
    }
    await route.fulfill({
      status: code,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return {
    requests,
    writes,
    downloads,
    errors,
    occupied(value = true) {
      occupied = value;
    },
    childReadable(value) {
      childReadable = value;
    },
    statusCode(value) {
      statusCode = value;
    },
    exportAllowed(value) {
      exportAllowed = value;
    },
    contextCode(value) {
      contextCode = value;
    },
    holdContext(value = true) {
      holdContext = value;
    },
    releaseContext() {
      holdContext = false;
      heldContext.splice(0).forEach((resolve) => resolve());
    },
  };
}
async function openBoard(page) {
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
const actions = (page) =>
  page.getByRole('button', { name: 'Действия', exact: true });
const menu = (page) =>
  page.getByRole('menu', { name: 'Действия', exact: true });

const exportButton = (page) =>
  page.locator('.board-toolbar-export button[aria-haspopup="menu"]');
const exportMenu = (page) =>
  page.getByRole('menu', { name: /^(Экспорт|Готовим отчёт…)$/ });

async function prepareMyBoardsTrigger(page) {
  await expect(page.locator('.board-tile')).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  await actions(page).scrollIntoViewIfNeeded();
  // Dropdown deliberately closes on scroll; let driver scroll settle first.
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  await settle();
}
async function openMyBoardsActions(page) {
  await prepareMyBoardsTrigger(page);
  const contextRead = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/boards/${boardId}/continuation`,
  );
  await actions(page).click();
  const response = await contextRead;
  await response.finished();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(menu(page)).toBeVisible();
}

for (const theme of ['light', 'dark']) {
  test(`participant count uses the idle button surface while open, ${theme}`, async ({
    page,
  }) => {
    await fixture(page, { people: 12 });
    await page.setViewportSize({ width: 471, height: 844 });
    await openBoard(page);
    await page.evaluate((theme) => {
      document.documentElement.dataset.theme = theme;
    }, theme);
    const people = page.locator('.board-toolbar .participants-toggle');
    const badge = people.locator('.count');
    await expect(badge).toBeVisible();
    const background = (el) => getComputedStyle(el).backgroundColor;
    const idleButton = await people.evaluate(async (el) => {
      await Promise.all(
        el.getAnimations().map((animation) => animation.finished),
      );
      return getComputedStyle(el).backgroundColor;
    });
    const idleBadge = await badge.evaluate(background);
    await people.hover();
    await expect(people).toHaveCSS('background-color', idleBadge);
    await expect(badge).toHaveCSS('background-color', idleBadge);
    await people.click();
    await expect(people).toHaveAttribute('aria-expanded', 'true');
    await expect(badge).toHaveCSS('background-color', idleButton);
    await page.mouse.move(0, 0);
    await expect(badge).toHaveCSS('background-color', idleButton);
    await page.locator('#board-participants .board-panel-close').click();
    await expect(badge).toHaveCSS('background-color', idleBadge);
  });
}

for (const width of [320, 390, 430, 470])
  for (const phase of ['closed', 'voting', 'voting-timer'])
    test(`mobile toolbar one row ${width} ${phase} long title series and management`, async ({
      page,
    }) => {
      const mock = await fixture(page, {
        phase: phase.startsWith('voting') ? 'voting' : phase,
        timer: phase !== 'voting',
        people: 50,
      });
      await page.setViewportSize({ width, height: 844 });
      await openBoard(page);
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        phase === 'closed' ? 'light' : 'dark',
      );
      const toolbar = page.locator('.board-toolbar');
      await expect(toolbar.locator('.sort-trigger')).toBeVisible();
      await expect(toolbar.locator('.controls-toggle')).toBeVisible();
      await expect(toolbar.locator('.action-items-trigger')).toBeHidden();
      await expect(toolbar.locator('.series-history-trigger')).toBeHidden();
      await expect(toolbar.locator('.board-copy-trigger')).toBeHidden();
      const geometry = await toolbar.evaluate((node) => {
        const controls = [...node.querySelectorAll('button')].filter(
          (el) => el.getBoundingClientRect().width,
        );
        const rects = controls.map((el) => el.getBoundingClientRect());
        return {
          tops: rects.map((r) => r.top),
          left: Math.min(...rects.map((r) => r.left)),
          right: Math.max(...rects.map((r) => r.right)),
          overflow: document.documentElement.scrollWidth - innerWidth,
          toolbar: {
            x: node.getBoundingClientRect().x,
            width: node.getBoundingClientRect().width,
            gap: getComputedStyle(node).gap,
          },
          fonts: document.fonts.status,
          controls: controls.map((el) => ({
            classes: el.className,
            label: el.getAttribute('aria-label'),
            width: el.getBoundingClientRect().width,
            left: el.getBoundingClientRect().left,
            right: el.getBoundingClientRect().right,
            gap: getComputedStyle(el).gap,
            padding: getComputedStyle(el).padding,
            font: getComputedStyle(el).font,
            minWidth: getComputedStyle(el).minWidth,
            shrink: getComputedStyle(el).flexShrink,
          })),
        };
      });
      await test.info().attach('toolbar-geometry', {
        contentType: 'application/json',
        body: JSON.stringify(geometry, null, 2),
      });
      expect(
        Math.max(...geometry.tops) - Math.min(...geometry.tops),
      ).toBeLessThanOrEqual(1);
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(width);
      expect(geometry.overflow).toBe(0);
      if (phase.startsWith('voting'))
        await expect(toolbar.locator('.votes-pill')).toHaveAttribute(
          'aria-label',
          'Осталось голосов: 5',
        );
      else await expect(toolbar.locator('.timer-pill')).toBeVisible();
      const people = toolbar.locator('.participants-toggle');
      await expect(people).toHaveAccessibleName('Участники: 50');
      await expect(people.locator('.count')).toBeVisible({
        visible: width > 470,
      });
      if (phase === 'closed') {
        const exportTrigger = exportButton(page);
        const settings = toolbar.locator('.controls-toggle');
        await expect(exportTrigger).toBeVisible();
        await expect(exportTrigger).toHaveCSS('border-top-style', 'solid');
        await expect(exportTrigger).toHaveCSS(
          'border-top-color',
          await settings.evaluate(
            (button) => getComputedStyle(button).borderTopColor,
          ),
        );
        await expect(actions(page)).toHaveCSS('border-top-style', 'none');
        await actions(page).focus();
        await page.keyboard.press('Tab');
        await expect(exportTrigger).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(settings).toBeFocused();
      } else {
        await expect(exportButton(page)).toBeHidden();
      }
      await actions(page).click();
      await expect(
        menu(page).getByRole('menuitem', { name: /^Задачи/ }),
      ).toBeVisible();
      await expect(
        menu(page).getByRole('menuitem', { name: /^Встречи серии/ }),
      ).toBeVisible();
      await expect(
        menu(page).getByRole('menuitem', { name: 'Скопировать ссылку' }),
      ).toBeVisible();
      const bounds = await menu(page).boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(actions(page)).toBeFocused();
      const sort = toolbar.locator('.sort-trigger');
      await expect(sort.locator('.sort-trigger-criterion')).toBeVisible();
      await expect(sort).toHaveCSS('padding-inline', '5px');
      await sort.click();
      const byVotes = toolbar.getByRole('menuitemradio', {
        name: 'По голосам',
        exact: true,
      });
      await expect(byVotes.locator('svg').first()).toHaveCSS('width', '16px');
      await byVotes.click();
      await expect(sort).toHaveAccessibleName('Сортировка: По голосам');
      await expect(sort.locator('.sort-trigger-criterion')).toHaveClass(
        /thumbs-up/,
      );
      await page.screenshot({
        path: test.info().outputPath(`toolbar-${width}-${phase}.png`),
        fullPage: true,
      });
      expect(mock.errors).toEqual([]);
    });

for (const width of [320, 390, 1440])
  for (const theme of ['light', 'dark'])
    test(`toolbar bounds and keyboard remain usable ${width}/${theme} owner/readonly created/voting/closed`, async ({
      browser,
      baseURL,
    }) => {
      for (const role of ['owner', 'readonly'])
        for (const phase of ['created', 'voting', 'closed']) {
          const context = await browser.newContext({
            baseURL,
            viewport: { width, height: 1000 },
          });
          try {
            const page = await context.newPage();
            const mock = await fixture(page, { role, phase, people: 50 });
            await openBoard(page);
            await page.evaluate(
              (theme) => (document.documentElement.dataset.theme = theme),
              theme,
            );
            const toolbar = page.locator('.board-toolbar');
            await expect(toolbar.locator('.participants-toggle')).toBeVisible();
            await expect(toolbar.locator('.sort-trigger')).toBeVisible();
            await expect(
              toolbar.locator('.board-search-trigger'),
            ).toBeVisible();
            if (role === 'owner')
              await expect(toolbar.locator('.controls-toggle')).toBeVisible();
            else
              await expect(toolbar.locator('.controls-toggle')).toHaveCount(0);
            if (phase === 'closed')
              await expect(exportButton(page)).toBeVisible();
            const boxes = await toolbar.locator('button').evaluateAll((nodes) =>
              nodes
                .map((node) => {
                  const box = node.getBoundingClientRect();
                  return {
                    left: box.left,
                    right: box.right,
                    width: box.width,
                    height: box.height,
                    label: node.getAttribute('aria-label'),
                  };
                })
                .filter((box) => box.width > 0),
            );
            for (const box of boxes) {
              expect(box.left, box.label).toBeGreaterThanOrEqual(0);
              expect(box.right, box.label).toBeLessThanOrEqual(width);
              expect(box.width, box.label).toBeGreaterThanOrEqual(28);
              expect(box.height, box.label).toBeGreaterThanOrEqual(32);
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth - innerWidth,
              ),
            ).toBe(0);
            const directSound = toolbar.locator('.timer-sound-toggle');
            if (width <= 360) {
              await expect(directSound).toHaveCount(0);
              await actions(page).press('Enter');
              const sound = menu(page).getByRole('menuitemcheckbox', {
                name: 'Звук таймера у меня',
              });
              await expect(
                menu(page).getByRole('menuitem', { name: /^Задачи/ }),
              ).toBeFocused();
              await page.keyboard.press('End');
              await expect(sound).toBeFocused();
              const checked = await sound.getAttribute('aria-checked');
              await sound.press('Space');
              await expect(menu(page)).toHaveCount(0);
              await expect(actions(page)).toBeFocused();
              await actions(page).press('Enter');
              await expect(sound).toHaveAttribute(
                'aria-checked',
                checked === 'true' ? 'false' : 'true',
              );
              await page.keyboard.press('Escape');
            } else {
              await directSound.focus();
              await expect(directSound).toBeFocused();
              const pressed = await directSound.getAttribute('aria-pressed');
              await directSound.press('Space');
              await expect(directSound).toHaveAttribute(
                'aria-pressed',
                pressed === 'true' ? 'false' : 'true',
              );
            }
            const sort = toolbar.locator('.sort-trigger');
            await sort.focus();
            await sort.press('Enter');
            await expect(
              page.getByRole('menuitemradio', {
                name: 'По голосам',
                exact: true,
              }),
            ).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(sort).toBeFocused();
            if (width < 760) {
              await actions(page).focus();
              await actions(page).press('Enter');
              await expect(menu(page)).toBeVisible();
              await page.keyboard.press('Escape');
              await expect(actions(page)).toBeFocused();
            }
            if (role === 'owner' && phase === 'closed')
              await page.screenshot({
                path: test.info().outputPath(`toolbar-${width}-${theme}.png`),
              });
            expect(mock.errors).toEqual([]);
          } finally {
            await context.close();
          }
        }
    });

test('guest sound control keeps keyboard focus across the 360px breakpoint', async ({
  page,
}) => {
  const mock = await fixture(page, { role: 'readonly', guest: true });
  await page.setViewportSize({ width: 361, height: 844 });
  await openBoard(page);
  const inline = page.locator('.board-toolbar .timer-sound-toggle');
  await inline.focus();
  await page.setViewportSize({ width: 360, height: 844 });
  await expect(actions(page)).toBeFocused();
  await expect(inline).toHaveCount(0);
  await actions(page).press('Enter');
  const sound = menu(page).getByRole('menuitemcheckbox', {
    name: 'Звук таймера у меня',
  });
  await sound.focus();
  await expect(sound).toHaveAttribute('aria-checked', 'true');
  await sound.press('Enter');
  await expect(actions(page)).toBeFocused();
  await actions(page).press('Enter');
  await expect(sound).toHaveAttribute('aria-checked', 'false');
  await sound.focus();
  await page.setViewportSize({ width: 361, height: 844 });
  await expect(menu(page)).toHaveCount(0);
  await expect(inline).toBeFocused();
  await expect(inline).toHaveAttribute('aria-pressed', 'false');
  expect(mock.writes).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test('compact link label keeps the full desktop toolbar on one row', async ({
  page,
}) => {
  await fixture(page, { people: 50 });
  await page.setViewportSize({ width: 1160, height: 915 });
  await openBoard(page);
  const toolbar = page.locator('.board-page > .board-toolbar');
  const sort = toolbar.locator('.sort-trigger');
  await expect(sort).toHaveCSS('padding-inline', '12px');
  await expect(sort.locator('.sort-trigger-label')).toHaveCSS(
    'color',
    await toolbar
      .locator('.board-search-trigger')
      .evaluate((button) => getComputedStyle(button).color),
  );
  await sort.click();
  await toolbar
    .getByRole('menuitemradio', { name: 'По комментариям', exact: true })
    .click();
  const copyLink = toolbar.getByRole('button', { name: 'Ссылка', exact: true });
  await expect(copyLink).toHaveAccessibleDescription('Скопировать ссылку');
  for (const selector of [
    '.action-items-trigger',
    '.series-history-trigger',
    '.export-trigger',
    '.controls-toggle',
  ]) {
    await expect(toolbar.locator(selector)).toBeVisible();
  }
  for (const width of [1160, 1192]) {
    await page.setViewportSize({ width, height: 915 });
    await expect(
      toolbar.getByRole('button', { name: 'Поиск', exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        toolbar.evaluate((node) => {
          const heights = [...node.children]
            .map((child) => child.getBoundingClientRect())
            .filter((box) => box.width && box.height);
          return (
            Math.max(...heights.map((box) => box.bottom)) -
            Math.min(...heights.map((box) => box.top))
          );
        }),
      )
      .toBeLessThanOrEqual(33);
  }
});

for (const [language, shortLabel, title, inputLabel, placeholder] of [
  [
    'ru',
    'Поиск',
    'Найти карточку',
    'Текст карточки',
    'Текст карточки или идеи',
  ],
  ['en', 'Search', 'Find a card', 'Card text', 'Card or idea text'],
]) {
  test(`board search label follows the toolbar breakpoint and keeps dialog focus (${language})`, async ({
    page,
    baseURL,
  }) => {
    await page
      .context()
      .addCookies([{ name: 'lang', value: language, url: baseURL }]);
    await fixture(page);
    await page.setViewportSize({ width: 761, height: 915 });
    await openBoard(page);
    const toolbar = page.locator('.board-toolbar');
    const button = toolbar.getByRole('button', {
      name: shortLabel,
      exact: true,
    });
    await expect(button).toHaveAccessibleDescription(title);
    await expect(button.locator('span')).toBeVisible();
    await button.focus();
    await button.press('Enter');
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    const input = dialog.getByRole('searchbox', {
      name: inputLabel,
      exact: true,
    });
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute('placeholder', placeholder);
    await expect(dialog.locator('label')).toHaveCount(0);
    const status = dialog.locator('.board-search-status');
    await expect(status).toBeEmpty();
    await expect(status).toHaveCSS('margin-top', '0px');
    await input.fill('release');
    await page.setViewportSize({ width: 760, height: 915 });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('release');
    await input.press('Escape');
    const mobileButton = toolbar.getByRole('button', {
      name: title,
      exact: true,
    });
    await expect(mobileButton).toBeFocused();
    await expect(mobileButton.locator('span')).toBeHidden();
    await expect(mobileButton).toHaveCSS('width', '32px');
    await page.setViewportSize({ width: 761, height: 915 });
    await expect(button).toBeFocused();
  });
}

test('desktop retains visible actions and mobile participant has no management', async ({
  page,
}) => {
  const mock = await fixture(page, { role: 'participant' });
  await page.setViewportSize({ width: 1440, height: 1050 });
  await openBoard(page);
  for (const selector of [
    '.action-items-trigger',
    '.series-history-trigger',
    '.board-copy-trigger',
    '.export-trigger',
  ])
    await expect(page.locator(`.board-toolbar ${selector}`)).toBeVisible();
  await expect(page.locator('.controls-toggle')).toHaveCount(0);
  await expect(actions(page)).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath('desktop-toolbar.png'),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(actions(page)).toBeVisible();
  await expect(page.locator('.controls-toggle')).toHaveCount(0);
  await actions(page).click();
  await menu(page)
    .getByRole('menuitem', { name: /^Задачи/ })
    .click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test('mobile overflow is independent from the separate export error and forbidden menu', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  mock.statusCode(503);
  await exportButton(page).click();
  await expect(
    exportMenu(page).getByRole('menuitem', { name: 'Повторить', exact: true }),
  ).toBeVisible();
  await expect(
    exportMenu(page).getByRole('menuitem', { name: /^Задачи/ }),
  ).toHaveCount(0);
  mock.statusCode(200);
  mock.exportAllowed(false);
  await page.evaluate(() => (window.toolbarStatus.hold = true));
  await exportMenu(page)
    .getByRole('menuitem', { name: 'Повторить', exact: true })
    .click();
  await expect(
    exportMenu(page).getByRole('menuitem', { name: 'Повторить', exact: true }),
  ).toHaveCount(0);
  await expect(exportMenu(page)).toContainText('Проверяем доступ к экспорту');
  await expect
    .poll(() => page.evaluate(() => window.toolbarStatus.pending.length))
    .toBe(1);
  await expect(exportButton(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(exportMenu(page)).toHaveCount(0);
  await expect(exportButton(page)).toBeFocused();
  await page.evaluate(() => {
    window.toolbarStatus.hold = false;
    window.toolbarStatus.pending.splice(0).forEach((resolve) => resolve());
  });
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(exportMenu(page)).toHaveCount(0);
  await expect(exportButton(page)).toBeFocused();
  await actions(page).click();
  await expect(
    menu(page).getByRole('menuitem', { name: /^Задачи/ }),
  ).toBeVisible();
  await expect(
    menu(page).getByRole('menuitem', { name: /^Встречи серии/ }),
  ).toBeVisible();
  await expect(
    menu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('one mobile export controller survives menu close PDF MD authors and cancellation', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  await exportButton(page).click();
  const authors = exportMenu(page).getByRole('menuitemcheckbox', {
    name: 'Включать авторов',
  });
  await expect(authors).toBeVisible();
  await authors.click();
  await page.evaluate(() => (window.toolbarDownload.hold = true));
  await exportMenu(page)
    .getByRole('menuitem', { name: 'PDF', exact: true })
    .click();
  await expect(exportMenu(page)).toHaveCount(0);
  await expect.poll(() => mock.writes.length).toBe(1);
  await expect
    .poll(() => page.evaluate(() => window.toolbarDownload.pending.length))
    .toBe(1);
  expect(mock.downloads).toHaveLength(0);
  await page.setViewportSize({ width: 430, height: 844 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    window.toolbarDownload.hold = false;
    window.toolbarDownload.pending.splice(0).forEach((resolve) => resolve());
  });
  await expect.poll(() => mock.downloads.length).toBe(1);
  expect(mock.writes[0]).toMatchObject({
    format: 'pdf',
    includeAuthors: false,
    includeAiSummary: false,
  });
  await exportButton(page).click();
  await exportMenu(page)
    .getByRole('menuitem', { name: 'Markdown', exact: true })
    .click();
  await expect.poll(() => mock.downloads.length).toBe(2);
  await exportButton(page).click();
  await expect(
    exportMenu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toBeVisible();
  await page.evaluate(() => (window.toolbarDownload.hold = true));
  await exportMenu(page)
    .getByRole('menuitem', { name: 'PDF', exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.toolbarDownload.pending.length))
    .toBe(1);
  await exportButton(page).click();
  await exportMenu(page)
    .getByRole('menuitem', { name: 'Отмена', exact: true })
    .click();
  await page.evaluate(() => {
    window.toolbarDownload.hold = false;
    window.toolbarDownload.pending.splice(0).forEach((resolve) => resolve());
  });
  await expect(exportButton(page)).toBeFocused();
  await exportButton(page).click();
  await expect(
    exportMenu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toBeVisible();
  expect(mock.downloads).toHaveLength(2);
  expect(mock.errors).toEqual([]);
});

test('MyBoards tile export uses the borderless compact control', async ({
  page,
}) => {
  await fixture(page);
  await page.goto('/myboards');
  const tileExport = page.locator('.board-tile .export-control button');
  await expect(tileExport).toBeVisible();
  await expect(tileExport).toHaveCSS('border-top-style', 'none');
  await tileExport.click();
  await expect(exportMenu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tileExport).toBeFocused();
});

test('MyBoards reads continuation only for open menu and hides occupied continuation', async ({
  page,
}) => {
  const mock = await fixture(page);
  mock.occupied();
  await page.goto('/myboards');
  await expect(page.locator('.board-tile')).toBeVisible();
  expect(
    mock.requests.filter((r) => r.path.endsWith('/continuation')),
  ).toHaveLength(0);
  await openMyBoardsActions(page);
  await expect
    .poll(
      () =>
        mock.requests.filter((r) => r.path.endsWith('/continuation')).length,
    )
    .toBe(1);
  await expect(
    menu(page).getByRole('menuitem', { name: 'Продолжить серию' }),
  ).toHaveCount(0);
  await expect(
    menu(page).getByRole('menuitem', { name: 'Открыть ретро' }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  mock.occupied(false);
  await openMyBoardsActions(page);
  await expect(
    menu(page).getByRole('menuitem', { name: 'Продолжить серию' }),
  ).toBeVisible();
  await menu(page).getByRole('menuitem', { name: 'Продолжить серию' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Продолжить серию' }),
  ).toBeVisible();
  expect(mock.errors).toEqual([]);
});

for (const phase of ['closed', 'discussion'])
  test(`Board ${phase} occupied continuation links nearest live child only with current child ACL`, async ({
    page,
  }) => {
    const mock = await fixture(page, { phase });
    mock.occupied();
    await page.setViewportSize({ width: 390, height: 844 });
    await openBoard(page);
    await page.locator('.controls-toggle').click();
    const next = page.getByRole('link', {
      name: 'Следующее ретро серии',
      exact: true,
    });
    await expect(next).toHaveAttribute('href', `/board/${childId}`);
    await expect(
      page.getByRole('button', { name: 'Продолжить серию', exact: true }),
    ).toHaveCount(0);
    mock.childReadable(false);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(next).toHaveCount(0);
    await expect(page.locator('.board-aside')).not.toContainText(
      'First LIVE successor',
    );
    mock.occupied(false);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    if (phase === 'closed')
      await expect(
        page.getByRole('button', { name: 'Продолжить серию', exact: true }),
      ).toBeVisible();
    else
      await expect(
        page.getByRole('button', { name: 'Продолжить серию', exact: true }),
      ).toHaveCount(0);
    expect(mock.errors).toEqual([]);
  });

test('mobile unmount fences a late export Blob after route departure', async ({
  page,
}) => {
  const mock = await fixture(page, { authors: false });
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  await exportButton(page).click();
  await expect(exportMenu(page).getByRole('menuitemcheckbox')).toHaveCount(0);
  await expect(
    exportMenu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toBeVisible();
  await page.evaluate(() => (window.toolbarDownload.hold = true));
  await exportMenu(page)
    .getByRole('menuitem', { name: 'PDF', exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.toolbarDownload.pending.length))
    .toBe(1);
  const boardsRead = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/boards/my',
  );
  await page.locator('a[href="/myboards"]').first().click();
  await expect(page).toHaveURL(/myboards$/);
  await boardsRead;
  await expect(page.locator('.board-tile')).toBeVisible();
  await page.evaluate(() => {
    window.toolbarDownload.hold = false;
    window.toolbarDownload.pending.splice(0).forEach((resolve) => resolve());
  });
  // This completed new menu read also settles the released old Blob consumer.
  await openMyBoardsActions(page);
  await expect(
    menu(page).getByRole('menuitem', { name: 'Продолжить серию' }),
  ).toBeVisible();
  expect(mock.downloads).toHaveLength(0);
  expect(mock.writes[0].includeAuthors).toBe(false);
  expect(mock.errors).toEqual([]);
});

test('MyBoards beforeOpen keeps stable trigger and renders ready keyboard actions without loading jump', async ({
  page,
}) => {
  const mock = await fixture(page, { role: 'moderator' });
  await page.goto('/myboards');
  await prepareMyBoardsTrigger(page);
  // Compare the same pointer state: the established card hover lifts it by 3px.
  await actions(page).hover();
  await actions(page).evaluate(async (element) => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    await Promise.all(
      element
        .closest('.board-tile')
        .getAnimations()
        .map((animation) => animation.finished),
    );
  });
  const before = await actions(page).boundingBox();
  mock.holdContext();
  await actions(page).press('ArrowDown');
  await expect(actions(page)).toHaveAttribute('aria-busy', 'true');
  await expect(actions(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(menu(page)).toHaveCount(0);
  await actions(page).click();
  expect(
    mock.requests.filter((r) => r.path.endsWith('/continuation')),
  ).toHaveLength(1);
  expect(await actions(page).boundingBox()).toEqual(before);
  mock.releaseContext();
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole('status')).toHaveCount(0);
  await expect(
    menu(page).getByRole('menuitem', { name: 'Продолжить серию' }),
  ).toBeFocused();
  expect(
    mock.requests.filter((r) => r.path.endsWith('/continuation')),
  ).toHaveLength(1);
  expect(mock.errors).toEqual([]);
});

for (const cancel of [
  'Escape',
  'outside',
  'focus',
  'resize',
  'refresh',
  'navigate',
])
  test(`MyBoards pending beforeOpen cancellation ${cancel} never opens a late popup`, async ({
    page,
  }) => {
    const mock = await fixture(page);
    await page.goto('/myboards');
    await prepareMyBoardsTrigger(page);
    mock.holdContext();
    await actions(page).click();
    await expect(actions(page)).toHaveAttribute('aria-busy', 'true');
    if (cancel === 'Escape') await page.keyboard.press('Escape');
    if (cancel === 'outside') await page.locator('.page-heading h1').click();
    if (cancel === 'focus')
      await page.locator('.board-search-tools input[type="search"]').focus();
    if (cancel === 'resize')
      await page.setViewportSize({ width: 900, height: 800 });
    if (cancel === 'refresh') await page.locator('.myboards-refresh').click();
    if (cancel === 'navigate') await page.locator('.board-tile-title').click();
    if (cancel !== 'navigate')
      await expect(actions(page)).not.toHaveAttribute('aria-busy', 'true');
    mock.releaseContext();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await expect(menu(page)).toHaveCount(0);
    expect(mock.errors).toEqual([]);
  });

test('MyBoards context error retries via trigger and cancelled old response cannot overwrite ready menu', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await prepareMyBoardsTrigger(page);
  mock.contextCode(503);
  await actions(page).click();
  await expect(
    page.getByText(
      'Не удалось подготовить действия. Откройте меню ещё раз, чтобы повторить.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  mock.contextCode(200);
  mock.occupied();
  mock.holdContext();
  // After the error toast/hover transition, driver click scrolling can dispatch
  // a late scroll that intentionally cancels Dropdown preparation. Settle the
  // trigger first and use its keyboard action to isolate the stale-read race.
  await prepareMyBoardsTrigger(page);
  await actions(page).press('ArrowDown');
  await expect(actions(page)).toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  mock.occupied(false);
  mock.holdContext(false);
  await openMyBoardsActions(page);
  await expect(
    menu(page).getByRole('menuitem', { name: 'Продолжить серию' }),
  ).toBeVisible();
  mock.releaseContext();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(
    menu(page).getByRole('menuitem', { name: 'Продолжить серию' }),
  ).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test('occupied moderator keeps popup closed without leaking inaccessible child', async ({
  page,
}) => {
  const mock = await fixture(page, { role: 'moderator' });
  mock.occupied();
  mock.childReadable(false);
  await page.goto('/myboards');
  await prepareMyBoardsTrigger(page);
  await actions(page).click();
  await expect(
    page.getByText('Нет доступных действий.', { exact: true }),
  ).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  expect(await page.locator('body').textContent()).not.toContain(
    'First LIVE successor',
  );
  mock.occupied(false);
  await openMyBoardsActions(page);
  await expect(
    menu(page).getByRole('menuitem', { name: 'Продолжить серию' }),
  ).toBeFocused();
  expect(mock.errors).toEqual([]);
});
