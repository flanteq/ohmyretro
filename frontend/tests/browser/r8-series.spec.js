import { test, expect } from '@playwright/test';
test.setTimeout(25000);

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
  const requests = [],
    commands = [],
    errors = [],
    held = [];
  let version = '0',
    boardTitle = 'Latest meeting',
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
  const tile = (name = boardTitle) => ({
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
    if (path === '/api/auth/me')
      body = {
        sessionId: 'synthetic-r8-session',
        user: { sub: actorId, name: 'Example', type: 'ldap' },
      };
    else if (path === '/api/boards/trash')
      body = { items: [], pagination: { total: 0, page: 1, pages: 1 } };
    else if (path === `/api/boards/${parentId}/view`)
      body = {
        board: { id: parentId, name: boardTitle },
        needsAccess: false,
      };
    else if (
      path === `/api/boards/${parentId}/name` &&
      request.method() === 'PATCH'
    ) {
      boardTitle = request.postDataJSON().name;
      body = { id: parentId, name: boardTitle };
    } else if (path === '/api/ui')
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
                  tile(q || boardTitle),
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
      if (options.statusCombinations) {
        body.columns[0].boards = Array.from({ length: 8 }, (_, index) => ({
          ...tile(index % 2 ? 'A long meeting name for the tile' : 'Retro'),
          id: `aaaaaaaa-aaaa-aaaa-aaaa-${String(index + 1).padStart(12, '0')}`,
          role: ['owner', 'moderator', 'participant', 'readonly'][index % 4],
          phase: index % 2 ? 'voting' : 'discussion',
          board_type: index & 1 ? 'protected' : 'public',
          anonymous: Boolean(index & 2),
          aiSummary:
            index & 4
              ? { protocol: 'ai-summary-v1', revision: '1', status: 'complete' }
              : null,
        }));
      }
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
        const total =
          options.paged || options.statusCombinations || role
            ? matching.length
            : 16;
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
            name: boardTitle,
            phase: 'closed',
            createdAt: '2026-11-18T23:00:00Z',
          },
          originalBoard,
        ],
        pagination: pages(2),
      };
    else if (path === `/api/boards/${parentId}/series/action-items`) {
      inheritedPage = Number(url.searchParams.get('page') || 1);
      const hasUnfinished =
        sourceReadable &&
        sourceExists &&
        ['open', 'in_progress'].includes(item.status);
      body = {
        series,
        today: '2026-11-19',
        timeZone: 'UTC',
        todayUtc: '2026-11-19',
        items: hasUnfinished
          ? [
              {
                ...item,
                title:
                  inheritedPage === 1 ? item.title : 'Very early obligation',
                board: originalBoard,
              },
            ]
          : [],
        pagination: pages(
          hasUnfinished ? 21 : 0,
          hasUnfinished ? inheritedPage : 1,
          20,
        ),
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
const taskEditor = (page) => page.locator('dialog.action-items-editor');
const taskDiscard = (page) => page.locator('dialog.confirmation-dialog');

test('first Continue requires named series and blank child title, with optional new password and editable column seeds', async ({
  page,
}) => {
  const mock = await fixture(page, { attached: false });
  await page.goto('/myboards');
  const dialog = await startContinue(page);
  await expect(
    dialog.getByLabel('Название новой встречи', { exact: true }),
  ).toHaveValue('');
  await expect(dialog.getByLabel('Название колонки 1')).toHaveValue('Good');
  await expect(
    dialog.getByLabel('Название серии', { exact: true }),
  ).toBeVisible();
  await dialog.getByLabel('Название серии', { exact: true }).fill('Delivery');
  await dialog
    .getByLabel('Название новой встречи', { exact: true })
    .fill('Next explicit title');
  await dialog.getByLabel('Название колонки 1').fill('Keep');
  await expect(dialog.locator('input[type="password"]')).toHaveValue('');
  await access(dialog, page, 'С новым паролем');
  await dialog.locator('input[type="password"]').fill('new-only-password');
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page).toHaveURL(`/board/${childId}`);
  expect(mock.commands[0]).toMatchObject({
    seriesName: 'Delivery',
    expectedContinuationVersion: '0',
    board: {
      name: 'Next explicit title',
      columns: [
        { name: 'Keep', color: 'mint' },
        { name: 'Improve', color: 'amber' },
      ],
      access: { mode: 'protected', password: 'new-only-password' },
    },
  });
  expect(Object.keys(mock.commands[0]).sort()).toEqual([
    'board',
    'commandId',
    'expectedContinuationVersion',
    'issuedAt',
    'seriesName',
  ]);
  expect(mock.errors).toEqual([]);
});

test('unknown Continue retries same immutable command; masked result never navigates', async ({
  page,
}) => {
  const mock = await fixture(page, { status: 'unknown' });
  await page.goto('/myboards');
  const dialog = await startContinue(page);
  await dialog
    .getByLabel('Название новой встречи', { exact: true })
    .fill('Uncertain');
  await access(dialog, page, 'С новым паролем');
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(dialog).toContainText('Результат создания пока неизвестен');
  await expect(
    dialog.getByLabel('Название новой встречи', { exact: true }),
  ).toBeDisabled();
  expect(mock.commands).toHaveLength(2);
  await expect(dialog.locator('input[type="password"]')).toBeDisabled();
  expect(mock.commands[0].board.access).toEqual({
    mode: 'protected',
    password: 'new-only-password',
  });
  expect(mock.commands[0]).toEqual(mock.commands[1]);
  mock.status('gone');
  await dialog.getByRole('button', { name: 'Повторить', exact: true }).click();
  await expect(dialog).toContainText('Результат создания больше недоступен');
  expect(mock.commands[2]).toEqual(mock.commands[0]);
  await expect(page).toHaveURL('/myboards');
  expect(mock.errors).toEqual([]);
});

test('stale token needs refresh and a new explicit replacement command', async ({
  page,
}) => {
  const mock = await fixture(page, { status: 'stale' });
  await page.goto('/myboards');
  const dialog = await startContinue(page);
  await dialog
    .getByLabel('Название новой встречи', { exact: true })
    .fill('Replacement');
  await access(dialog, page);
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await dialog
    .locator('.modal-actions')
    .getByRole('button', { name: 'Обновить', exact: true })
    .click();
  await expect(
    dialog.getByRole('button', {
      name: 'Создать замену удалённой встречи',
      exact: true,
    }),
  ).toBeVisible();
  mock.status('gone');
  await dialog
    .getByRole('button', {
      name: 'Создать замену удалённой встречи',
      exact: true,
    })
    .click();
  await expect(dialog).toContainText('Результат создания больше недоступен');
  expect(mock.commands[1].commandId).not.toBe(mock.commands[0].commandId);
  expect(mock.commands[1].expectedContinuationVersion).toBe('2');
});

test('conflict opens the projected live successor across a deleted intermediate', async ({
  page,
}) => {
  const mock = await fixture(page, { status: 'conflict' });
  await page.goto('/myboards');
  const dialog = await startContinue(page);
  await dialog
    .getByLabel('Название новой встречи', { exact: true })
    .fill('Conflict');
  await access(dialog, page);
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await dialog
    .locator('.modal-actions')
    .getByRole('button', { name: 'Обновить', exact: true })
    .click();
  await expect(
    dialog.getByRole('link', {
      name: 'Открыть следующую встречу',
      exact: true,
    }),
  ).toHaveAttribute('href', `/board/${childId}`);
  // Context projects live4 across deleted3. The UI does not invent a gap link.
  await expect(dialog.locator(`a[href="/board/${sourceId}"]`)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
  expect(mock.commands).toHaveLength(1);
});

test('stale task summary can open a now-empty current block; inherited page20 and original edit/status routes', async ({
  page,
}) => {
  const mock = await fixture(page, { emptyCurrent: true });
  await page.goto('/myboards');
  const block = await actionItems(page);
  // The summary was read before the last current item disappeared.
  await expect(page.locator('.board-item-summary')).toHaveText('0/1');
  await expect(
    page.locator('.current-action-items .action-item-row'),
  ).toHaveCount(0);
  await block
    .getByRole('button', { name: 'Следующая страница', exact: true })
    .click();
  await expect.poll(mock.inheritedPage).toBe(2);
  await expect(block).toContainText('Very early obligation');
  await block
    .getByRole('button', { name: 'Предыдущая страница', exact: true })
    .click();
  await expect.poll(mock.inheritedPage).toBe(1);
  await block.locator('.inherited-item-list .action-item-row').click();
  const detail = block.locator('.inherited-selected');
  await expect(detail).toContainText('Original commitment');
  await clickControl(page, detail.getByRole('button', { name: /^Статус:/ }));
  await page
    .getByRole('menuitemradio', { name: 'В работе', exact: true })
    .click();
  await expect.poll(() => mock.commands.length).toBe(1);
  await expect
    .poll(
      () =>
        mock.requests.filter((request) => request.path === '/api/boards/my')
          .length,
    )
    .toBeGreaterThan(1);
  expect(mock.commands[0]).toMatchObject({
    path: `/api/boards/${sourceId}/action-items/${itemId}/status`,
    expectedVersion: '1',
    status: 'in_progress',
  });
  await detail
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('Updated original');
  await taskEditor(page)
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  await expect.poll(() => mock.commands.length).toBe(2);
  expect(mock.commands[1].path).toBe(
    `/api/boards/${sourceId}/action-items/${itemId}`,
  );
  expect(mock.commands[1].patch).toEqual({ title: 'Updated original' });
  await expect(page.locator('.current-action-items').first()).not.toContainText(
    'Updated original',
  );
  expect(mock.errors).toEqual([]);
});

test('source revoke clears inherited details without denying the anchor or current block', async ({
  page,
}) => {
  const mock = await fixture(page, { sourceTile: true });
  await page.goto('/myboards');
  await expect(
    page.locator(`.board-tile-title[href="/board/${sourceId}"]`),
  ).toBeVisible();
  const block = await actionItems(page);
  await block.locator('.inherited-item-list .action-item-row').click();
  await expect(block).toContainText('Original commitment');
  mock.denySource();
  mock.holdInherited();
  mock.holdBoards();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(block.locator('.inherited-selected')).toHaveCount(0);
  const fencedText = await block.textContent();
  await expect(
    page.locator(`.board-tile-title[href="/board/${sourceId}"]`),
  ).toHaveCount(0);
  mock.releaseInherited();
  mock.releaseBoards();
  expect(fencedText).not.toContain('Old obligation');
  expect(fencedText).not.toContain('Example');
  expect(fencedText).not.toContain('31 дек. 2099');
  await expect(block).toHaveCount(0);
  await expect(page.getByRole('dialog')).not.toContainText('Old obligation');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Задачи текущего ретро' }),
  ).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test('search combines all filters on unified page; late title response cannot overwrite current results', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 1, 1, 12) });
  const mock = await fixture(page);
  await page.goto('/myboards');
  await page
    .locator('.myboards-pagination')
    .getByRole('button', { name: 'Следующая страница', exact: true })
    .click();
  await page.getByLabel('Название доски', { exact: true }).fill('50%_');
  await openFilters(page);
  await clickControl(
    page,
    page
      .locator('.myboards-search-panel')
      .getByRole('button', { name: /^Фаза:/ }),
  );
  await page
    .getByRole('menuitemradio', { name: 'Завершено', exact: true })
    .click();
  await clickControl(page, page.getByRole('button', { name: /^Серия:/ }));
  await expect(
    page.getByRole('menuitemradio', {
      name: `Platform · ${otherSeriesId}`,
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole('menuitemradio', {
      name: `Platform · ${otherSeriesId}`,
      exact: true,
    })
    .click();
  const readsBeforeDraft = mock.requests.filter(
    (request) => request.path === '/api/boards/my',
  ).length;
  await openCreatedCalendar(page);
  await calendarDay(page, '2026-02-03').click();
  await calendarDay(page, '2026-02-08').click();
  expect(
    mock.requests.filter((request) => request.path === '/api/boards/my'),
  ).toHaveLength(readsBeforeDraft);
  await applyCreatedCalendar(page);
  await expect
    .poll(
      () =>
        mock.requests.filter((request) => request.path === '/api/boards/my')
          .length,
    )
    .toBe(readsBeforeDraft + 1);
  await clickControl(
    page,
    page
      .locator('.myboards-action-item-filter')
      .getByRole('button', { name: /^Задачи:/ }),
  );
  await page
    .getByRole('menuitemradio', { name: 'Есть незавершённые', exact: true })
    .click();
  await expect(
    page
      .locator('.myboards-action-item-filter')
      .getByRole('button', { name: /^Задачи:/ }),
  ).toBeFocused();
  await expect
    .poll(
      () =>
        mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query,
    )
    .toEqual({
      view: 'all',
      page: '1',
      actionItems: 'open',
      q: '50%_',
      phase: 'closed',
      series: otherSeriesId,
      createdFrom: '2026-02-03',
      createdTo: '2026-02-08',
    });
  await closeFilters(page);
  mock.holdSearch('old');
  await page.getByLabel('Название доски', { exact: true }).fill('old');
  await expect.poll(() => mock.held.length).toBe(1);
  await page.getByLabel('Название доски', { exact: true }).fill('new');
  await expect(page.locator('.board-tile-title')).toHaveText('new');
  mock.held.shift()();
  await expect(page.locator('.board-tile-title')).toHaveText('new');
  await page
    .getByRole('button', { name: 'Сбросить фильтры', exact: true })
    .click();
  await expect
    .poll(
      () =>
        mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query,
    )
    .toEqual({ view: 'all', page: '1', actionItems: 'all' });
  expect(mock.errors).toEqual([]);
});

test('completed inherited selection disappears after its known applied status', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  const block = await actionItems(page);
  await block.locator('.inherited-item-list > li > .action-item-row').click();
  const detail = block.locator('.inherited-selected');
  await expect(detail).toContainText('Original commitment');
  await clickControl(page, detail.getByRole('button', { name: /^Статус:/ }));
  await page
    .getByRole('menuitemradio', { name: 'Выполнена', exact: true })
    .click();
  await expect.poll(() => mock.commands.length).toBe(1);
  await expect(block.locator('.inherited-selected')).toHaveCount(0);
  await expect(block).toHaveCount(0);
  await expect(page.getByRole('dialog')).not.toContainText('Old obligation');
  await expect(
    page.getByRole('heading', { name: 'Задачи текущего ретро' }),
  ).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test('inherited private draft is guarded on outer close', async ({ page }) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  const block = await actionItems(page);
  await block.locator('.inherited-item-list > li > .action-item-row').click();
  const detail = block.locator('.inherited-selected');
  await expect(detail).toContainText('Original commitment');
  await detail
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('Private draft');
  // An external close intent still guards the embedded editor behind its Modal.
  await page
    .locator(
      'dialog.action-items-dialog:not(.action-items-editor) .modal-header button',
    )
    .evaluate((node) => node.click());
  await expect(taskDiscard(page)).toBeVisible();
  await taskDiscard(page)
    .getByRole('button', { name: 'Продолжить редактирование', exact: true })
    .click();
  await expect(
    taskEditor(page).getByLabel('Заголовок', { exact: true }),
  ).toHaveValue('Private draft');
  expect(mock.commands).toHaveLength(0);
  expect(mock.errors).toEqual([]);
});

test('source item404 hides stale inherited text while preserving its original unknown status retry', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  const block = await actionItems(page);
  await block.locator('.inherited-item-list > li > .action-item-row').click();
  const detail = block.locator('.inherited-selected');
  await expect(detail).toContainText('Original commitment');
  mock.sourceUnknown(true);
  await clickControl(page, detail.getByRole('button', { name: /^Статус:/ }));
  await page
    .getByRole('menuitemradio', { name: 'В работе', exact: true })
    .click();
  await expect.poll(() => mock.commands.length).toBe(2);
  // The other section cannot discard or replace an immutable unknown command.
  await page.locator('.current-action-items .action-item-row').click();
  await expect(
    page.locator('.current-action-items .action-item-detail'),
  ).toHaveCount(0);
  await expect(
    detail.getByRole('button', { name: 'Повторить сохранение', exact: true }),
  ).toBeVisible();
  mock.holdInherited();
  const outerRow = block.locator(
    '.inherited-item-list > li > .action-item-row',
  );
  await outerRow.click();
  await expect(outerRow).toHaveAttribute('aria-expanded', 'true');
  await expect(
    detail.getByRole('button', { name: 'Повторить сохранение', exact: true }),
  ).toBeVisible();
  mock.removeSourceItem();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(block).not.toContainText('Old obligation');
  await expect(block).not.toContainText('Original commitment');
  mock.releaseInherited();
  await expect(
    detail.getByRole('button', { name: 'Повторить сохранение', exact: true }),
  ).toBeVisible();
  mock.sourceUnknown(false);
  await detail
    .getByRole('button', { name: 'Повторить сохранение', exact: true })
    .click();
  await expect.poll(() => mock.commands.length).toBe(3);
  expect(mock.commands[2]).toEqual(mock.commands[0]);
  await expect(block.locator('.inherited-selected')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test('guest owner board does not offer Continue even for a permanent actor', async ({
  page,
}) => {
  const mock = await fixture(page, { role: 'owner', guest: true });
  await page.goto('/myboards');
  await clickControl(
    page,
    page
      .locator('.board-tile')
      .first()
      .getByRole('button', { name: 'Действия', exact: true }),
  );
  await expect(
    page.getByRole('menuitem', { name: 'Продолжить серию', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('menuitem', { name: 'Открыть снова', exact: true }),
  ).toBeVisible();
  expect(mock.commands).toHaveLength(0);
  expect(mock.errors).toEqual([]);
});

test('history lists only returned accessible summaries and uses UTC dates', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await page
    .getByRole('button', { name: 'Встречи серии: Platform', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Встречи серии',
    exact: true,
  });
  await expect(dialog.getByRole('link')).toHaveCount(2);
  await expect(dialog).toContainText('18 нояб. 2026');
  expect(await dialog.textContent()).not.toContain('3 из');
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
  expect(mock.errors).toEqual([]);
});

for (const width of [1440, 390])
  for (const theme of ['light', 'dark'])
    test(`series keyboard/layout ${width} ${theme}`, async ({ page }) => {
      const mock = await fixture(page);
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/myboards');
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        theme,
      );
      const filters = await openFilters(page);
      const state = page
        .locator('.myboards-search-panel')
        .getByRole('button', { name: /^Фаза:/ });
      await positionControl(page, state);
      await state.focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Escape');
      await expect(
        page
          .locator('.myboards-search-panel')
          .getByRole('button', { name: /^Фаза:/ }),
      ).toBeFocused();
      await expect(filters).toBeVisible();
      await closeFilters(page);
      await actionItems(page);
      await page.screenshot({
        path: test.info().outputPath(`inherited-${width}-${theme}.png`),
      });
      const metrics = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        dialog: document.querySelector('dialog').getBoundingClientRect().width,
      }));
      expect(metrics.overflow).toBeLessThanOrEqual(0);
      expect(metrics.dialog).toBeLessThanOrEqual(width);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const continuation = await startContinue(page);
      const column = await continuation
        .getByLabel('Название колонки 1')
        .boundingBox();
      expect(column.width).toBeGreaterThan(80);
      const password = continuation.locator('input[type="password"]');
      await expect(password).toHaveValue('');
      const passwordBounds = await password.boundingBox();
      expect(passwordBounds.x).toBeGreaterThanOrEqual(0);
      expect(passwordBounds.x + passwordBounds.width).toBeLessThanOrEqual(
        width,
      );
      await page.screenshot({
        path: test.info().outputPath(`continue-${width}-${theme}.png`),
      });
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(mock.errors).toEqual([]);
    });

for (const width of [1440, 390])
  test(`mixed tiles retain aligned subblocks ${width}`, async ({ page }) => {
    const mock = await fixture(page, { mixed: true });
    await page.setViewportSize({ width, height: 1050 });
    await page.goto('/myboards');
    await expect(page.locator('.board-tile')).toHaveCount(3);
    const tiles = await page.locator('.board-tile').evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = (element) => {
          const { x, y, width, height, right, bottom } =
            element.getBoundingClientRect();
          return { x, y, width, height, right, bottom };
        };
        const box = (selector) => rect(node.querySelector(selector));
        const title = node.querySelector('.board-tile-title');
        return {
          card: rect(node),
          phase: box('.tile-top .phase-label'),
          role: box('.tile-top .board-tile-role'),
          title: rect(title),
          titleLineHeight: parseFloat(getComputedStyle(title).lineHeight),
          titleScrollHeight: title.scrollHeight,
          titleClientHeight: title.clientHeight,
          meta: box('.tile-meta'),
          slots: [...node.querySelectorAll('.tile-meta-slot')].map(rect),
          footer: box('.tile-footer'),
          overflow: node.scrollWidth > node.clientWidth + 1,
        };
      }),
    );
    for (const tile of tiles) {
      expect(Math.abs(tile.phase.height - 22)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(tile.role.height - tile.phase.height),
      ).toBeLessThanOrEqual(1);
      expect(tile.slots).toHaveLength(4);
      expect(tile.overflow).toBe(false);
      for (const block of [
        tile.phase,
        tile.role,
        tile.title,
        tile.meta,
        tile.footer,
        ...tile.slots,
      ]) {
        expect(block.width).toBeGreaterThan(0);
        expect(block.height).toBeGreaterThan(0);
        expect(block.x).toBeGreaterThanOrEqual(tile.card.x - 1);
        expect(block.right).toBeLessThanOrEqual(tile.card.right + 1);
        expect(block.y).toBeGreaterThanOrEqual(tile.card.y - 1);
        expect(block.bottom).toBeLessThanOrEqual(tile.card.bottom + 1);
      }
      expect(tile.footer.y).toBeGreaterThanOrEqual(tile.meta.bottom - 1);
    }
    if (width === 1440) {
      const spread = (values) => Math.max(...values) - Math.min(...values);
      expect(spread(tiles.map((tile) => tile.card.height))).toBeLessThanOrEqual(
        1,
      );
      expect(spread(tiles.map((tile) => tile.meta.y))).toBeLessThanOrEqual(1);
      expect(spread(tiles.map((tile) => tile.footer.y))).toBeLessThanOrEqual(1);
      expect(
        spread(tiles.map((tile) => tile.footer.height)),
      ).toBeLessThanOrEqual(1);
      for (const tile of tiles) {
        const centers = tile.slots.map((slot) => slot.y + slot.height / 2);
        expect(spread(centers)).toBeLessThanOrEqual(1);
        for (let index = 1; index < tile.slots.length; index++)
          expect(tile.slots[index - 1].right).toBeLessThanOrEqual(
            tile.slots[index].x + 1,
          );
        expect(tile.title.height).toBeLessThanOrEqual(
          tile.titleLineHeight * 2 + 1,
        );
      }
    } else {
      // Mobile uses full titles and content height; stacked footers are not a
      // shared desktop baseline and the long title must remain fully visible.
      expect(tiles[1].title.height).toBeGreaterThan(
        tiles[1].titleLineHeight * 2,
      );
      expect(tiles[1].titleScrollHeight).toBeLessThanOrEqual(
        tiles[1].titleClientHeight + 1,
      );
      expect(tiles[1].card.height).toBeGreaterThan(tiles[0].card.height);
    }
    const boardTiles = page.locator('.board-tile');
    for (let index = 0; index < 3; index++) {
      const tile = boardTiles.nth(index);
      await expect(tile.locator('.tile-meta-members > span')).toHaveText('5');
      await expect(tile.locator('.tile-meta-cards > span')).toHaveText('0');
      await expect(tile.locator('.tile-meta-date time')).toHaveAttribute(
        'datetime',
        '2026-11-18T23:00:00Z',
      );
      await expect(
        tile.locator('.tile-meta-tasks .board-item-summary > span'),
      ).toHaveText(index === 0 ? '0/1' : '2/5');
    }
    await expect(boardTiles.nth(1).locator('.board-tile-title')).toHaveText(
      'A deliberately long meeting title '.repeat(4),
    );
    const longSeries = page
      .locator('.board-tile')
      .last()
      .locator('.series-link');
    await expect(longSeries).toHaveAttribute(
      'title',
      'Long series name '.repeat(8),
    );
    const clipping = await longSeries.evaluate((node) => ({
      overflow: node.scrollWidth > node.clientWidth,
      ellipsis: getComputedStyle(node).textOverflow,
      display: getComputedStyle(node).display,
    }));
    expect(clipping).toEqual({
      overflow: true,
      ellipsis: 'ellipsis',
      display: 'block',
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
    await page.screenshot({
      path: test.info().outputPath(`mixed-tiles-${width}.png`),
      fullPage: true,
    });
    expect(mock.errors).toEqual([]);
  });

