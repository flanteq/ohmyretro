import { test, expect } from '@playwright/test';
import { aiFixture, aiActor, aiBoard } from './r16-ai-summary-fixture';
import { parseSocketPacket } from './r3-helpers';

test.use({ trace: 'off' });
const otherBoard = '99999999-9999-4999-8999-999999999999';
const child = '88888888-8888-4888-8888-888888888888';
const nextLabel = 'Следующее ретро серии';

// Real compiled Board with isolated HTTP and Engine.IO fixtures, no live data.
async function seriesFixture(page, options = {}) {
  const mock = await aiFixture(page, { enabled: false, ...options });
  const connections = new Map(),
    held = [],
    reads = [];
  let active,
    phase = 'closed',
    revision = 0,
    hold = false,
    outcome = 'child';
  function send(packet, connection = active) {
    connection.packets.push(packet);
    connection.waiters.splice(0).forEach((resolve) => resolve());
  }
  function boardState(connection) {
    return {
      ...connection.join,
      boardProtocol: 'anonymous-v3',
      epoch: 'series-stability-epoch',
      subscriptionId: 'series-stability-subscription',
      revision,
      board: {
        id: connection.join.boardId,
        name: 'Synthetic series meeting',
        phase,
        isGuest: false,
        anonymous: false,
        hide_ideas: false,
        hide_votes: false,
        max_likes: 5,
        series: {
          id: '77777777-7777-4777-8777-777777777777',
          name: 'Synthetic series',
        },
        continuation: { canContinue: false },
        actionItemCapabilities: { canCreate: true },
      },
      columns: [{ id: 'ideas', name: 'Ideas', style: 'mint' }],
      cards: [],
      comments: [],
      edits: [],
      ownEdit: null,
      icebreakers: [],
      actionItems: [],
      users: [
        {
          id: aiActor,
          name: 'Synthetic owner',
          role: 'owner',
          status: 'online',
        },
      ],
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
      today: '2026-11-27',
      timeZone: 'UTC',
      serverTime: Date.now(),
    };
  }
  function changePhase(value) {
    phase = value;
    revision++;
    send(
      '42' +
        JSON.stringify([
          'board:event',
          {
            boardId: active.join.boardId,
            epoch: 'series-stability-epoch',
            subscriptionId: 'series-stability-subscription',
            joinRequestId: active.join.joinRequestId,
            revision,
            changes: [{ event: 'state:board:phase', payload: { phase } }],
          },
        ]),
    );
  }
  await page.route('**/socket.io/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    let body = 'ok';
    if (request.method() === 'POST') {
      const connection = connections.get(url.searchParams.get('sid'));
      for (const raw of (request.postData() || '').split('\x1e')) {
        if (raw.startsWith('40'))
          send('40' + JSON.stringify({ sid: 'series-socket' }), connection);
        const packet = parseSocketPacket(raw);
        if (!packet?.event) continue;
        if (['board:join', 'board:sync'].includes(packet.event)) {
          connection.join = packet.payload;
          active = connection;
        }
        if (packet.ack)
          send(
            `43${packet.ack}${JSON.stringify([{ ok: true, ...packet.payload, epoch: 'series-stability-epoch', revision, serverTime: Date.now() }])}`,
            connection,
          );
        if (['board:join', 'board:sync'].includes(packet.event))
          send(
            '42' + JSON.stringify(['board:state', boardState(connection)]),
            connection,
          );
      }
    } else if (!url.searchParams.has('sid')) {
      const sid = `series-engine-${connections.size + 1}`;
      connections.set(sid, { packets: [], waiters: [] });
      body =
        '0' +
        JSON.stringify({
          sid,
          upgrades: [],
          pingInterval: 60000,
          pingTimeout: 60000,
        });
    } else {
      const connection = connections.get(url.searchParams.get('sid'));
      if (!connection.packets.length)
        await new Promise((resolve) => connection.waiters.push(resolve));
      body = connection.packets.splice(0).join('\x1e');
    }
    await route.fulfill({ contentType: 'text/plain', body });
  });
  await page.route('**/api/boards/*/reopen', async (route) => {
    const body = route.request().postDataJSON();
    changePhase('created');
    await route.fulfill({
      json: { ok: true, status: 'applied', commandId: body.commandId },
    });
  });
  await page.route('**/api/boards/*/continuation', async (route) => {
    const boardId = new URL(route.request().url()).pathname.split('/')[3];
    reads.push(boardId);
    const response =
      outcome === 'denied'
        ? {
            status: 403,
            json: { code: 'ACCESS_DENIED', message: 'ACCESS_DENIED' },
          }
        : {
            json: {
              boardId,
              continuation: {
                canContinue: false,
                ...(outcome === 'child' && boardId === aiBoard
                  ? {
                      existingBoard: {
                        id: child,
                        name: 'Synthetic next meeting',
                        url: `/board/${child}`,
                      },
                    }
                  : {}),
              },
            },
          };
    if (hold) await new Promise((resolve) => held.push({ boardId, resolve }));
    await route.fulfill(response).catch(() => {});
  });
  return {
    ...mock,
    reads,
    held,
    changePhase,
    hold(value = true) {
      hold = value;
    },
    outcome(value) {
      outcome = value;
    },
    release() {
      hold = false;
      held.splice(0).forEach(({ resolve }) => resolve());
    },
  };
}
const next = (page) =>
  page
    .locator('#board-controls')
    .getByRole('link', { name: nextLabel, exact: true });
