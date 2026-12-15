import { expect } from '@playwright/test';

// Compiled Vue App; synthetic HTTP fixtures only. No database or room admission.
const parentId = '22222222-2222-2222-2222-222222222222';
const sourceId = '33333333-3333-3333-3333-333333333333';
const childId = '44444444-4444-4444-4444-444444444444';
const seriesId = '55555555-5555-5555-5555-555555555555';
const otherSeriesId = '66666666-6666-6666-6666-666666666666';
const itemId = '77777777-7777-7777-7777-777777777777';
const secondItemId = '88888888-8888-8888-8888-888888888888';
const secondOwnId = '99999999-9999-9999-9999-999999999999';
const actorId = '11111111-1111-1111-1111-111111111111';
const otherSourceId = '12121212-1212-4212-8212-121212121212';
const thirdInheritedId = '13131313-1313-4313-8313-131313131313';
const series = { id: seriesId, name: 'Platform' };
const pages = (total = 1, page = 1, size = 8) => ({
  total,
  page,
  pages: Math.max(1, Math.ceil(total / size)),
});

async function fixture(page, options = {}) {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => true,
    }),
  );
  const requests = [],
    commands = [],
    errors = [],
    held = [];
  let version = '0',
    attached = options.attached !== false,
    continuationMode = 'next',
    canContinue = true,
    status = options.status || 'applied',
    sourceReadable = true,
    sourceExists = true,
    sourceUnknown = false,
    holdInherited = false,
    heldInherited = [],
    holdBoards = false,
    heldBoards = [],
    inheritedPage = 1,
    asOf = Date.now(),
    holdQ = null,
    capacityFailure = false,
    capacityFull = false,
    frozenInherited = null,
    inheritedFailure = false;
  let item = {
    id: itemId,
    boardId: sourceId,
    sourceCardId: null,
    title: 'Old obligation',
    description: 'Original commitment',
    assigneeId: actorId,
    assignee: { id: actorId, name: 'Example', discriminator: actorId },
    dueDate: '2099-12-31',
    status: 'open',
    version: '1',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    capabilities: {
      canEditMetadata: true,
      canDelete: true,
      allowedStatuses: ['open', 'in_progress', 'done', 'cancelled'],
    },
  };
  let holdHistory = false,
    historyNoSeries = false;
  const heldHistory = [];
  const originalBoard = {
    id: sourceId,
    name: 'First meeting',
    phase: 'closed',
    createdAt: '2026-01-01T00:00:00Z',
  };
  const tile = (name = 'Latest meeting') => ({
    id: parentId,
    name,
    phase: 'closed',
    role: options.role || 'moderator',
    owner_name: 'Example',
    board_type: 'public',
    isGuest: options.guest || false,
    cards_count: 0,
    created_at: '2026-11-18T23:00:00Z',
    actionItemsTotal: options.ownItem === false ? 0 : 1,
    members_count: options.legacyMembers
      ? undefined
      : (options.membersCount ?? '5'),
    actionItemsOpen: options.ownItem === false ? 0 : 1,
    actionItemsDone: 0,
    series: attached ? series : null,
    continuation: {
      canContinue: canContinue && !options.guest,
      unavailableReason: options.guest ? 'guest' : null,
    },
  });
  page.on('pageerror', (error) => errors.push(error.message));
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
      url = new URL(request.url()),
      path = url.pathname;
    if (path === '/api/boards/series/mine' && request.method() === 'GET')
      return route.fulfill({ json: { series: [] } });
    requests.push({
      path,
      query: Object.fromEntries(url.searchParams),
      method: request.method(),
    });
    let code = 200,
      body = {};
    if (path.endsWith('/action-items/assignee-candidates'))
      body = { candidates: [] };
    else if (path === '/api/boards/trash')
      body = { items: [], pagination: { total: 0, page: 1, pages: 1 } };
    else if (path === '/api/auth/me')
      body = {
        sessionId: 'synthetic-r8-session',
        user: { sub: actorId, name: 'Example', type: 'ldap' },
      };
    else if (path === `/api/boards/${parentId}/view`)
      body = {
        board: { id: parentId, name: 'Latest meeting' },
        needsAccess: false,
      };
    else if (path === '/api/ui')
      body = {
        providers: {},
        policies: {},
        displayTimeZone: 'UTC',
        serverTime: Date.parse('2026-11-19T12:00:00Z'),
      };
    else if (path === '/api/boards/my') {
      const q = url.searchParams.get('q');
      body = {
        columns: [
          {
            id: 'owner',
            boards: options.mixed
              ? [
                  tile('Short title'),
                  {
                    ...tile('A deliberately long meeting title '.repeat(4)),
                    id: sourceId,
                    series: null,
                    cards_count: options.longCounts ? 5000 : 0,
                    actionItemsTotal: options.longCounts ? 5000 : 5,
                    actionItemsDone: options.longCounts ? 1234 : 2,
                    actionItemsOpen: options.longCounts ? 3766 : 3,
                  },
                  {
                    ...tile('Another meeting'),
                    id: childId,
                    series: {
                      id: seriesId,
                      name: 'Long series name '.repeat(8),
                    },
                    actionItemsTotal: 5,
                    actionItemsDone: 2,
                    actionItemsOpen: 3,
                  },
                ]
              : [
                  tile(q || 'Latest meeting'),
                  ...(options.sourceTile && sourceReadable
                    ? [
                        {
                          ...tile('First meeting'),
                          id: sourceId,
                          continuation: {
                            canContinue: false,
                            unavailableReason: 'role',
                          },
                        },
                      ]
                    : []),
                ],
            pagination: pages(
              16,
              Number(url.searchParams.get('ownerPage') || 1),
            ),
          },
          {
            id: 'participant',
            boards: options.paged
              ? [
                  {
                    ...tile('Participant meeting'),
                    id: childId,
                    role: 'participant',
                  },
                ]
              : [],
            pagination: pages(
              options.paged ? 16 : 0,
              Number(url.searchParams.get('participantPage') || 1),
            ),
          },
        ],
        capacity: {
          used: capacityFull ? 8 : 1,
          max: 8,
          free: capacityFull ? 0 : 7,
          perBoardMax: options.perBoardMax || 20,
          asOf: ++asOf,
        },
        seriesOptions: options.oldResponse
          ? undefined
          : [series, { id: otherSeriesId, name: 'Platform' }],
      };
      if (url.searchParams.get('view') === 'all') {
        const role = url.searchParams.get('role'),
          phase = url.searchParams.get('phase');
        const allRows = options.paged
          ? Array.from({ length: options.totalBoards || 16 }, (_, index) => ({
              ...tile(`Meeting ${index + 1}`),
              id:
                index === 0
                  ? parentId
                  : `aaaaaaaa-aaaa-aaaa-aaaa-${String(index + 1).padStart(12, '0')}`,
              role: ['owner', 'moderator', 'participant', 'readonly'][
                index % 4
              ],
              phase: [
                'created',
                'brainstorm',
                'voting',
                'discussion',
                'closed',
              ][index % 5],
              created_at: new Date(
                Date.UTC(2026, 10, 18 - index, 23),
              ).toISOString(),
            }))
          : body.columns[0].boards;
        let matching = role
          ? allRows.filter((board) => board.role === role)
          : allRows;
        if (options.paged) {
          if (phase)
            matching = matching.filter((board) =>
              phase === 'open'
                ? board.phase !== 'closed'
                : board.phase === phase,
            );
          if (q)
            matching = matching.filter((board) =>
              board.name.toLowerCase().includes(q.toLowerCase()),
            );
          const wantedSeries = url.searchParams.get('series'),
            tasks = url.searchParams.get('actionItems');
          if (wantedSeries)
            matching = matching.filter((board) =>
              wantedSeries === 'none'
                ? !board.series
                : board.series?.id === wantedSeries,
            );
          if (tasks === 'any')
            matching = matching.filter((board) => board.actionItemsTotal > 0);
          if (tasks === 'open')
            matching = matching.filter((board) => board.actionItemsOpen > 0);
          for (const [key, compare] of [
            ['createdFrom', (a, b) => a >= b],
            ['createdTo', (a, b) => a <= b],
          ]) {
            const boundary = url.searchParams.get(key);
            if (boundary)
              matching = matching.filter((board) =>
                compare(board.created_at.slice(0, 10), boundary),
              );
          }
          if (url.searchParams.get('sort') === 'oldest') matching.reverse();
        }
        const total = options.paged || role ? matching.length : 16;
        const pagination = pages(total, 1, 12);
        pagination.page = Math.min(
          Math.max(1, Number(url.searchParams.get('page') || 1)),
          pagination.pages,
        );
        body.columns = [
          {
            id: 'all',
            style: {},
            boards: options.paged
              ? matching.slice((pagination.page - 1) * 12, pagination.page * 12)
              : matching,
            pagination,
          },
        ];
      }
      if (holdBoards) await new Promise((resolve) => heldBoards.push(resolve));
      if (holdQ !== null && q === holdQ)
        await new Promise((resolve) => held.push(resolve));
    } else if (path === `/api/boards/${parentId}/continuation`)
      body = {
        boardId: parentId,
        phase: 'closed',
        isGuest: false,
        series: attached ? series : null,
        continuation: {
          canContinue,
          unavailableReason: canContinue ? null : 'occupied',
          version,
          mode: continuationMode,
          ...(!canContinue
            ? {
                existingBoard: {
                  id: childId,
                  name: 'First live successor',
                  url: `/board/${childId}`,
                },
              }
            : {}),
        },
        seed: {
          columns: [
            { name: 'Good', color: 'mint' },
            { name: 'Improve', color: 'amber' },
          ],
          accessMode: 'protected',
        },
      };
    else if (path === `/api/boards/${parentId}/continue`) {
      const input = request.postDataJSON();
      commands.push(input);
      if (status === 'unknown') {
        code = 503;
        body = {
          ok: false,
          status: 'unknown',
          code: 'COMMIT_UNKNOWN',
          commandId: input.commandId,
          retryable: true,
        };
      } else if (status === 'stale') {
        code = 409;
        body = {
          ok: false,
          status: 'rejected',
          code: 'SERIES_CONTINUATION_STALE',
          commandId: input.commandId,
        };
        version = '2';
        continuationMode = 'replacement';
      } else if (status === 'conflict') {
        code = 409;
        body = {
          ok: false,
          status: 'rejected',
          code: 'SERIES_CONTINUATION_CONFLICT',
          commandId: input.commandId,
        };
        canContinue = false;
      } else {
        body = {
          ok: true,
          status: 'applied',
          commandId: input.commandId,
          replayed: commands.length > 1,
          result:
            status === 'gone'
              ? { refs: {}, resourceGone: true }
              : {
                  refs: {
                    boardId: childId,
                    previousBoardId: parentId,
                    seriesId,
                  },
                },
          stream: null,
          needsSync: false,
          ...(status === 'gone' ? {} : { url: `/board/${childId}` }),
        };
        attached = true;
      }
    } else if (path === `/api/boards/${childId}/view`)
      body = { board: { name: 'Created child' }, needsAccess: true };
    else if (path === `/api/boards/${parentId}/series/history`)
      body = {
        series,
        items: [
          {
            id: parentId,
            name: 'Latest meeting',
            phase: 'closed',
            createdAt: '2026-11-18T23:00:00Z',
          },
          originalBoard,
        ],
        pagination: pages(2),
      };
    else if (path === `/api/boards/${parentId}/series/action-items`) {
      inheritedPage = Number(url.searchParams.get('page') || 1);
      body = {
        series,
        today: '2026-11-19',
        timeZone: 'UTC',
        todayUtc: '2026-11-19',
        items:
          sourceReadable &&
          sourceExists &&
          ['open', 'in_progress'].includes(item.status)
            ? [
                {
                  ...item,
                  title:
                    inheritedPage === 1 ? item.title : 'Very early obligation',
                  board: originalBoard,
                },
              ]
            : [],
        pagination: pages(sourceReadable ? 21 : 0, inheritedPage, 20),
      };
    } else if (path === `/api/boards/${parentId}/action-items`)
      body = {
        board: {
          id: parentId,
          name: 'Latest meeting',
          phase: 'closed',
          series,
        },
        items:
          options.ownItem !== false && !options.emptyCurrent
            ? [
                {
                  ...item,
                  id: childId,
                  boardId: parentId,
                  title: 'Current obligation',
                },
              ]
            : [],
        today: '2026-11-19',
        timeZone: 'UTC',
        todayUtc: '2026-11-19',
      };
    else if (
      path === `/api/boards/${parentId}/action-items/${childId}` ||
      (options.multiple &&
        path === `/api/boards/${parentId}/action-items/${secondOwnId}`)
    )
      body = {
        actionItem: {
          ...item,
          id: childId,
          boardId: parentId,
          title: 'Current obligation',
          sourceCard: null,
        },
        today: '2026-11-19',
        timeZone: 'UTC',
        todayUtc: '2026-11-19',
      };
    else if (path.startsWith(`/api/boards/${sourceId}/action-items`)) {
      if (!sourceReadable) {
        code = 403;
        body = { code: 'ACCESS_DENIED' };
      } else if (path.endsWith('/assignee-candidates'))
        body = { candidates: [item.assignee] };
      else if (request.method() !== 'GET') {
        const input = request.postDataJSON();
        commands.push({ path, ...input });
        if (sourceUnknown) {
          code = 503;
          body = {
            ok: false,
            status: 'unknown',
            code: 'COMMIT_UNKNOWN',
            commandId: input.commandId,
            retryable: true,
          };
        } else if (!sourceExists) {
          body = {
            ok: true,
            status: 'applied',
            commandId: input.commandId,
            stream: null,
            result: {
              refs: { boardId: sourceId, actionItemId: itemId },
              resourceGone: true,
            },
          };
        } else {
          item = {
            ...item,
            ...input.patch,
            ...(input.patch?.assigneeId === null ? { assignee: null } : {}),
            ...(input.status ? { status: input.status } : {}),
            version: String(Number(item.version) + 1),
          };
          body = {
            ok: true,
            status: 'applied',
            commandId: input.commandId,
            stream: null,
            result: { refs: { boardId: sourceId, actionItemId: itemId } },
            value: item,
          };
        }
      } else if (path.endsWith(`/${itemId}`)) {
        if (!sourceExists) {
          code = 404;
          body = { code: 'ACTION_ITEM_NOT_FOUND' };
        } else
          body = {
            actionItem: { ...item, sourceCard: null },
            today: '2026-11-19',
            timeZone: 'UTC',
            todayUtc: '2026-11-19',
          };
      } else
        body = {
          board: originalBoard,
          items: sourceExists ? [item] : [],
          today: '2026-11-19',
          timeZone: 'UTC',
          todayUtc: '2026-11-19',
        };
    } else if (path.endsWith('/export/status'))
      body = {
        canExport: true,
        closed: true,
        authorsAllowed: true,
        formats: ['pdf', 'markdown'],
      };
    else if (path.startsWith(`/api/boards/${otherSourceId}/action-items`)) {
      const other = {
        ...item,
        id: thirdInheritedId,
        boardId: otherSourceId,
        title: 'Other board task',
        description: 'Other board detail',
        sourceCard: null,
      };
      body = path.endsWith(`/${thirdInheritedId}`)
        ? { actionItem: other, todayUtc: '2026-11-19' }
        : {
            board: {
              id: otherSourceId,
              name: 'Other past meeting',
              phase: 'closed',
            },
            items: [other],
            today: '2026-11-19',
            timeZone: 'UTC',
            todayUtc: '2026-11-19',
          };
    } else
      throw new Error(`Unexpected fixture request ${request.method()} ${path}`);
    if (path === `/api/boards/${parentId}/series/action-items`) {
      if (frozenInherited && sourceReadable && sourceExists)
        body.items = [{ ...frozenInherited, board: originalBoard }];
      if (inheritedFailure) {
        code = 503;
        body = { code: 'SERVER_ERROR' };
      }
    }
    if (options.multiple && code === 200 && request.method() === 'GET') {
      if (body.items?.length && path.endsWith('/series/action-items'))
        body.items.push({
          ...body.items[0],
          id: secondItemId,
          title: 'Second inherited',
          description: 'Second past detail',
        });
      else if (
        body.items?.length &&
        path === `/api/boards/${parentId}/action-items`
      )
        body.items.push({
          ...body.items[0],
          id: secondOwnId,
          title: 'Second current',
          description: 'Second current detail',
        });
      else if (
        body.items?.length &&
        path === `/api/boards/${sourceId}/action-items`
      )
        body.items.push({
          ...item,
          id: secondItemId,
          title: 'Second inherited',
          description: 'Second past detail',
        });
      if (path === `/api/boards/${parentId}/action-items/${secondOwnId}`)
        body = {
          actionItem: {
            ...item,
            id: secondOwnId,
            boardId: parentId,
            title: 'Second current',
            description: 'Second current detail',
            sourceCard: null,
          },
          today: '2026-11-19',
          timeZone: 'UTC',
          todayUtc: '2026-11-19',
        };
      if (path === `/api/boards/${sourceId}/action-items/${secondItemId}`)
        body = {
          actionItem: {
            ...item,
            id: secondItemId,
            title: 'Second inherited',
            description: 'Second past detail',
            sourceCard: null,
          },
          today: '2026-11-19',
          timeZone: 'UTC',
          todayUtc: '2026-11-19',
        };
    }
    if (
      options.grouped &&
      code === 200 &&
      path === `/api/boards/${parentId}/series/action-items`
    )
      body.items.push({
        ...item,
        id: thirdInheritedId,
        boardId: otherSourceId,
        title: 'Other board task',
        description: 'Other board detail',
        board: {
          id: otherSourceId,
          name: 'Other past meeting',
          phase: 'closed',
          createdAt: '2025-12-01T00:00:00Z',
        },
      });
    if (path === '/api/boards/my' && capacityFailure) {
      code = 503;
      body = { code: 'INTERNAL_ERROR' };
    }
    if (
      options.historyPaged &&
      path === `/api/boards/${parentId}/series/history`
    ) {
      const next = Number(url.searchParams.get('page') || 1);
      body = {
        series,
        items: Array.from({ length: 8 }, (_, index) => {
          const number = (next - 1) * 8 + index;
          return {
            id:
              number === 0
                ? parentId
                : `00000000-0000-0000-0000-${String(number).padStart(12, '0')}`,
            name: `Meeting ${number + 1} ${'a long conversation title '.repeat(3)}`,
            phase: 'closed',
            createdAt: `2026-11-${String(18 - number).padStart(2, '0')}T23:00:00Z`,
          };
        }),
        pagination: pages(16, next, 8),
      };
    }
    if (options.longSeries && path.endsWith('/series/history'))
      body.series = { ...series, name: 'S'.repeat(150) };
    if (path.endsWith('/series/history')) {
      if (historyNoSeries) body.series = null;
      if (holdHistory)
        await new Promise((resolve) => heldHistory.push(resolve));
    }
    if (holdInherited && path === `/api/boards/${parentId}/series/action-items`)
      await new Promise((resolve) => heldInherited.push(resolve));
    await route.fulfill({
      status: code,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  return {
    requests,
    commands,
    errors,
    held,
    status(value) {
      status = value;
    },
    denySource() {
      sourceReadable = false;
    },
    holdBoards() {
      holdBoards = true;
    },
    releaseBoards() {
      holdBoards = false;
      for (const release of heldBoards.splice(0)) release();
    },
    holdInherited() {
      holdInherited = true;
    },
    releaseInherited() {
      holdInherited = false;
      for (const release of heldInherited.splice(0)) release();
    },
    removeSourceItem() {
      sourceExists = false;
    },
    sourceUnknown(value) {
      sourceUnknown = value;
    },
    holdHistory() {
      holdHistory = true;
    },
    releaseHistory() {
      holdHistory = false;
      heldHistory.splice(0).forEach((resolve) => resolve());
    },
    historyNoSeries(value = true) {
      historyNoSeries = value;
    },
    capacityFailure(value = true) {
      capacityFailure = value;
    },
    capacityFull(value = true) {
      capacityFull = value;
    },
    holdSearch(value) {
      holdQ = value;
    },
    freezeInherited() {
      frozenInherited = JSON.parse(JSON.stringify(item));
    },
    failInherited(value = true) {
      inheritedFailure = value;
    },
    heldInherited: () => heldInherited.length,
    inheritedPage: () => inheritedPage,
  };
}
async function positionControl(page, locator) {
  await expect(page.locator('.action-item-expansion-enter-active')).toHaveCount(
    0,
  );
  await expect(page.locator('.myboards-filters-enter-active')).toHaveCount(0);
  await locator.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  return locator;
}
async function clickControl(page, locator) {
  await positionControl(page, locator);
  await locator.click();
}
async function startContinue(page) {
  const actions = page
    .locator('.board-tile')
    .first()
    .getByRole('button', { name: 'Действия', exact: true });
  await actions.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await actions.press('ArrowDown');
  const continuation = page.getByRole('menuitem', {
    name: 'Продолжить серию',
    exact: true,
  });
  await expect(continuation).toBeVisible();
  // A moderator's initially empty menu must become keyboard-accessible when
  // its fresh continuation capabilities arrive.
  await expect(continuation).toBeFocused();
  await continuation.press('Enter');
  return page.getByRole('dialog', { name: 'Продолжить серию' });
}
async function access(dialog, page, mode = 'По ссылке, без пароля') {
  await dialog
    .locator('input[type="password"]')
    .fill(mode === 'С новым паролем' ? 'new-only-password' : '');
}
async function openFilters(page) {
  const trigger = page.locator('.myboards-filters-trigger');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true')
    await clickControl(page, trigger);
  await expect(page.locator('.myboards-filter-expansion')).toBeVisible();
  await expect(page.locator('.myboards-filters-enter-active')).toHaveCount(0);
  return page.locator('.myboards-search-panel');
}
async function closeFilters(page) {
  const trigger = page.locator('.myboards-filters-trigger');
  if ((await trigger.getAttribute('aria-expanded')) === 'true')
    await clickControl(page, trigger);
  await expect(page.locator('.myboards-filter-expansion')).toHaveCount(0);
}
const createdDateTrigger = (page) =>
  page.locator('.myboards-created-range [data-test="range-trigger"]');
const calendarDay = (page, value) =>
  page.locator(`.date-range-popup [role="gridcell"][data-date="${value}"]`);
async function openCreatedCalendar(page) {
  await createdDateTrigger(page).click();
  await expect(page.locator('.date-range-popup')).toBeVisible();
}
async function applyCreatedCalendar(page) {
  await page.locator('.date-range-popup [data-test="apply-range"]').click();
  await expect(page.locator('.date-range-popup')).toHaveCount(0);
}
async function actionItems(page, count = 1) {
  await page.locator(`[data-action-items-board="${parentId}"]`).click();
  await expect(
    page.getByRole('heading', { name: 'Задачи текущего ретро' }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', {
      name: 'Незавершённые задачи прошлых ретро',
    }),
  ).toBeVisible();
  await expect(
    page.locator('.inherited-item-list .action-item-row'),
  ).toHaveCount(count);
  return page.locator('.inherited-action-items');
}

// Focused modal-unification regression. Fixtures above are copied from the
// existing isolated browser suite; no live backend or production state.

export { fixture as taskHttpFixture, parentId, sourceId, childId };