for (const width of [1440, 390])
  for (const theme of ['light', 'dark'])
    test(`inherited single accordion animates both ways ${width} ${theme}`, async ({
      page,
    }) => {
      const mock = await fixture(page, { ownItem: true });
      await page.setViewportSize({ width, height: 1050 });
      await page.goto('/myboards');
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        theme,
      );
      const block = await actionItems(page),
        row = block.locator('.inherited-item-list > li > .action-item-row');
      const handle = await row.elementHandle();
      await page.evaluate(() => {
        window.inheritedOpenHeights = [];
        window.sampleInherited = true;
        const sample = () => {
          if (!window.sampleInherited) return;
          const panel = document.querySelector(
            '.inherited-selected .action-item-expansion',
          );
          if (panel)
            window.inheritedOpenHeights.push(
              panel.getBoundingClientRect().height,
            );
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await row.click();
      const panel = block.locator('.inherited-selected .action-item-expansion');
      await expect(panel.locator('.action-item-detail')).toBeVisible();
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      await expect(
        block.locator('.action-item-expansion-enter-active'),
      ).toHaveCount(0);
      const full = (await panel.boundingBox()).height;
      const open = await page.evaluate(() => {
        window.sampleInherited = false;
        return window.inheritedOpenHeights;
      });
      expect(
        open.some((height) => height > 1 && height < full - 1),
        JSON.stringify({ full, open }),
      ).toBe(true);
      const angle = () =>
        row.locator('.action-item-chevron').evaluate((node) => {
          const m = new DOMMatrixReadOnly(getComputedStyle(node).transform);
          return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI);
        });
      await expect.poll(angle).toBe(90);
      await expect(block.locator('.action-item-row')).toHaveCount(1);
      await expect(
        block.getByText('Old obligation', { exact: true }),
      ).toHaveCount(1);
      expect((await block.textContent()).match(/First meeting/g)).toHaveLength(
        1,
      );
      await expect(
        block.locator('.inherited-selected .action-item-list'),
      ).toHaveCount(0);
      const borders = await page.evaluate(() => {
        const style = (s) => getComputedStyle(document.querySelector(s));
        return {
          current: style(
            '.current-action-items .action-item-group > .action-item-list > li:last-child',
          ).borderBottomWidth,
          between: style('.inherited-action-items').borderTopWidth,
          last: style('.inherited-item-list > li:last-child').borderBottomWidth,
          frame: style('.inherited-selected').borderTopWidth,
        };
      });
      expect(borders).toEqual({
        current: '0px',
        between: '1px',
        last: '0px',
        frame: '0px',
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBe(0);
      await page.screenshot({
        path: test.info().outputPath(`single-open-${width}-${theme}.png`),
      });
      await page.evaluate(() => {
        const panel = document.querySelector(
          '.inherited-selected .action-item-expansion',
        );
        window.inheritedCloseHeights = [];
        const sample = () => {
          if (!panel.isConnected) return;
          window.inheritedCloseHeights.push(
            panel.getBoundingClientRect().height,
          );
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      await row.click();
      await expect(row).toHaveAttribute('aria-expanded', 'false');
      await expect(panel).toHaveCount(0);
      const close = await page.evaluate(() => window.inheritedCloseHeights);
      expect(
        close.some((height) => height > 1 && height < full - 1),
        JSON.stringify({ full, close }),
      ).toBe(true);
      await expect.poll(angle).toBe(0);
      expect(
        await handle.evaluate(
          (node) => node.isConnected && node === document.activeElement,
        ),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath(`single-closed-${width}-${theme}.png`),
      });
      await row.click();
      await expect(panel.locator('.action-item-detail')).toBeVisible();
      await panel.getByRole('button', { name: 'Удалить', exact: true }).click();
      const confirmation = page.locator('.confirmation-dialog');
      await expect(confirmation).toBeVisible();
      await confirmation
        .getByRole('button', { name: 'Не удалять', exact: true })
        .click();
      await expect(panel.locator('.action-item-detail')).toBeVisible();
      expect(mock.commands).toHaveLength(0);
      expect(mock.errors).toEqual([]);
    });

for (const pastFirst of [false, true])
  test(`one window accordion waits for cross-section leave and keeps latest click pastFirst=${pastFirst}`, async ({
    page,
  }) => {
    const mock = await fixture(page, { ownItem: true });
    await page.goto('/myboards');
    const past = await actionItems(page);
    const current = page.locator('.current-action-items');
    const first = pastFirst ? past : current;
    const second = pastFirst ? current : past;
    await first.locator('.action-item-row').click();
    await expect(first.locator('.action-item-detail')).toBeVisible();
    await expect(
      first.locator('.action-item-expansion-enter-active'),
    ).toHaveCount(0);
    await first.evaluate((node) => {
      const root = node.closest('dialog.action-items-dialog');
      const outgoing = node.querySelector('.action-item-expansion');
      window.crossSamples = [];
      window.crossSampling = true;
      const sample = () => {
        if (!window.crossSampling) return;
        window.crossSamples.push({
          old: outgoing.isConnected
            ? outgoing.getBoundingClientRect().height
            : null,
          next: [...root.querySelectorAll('.action-item-expansion')]
            .filter((panel) => panel !== outgoing)
            .map((panel) => panel.getBoundingClientRect().height),
        });
        requestAnimationFrame(sample);
      };
      sample();
    });
    await second.locator('.action-item-row').click();
    await expect(first.locator('.action-item-detail')).toHaveCount(0);
    await expect(second.locator('.action-item-detail')).toBeVisible();
    await expect(
      second.locator('.action-item-expansion-enter-active'),
    ).toHaveCount(0);
    const samples = await page.evaluate(() => {
      window.crossSampling = false;
      return window.crossSamples;
    });
    const full = samples[0].old;
    expect(
      samples.some((s) => s.old > 1 && s.old < full - 1),
      JSON.stringify(samples),
    ).toBe(true);
    expect(
      samples.some((s) => s.next.some((h) => h > 1)),
      JSON.stringify(samples),
    ).toBe(true);
    expect(
      samples.every((s) => !s.next.some((h) => h > 0) || s.old === null),
      JSON.stringify(samples),
    ).toBe(true);
    // Both sections receive a click during the outgoing leave. Only the last
    // explicit request may enter, including a return to the outgoing section.
    await first.locator('.action-item-row').evaluate((node) => node.click());
    await second.locator('.action-item-row').evaluate((node) => node.click());
    await expect(second.locator('.action-item-detail')).toBeVisible();
    await expect(first.locator('.action-item-detail')).toHaveCount(0);
    await expect(
      second.locator('.action-item-expansion-enter-active'),
    ).toHaveCount(0);
    await first.locator('.action-item-row').evaluate((node) => node.click());
    await second.locator('.action-item-row').evaluate((node) => node.click());
    await first.locator('.action-item-row').evaluate((node) => node.click());
    await expect(first.locator('.action-item-detail')).toBeVisible();
    await expect(second.locator('.action-item-detail')).toHaveCount(0);
    await expect(
      page.locator(
        'dialog.action-items-dialog .action-item-row[aria-expanded="true"]',
      ),
    ).toHaveCount(1);
    expect(mock.errors).toEqual([]);
  });

for (const inherited of [false, true])
  test(`sequential accordion switch and latest rapid intent inherited=${inherited}`, async ({
    page,
  }) => {
    const mock = await fixture(page, { ownItem: true, multiple: true });
    await page.goto('/myboards');
    const past = await actionItems(page, 2);
    const block = inherited ? past : page.locator('.current-action-items');
    const rows = block.locator('li > .action-item-row');
    await rows.nth(0).click();
    await expect(block.locator('.action-item-detail')).toBeVisible();
    await expect(
      block.locator('.action-item-expansion-enter-active'),
    ).toHaveCount(0);
    await block.evaluate((node) => {
      const outgoing = node.querySelector('.action-item-expansion');
      window.switchSamples = [];
      window.switchSampling = true;
      const sample = () => {
        if (!window.switchSampling) return;
        const panels = [...node.querySelectorAll('.action-item-expansion')];
        window.switchSamples.push({
          old: outgoing.isConnected
            ? outgoing.getBoundingClientRect().height
            : null,
          new: panels
            .filter((panel) => panel !== outgoing)
            .map((panel) => panel.getBoundingClientRect().height),
        });
        requestAnimationFrame(sample);
      };
      sample();
    });
    await rows.nth(1).click();
    const title = inherited ? 'Second past detail' : 'Second current detail';
    await expect(block.locator('.action-item-detail')).toContainText(title);
    await expect(
      block.locator('.action-item-expansion-enter-active'),
    ).toHaveCount(0);
    const samples = await page.evaluate(() => {
      window.switchSampling = false;
      return window.switchSamples;
    });
    const full = samples[0].old;
    expect(
      samples.some((s) => s.old > 1 && s.old < full - 1),
      JSON.stringify(samples),
    ).toBe(true);
    expect(
      samples.some((s) => s.new.some((h) => h > 1)),
      JSON.stringify(samples),
    ).toBe(true);
    expect(
      samples.every((s) => !s.new.some((h) => h > 0) || s.old === null),
      JSON.stringify(samples),
    ).toBe(true);
    // Revisit an earlier row after the later row has fully mounted/unmounted.
    // Rapid clicks alone do not exercise Vue's reverse-order ref cleanup.
    for (const index of [0, 1, 0, 1]) {
      await rows.nth(index).click();
      await expect(rows.nth(index)).toHaveAttribute('aria-expanded', 'true');
      await expect(block.locator('.action-item-detail')).toBeVisible();
      if (index === 1)
        await expect(block.locator('.action-item-detail')).toContainText(title);
      else
        await expect(block.locator('.action-item-detail')).not.toContainText(
          title,
        );
      await expect(
        block.locator('.action-item-expansion-enter-active'),
      ).toHaveCount(0);
    }
    // Both clicks happen during the outgoing leave: only the latest target may enter.
    await rows.nth(0).evaluate((node) => node.click());
    await rows.nth(1).evaluate((node) => node.click());
    await expect(block.locator('.action-item-detail')).toContainText(title);
    await expect(
      block.locator('.action-item-row[aria-expanded="true"]'),
    ).toHaveCount(1);
    expect(mock.errors).toEqual([]);
  });

for (const operation of ['select'])
  test(`inherited draft guard cancels current ${operation} without loss`, async ({
    page,
  }) => {
    const mock = await fixture(page, { ownItem: true });
    await page.goto('/myboards');
    const past = await actionItems(page);
    const current = page.locator('.current-action-items');
    await current.locator('.action-item-row').click();
    await expect(current.locator('.action-item-detail')).toBeVisible();
    await past.locator('.action-item-row').click();
    await expect(past.locator('.action-item-detail')).toBeVisible();
    await clickControl(
      page,
      past.getByRole('button', { name: 'Редактировать задачу', exact: true }),
    );
    await taskEditor(page)
      .locator('#action-item-title')
      .fill('Retained past draft');
    await current.locator('.action-item-row').evaluate((node) => node.click());
    const discard = taskDiscard(page);
    await expect(discard).toBeVisible();
    await discard
      .getByRole('button', { name: /Продолжить редактирование/ })
      .click();
    await expect(taskEditor(page).locator('#action-item-title')).toHaveValue(
      'Retained past draft',
    );
    await expect(current.locator('.action-item-detail')).toHaveCount(0);
    expect(mock.commands).toHaveLength(0);
    expect(mock.errors).toEqual([]);
  });

test('inherited dirty switch accepts discard and opens requested next item', async ({
  page,
}) => {
  const mock = await fixture(page, { ownItem: true, multiple: true });
  await page.goto('/myboards');
  const past = await actionItems(page, 2);
  const rows = past.locator('li > .action-item-row');
  await rows.nth(0).click();
  await expect(past.locator('.action-item-detail')).toBeVisible();
  await clickControl(
    page,
    past.getByRole('button', { name: 'Редактировать задачу', exact: true }),
  );
  await taskEditor(page).locator('#action-item-title').fill('Discard me');
  await rows.nth(1).evaluate((node) => node.click());
  await expect(taskDiscard(page)).toBeVisible();
  await taskDiscard(page)
    .getByRole('button', { name: 'Не сохранять', exact: true })
    .click();
  await expect(past.locator('.action-item-detail')).toContainText(
    'Second past detail',
  );
  await expect(rows.nth(1)).toHaveAttribute('aria-expanded', 'true');
  expect(mock.commands).toHaveLength(0);
  expect(mock.errors).toEqual([]);
});

test('Continue optional password validates72UTF8 bytes and empty explicitly creates public', async ({
  page,
}) => {
  const mock = await fixture(page, { status: 'gone' });
  await page.goto('/myboards');
  const dialog = await startContinue(page);
  await dialog
    .getByLabel('Название новой встречи', { exact: true })
    .fill('Optional access');
  const password = dialog.locator('input[type="password"]');
  await expect(password).toHaveValue('');
  await password.fill('я'.repeat(37));
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(
    page.getByText('Пароль доски не должен превышать 72 байта UTF-8.', {
      exact: true,
    }),
  ).toBeVisible();
  expect(mock.commands).toHaveLength(0);
  await password.fill('');
  await dialog.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect.poll(() => mock.commands.length).toBe(1);
  expect(mock.commands[0].board.access).toEqual({ mode: 'public' });
  expect(mock.errors).toEqual([]);
});

test('the first MyBoards read failure announces one error and retries from the header', async ({
  page,
}) => {
  await fixture(page);
  const errorRoute = /\/api\/boards\/my(?:\?|$)/;
  await page.route(errorRoute, (route) =>
    route.fulfill({ status: 503, json: { code: 'SERVER_ERROR' } }),
  );
  await page.goto('/myboards');
  const alert = page
    .getByRole('alert')
    .filter({ hasText: 'Не удалось загрузить данные' });
  await expect(alert).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Повторить', exact: true }),
  ).toHaveCount(0);
  await page.unroute(errorRoute);
  await page.locator('.myboards-refresh').click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator('.board-tile').first()).toBeVisible();
});

test('one MyBoards header refresh preserves the unified page and updates capacity and lists', async ({
  page,
}) => {
  const mock = await fixture(page, { paged: true });
  await page.goto('/myboards');
  const group = page.locator('.board-section');
  await expect(group).toHaveCount(1);
  await expect(group.locator('.board-tile')).toHaveCount(12);
  await expect(group.locator('.board-tile-title').first()).toHaveText(
    'Meeting 1',
  );
  const pager = page.locator('.myboards-pagination');
  await pager
    .getByRole('button', { name: 'Следующая страница', exact: true })
    .click();
  await expect(pager.getByRole('spinbutton')).toHaveValue('2');
  await expect(pager.locator('.pagination-position')).toHaveText('/ 2');
  await expect(group.locator('.board-tile')).toHaveCount(4);
  await expect(group.locator('.board-tile-title').first()).toHaveText(
    'Meeting 13',
  );
  await expect(page.locator('.myboards-refresh')).toHaveCount(1);
  await expect(
    page.locator('.myboards-search-panel .myboards-sort button'),
  ).toHaveCount(1);
  await expect(
    page.locator('.board-capacity .capacity-top button'),
  ).toHaveCount(0);
  const before = mock.requests.filter(
    (r) => r.path === '/api/boards/my',
  ).length;
  await page.locator('.myboards-refresh').click();
  await expect
    .poll(() => mock.requests.filter((r) => r.path === '/api/boards/my').length)
    .toBe(before + 1);
  await expect(page.locator('.myboards-refresh')).toBeEnabled();
  const latest = mock.requests
    .filter((r) => r.path === '/api/boards/my')
    .at(-1).query;
  expect(latest).toEqual({ view: 'all', page: '2', actionItems: 'all' });
  expect(latest).not.toHaveProperty('ownerPage');
  expect(latest).not.toHaveProperty('participantPage');
  await expect(pager.getByRole('spinbutton')).toHaveValue('2');
  await expect(group.locator('.board-tile-title').first()).toHaveText(
    'Meeting 13',
  );
  await expect(page.locator('.board-capacity')).toContainText(
    /Слоты: 7 свободно.*Активных ретро: 1/,
  );
  expect(mock.errors).toEqual([]);
});

test.describe('board list footer on touch', () => {
  test.use({ viewport: { width: 320, height: 900 }, hasTouch: true });

  test('trash and page input share a row even at 320px', async ({ page }) => {
    await fixture(page, { paged: true });
    await page.route('**/api/boards/trash?*', (route) =>
      route.fulfill({
        json: { items: [], pagination: { total: 1, page: 1, pages: 1 } },
      }),
    );
    await page.goto('/myboards');
    const footer = page.locator('.myboards-list-footer');
    const trash = footer.getByRole('button', { name: 'Корзина' });
    const pager = footer.getByRole('navigation');
    const jump = pager.getByRole('spinbutton', { name: 'Страница' });
    await expect(trash).toBeVisible();
    await expect(jump).toHaveValue('1');
    const [trashBox, pagerBox, inputBox] = await Promise.all([
      trash.boundingBox(),
      pager.boundingBox(),
      jump.boundingBox(),
    ]);
    expect(trashBox.x + trashBox.width).toBeLessThan(pagerBox.x);
    expect(trashBox.y + trashBox.height / 2).toBeCloseTo(
      pagerBox.y + pagerBox.height / 2,
      0,
    );
    expect(inputBox.height).toBeCloseTo(40, 0);
    expect(inputBox.width).toBeCloseTo(inputBox.height, 0);
    await jump.fill('999');
    const digitsFit = await jump.evaluate((input) => {
      const style = getComputedStyle(input);
      const ruler = document.createElement('canvas').getContext('2d');
      ruler.font = `${style.fontSize} ${style.fontFamily}`;
      const usableWidth =
        input.getBoundingClientRect().width -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight) -
        parseFloat(style.borderLeftWidth) -
        parseFloat(style.borderRightWidth);
      return ruler.measureText(input.value).width <= usableWidth;
    });
    expect(digitsFit).toBe(true);
    expect(pagerBox.x + pagerBox.width).toBeLessThanOrEqual(320);
    await jump.fill('2');
    await jump.press('Enter');
    await expect(page.locator('.board-tile-title').first()).toHaveText(
      'Meeting 13',
    );
    await expect(trash).toBeVisible();
  });
});

for (const width of [320, 390, 1440])
  for (const theme of ['light', 'dark'])
    test(`compact search row and inline filters keyboard geometry ${width} ${theme}`, async ({
      page,
    }) => {
      const mock = await fixture(page);
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/myboards');
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        theme,
      );
      const panel = await openFilters(page);
      await expect(
        page.getByLabel('Название доски', { exact: true }),
      ).toHaveCount(1);
      await expect(
        panel.getByRole('button', { name: /^Задачи:/ }),
      ).toBeVisible();
      const phase = panel.getByRole('button', { name: /^Фаза:/ });
      await positionControl(page, phase);
      await phase.focus();
      await phase.press('ArrowDown');
      await page
        .getByRole('menuitemradio', { name: 'Завершено', exact: true })
        .click();
      await expect(phase).toBeFocused();
      await phase.press('Escape');
      await expect(page.locator('.myboards-filter-expansion')).toHaveCount(0);
      await expect(page.locator('.myboards-filters-trigger')).toBeFocused();
      await expect(
        page.getByRole('button', { name: /^Убрать фильтр: Фаза:/ }),
      ).toBeVisible();
      await page.getByRole('button', { name: /^Убрать фильтр: Фаза:/ }).click();
      await openFilters(page);
      await expect(phase).toHaveAccessibleName('Фаза: Любая');
      await closeFilters(page);
      const slots = page.locator('.board-capacity-inline');
      await expect(slots).toContainText('Подключений на доску: 20');
      const info = slots.getByRole('button', { name: 'Как это считается' });
      const tooltip = page.getByRole('tooltip');
      await expect(tooltip).toBeHidden();
      const beforeReads = mock.requests.filter(
        (r) => r.path === '/api/boards/my',
      ).length;
      const beforeHeight = (await slots.boundingBox()).height;
      await info.focus();
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText(
        'Учитываются открытые у участников доски и доски, ожидающие переподключения.',
      );
      await expect(tooltip).toContainText(
        'Доску можно создать даже при отсутствии свободных слотов.',
      );
      await expect(tooltip).not.toContainText('Данные сервера');
      const bounds = await tooltip.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect((await slots.boundingBox()).height).toBe(beforeHeight);
      expect(
        mock.requests.filter((r) => r.path === '/api/boards/my'),
      ).toHaveLength(beforeReads);
      const layout = await page.locator('.myboards-page').evaluate((node) => {
        const slots = node
            .querySelector('.board-capacity-inline')
            .getBoundingClientRect(),
          search = node
            .querySelector('.myboards-search-panel')
            .getBoundingClientRect(),
          list = node.querySelector('.board-section').getBoundingClientRect();
        return {
          slotsBottom: slots.bottom,
          searchTop: search.top,
          searchBottom: search.bottom,
          listTop: list.top,
        };
      });
      expect(layout.slotsBottom).toBeLessThanOrEqual(layout.searchTop);
      expect(layout.searchBottom).toBeLessThanOrEqual(layout.listTop);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBe(0);
      await page.screenshot({
        path: test.info().outputPath(`panels-${width}-${theme}.png`),
        fullPage: true,
      });
      await info.press('Escape');
      await expect(tooltip).toBeHidden();
      await expect(info).toBeFocused();
      expect(mock.errors).toEqual([]);
    });

test('compact capacity preserves stale and failed snapshots and CreateBoard states', async ({
  page,
}) => {
  await page.clock.install();
  const mock = await fixture(page);
  await page.goto('/myboards');
  const capacity = page.locator('.board-capacity-inline');
  await expect(capacity).toContainText(/Слоты: 7 свободно.*Активных ретро: 1/);
  await page.clock.fastForward(16000);
  await expect(capacity).toContainText(/Слоты: 7 свободно.*Активных ретро: 1/);
  mock.capacityFailure();
  await page.locator('.myboards-refresh').click();
  await expect(capacity).toContainText(/Слоты: 7 свободно.*Активных ретро: 1/);
  await expect(capacity).toContainText('обновить не удалось');
  mock.capacityFailure(false);
  mock.capacityFull();
  await page.locator('.myboards-refresh').click();
  await expect(capacity).toContainText(/Слоты: 0 свободно.*Активных ретро: 8/);
  await page.getByRole('button', { name: 'Новая доска', exact: true }).click();
  const create = page.getByRole('dialog');
  await expect(create.locator('.board-capacity-form')).toContainText('0 из 8');
  await expect(
    create.getByRole('button', { name: 'Как это считается' }),
  ).toHaveCount(0);
  await expect(create.locator('.capacity-top button')).toBeVisible();
  expect(mock.errors).toEqual([]);
});

test('compact capacity with no snapshot remains unknown instead of zero', async ({
  page,
}) => {
  const mock = await fixture(page);
  mock.capacityFailure();
  await page.goto('/myboards');
  await expect(page.locator('.board-capacity-inline')).toContainText(
    'Доступность неизвестна',
  );
  await expect(page.locator('.board-capacity-inline')).not.toContainText('0/8');
  expect(mock.errors).toEqual([]);
});

for (const width of [320, 390, 1440])
  test(`series meeting list retains server order page8 and UTC dates ${width}`, async ({
    page,
  }) => {
    const mock = await fixture(page, { historyPaged: true });
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/myboards');
    await clickControl(page, page.locator('.board-tile .series-link'));
    const history = page.getByRole('dialog', {
      name: 'Встречи серии',
      exact: true,
    });
    await expect(history.locator('.series-history-list > li')).toHaveCount(8);
    await expect(history.locator('.history-current')).toHaveCount(1);
    const titles = history.locator('.history-meeting-title');
    await expect(
      history.locator('.history-open-board').first(),
    ).toHaveAttribute('href', `/board/${parentId}`);
    for (let index = 0; index < 8; index++)
      await expect(titles.nth(index)).toContainText(`Meeting ${index + 1} `);
    const row = history.locator('.series-history-list > li').first();
    await expect(row.locator('.history-date')).toContainText('18 нояб. 2026');
    const geometry = await row.evaluate((node) => {
      const date = node.querySelector('time').getBoundingClientRect(),
        title = node
          .querySelector('.history-meeting-title')
          .getBoundingClientRect(),
        state = node
          .querySelector('.history-meeting-state')
          .getBoundingClientRect();
      return {
        titleBottom: title.bottom,
        dateTop: date.top,
        dateBottom: date.bottom,
        stateTop: state.top,
      };
    });
    expect(geometry.titleBottom).toBeLessThanOrEqual(geometry.dateTop);
    expect(geometry.dateBottom).toBeLessThanOrEqual(geometry.stateTop);
    await history
      .getByRole('button', { name: 'Следующая страница', exact: true })
      .click();
    await expect(titles.first()).toContainText('Meeting 9 ');
    await expect(history.locator('.history-current')).toHaveCount(0);
    expect(
      mock.requests.filter((r) => r.path.endsWith('/series/history')).at(-1)
        .query.page,
    ).toBe('2');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
    await page.screenshot({
      path: test.info().outputPath(`historyA-${width}.png`),
    });
    expect(mock.errors).toEqual([]);
  });

for (const width of [1440, 390, 320])
  test(`MyBoards slots strip and shared task filters; aligned meeting rows ${width}`, async ({
    page,
  }) => {
    const mock = await fixture(page, { historyPaged: true });
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/myboards');
    await page.evaluate(
      (theme) => (document.documentElement.dataset.theme = theme),
      width === 390 ? 'dark' : 'light',
    );
    await expect(page.locator('.board-capacity-inline')).toContainText(
      'Слоты: 7 свободно',
    );
    const layout = await page.locator('.myboards-page').evaluate((node) => {
      const a = node
          .querySelector('.board-capacity-inline')
          .getBoundingClientRect(),
        b = node
          .querySelector('.myboards-search-panel')
          .getBoundingClientRect();
      return {
        capacityBottom: a.bottom,
        searchTop: b.top,
        capacityWidth: a.width,
        searchWidth: b.width,
      };
    });
    expect(layout.capacityBottom).toBeLessThanOrEqual(layout.searchTop);
    expect(
      Math.abs(layout.capacityWidth - layout.searchWidth),
    ).toBeLessThanOrEqual(1);
    const panel = await openFilters(page);
    await clickControl(page, panel.getByRole('button', { name: /^Задачи:/ }));
    await page
      .getByRole('menuitemradio', { name: 'Есть незавершённые', exact: true })
      .click();
    await closeFilters(page);
    await expect(
      page.getByRole('button', { name: /^Убрать фильтр: Задачи:/ }),
    ).toBeVisible();
    await expect
      .poll(
        () =>
          mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query
            .actionItems,
      )
      .toBe('open');
    await page.getByRole('button', { name: /^Убрать фильтр: Задачи:/ }).click();
    await openFilters(page);
    await expect(
      panel.getByRole('button', { name: /^Задачи:/ }),
    ).toHaveAccessibleName('Задачи: Неважно');
    await closeFilters(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
    await page.screenshot({
      path: test.info().outputPath(`overview-${width}.png`),
      fullPage: true,
    });
    await clickControl(page, page.locator('.board-tile .series-link'));
    const history = page.getByRole('dialog', {
      name: 'Встречи серии',
      exact: true,
    });
    await expect(history.locator('.series-history-list > li')).toHaveCount(8);
    const list = history.locator('.series-history-list');
    const selected = list.locator('[aria-current="true"]');
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveCSS('border-radius', '6px');
    await expect(list).toHaveCSS('border-radius', '0px');
    const geometry = await list.evaluate((element) => {
      const row = element.querySelector('li[aria-current="true"]');
      const plain = element.querySelector('li:not([aria-current])');
      const textLeft = (item) =>
        item.querySelector('strong').getBoundingClientRect().left;
      return {
        selectedText: textLeft(row),
        plainText: textLeft(plain),
        lineHeight: getComputedStyle(plain, '::after').height,
        overflow: element.scrollWidth - element.clientWidth,
      };
    });
    expect(geometry.selectedText).toBeCloseTo(geometry.plainText, 0);
    expect(geometry.lineHeight).toBe('1px');
    expect(geometry.overflow).toBe(0);
    await page.screenshot({
      path: test.info().outputPath(`meeting-rows-${width}.png`),
    });
    expect(mock.errors).toEqual([]);
  });

for (const width of [1440, 320])
  test(`compact slots and search panels plus history header footer ${width}`, async ({
    page,
  }) => {
    const mock = await fixture(page, {
      historyPaged: true,
      longSeries: true,
      perBoardMax: 37,
    });
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/myboards');
    await page.evaluate(
      (theme) => (document.documentElement.dataset.theme = theme),
      width === 320 ? 'dark' : 'light',
    );
    const slots = page.locator('.board-capacity-inline'),
      search = page.locator('.myboards-search-panel');
    await expect(slots).toContainText(/Слоты: 7 свободно.*Активных ретро: 1/);
    await expect(page.getByRole('tooltip')).toBeHidden();
    await expect(slots).toContainText('Подключений на доску: 37');
    await expect(
      search.getByRole('button', { name: 'Доп. фильтры', exact: true }),
    ).toBeVisible();
    const state = search.getByRole('button', {
      name: 'Фаза: Любая',
      exact: true,
    });
    if (width > 760) await expect(state).toBeVisible();
    else await expect(state).toBeHidden();
    const filters = await openFilters(page);
    await expect(
      filters.getByRole('button', { name: 'Задачи: Неважно', exact: true }),
    ).toBeVisible();
    await expect(state).toBeVisible();
    await expect(
      filters.locator('.myboards-created-range [data-test=range-trigger]'),
    ).toBeVisible();
    await closeFilters(page);
    await expect(slots).toHaveCSS('border-top-style', 'solid');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
    await page.screenshot({
      path: test.info().outputPath(`slots-search-${width}.png`),
      fullPage: true,
    });
    await clickControl(page, page.locator('.board-tile .series-link'));
    const history = page.locator('.series-history-dialog');
    await expect(history.getByRole('heading', { level: 2 })).toHaveText(
      'Встречи серии',
    );
    await expect(history.locator('.series-history-name')).toHaveText(
      'S'.repeat(150),
    );
    await expect(history.locator('.series-history-list > li')).toHaveCount(8);
    const geometry = await history.evaluate((node) => {
      const title = node.querySelector('.modal-header').getBoundingClientRect(),
        list = node
          .querySelector('.series-history-list')
          .getBoundingClientRect(),
        footer = node
          .querySelector('.series-history-footer')
          .getBoundingClientRect(),
        close = node
          .querySelector('.modal-header button')
          .getBoundingClientRect();
      return {
        titleBottom: title.bottom,
        listTop: list.top,
        listBottom: list.bottom,
        footerTop: footer.top,
        closeLeft: close.left,
        closeRight: close.right,
      };
    });
    expect(geometry.titleBottom).toBeLessThanOrEqual(geometry.listTop);
    expect(geometry.listBottom).toBeLessThanOrEqual(geometry.footerTop);
    expect(geometry.closeLeft).toBeGreaterThanOrEqual(0);
    expect(geometry.closeRight).toBeLessThanOrEqual(width);
    await expect(
      history
        .locator('.series-history-heading')
        .getByRole('button', { name: 'Обновить', exact: true }),
    ).toHaveCount(1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
    await page.screenshot({
      path: test.info().outputPath(`series-header-${width}.png`),
    });
    expect(mock.errors).toEqual([]);
  });

test('grouped date range applies one calendar atomically and resynchronizes chips and reset', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(2026, 1, 1, 12) });
  const mock = await fixture(page);
  await page.goto('/myboards');
  await openFilters(page);
  const query = () =>
    mock.requests.filter((request) => request.path === '/api/boards/my').at(-1)
      .query;
  await expect(createdDateTrigger(page)).toHaveCount(1);
  await expect(
    page.locator('.myboards-search-panel input[type=date]'),
  ).toHaveCount(0);
  await openCreatedCalendar(page);
  await calendarDay(page, '2026-02-03').click();
  expect(query()).not.toHaveProperty('createdFrom');
  await applyCreatedCalendar(page);
  await expect.poll(query).toMatchObject({ createdFrom: '2026-02-03' });
  expect(query()).not.toHaveProperty('createdTo');
  await openCreatedCalendar(page);
  await calendarDay(page, '2026-02-08').click();
  await applyCreatedCalendar(page);
  await expect
    .poll(query)
    .toMatchObject({ createdFrom: '2026-02-03', createdTo: '2026-02-08' });
  await closeFilters(page);
  await page
    .getByRole('button', {
      name: 'Убрать фильтр: Создана с (UTC): 2026-02-03',
      exact: true,
    })
    .click();
  await expect.poll(query).toMatchObject({ createdFrom: '2026-02-08' });
  expect(query()).not.toHaveProperty('createdTo');
  await openFilters(page);
  await expect(createdDateTrigger(page)).toContainText('С 2026-02-08');
  await openCreatedCalendar(page);
  await expect(calendarDay(page, '2026-02-08')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await calendarDay(page, '2026-02-08').click();
  await applyCreatedCalendar(page);
  await expect
    .poll(query)
    .toMatchObject({ createdFrom: '2026-02-08', createdTo: '2026-02-08' });
  await clickControl(
    page,
    page
      .locator('.myboards-action-item-filter')
      .getByRole('button', { name: 'Задачи: Неважно', exact: true }),
  );
  await page
    .getByRole('menuitemradio', { name: 'Есть задачи', exact: true })
    .click();
  await clickControl(
    page,
    page.getByRole('button', { name: 'Фаза: Любая', exact: true }),
  );
  await page
    .getByRole('menuitemradio', { name: 'Завершено', exact: true })
    .click();
  await expect.poll(query).toMatchObject({
    actionItems: 'any',
    phase: 'closed',
    createdFrom: '2026-02-08',
    createdTo: '2026-02-08',
  });
  await openCreatedCalendar(page);
  await calendarDay(page, '2026-02-08').click();
  expect(query()).toMatchObject({ createdTo: '2026-02-08' });
  await applyCreatedCalendar(page);
  await expect.poll(query).toEqual({
    view: 'all',
    page: '1',
    actionItems: 'any',
    createdFrom: '2026-02-08',
    phase: 'closed',
  });
  await page
    .locator('.myboards-filter-chips')
    .getByRole('button', { name: 'Сбросить фильтры', exact: true })
    .click();
  await expect(createdDateTrigger(page)).toHaveText('Дата (UTC): Все даты');
  await expect(createdDateTrigger(page)).toHaveAccessibleName(
    'Дата создания (UTC): Все даты',
  );
  await expect
    .poll(query)
    .toEqual({ view: 'all', page: '1', actionItems: 'all' });
  await openCreatedCalendar(page);
  await expect(
    page.locator('.date-range-popup [role="gridcell"][aria-selected="true"]'),
  ).toHaveCount(0);
  await page.locator('.date-range-popup [data-test="cancel-range"]').click();
  expect(mock.errors).toEqual([]);
});

test('history constant title and separate series name avoid cached metadata while waiting or without series', async ({
  page,
}) => {
  const mock = await fixture(page, { longSeries: true });
  mock.holdHistory();
  await page.goto('/myboards');
  await clickControl(page, page.locator('.board-tile .series-link'));
  const history = page.locator('.series-history-dialog');
  await expect(history.getByRole('heading', { level: 2 })).toHaveText(
    'Встречи серии',
  );
  await expect(history.getByRole('heading', { level: 2 })).not.toContainText(
    'Platform',
  );
  await expect(history.locator('.series-history-name')).toHaveCount(0);
  mock.releaseHistory();
  await expect(history.getByRole('heading', { level: 2 })).toHaveText(
    'Встречи серии',
  );
  await expect(history.locator('.series-history-name')).toHaveText(
    'S'.repeat(150),
  );
  mock.historyNoSeries();
  await history
    .locator('.series-history-heading')
    .getByRole('button', { name: 'Обновить', exact: true })
    .click();
  await expect(history.getByRole('heading', { level: 2 })).toHaveText(
    'Встречи серии',
  );
  await expect(history.locator('.series-history-name')).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

for (const role of ['owner', 'moderator']) {
  test(`closed board rename in My Boards respects ${role} role`, async ({
    page,
  }) => {
    const mock = await fixture(page, { role });
    await page.setViewportSize({
      width: role === 'owner' ? 390 : 1440,
      height: 900,
    });
    await page.goto('/myboards');
    const board = page.locator('.board-tile').first();
    const actions = board.getByRole('button', {
      name: 'Действия',
      exact: true,
    });
    await actions.click();
    const rename = page.getByRole('menuitem', {
      name: 'Переименовать',
      exact: true,
    });
    if (role === 'moderator') {
      await expect(
        page.getByRole('menuitem', { name: 'Продолжить серию' }),
      ).toBeVisible();
      await expect(rename).toHaveCount(0);
      return;
    }
    await rename.click();
    const dialog = page.getByRole('dialog', {
      name: 'Переименовать ретроспективу',
    });
    const name = dialog.getByRole('textbox', { name: 'Название', exact: true });
    const save = dialog.getByRole('button', { name: 'Сохранить', exact: true });
    await expect(name).toHaveValue('Latest meeting');
    await expect(save).toBeDisabled();
    await name.fill('   ');
    await expect(save).toBeDisabled();
    const title = 'Ретроспектива команды';
    await name.fill(title);
    const patch = page.waitForRequest(
      (request) =>
        request.method() === 'PATCH' &&
        request.url().endsWith(`/api/boards/${parentId}/name`),
    );
    await save.click();
    expect((await patch).postDataJSON()).toEqual({ name: title });
    await expect(dialog).toHaveCount(0);
    await expect(board.getByRole('link', { name: title })).toHaveAttribute(
      'href',
      `/board/${parentId}`,
    );
    await board.locator('.series-link').click();
    const history = page.getByRole('dialog', { name: 'Встречи серии' });
    await expect(history.locator('.series-history-name')).toHaveText(
      'Platform',
    );
    await expect(history.getByText(title, { exact: true })).toBeVisible();
    expect(mock.errors).toEqual([]);
  });
}

for (const width of [320, 390, 1440])
  test(`unified list current roles, server page size12 and role AND filter ${width}`, async ({
    page,
  }) => {
    const mock = await fixture(page, { paged: true });
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/myboards');
    const group = page.locator('.board-section');
    await expect(group).toHaveCount(1);
    await expect(page.locator('.myboards-title-row')).toContainText(
      'Мои доски',
    );
    await expect(group.getByRole('heading', { level: 2 })).toHaveCount(0);
    await expect(group.locator('.board-tile')).toHaveCount(12);
    await expect(group.locator('.board-tile-role')).toHaveText(
      Array.from({ length: 3 }, () => [
        'Владелец',
        'Модератор',
        'Участник',
        'Наблюдатель',
      ]).flat(),
    );
    const pager = page.locator('.myboards-pagination');
    await pager
      .getByRole('button', { name: 'Следующая страница', exact: true })
      .click();
    await expect(pager.getByRole('spinbutton')).toHaveValue('2');
    await expect(pager.locator('.pagination-position')).toHaveText('/ 2');
    await page.getByLabel('Название доски', { exact: true }).fill('Meeting');
    await expect
      .poll(
        () =>
          mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query,
      )
      .toMatchObject({ view: 'all', page: '1', q: 'Meeting' });
    const filters = await openFilters(page);
    await clickControl(
      page,
      filters.getByRole('button', { name: 'Роль: Любая', exact: true }),
    );
    await page
      .getByRole('menuitemradio', { name: 'Модератор', exact: true })
      .click();
    await clickControl(
      page,
      filters.getByRole('button', {
        name: 'Фаза: Любая',
        exact: true,
      }),
    );
    await page
      .getByRole('menuitemradio', { name: 'Завершено', exact: true })
      .click();
    await expect
      .poll(
        () =>
          mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query,
      )
      .toMatchObject({
        view: 'all',
        page: '1',
        q: 'Meeting',
        role: 'moderator',
        phase: 'closed',
      });
    await closeFilters(page);
    await expect(group.locator('.board-tile')).toHaveCount(1);
    await expect(group.locator('.board-tile-role')).toHaveText(['Модератор']);
    await page
      .getByRole('button', {
        name: 'Убрать фильтр: Роль: Модератор',
        exact: true,
      })
      .click();
    await expect
      .poll(
        () =>
          mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query,
      )
      .toEqual({
        view: 'all',
        page: '1',
        actionItems: 'all',
        q: 'Meeting',
        phase: 'closed',
      });
    await expect(group.locator('.board-tile')).toHaveCount(3);
    await page
      .getByRole('button', { name: 'Сбросить фильтры', exact: true })
      .click();
    await expect
      .poll(
        () =>
          mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query,
      )
      .toEqual({ view: 'all', page: '1', actionItems: 'all' });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBe(0);
    await page.screenshot({
      path: test.info().outputPath(`unified-boards-${width}.png`),
      fullPage: true,
    });
    expect(mock.errors).toEqual([]);
  });

test.describe('narrow touch sorting', () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 900 } });

  test('keeps the selected sort order on one readable line', async ({
    page,
  }) => {
    await fixture(page, { paged: true });
    await page.goto('/myboards');
    const sort = page.getByRole('button', {
      name: 'Сортировка: Сначала новые',
    });
    await clickControl(page, sort);
    await page
      .getByRole('menuitemradio', { name: 'Сначала старые', exact: true })
      .click();
    const label = page
      .getByRole('button', { name: 'Сортировка: Сначала старые' })
      .locator('.choice-label');
    await expect(label).toBeVisible();
    await expect(label).toHaveCSS('white-space', 'nowrap');
    await expect
      .poll(() =>
        label.evaluate((element) => element.scrollWidth - element.clientWidth),
      )
      .toBeLessThanOrEqual(1);
  });
});