async function openBoard(page) {
  await page.goto(`/board/${aiBoard}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await page.locator('.controls-toggle').click();
  await expect(page.locator('#board-controls')).toBeVisible();
}

for (const [width, theme] of [
  [1440, 'light'],
  [390, 'dark'],
])
  test(`series next action stays stable through reopen and phase refresh at ${width}/${theme}`, async ({
    page,
  }) => {
    const mock = await seriesFixture(page, { theme });
    await page.setViewportSize({ width, height: 1000 });
    await openBoard(page);
    await expect(next(page)).toBeVisible();
    const widthBefore = (await next(page).boundingBox()).width;
    mock.hold();
    await page
      .locator('#board-controls')
      .getByRole('button', { name: 'Открыть снова', exact: true })
      .click();
    await page
      .locator('.confirmation-dialog')
      .getByRole('button', { name: 'Открыть снова', exact: true })
      .click();
    await expect.poll(() => mock.held.length).toBeGreaterThan(0);
    for (const phase of ['created', 'brainstorm', 'voting', 'discussion']) {
      if (phase !== 'created') {
        const count = mock.reads.length;
        mock.changePhase(phase);
        await expect.poll(() => mock.reads.length).toBeGreaterThan(count);
      }
      await expect(next(page)).toBeVisible();
      await expect(next(page)).toHaveText(nextLabel);
      expect((await next(page).boundingBox()).width).toBeCloseTo(
        widthBefore,
        3,
      );
      await expect(
        page
          .locator('#board-controls .control-section')
          .first()
          .getByText(/^Загрузка(?:…|\.\.\.)$/),
      ).toHaveCount(0);
    }
    mock.release();
    await expect(next(page)).toBeVisible();
    expect(mock.errors).toEqual([]);
  });

for (const outcome of ['missing', 'denied'])
  test(`series next action applies the latest ${outcome} refresh result`, async ({
    page,
  }) => {
    const mock = await seriesFixture(page);
    await openBoard(page);
    await expect(next(page)).toBeVisible();
    mock.outcome(outcome);
    mock.hold();
    mock.changePhase('brainstorm');
    await expect.poll(() => mock.held.length).toBeGreaterThan(0);
    await expect(next(page)).toBeVisible();
    mock.release();
    await expect(next(page)).toHaveCount(0);
    if (outcome === 'denied')
      await expect(
        page
          .locator('#board-controls')
          .getByRole('button', { name: 'Повторить', exact: true }),
      ).toBeVisible();
    expect(mock.errors).toEqual([]);
  });

test('series next action ignores a delayed response from the previous board', async ({
  page,
}) => {
  const mock = await seriesFixture(page);
  await openBoard(page);
  await expect(next(page)).toBeVisible();
  mock.hold();
  mock.changePhase('brainstorm');
  await expect.poll(() => mock.held.length).toBeGreaterThan(0);
  await page.evaluate((path) => {
    history.pushState(history.state, '', path);
    window.dispatchEvent(
      new PopStateEvent('popstate', { state: history.state }),
    );
  }, `/board/${otherBoard}`);
  await expect
    .poll(() => mock.held.some(({ boardId }) => boardId === otherBoard))
    .toBe(true);
  await page.locator('.controls-toggle').click();
  await expect(page.locator('#board-controls')).toBeVisible();
  await expect(next(page)).toHaveCount(0);
  const currentResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
      `/api/boards/${otherBoard}/continuation`,
  );
  mock.release();
  await currentResponse;
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(next(page)).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});
