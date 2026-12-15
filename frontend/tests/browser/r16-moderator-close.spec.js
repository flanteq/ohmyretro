import { test, expect } from '@playwright/test';
import { parseSocketPacket } from './r3-helpers';
import {
  BOARD_POLICY,
  GLOBAL_POLICY,
  PHASE_POLICY,
  PHASE_TRANSITIONS,
} from '../../../src/boards/boards.policy';

// Actual compiled Vue Board/RetroCard, isolated HTTP/Engine.IO fixtures.
// No database, production access or live server writes.
const actorId = '11111111-1111-4111-8111-111111111111';
const boardId = '22222222-2222-4222-8222-222222222222';
const epoch = 'closed-readonly-epoch';
const subscriptionId = 'closed-readonly-subscription';

async function fixture(page, role, initialPhase = 'closed') {
  const commands = [],
    errors = [],
    writes = [];
  let phase = initialPhase,
    revision = 0,
    binding,
    actorRole = role;
  const connections = new Map();
  let engine;
  const board = () => ({
    id: boardId,
    name: 'Завершённая ретроспектива',
    phase,
    isGuest: false,
    anonymous: false,
    hide_ideas: false,
    hide_votes: false,
    max_likes: 5,
    actionItemCapabilities: { canCreate: true },
  });
  const snapshot = (payload) => ({
    ...payload,
    boardProtocol: 'anonymous-v3',
    boardId,
    epoch,
    subscriptionId,
    revision,
    board: board(),
    columns: [
      { id: 'ideas', name: 'Что получилось', style: 'mint' },
      { id: 'next', name: 'Что попробуем', style: 'coral' },
    ],
    cards: [],
    comments: [],
    users: [
      { id: actorId, name: 'Участник', role: actorRole, status: 'online' },
    ],
    icebreakers: [],
    edits: [],
    ownEdit: null,
    actionItems: [],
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
    today: '2026-11-25',
    timeZone: 'UTC',
    serverTime: Date.now(),
  });
  function send(packet, connection = engine) {
    connection.packets.push(packet);
    connection.waiting.splice(0).forEach((resolve) => resolve());
  }
  function event(changes) {
    revision++;
    send(
      '42' +
        JSON.stringify([
          'board:event',
          {
            boardId,
            epoch,
            subscriptionId,
            revision,
            joinRequestId: binding,
            changes,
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
          send('40' + JSON.stringify({ sid: 'closed-socket' }), connection);
        const packet = parseSocketPacket(raw);
        if (!packet?.event) continue;
        commands.push(packet);
        const ack = {
          ok: true,
          ...packet.payload,
          epoch,
          revision,
          serverTime: Date.now(),
        };
        if (packet.ack)
          send(`43${packet.ack}${JSON.stringify([ack])}`, connection);
        if (['board:join', 'board:sync'].includes(packet.event)) {
          binding = packet.payload.joinRequestId;
          send(
            '42' + JSON.stringify(['board:state', snapshot(packet.payload)]),
            connection,
          );
        }
      }
    } else if (!url.searchParams.has('sid')) {
      const sid = `closed-engine-${connections.size + 1}`;
      engine = { packets: [], waiting: [] };
      connections.set(sid, engine);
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
        await new Promise((resolve) => connection.waiting.push(resolve));
      body = connection.packets.splice(0).join('\x1e');
    }
    await route.fulfill({ status: 200, contentType: 'text/plain', body });
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === '/api/boards/series/mine' && request.method() === 'GET')
      return route.fulfill({ json: { series: [] } });
    if (request.method() === 'POST' && /\/(close|reopen)$/.test(path)) {
      const body = request.postDataJSON();
      writes.push({ path, body });
      phase = path.endsWith('/reopen') ? 'created' : 'closed';
      event([{ event: 'state:board:phase', payload: { phase } }]);
      await route.fulfill({
        json: {
          ok: true,
          status: 'applied',
          commandId: body.commandId,
          boardId,
          phase,
        },
      });
      return;
    }
    let json;
    if (path === '/api/auth/me')
      json = {
        sessionId: 'closed-session',
        user: { sub: actorId, name: 'Участник', type: 'ldap' },
      };
    else if (path === '/api/ui')
      json = {
        providers: {},
        displayTimeZone: 'UTC',
        serverTime: Date.now(),
        policies: {
          board: BOARD_POLICY,
          phase: PHASE_POLICY,
          transitions: PHASE_TRANSITIONS,
          // Exercise hydration with the previously valid placement grants too.
          global: {
            ...GLOBAL_POLICY,
            'card:move': ['owner', 'moderator'],
            'card:group': ['owner', 'moderator'],
            'card:ungroup': ['owner', 'moderator'],
          },
        },
      };
    else if (path === '/api/preferences')
      json = {
        revision: '0',
        palette: 'default',
        timeZone: null,
        effectiveTimeZone: 'UTC',
        applicationTimeZone: 'UTC',
      };
    else if (path.endsWith('/action-items/assignee-candidates'))
      json = { candidates: [] };
    else if (path.endsWith('/view'))
      json = { board: { name: board().name }, needsAccess: false };
    else if (path.endsWith('/export/status'))
      json = {
        canExport: true,
        closed: phase === 'closed',
        authorsAllowed: true,
        formats: ['pdf', 'markdown'],
      };
    else throw new Error(`Unexpected closed-board fixture request ${path}`);
    await route.fulfill({ json });
  });
  return {
    commands,
    errors,
    writes,
    role(value) {
      actorRole = value;
      event([
        { event: 'event:role:set', payload: { client: actorId, role: value } },
      ]);
    },
    phase(value) {
      phase = value;
      event([{ event: 'state:board:phase', payload: { phase } }]);
    },
  };
}