for (const width of [320, 1440])
  test(`MyBoards phase, oldest sort and Enter navigation preserve AND filters and server clamp ${width}`, async ({
    page,
  }) => {
    const mock = await fixture(page, {
      paged: true,
      totalBoards: 637,
      ownItem: true,
    });
    await page.setViewportSize({ width, height: 950 });
    await page.goto('/myboards');
    const group = page.locator('.board-section'),
      query = () =>
        mock.requests.filter((r) => r.path === '/api/boards/my').at(-1).query;
    await expect(group.locator('.board-tile')).toHaveCount(12);
    const counter = page.locator('.myboards-title-row .count');
    await expect(counter).toHaveText('637');
    if (width === 320) {
      const filters = page.locator('.myboards-filters-trigger');
      const search = page.getByRole('searchbox');
      const sort = page.locator('.myboards-sort button');
      const [searchBox, sortBox, filtersBox] = await Promise.all([
        search.boundingBox(),
        sort.boundingBox(),
        filters.boundingBox(),
      ]);
      expect(sortBox.width).toBeCloseTo(searchBox.width, 0);
      expect(sortBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
      expect(filtersBox.y).toBeGreaterThanOrEqual(sortBox.y + sortBox.height);
      await search.focus();
      await page.keyboard.press('Tab');
      await expect(sort).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(filters).toBeFocused();
      await filters.press('Enter');
      await expect(filters).toHaveAttribute('aria-expanded', 'true');
      for (const name of [/^Роль:/, /^Фаза:/, /^Задачи:/]) {
        await page.keyboard.press('Tab');
        await expect(
          page.locator('.myboards-search-panel').getByRole('button', { name }),
        ).toBeFocused();
      }
    }
    await clickControl(page, page.locator('.myboards-sort button'));
    await page
      .getByRole('menuitemradio', { name: 'Сначала старые', exact: true })
      .click();
    await expect(group.locator('.board-tile-title').first()).toHaveText(
      'Meeting 637',
    );
    const panel = await openFilters(page);
    await page.getByLabel('Название доски', { exact: true }).fill('Meeting');
    await clickControl(page, panel.getByRole('button', { name: /^Роль:/ }));
    await page
      .getByRole('menuitemradio', { name: 'Участник', exact: true })
      .click();
    await clickControl(page, panel.getByRole('button', { name: /^Фаза:/ }));
    await page
      .getByRole('menuitemradio', { name: 'Обсуждение', exact: true })
      .click();
    await clickControl(page, panel.getByRole('button', { name: /^Задачи:/ }));
    await page
      .getByRole('menuitemradio', { name: 'Есть задачи', exact: true })
      .click();
    await clickControl(page, panel.getByRole('button', { name: /^Серия:/ }));
    await page
      .getByRole('menuitemradio', {
        name: `Platform · ${seriesId}`,
        exact: true,
      })
      .click();
    const expected = {
      view: 'all',
      page: '1',
      actionItems: 'any',
      q: 'Meeting',
      role: 'participant',
      phase: 'discussion',
      series: seriesId,
      sort: 'oldest',
    };
    await expect.poll(query).toEqual(expected);
    await closeFilters(page);
    await expect(counter).toHaveText('Найдено 31');
    await expect(group.locator('.board-tile')).toHaveCount(12);
    await expect(group.locator('.board-tile-title').first()).toHaveText(
      'Meeting 619',
    );
    const pager = page.locator('.myboards-pagination');
    const jump = pager.getByRole('spinbutton', {
      name: 'Страница',
      exact: true,
    });
    const [previousBox, pageBox, nextBox] = await Promise.all([
      pager.getByRole('button', { name: 'Предыдущая страница' }).boundingBox(),
      jump.boundingBox(),
      pager.getByRole('button', { name: 'Следующая страница' }).boundingBox(),
    ]);
    for (const arrow of [previousBox, nextBox]) {
      expect(arrow.height).toBeCloseTo(pageBox.height, 1);
      expect(arrow.y).toBeCloseTo(pageBox.y, 1);
    }
    expect(pageBox.x).toBeGreaterThan(previousBox.x + previousBox.width);
    expect(nextBox.x).toBeGreaterThan(pageBox.x + pageBox.width);
    await jump.fill('2');
    await jump.press('Enter');
    await expect.poll(query).toEqual({ ...expected, page: '2' });
    await expect(pager.locator('.pagination-position')).toHaveText('/ 3');
    await expect(jump).toHaveValue('2');
    await jump.fill('999');
    await jump.press('Enter');
    await expect.poll(query).toEqual({ ...expected, page: '999' });
    await expect(jump).toHaveValue('3');
    await expect(group.locator('.board-tile')).toHaveCount(7);
    await page.locator('.myboards-refresh').click();
    await expect.poll(query).toEqual({ ...expected, page: '3' });
    await page
      .getByRole('button', { name: 'Сбросить фильтры', exact: true })
      .click();
    await expect
      .poll(query)
      .toEqual({ view: 'all', page: '1', actionItems: 'all', sort: 'oldest' });
    await expect(pager.locator('.pagination-position')).toHaveText('/ 54');
    await expect(jump).toHaveValue('1');
    await expect(group.locator('.board-tile-title').first()).toHaveText(
      'Meeting 637',
    );
    await expect(counter).toHaveText('637');
    await clickControl(page, page.locator('.myboards-sort button'));
    await page
      .getByRole('menuitemradio', { name: 'Сначала новые', exact: true })
      .click();
    await expect
      .poll(query)
      .toEqual({ view: 'all', page: '1', actionItems: 'all' });
    await expect(group.locator('.board-tile-title').first()).toHaveText(
      'Meeting 1',
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(mock.errors).toEqual([]);
  });

for (const width of [320, 1440])
  for (const language of ['ru', 'en'])
    test(`polished metadata reserves users/cards/date/tasks and inline filter labels ${width} ${language}`, async ({
      page,
    }) => {
      await page.addInitScript(
        (language) => (document.cookie = `lang=${language}; path=/`),
        language,
      );
      await page.setViewportSize({ width, height: 950 });
      const mock = await fixture(page, {
        mixed: true,
        ownItem: false,
        membersCount: '123456',
        longCounts: true,
      });
      await page.goto('/myboards');
      const tiles = page.locator('.board-tile');
      await expect(tiles).toHaveCount(3);
      const slots = await tiles
        .locator('.tile-meta')
        .evaluateAll((nodes) =>
          nodes.map((node) =>
            [...node.children].map((child) => child.className),
          ),
        );
      for (const row of slots)
        expect(row).toEqual([
          'tile-meta-slot tile-meta-members',
          'tile-meta-slot tile-meta-cards',
          'tile-meta-slot tile-meta-date',
          'tile-meta-slot tile-meta-tasks',
        ]);
      await expect(
        tiles.first().locator('.tile-meta-members'),
      ).toHaveAccessibleName(
        `${language === 'ru' ? 'Участники' : 'Members'}: 123456`,
      );
      await expect(tiles.locator('.tile-meta-members > svg')).toHaveCount(3);
      await expect(tiles.locator('.board-tile-role > svg')).toHaveCount(3);
      await expect(tiles.first().locator('.tile-meta-date time')).toHaveText(
        language === 'ru' ? '18.11.2026' : '11/18/2026',
      );
      await expect(tiles.first().locator('.series-link')).toBeVisible();
      await expect(tiles.first().locator('.board-item-summary')).toHaveCount(0);
      await expect(tiles.first().locator('.tile-meta-tasks')).toBeVisible();
      await expect(tiles.nth(1).locator('.tile-meta-cards')).toContainText(
        '5000',
      );
      await expect(tiles.nth(1).locator('.board-item-summary')).toHaveText(
        '1234/5000',
      );
      for (let index = 0; index < 3; index++) {
        await expect(
          tiles.nth(index).locator('.tile-meta-members > span'),
        ).toHaveText('123456');
        await expect(
          tiles.nth(index).locator('.tile-meta-cards > span'),
        ).toHaveText(index === 1 ? '5000' : '0');
      }
      await expect(tiles.last().locator('.board-item-summary')).toHaveText(
        '2/5',
      );
      const geometry = await tiles.locator('.tile-meta').evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = (element) => {
            const { x, y, right, bottom, width, height } =
              element.getBoundingClientRect();
            return { x, y, right, bottom, width, height };
          };
          return {
            card: rect(node.closest('.board-tile')),
            meta: rect(node),
            overflow: node.scrollWidth > node.clientWidth + 1,
            slots: [...node.children].map((child) => {
              const content = child.querySelector('span, time');
              const range = document.createRange();
              if (content) range.selectNodeContents(content);
              return {
                box: rect(child),
                overflow:
                  child.scrollWidth > child.clientWidth + 1 ||
                  child.scrollHeight > child.clientHeight + 1,
                content: content
                  ? {
                      fontSize: parseFloat(getComputedStyle(content).fontSize),
                      lines: [...range.getClientRects()].map((line) => ({
                        x: line.x,
                        y: line.y,
                        right: line.right,
                        bottom: line.bottom,
                        width: line.width,
                        height: line.height,
                      })),
                    }
                  : null,
              };
            }),
          };
        }),
      );
      const expectContained = (inner, outer) => {
        expect(inner.width).toBeGreaterThan(0);
        expect(inner.height).toBeGreaterThan(0);
        expect(inner.x).toBeGreaterThanOrEqual(outer.x - 1);
        expect(inner.right).toBeLessThanOrEqual(outer.right + 1);
        expect(inner.y).toBeGreaterThanOrEqual(outer.y - 1);
        expect(inner.bottom).toBeLessThanOrEqual(outer.bottom + 1);
      };
      for (const row of geometry) {
        expect(row.overflow).toBe(false);
        expectContained(row.meta, row.card);
        expect(row.slots).toHaveLength(4);
        for (const cell of row.slots) {
          expect(cell.overflow).toBe(false);
          expectContained(cell.box, row.meta);
          if (cell.content) {
            expect(cell.content.fontSize).toBeGreaterThanOrEqual(12);
            expect(cell.content.lines.length).toBeGreaterThan(0);
            for (const line of cell.content.lines)
              expectContained(line, cell.box);
          }
        }
        // Extreme counts may wrap to another flex row. Their slots must remain
        // separate and readable instead of matching other tiles' track widths.
        for (let index = 0; index < row.slots.length; index++)
          for (let other = index + 1; other < row.slots.length; other++) {
            const first = row.slots[index].box;
            const second = row.slots[other].box;
            const overlapX =
              Math.min(first.right, second.right) - Math.max(first.x, second.x);
            const overlapY =
              Math.min(first.bottom, second.bottom) -
              Math.max(first.y, second.y);
            expect(overlapX <= 1 || overlapY <= 1).toBe(true);
          }
      }
      expect(geometry[0].slots[3].content).toBeNull();
      expect(geometry[0].slots[3].box.width).toBeGreaterThanOrEqual(44);
      await openFilters(page);
      await expect(
        page.locator('.myboards-search-panel .form-field > span'),
      ).toHaveCount(0);
      await expect(page.locator('.myboards-sort > span')).toHaveCount(0);
      await expect(page.getByRole('searchbox')).toHaveAttribute(
        'placeholder',
        language === 'ru' ? 'Поиск досок' : 'Search boards',
      );
      await expect(
        page.getByRole('button', {
          name: language === 'ru' ? 'Роль: Любая' : 'Role: Any',
          exact: true,
        }),
      ).toContainText(language === 'ru' ? 'Роль: Любая' : 'Role: Any');
      await expect(createdDateTrigger(page)).toHaveText(
        language === 'ru' ? 'Дата (UTC): Все даты' : 'Created (UTC): All dates',
      );
      await expect(createdDateTrigger(page)).toHaveAccessibleName(
        language === 'ru'
          ? 'Дата создания (UTC): Все даты'
          : 'Created date (UTC): All dates',
      );
      const phase = page.getByRole('button', {
        name: language === 'ru' ? 'Фаза: Любая' : 'Phase: Any',
        exact: true,
      });
      await clickControl(page, phase);
      const phaseMenu = page.getByRole('menu', {
        name: language === 'ru' ? 'Фаза: Любая' : 'Phase: Any',
        exact: true,
      });
      await expect(phaseMenu.getByRole('menuitemradio')).toHaveText(
        language === 'ru'
          ? [
              'Любая',
              'Подготовка',
              'Сбор идей',
              'Голосование',
              'Обсуждение',
              'Завершено',
            ]
          : [
              'Any',
              'Preparation',
              'Brainstorm',
              'Voting',
              'Discussion',
              'Closed',
            ],
      );
      await expect(
        phaseMenu.getByRole('menuitemradio', {
          name: language === 'ru' ? 'Открытые' : 'Open',
          exact: true,
        }),
      ).toHaveCount(0);
      await page.keyboard.press('Escape');
      const prefixes = page.locator(
        '.myboards-search-panel .choice-trigger > span > strong, .myboards-sort .choice-trigger > span > strong, .date-range-trigger > span strong',
      );
      await expect(prefixes).toHaveCount(6);
      for (const prefix of await prefixes.all()) {
        await expect(prefix).toHaveCSS('font-weight', '700');
        await expect(prefix.locator('..')).toHaveCSS('font-weight', '400');
      }
      await expect(tiles.first().locator('.tile-meta-members')).toHaveAttribute(
        'title',
        `${language === 'ru' ? 'Участники' : 'Members'}: 123456`,
      );
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      // Cover both captions at the existing metadata viewports, including 390px.
      for (const sortWidth of width === 320 ? [320, 390] : [1440]) {
        await page.setViewportSize({ width: sortWidth, height: 950 });
        for (const order of ['oldest', 'newest']) {
          const label =
            language === 'ru'
              ? order === 'oldest'
                ? 'Сначала старые'
                : 'Сначала новые'
              : order === 'oldest'
                ? 'Oldest first'
                : 'Newest first';
          await clickControl(page, page.locator('.myboards-sort button'));
          await page
            .getByRole('menuitemradio', { name: label, exact: true })
            .click();
          await expect(page.locator('.myboards-sort button')).toContainText(
            label,
          );
          await expect(page.locator('.myboards-refresh')).toBeEnabled();
          expect(
            await page
              .locator('.myboards-sort .choice-trigger > span')
              .evaluate(
                (element) => element.scrollWidth <= element.clientWidth,
              ),
          ).toBe(true);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
        }
      }
      await page.setViewportSize({ width, height: 950 });
      await page.screenshot({
        path: test.info().outputPath(`metadata-${width}-${language}.png`),
        fullPage: true,
      });
      expect(mock.errors).toEqual([]);
    });

