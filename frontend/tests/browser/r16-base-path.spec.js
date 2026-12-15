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
const subscriptionId = 'base-path-subscription';
const nextId = '33333333-3333-4333-8333-333333333333';
const externalAvatar = 'https://avatars.example/participant.png';
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=',
  'base64',
);

async function fixture(
  page,
  prefix,
  { authenticated = true, initialPhase = 'closed' } = {},
) {
  const commands = [],
    errors = [],
    writes = [],
    requests = [],
    socketPaths = [],
    avatars = [];
  await page.addInitScript(() => {
    document.cookie = 'lang=ru;path=/';
  });
  if (prefix) {
    // This fixture uses a root-mounted test server. Reproduce the server's
    // mount metadata around its actual built shell, keeping JS/CSS unchanged.
    // Separate image checks exercise a genuinely prefixed HTTP server.
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        request.isNavigationRequest() &&
        url.pathname.startsWith(`${prefix}/`)
      ) {
        const response = await route.fetch({
          url: `${url.origin}/${url.search}`,
        });
        expect(response.status()).toBe(200);
        let html = await response.text();
        const baseTags = html.match(
          /<base id="ohmyretro-base" href="\/"\s*\/?>/g,
        );
        const mountTags = html.match(
          /<meta name="ohmyretro-base-path" content=""\s*\/?>/g,
        );
        expect(baseTags).toHaveLength(1);
        expect(mountTags).toHaveLength(1);
        html = html
          .replace(baseTags[0], `<base id="ohmyretro-base" href="${prefix}/">`)
          .replace(
            mountTags[0],
            `<meta name="ohmyretro-base-path" content="${prefix}">`,
          );
        await route.fulfill({ response, body: html });
        return;
      }
      if (
        url.pathname.startsWith(`${prefix}/assets/`) ||
        url.pathname === `${prefix}/icon.png`
      ) {
        const response = await route.fetch({
          url: `${url.origin}${url.pathname.slice(prefix.length)}${url.search}`,
        });
        expect(response.status()).toBe(200);
        await route.fulfill({ response });
        return;
      }
      await route.fallback();
    });
  }
  await page.route('**/avatars/**', async (route) => {
    avatars.push(route.request().url());
    await route.fulfill({ contentType: 'image/png', body: pixel });
  });
  await page.route('https://avatars.example/**', async (route) => {
    avatars.push(route.request().url());
    await route.fulfill({ contentType: 'image/png', body: pixel });
  });
  let phase = initialPhase,
    revision = 0,
    binding,
    actorRole = 'owner',
    expired = false;
  const connections = new Map();
  let activeBoard = boardId;
  let engine;
  const board = () => ({
    id: activeBoard,
    name: 'Завершённая ретроспектива',
    phase,
    isGuest: false,
    anonymous: false,
    hide_ideas: false,
    hide_votes: false,
    max_likes: 5,
    actionItemCapabilities: { canCreate: true },
    series: {
      id: '44444444-4444-4444-8444-444444444444',
      name: 'Встречи команды',
    },
  });
  const snapshot = (payload) => ({
    ...payload,
    boardProtocol: 'anonymous-v3',
    boardId: activeBoard,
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
      {
        id: actorId,
        name: 'Участник',
        role: actorRole,
        status: 'online',
        avatarUrl: `${prefix}/avatars/local.png`,
      },
      {
        id: 'peer',
        name: 'Коллега',
        role: 'participant',
        status: 'online',
        avatarUrl: externalAvatar,
      },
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
            boardId: activeBoard,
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
    socketPaths.push(url.pathname);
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
          activeBoard = packet.payload.boardId;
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
      pathname = new URL(request.url()).pathname;
    expect(pathname.startsWith(`${prefix}/api/`)).toBe(true);
    const path = pathname.slice(prefix.length);
    if (path === '/api/boards/series/mine' && request.method() === 'GET')
      return route.fulfill({ json: { series: [] } });
    requests.push({
      path,
      pathname,
      method: request.method(),
      headers: request.headers(),
    });
    if (expired && !['/api/auth/me', '/api/ui'].includes(path)) {
      await route.fulfill({ status: 401, json: { code: 'AUTH_UNAUTHORIZED' } });
      return;
    }
    if (request.method() === 'POST') {
      writes.push({ path, body: request.postDataJSON() });
      if (path.endsWith('/export')) {
        await route.fulfill({
          contentType: 'text/markdown',
          headers: { 'Content-Disposition': 'attachment; filename=retro.md' },
          body: '# Retro',
        });
        return;
      }
      if (path === '/api/auth/logout') authenticated = false;
      else if (path === '/api/auth/guest') authenticated = true;
      else throw Error(`Unexpected fixture mutation ${path}`);
      await route.fulfill({ json: { ok: true } });
      return;
    }
    let json;
    if (path === '/api/auth/me')
      json = {
        sessionId: 'closed-session',
        user: authenticated
          ? {
              sub: actorId,
              name: 'Участник',
              type: 'ldap',
              avatarUrl: `${prefix}/avatars/local.png`,
            }
          : null,
      };
    else if (path === '/api/ui')
      json = {
        providers: { google: true, github: true },
        basePath: prefix,
        displayTimeZone: 'UTC',
        serverTime: Date.now(),
        policies: {
          board: BOARD_POLICY,
          phase: PHASE_POLICY,
          transitions: PHASE_TRANSITIONS,
          global: GLOBAL_POLICY,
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
    else if (path.endsWith('/continuation'))
      json = {
        continuation: {
          canContinue: false,
          existingBoard: {
            id: nextId,
            name: 'Следующая встреча',
            url: `/board/${nextId}`,
          },
        },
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
    requests,
    socketPaths,
    avatars,
    get connections() {
      return connections.size;
    },
    disconnect() {
      send('1');
    },
    expire() {
      authenticated = false;
      expired = true;
    },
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

async function open(page, prefix) {
  await page.goto(`${prefix}/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}

for (const prefix of ['', '/retro', '/tools/retro']) {
  test(`one built client boots direct deep links, series routes and avatars at ${prefix || '/'}`, async ({
    page,
    context,
  }) => {
    const mock = await fixture(page, prefix);
    const sameOriginRequests = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin === new URL(test.info().project.use.baseURL).origin)
        sameOriginRequests.push(url.pathname);
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, prefix);
    await expect(
      page.locator('meta[name="ohmyretro-base-path"]'),
    ).toHaveAttribute('content', prefix);
    expect(await page.evaluate(() => new URL(document.baseURI).pathname)).toBe(
      `${prefix}/`,
    );
    await expect(page.locator('.profile-link')).toHaveAttribute(
      'href',
      `${prefix}/profile`,
    );
    await expect(page.locator('.app-header .brand')).toHaveAttribute(
      'href',
      `${prefix}/myboards`,
    );
    await expect(page.locator('.profile-link img')).toHaveAttribute(
      'src',
      `${prefix}/avatars/local.png`,
    );
    await page.locator('.participants-toggle').click();
    await expect(page.locator(`img[src="${externalAvatar}"]`)).toBeVisible();
    await expect
      .poll(() => mock.avatars.some((url) => url === externalAvatar))
      .toBe(true);
    await page.locator('.participants-toggle').click();
    await page.locator('.controls-toggle').click();
    const next = page.locator(`a[href="${prefix}/board/${nextId}"]`);
    await expect(next).toBeVisible();
    await next.click();
    await expect(page).toHaveURL(new RegExp(`${prefix}/board/${nextId}$`));
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    expect(
      mock.commands.filter(({ event }) => event === 'board:join').at(-1).payload
        .boardId,
    ).toBe(nextId);
    await page.reload();
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const copyLink = page.getByRole('button', { name: 'Ссылка', exact: true });
    await expect(copyLink).toHaveAccessibleDescription('Скопировать ссылку');
    await copyLink.click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
      page.url(),
    );
    expect(
      sameOriginRequests.some((path) => path.startsWith(`${prefix}/assets/`)),
    ).toBe(true);
    if (prefix)
      expect(
        sameOriginRequests.every((path) => path.startsWith(`${prefix}/`)),
      ).toBe(true);
    for (const path of ['/api/auth/me', '/api/ui']) {
      const request = mock.requests.find((item) => item.path === path);
      expect(request.pathname).toBe(`${prefix}${path}`);
      expect(request.headers['x-session-id']).toBeUndefined();
    }
    const prefs = mock.requests.find(
      (item) => item.path === '/api/preferences',
    );
    expect(prefs.headers['x-session-id']).toBe('closed-session');
    expect(prefs.headers['x-client-time-zone']).toEqual(expect.any(String));
    expect(mock.errors).toEqual([]);
  });

  test(`mounted login keeps OAuth and successful guest returns logical at ${prefix || '/'}`, async ({
    page,
  }) => {
    const mock = await fixture(page, prefix, { authenticated: false });
    const logical = `/board/${boardId}`;
    await page.goto(`${prefix}/?redirect=${encodeURIComponent(logical)}`);
    for (const provider of ['google', 'github'])
      await expect(
        page.locator(`a[href^="${prefix}/api/auth/${provider}?"]`),
      ).toHaveAttribute(
        'href',
        `${prefix}/api/auth/${provider}?redirect=${encodeURIComponent(logical)}`,
      );
    await page.locator('.login-panel input').first().fill('Prefix guest');
    await page
      .locator('.login-panel button[type="submit"], .login-panel form button')
      .click();
    await expect(page).toHaveURL(new RegExp(`${prefix}/board/${boardId}$`));
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    expect(mock.writes).toHaveLength(1);
    expect(mock.writes[0].path).toBe('/api/auth/guest');
    expect(mock.errors).toEqual([]);
  });

  for (const reason of ['logout', 'expired'])
    test(`mounted ${reason} keeps the allowlisted board return at ${prefix || '/'}`, async ({
      page,
    }) => {
      const mock = await fixture(page, prefix);
      await open(page, prefix);
      if (reason === 'logout')
        await page.getByRole('button', { name: 'Выйти', exact: true }).click();
      else {
        mock.expire();
        await page.locator('.board-toolbar-export button').first().click();
      }
      await expect(page.locator('.login-panel')).toBeVisible();
      const url = new URL(page.url());
      expect(url.pathname).toBe(`${prefix}/`);
      expect(url.searchParams.get('redirect')).toBe(`/board/${boardId}`);
      await expect(
        page.locator('a[href*="/api/auth/google?"]'),
      ).toHaveAttribute(
        'href',
        `${prefix}/api/auth/google?redirect=${encodeURIComponent(`/board/${boardId}`)}`,
      );
      expect(mock.errors).toEqual([]);
    });

  test(`Socket.IO reconnect and role changes retain the mounted transport at ${prefix || '/'}`, async ({
    page,
  }) => {
    const mock = await fixture(page, prefix, { initialPhase: 'discussion' });
    await open(page, prefix);
    expect(mock.connections).toBe(1);
    mock.disconnect();
    await expect.poll(() => mock.connections).toBe(2);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    expect(
      mock.commands.filter(({ event }) => event === 'board:join'),
    ).toHaveLength(2);
    expect(mock.socketPaths.length).toBeGreaterThan(2);
    expect(
      mock.socketPaths.every((path) => path === `${prefix}/socket.io/`),
    ).toBe(true);
    mock.role('readonly');
    await expect(page.locator('.controls-toggle')).toHaveCount(0);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    expect(mock.errors).toEqual([]);
  });

  test(`binary exports stay mounted and downloaded Blob URLs remain native at ${prefix || '/'}`, async ({
    page,
  }) => {
    const mock = await fixture(page, prefix);
    await page.addInitScript(() => {
      const create = URL.createObjectURL.bind(URL);
      window.testReportUrls = [];
      URL.createObjectURL = (blob) => {
        const url = create(blob);
        window.testReportUrls.push(url);
        return url;
      };
    });
    await open(page, prefix);
    await page.locator('.board-toolbar-export button').first().click();
    const downloading = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('retro.md');
    expect(download.url().startsWith('blob:')).toBe(true);
    expect(
      await page.evaluate(() =>
        window.testReportUrls.every((url) => url.startsWith('blob:')),
      ),
    ).toBe(true);
    const exported = mock.requests.find(
      (item) => item.path.endsWith('/export') && item.method === 'POST',
    );
    expect(exported.pathname).toBe(`${prefix}/api/boards/${boardId}/export`);
    expect(exported.headers['x-session-id']).toBe('closed-session');
    expect(exported.headers['x-client-time-zone']).toEqual(expect.any(String));
    expect(mock.errors).toEqual([]);
  });
}