async function open(page) {
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}

for (const role of ['owner', 'moderator'])
  for (const phase of ['brainstorm', 'voting', 'discussion'])
    for (const width of [1440, 390])
      test(`${role} manually closes ${phase} at ${width}, reopen stays owner only`, async ({
        page,
      }) => {
        const mock = await fixture(page, role, phase);
        const theme = width === 1440 ? 'light' : 'dark';
        await page.addInitScript(
          ({ theme }) => {
            document.cookie = 'lang=ru;path=/';
            localStorage.setItem('retro-theme', theme);
          },
          { theme },
        );
        await page.setViewportSize({ width, height: 1000 });
        await open(page);
        await page.locator('.controls-toggle').click();
        const controls = page.locator('.phase-controls');
        if (phase === 'discussion') {
          await expect(controls.locator('.phase-next')).toBeEnabled();
          await controls.locator('.phase-next').focus();
          await page.keyboard.press('Enter');
        } else {
          const trigger = controls.locator('.phase-menu-trigger');
          await trigger.focus();
          await page.keyboard.press('ArrowUp');
          const finish = controls.getByRole('menuitem', {
            name: 'Завершить ретро',
            exact: true,
          });
          await expect(finish).toBeFocused();
          await page.keyboard.press('Escape');
          await expect(trigger).toBeFocused();
          await page.keyboard.press('ArrowUp');
          await page.keyboard.press('Enter');
        }
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: test
            .info()
            .outputPath(`${role}-${phase}-${width}-${theme}-confirm.png`),
          animations: 'disabled',
        });
        await dialog
          .getByRole('button', { name: 'Назад', exact: true })
          .click();
        expect(mock.writes).toEqual([]);
        if (phase === 'discussion')
          await controls.locator('.phase-next').click();
        else {
          await controls.locator('.phase-menu-trigger').click();
          await controls
            .getByRole('menuitem', { name: 'Завершить ретро', exact: true })
            .click();
        }
        await dialog
          .getByRole('button', { name: 'Завершить ретро', exact: true })
          .click();
        await expect(page.locator('.phase-label')).toHaveText('Завершено');
        expect(mock.writes.map(({ path }) => path)).toEqual([
          `/api/boards/${boardId}/close`,
        ]);
        const reopen = page.getByRole('button', {
          name: 'Открыть снова',
          exact: true,
        });
        if (role === 'owner') {
          await expect(reopen).toBeEnabled();
          await reopen.click();
          await page
            .getByRole('dialog')
            .getByRole('button', { name: 'Открыть снова', exact: true })
            .click();
          await expect(page.locator('.phase-label')).toHaveText('Подготовка');
          expect(mock.writes.map(({ path }) => path)).toEqual([
            `/api/boards/${boardId}/close`,
            `/api/boards/${boardId}/reopen`,
          ]);
        } else {
          await expect(reopen).toHaveCount(0);
          await page.reload();
          await expect(page.locator('.board-page')).toHaveAttribute(
            'data-connection',
            'connected',
          );
          await page.locator('.controls-toggle').click();
          await expect(reopen).toHaveCount(0);
          expect(mock.writes).toHaveLength(1);
        }
        expect(mock.errors).toEqual([]);
      });

for (const role of ['participant', 'readonly'])
  test(`${role} cannot manually close or reopen`, async ({ page }) => {
    const mock = await fixture(page, role, 'discussion');
    await open(page);
    await expect(page.locator('.controls-toggle')).toHaveCount(0);
    await expect(page.locator('.phase-controls')).toHaveCount(0);
    mock.phase('closed');
    await expect(page.locator('.phase-label')).toHaveText('Завершено');
    await expect(
      page.getByRole('button', { name: 'Открыть снова', exact: true }),
    ).toHaveCount(0);
    expect(mock.writes).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

test('demotion while the close confirmation is open cancels its authority', async ({
  page,
}) => {
  const mock = await fixture(page, 'moderator', 'discussion');
  await open(page);
  await page.locator('.controls-toggle').click();
  await page.locator('.phase-next').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  mock.role('participant');
  await expect(page.locator('.controls-toggle')).toHaveCount(0);
  if (await dialog.isVisible())
    await dialog
      .getByRole('button', { name: 'Завершить ретро', exact: true })
      .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
  expect(mock.writes).toEqual([]);
  expect(mock.errors).toEqual([]);
});
