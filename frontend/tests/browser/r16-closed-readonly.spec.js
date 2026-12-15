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
const rootId = '33333333-3333-4333-8333-333333333333';
const childId = '44444444-4444-4444-8444-444444444444';
const nextId = '55555555-5555-4555-8555-555555555555';
const epoch = 'closed-readonly-epoch';
const subscriptionId = 'closed-readonly-subscription';
const roots = (page) => page.locator(`[data-card-id="${rootId}"]`);

async function fixture(page, role, initialPhase = 'closed') {
  const commands = [],
    errors = [];
  let phase = initialPhase,
    revision = 0,
    binding,
    edit = null;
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
  const cards = [
    {
      id: rootId,
      column: 'ideas',
      author: actorId,
      text: 'Итог команды',
      parent: null,
      likes: [],
      created_at: '2026-11-25T08:00:00Z',
    },
    {
      id: childId,
      column: 'ideas',
      author: actorId,
      text: 'Вложенная идея',
      parent: rootId,
      likes: [],
      created_at: '2026-11-25T08:01:00Z',
    },
    {
      id: nextId,
      column: 'next',
      author: actorId,
      text: 'Следующий шаг',
      parent: null,
      likes: [],
      created_at: '2026-11-25T08:02:00Z',
    },
  ];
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
    cards,
    comments: [
      {
        id: 'comment',
        card: rootId,
        author: actorId,
        text: 'Сохранённый комментарий',
        created_at: '2026-11-25T09:00:00Z',
      },
    ],
    users: [{ id: actorId, name: 'Участник', role, status: 'online' }],
    icebreakers: [],
    edits: edit ? [edit] : [],
    ownEdit: edit,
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
        if (packet.event === 'card:edit:start') {
          edit = {
            cardId: packet.payload.cardId,
            userId: actorId,
            editId: 'lease-r16',
            name: 'Участник',
            expiresAt: Date.now() + 30000,
          };
          event([{ event: 'event:card:editing', payload: edit }]);
          ack.edit = edit;
        }
        if (packet.event === 'card:edit:cancel') edit = null;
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
const mutationCommands = (mock) =>
  mock.commands.filter(({ event }) =>
    /^(card:(create|edit:start|edit:save|like|move|group)|comment:(create|delete))$/.test(
      event,
    ),
  );

for (const role of ['owner', 'moderator', 'participant'])
  for (const width of [1440, 390])
    test(`closed ${role} ${width}: content readonly, tasks and export available`, async ({
      page,
    }) => {
      const mock = await fixture(page, role);
      await page.setViewportSize({ width, height: 1000 });
      await open(page);
      await expect(page.locator('.card-composer')).toHaveCount(0);
      for (const card of await page.locator('[data-card-id]').all())
        await expect(card).toHaveAttribute('draggable', 'false');
      await roots(page).locator('.card-menu > button').click();
      await expect(
        page.getByRole('menuitem', { name: 'Новая задача', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('menuitem', {
          name: /Редактировать карточку|Переместить|Сгруппировать|Разгруппировать|Удалить/,
        }),
      ).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(roots(page).locator('.card-menu > button')).toBeFocused();
      await roots(page).locator('.card-action').first().click({ force: true });
      await expect(roots(page).locator('.card-action').first()).toBeDisabled();
      await roots(page).locator('.card-menu > button').click();
      await page
        .getByRole('menuitem', { name: 'Новая задача', exact: true })
        .click();
      const taskEditor = page.locator('dialog.action-items-editor'),
        taskList = page.locator(
          'dialog.action-items-dialog:not(.action-items-editor)',
        );
      await expect(taskEditor).toBeVisible();
      await expect(taskEditor.locator('input').first()).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(taskEditor).toHaveCount(0);
      await expect(taskList).toHaveCount(0);
      await page.locator('.board-toolbar-export button').first().click();
      await expect(
        page.getByRole('menuitem', { name: 'Markdown', exact: true }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      if (role !== 'participant') {
        await page.locator('.controls-toggle').click();
        if (role === 'owner') {
          await expect(
            page.getByRole('button', { name: 'Открыть снова', exact: true }),
          ).toBeEnabled();
          await expect(
            page.getByRole('button', { name: 'Удалить доску', exact: true }),
          ).toBeEnabled();
        } else
          await expect(
            page.getByRole('button', { name: 'Открыть снова', exact: true }),
          ).toHaveCount(0);
        await page.locator('.controls-toggle').click();
      }
      for (const theme of ['light', 'dark']) {
        if ((await page.locator('html').getAttribute('data-theme')) !== theme)
          await page
            .getByRole('button', { name: 'Сменить тему', exact: true })
            .click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: test.info().outputPath(`${role}-${width}-${theme}.png`),
          fullPage: true,
          animations: 'disabled',
        });
      }
      expect(mutationCommands(mock)).toEqual([]);
      expect(mock.errors).toEqual([]);
    });

test('closed nested cards keep expansion and comments readable without ungrouping controls', async ({
  page,
}) => {
  const mock = await fixture(page, 'owner');
  await page.setViewportSize({ width: 390, height: 1000 });
  await open(page);
  await roots(page).locator('.group-count').click();
  const child = page.locator(`[data-card-id="${childId}"]`);
  await expect(child).toBeVisible();
  await expect(child).toHaveAttribute('draggable', 'false');
  await expect(page.locator('.card-group-enter-active')).toHaveCount(0);
  const trigger = child.locator('.card-menu > button');
  await trigger.scrollIntoViewIfNeeded();
  // Dropdown closes on scroll; finish the expansion/driver scroll before
  // opening the nested menu through its normal keyboard interaction.
  await trigger.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await trigger.press('ArrowDown');
  await expect(
    page.getByRole('menuitem', { name: 'Новая задача', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', {
      name: /Редактировать карточку|Переместить|Сгруппировать|Разгруппировать|Удалить/,
    }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await roots(page)
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .first()
    .click();
  await expect(
    page.getByText('Сохранённый комментарий', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.comment-form')).toHaveCount(0);
  expect(mutationCommands(mock)).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test('closing during an open placement menu or drag removes stale actions and preserves drafts across reload/reopen', async ({
  page,
}) => {
  const mock = await fixture(page, 'owner', 'brainstorm');
  await open(page);
  const composer = page.locator('.card-composer textarea').first();
  await composer.fill('Изолированный черновик');
  await roots(page).locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Переместить в…', exact: true })
    .click();
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
  await roots(page).dispatchEvent('dragstart', { dataTransfer });
  await expect(roots(page)).toHaveClass(/card-grabbed/);
  mock.phase('closed');
  await expect(page.locator('.phase-label').first()).toContainText(/заверш/i);
  await expect(page.locator('.card-composer')).toHaveCount(0);
  await expect(
    page.locator('.card-grabbed,.is-drop-card,.is-drop-column'),
  ).toHaveCount(0);
  await expect(
    page.getByRole('menuitem', { name: 'Что попробуем', exact: true }),
  ).toHaveCount(0);
  await roots(page).dispatchEvent('dragstart', { dataTransfer });
  await expect(roots(page)).not.toHaveClass(/card-grabbed/);
  await page.reload();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(roots(page)).toHaveAttribute('draggable', 'false');
  mock.phase('brainstorm');
  await expect(page.locator('.card-composer textarea').first()).toHaveValue(
    'Изолированный черновик',
  );
  await expect(roots(page)).toHaveAttribute('draggable', 'true');
  await roots(page).locator('.card-menu > button').click();
  await expect(
    page.getByRole('menuitem', { name: 'Переместить в…', exact: true }),
  ).toBeVisible();
  expect(mutationCommands(mock)).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test('closing interrupts the browser editor while its lease cleanup remains available', async ({
  page,
}) => {
  const mock = await fixture(page, 'owner', 'brainstorm');
  await open(page);
  await roots(page).locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Редактировать карточку', exact: true })
    .click();
  await expect(roots(page).locator('.card-edit-form textarea')).toBeFocused();
  await roots(page)
    .locator('.card-edit-form textarea')
    .fill('Незавершённое изменение');
  mock.phase('closed');
  await expect(roots(page).locator('.card-edit-form')).toHaveCount(0);
  await expect
    .poll(
      () =>
        mock.commands.filter(({ event }) => event === 'card:edit:cancel')
          .length,
    )
    .toBe(1);
  expect(
    mock.commands.filter(({ event }) => event === 'card:edit:save'),
  ).toEqual([]);
  await expect(roots(page).locator('.card-text').first()).toHaveText(
    'Итог команды',
  );
  expect(mock.errors).toEqual([]);
});