test('workspace controls, badges and surfaces inherit their own visual tokens', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/myboards');
  const board = page.locator('.board-tile').first();
  await expect(board).toBeVisible();
  const background = await board.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  await page.evaluate(() => {
    const root = document.documentElement;
    for (const [token, value] of Object.entries({
      'radius-control': '17px',
      'radius-panel': '23px',
      'radius-badge': '9px',
      'control-gap': '13px',
      'action-height': '48px',
      'space-3': '15px',
      'space-6': '28px',
    }))
      root.style.setProperty(`--${token}`, value);
  });
  const create = page.getByRole('button', { name: 'Новая доска' });
  await expect(create).toHaveCSS('min-height', '48px');
  await expect(create).toHaveCSS('border-top-left-radius', '17px');
  await expect(page.getByRole('searchbox')).toHaveCSS(
    'border-top-left-radius',
    '17px',
  );
  await expect(board).toHaveCSS('border-top-left-radius', '23px');
  await expect(board).toHaveCSS('background-color', background);
  await expect(board.locator('.phase-label')).toHaveCSS(
    'border-top-left-radius',
    '9px',
  );
  await expect(page.locator('.workspace-title-row')).toHaveCSS(
    'column-gap',
    '15px',
  );
  const sort = page.getByRole('button', { name: /^Сортировка:/ });
  await expect(sort).toHaveCSS('border-top-left-radius', '17px');
  await expect(sort).toHaveCSS('column-gap', '13px');
  await clickControl(page, sort);
  const menu = page.getByRole('menu');
  await expect(menu).toHaveCSS('border-top-left-radius', '23px');
  await expect(menu.getByRole('menuitemradio').first()).toHaveCSS(
    'border-top-left-radius',
    '17px',
  );
  await page.keyboard.press('Escape');
  await create.click();
  const dialog = page.getByRole('dialog', { name: 'Новая доска' });
  await expect(dialog).toHaveCSS('border-top-left-radius', '23px');
  await expect(dialog).toHaveCSS('padding-top', '28px');
  await expect(dialog.locator('.form-stack')).toHaveCSS('gap', '15px');
  await expect(dialog.getByRole('button', { name: 'Отмена' })).toHaveCSS(
    'min-height',
    '48px',
  );
  expect(mock.errors).toEqual([]);
});

test('legacy summary with no members count shows unknown and never invents zero', async ({
  page,
}) => {
  const mock = await fixture(page, { legacyMembers: true, ownItem: false });
  await page.goto('/myboards');
  await expect(page.locator('.tile-meta-members')).toHaveAccessibleName(
    'Участники: —',
  );
  await expect(page.locator('.tile-meta-members')).toHaveText('—');
  await expect(page.locator('.tile-meta-tasks')).toHaveCount(1);
  await expect(page.locator('.tile-meta-tasks button')).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

for (const language of ['ru', 'en'])
  test(`tile badges and three status icons share one row in ${language}`, async ({
    page,
  }) => {
    await page.addInitScript((lang) => {
      document.cookie = `lang=${lang}; path=/`;
    }, language);
    const mock = await fixture(page, { statusCombinations: true });
    await page.goto('/myboards');
    const headers = page.locator('.board-tile .tile-top-row');
    await expect(headers).toHaveCount(8);
    await expect(page.locator('.myboards-title-row .count')).toHaveText('8');
    const refreshLabel = page.locator('.myboards-refresh > span');
    await expect(refreshLabel).toHaveText(
      language === 'ru' ? 'Обновить' : 'Refresh',
    );
    for (const width of [320, 390, 430, 760, 761, 1149, 1150, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(refreshLabel).toBeVisible();
      const buttons = await page
        .locator('.myboards-heading-actions > .button')
        .evaluateAll((nodes) =>
          nodes.map((node) => {
            const { width, height } = node.getBoundingClientRect();
            return { width, height };
          }),
        );
      expect(buttons).toHaveLength(2);
      expect(buttons[0].height).toBe(buttons[1].height);
      if (width <= 760)
        expect(buttons[0].width).toBeCloseTo(buttons[1].width, 0);
      const geometry = await headers.evaluateAll((nodes) =>
        nodes.map((row) => {
          const bounds = row.getBoundingClientRect();
          const items = [
            ...row.querySelectorAll('.tile-badges > *, .tile-status-icons > *'),
          ];
          const label = row.querySelector('.tile-role-label');
          return {
            icons: items.length - 2,
            anchors: items.map((item) => {
              const rect = item.getBoundingClientRect();
              return {
                left: rect.left,
                right: rect.right,
                center: (rect.top + rect.bottom) / 2,
              };
            }),
            left: bounds.left,
            right: bounds.right,
            clipped: label.scrollWidth > label.clientWidth + 1,
          };
        }),
      );
      expect(geometry.map(({ icons }) => icons)).toEqual([
        0, 1, 1, 2, 1, 2, 2, 3,
      ]);
      for (const row of geometry) {
        expect(row.clipped, `role label at ${width}px`).toBe(false);
        for (const [index, item] of row.anchors.entries()) {
          expect(
            Math.abs(item.center - row.anchors[0].center),
          ).toBeLessThanOrEqual(1);
          expect(item.left).toBeGreaterThanOrEqual(
            (row.anchors[index - 1]?.right ?? row.left) - 1,
          );
          expect(item.right).toBeLessThanOrEqual(row.right + 1);
        }
      }
    }
    expect(mock.errors).toEqual([]);
  });

test('task groups share one window selection and keep one dirty confirmation for the latest request', async ({
  page,
}) => {
  const mock = await fixture(page, { multiple: true, grouped: true });
  await page.goto('/myboards');
  const past = await actionItems(page, 3),
    current = page.locator('.current-action-items');
  const groups = past.locator('.inherited-source-group');
  await expect(groups).toHaveCount(2);
  await expect(groups.locator('.inherited-source h4')).toHaveText([
    'First meeting',
    'Other past meeting',
  ]);
  await expect(groups.first().locator('.action-item-row')).toHaveCount(2);
  await expect(groups.last().locator('.action-item-row')).toHaveCount(1);
  await expect(current.locator('.action-items-columns > span')).toHaveText([
    'Задача',
    'Статус',
    'Ответственный',
    'Срок',
  ]);
  await expect(past.locator('.action-items-columns')).toHaveCount(0);
  const frames = await page
    .locator('.action-items-dialog .action-item-group')
    .evaluateAll((groups) =>
      groups.map((group) => {
        const frame = getComputedStyle(group);
        const heading = group.querySelector('.action-item-group-heading');
        return [
          frame.borderTop,
          frame.borderRadius,
          frame.padding,
          Math.round(heading.getBoundingClientRect().height),
          getComputedStyle(heading).backgroundColor,
        ];
      }),
    );
  expect(frames).toHaveLength(3);
  expect(frames[0][0]).toMatch(/^1px solid/);
  for (const frame of frames) expect(frame).toEqual(frames[0]);
  const rowHeights = await page
    .locator('.action-items-dialog .action-item-group .action-item-row')
    .evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().height),
    );
  expect(rowHeights.length).toBeGreaterThan(1);
  for (const height of rowHeights) expect(height).toBe(44);
  await current.locator('.action-item-row').first().click();
  await expect(current.locator('.action-item-detail')).toBeVisible();
  const first = groups.first().locator('.action-item-row').first(),
    other = groups.last().locator('.action-item-row');
  await first.click();
  await expect(past.locator('.action-item-detail')).toBeVisible();
  await other.click();
  await expect(past.locator('.action-item-detail')).toContainText(
    'Other board detail',
  );
  await expect(
    past.locator('.action-item-row[aria-expanded=true]'),
  ).toHaveCount(1);
  await expect(current.locator('.action-item-detail')).toHaveCount(0);
  await expect(
    past.locator('.action-item-meta, .action-item-source'),
  ).toHaveCount(0);
  await first.click();
  await past
    .getByRole('button', { name: 'Редактировать задачу', exact: true })
    .click();
  await taskEditor(page)
    .getByLabel('Заголовок', { exact: true })
    .fill('Unsaved across groups');
  await other.evaluate((node) => node.click());
  await expect(taskDiscard(page)).toBeVisible();
  await taskDiscard(page)
    .getByRole('button', { name: 'Продолжить редактирование', exact: true })
    .click();
  await expect(
    taskEditor(page).getByLabel('Заголовок', { exact: true }),
  ).toHaveValue('Unsaved across groups');
  await expect(other).toHaveAttribute('aria-expanded', 'false');
  await expect(current.locator('.action-item-detail')).toHaveCount(0);
  // A current request starts the one guard. A later source-group click is
  // the latest explicit intent; Confirm must not briefly reopen current.
  await current
    .locator('.action-item-row')
    .first()
    .evaluate((node) => node.click());
  await expect(taskDiscard(page)).toBeVisible();
  await other.evaluate((node) => node.click());
  await expect(taskDiscard(page)).toHaveCount(1);
  await taskDiscard(page)
    .getByRole('button', { name: 'Не сохранять', exact: true })
    .click();
  await expect(past.locator('.action-item-detail')).toContainText(
    'Other board detail',
  );
  await expect(current.locator('.action-item-detail')).toHaveCount(0);
  await expect(
    page.locator(
      'dialog.action-items-dialog .action-item-row[aria-expanded="true"]',
    ),
  ).toHaveCount(1);
  expect(mock.commands).toHaveLength(0);
  expect(mock.errors).toEqual([]);
});

test('verified source rows survive stale and failed aggregate reads through collapse and clear on known denial', async ({
  page,
}) => {
  const mock = await fixture(page);
  try {
    await page.goto('/myboards');
    const past = await actionItems(page),
      row = past.locator('.inherited-item-list > li > .action-item-row');
    await row.click();
    await expect(past.locator('.action-item-detail')).toBeVisible();
    mock.freezeInherited();
    mock.holdInherited();
    await clickControl(page, past.getByRole('button', { name: /^Статус:/ }));
    await page
      .getByRole('menuitemradio', { name: 'В работе', exact: true })
      .click();
    const status = row.locator('.action-item-status');
    await expect(status).toHaveText('В работе');
    await expect(status).toHaveAttribute('data-tone', 'in_progress');
    await expect(status).toHaveCSS('color', 'rgb(118, 88, 24)');
    await expect.poll(mock.heldInherited).toBeGreaterThan(0);
    await past
      .getByRole('button', { name: 'Редактировать задачу', exact: true })
      .click();
    await taskEditor(page)
      .getByLabel('Заголовок', { exact: true })
      .fill('Fresh source row');
    await clickControl(
      page,
      taskEditor(page).getByRole('button', { name: /^Ответственный:/ }),
    );
    await page
      .getByRole('menuitemradio', { name: 'Не назначен', exact: true })
      .click();
    await page.locator('.action-item-form .date-range-trigger').click();
    await page.locator('.date-range-popup [data-date="2099-12-30"]').click();
    await page.locator('.date-range-popup [data-test="apply-range"]').click();
    await taskEditor(page)
      .getByRole('button', { name: 'Сохранить', exact: true })
      .click();
    await expect(taskEditor(page)).toHaveCount(0);
    await expect(row).toContainText('Fresh source row');
    await expect(row).toContainText('Не назначен');
    await expect(row.locator('time')).toHaveAttribute('datetime', '2099-12-30');
    mock.releaseInherited();
    await expect(row).toBeEnabled();
    await row.click();
    await expect(past.locator('.action-item-detail')).toHaveCount(0);
    await expect(row).toContainText('Fresh source row');
    mock.failInherited();
    await page
      .locator('.current-action-items')
      .getByRole('button', { name: 'Обновить задачи', exact: true })
      .click();
    await expect(past.locator('.action-item-notice')).toBeVisible();
    await expect(row).toContainText('Fresh source row');
    await row.click();
    await expect(past.locator('.action-item-detail')).toBeVisible();
    await expect(row).toContainText('Fresh source row');
    await expect(row.locator('time')).toHaveAttribute('datetime', '2099-12-30');
    mock.failInherited(false);
    mock.holdInherited();
    await page
      .locator('.current-action-items')
      .getByRole('button', { name: 'Обновить задачи', exact: true })
      .click();
    await expect.poll(mock.heldInherited).toBeGreaterThan(0);
    mock.denySource();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(past.locator('.inherited-source-group')).toHaveCount(0);
    mock.releaseInherited();
    await expect(past.locator('.inherited-source-group')).toHaveCount(0);
    await expect(past).toHaveCount(0);
    await expect(page.getByRole('dialog')).not.toContainText(
      'Fresh source row',
    );
    await expect(page.getByRole('dialog')).not.toContainText('Old obligation');
    expect(
      mock.commands.slice(0, 2).map((command) => command.expectedVersion),
    ).toEqual(['1', '2']);
    expect(mock.errors).toEqual([]);
  } finally {
    mock.releaseInherited();
  }
});
