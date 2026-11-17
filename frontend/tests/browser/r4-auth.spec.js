import { test, expect } from '@playwright/test';
import { boardPost, guestLoginRequest } from './board-api';
import {
  joinBoard,
  startBoard,
  addCard,
  beginEdit,
  interceptBoard,
  parseSocketPacket,
} from './r3-helpers';

async function login(page, name) {
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill(name);
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
}
async function create(page) {
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'R4 session boundary',
      columns: ['0', '1'],
      column_names: ['Good', 'Next'],
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).boardId;
}
const composer = (page) =>
  page
    .locator('.retro-column')
    .first()
    .getByRole('textbox', { name: /Добавить карточку/ });

function recordBoardJoins(page) {
  const attempts = [];
  const record = (message) => {
    for (const raw of String(message || '').split('\x1e')) {
      const packet = parseSocketPacket(raw);
      if (packet?.event === 'board:join') attempts.push(packet.payload);
    }
  };
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/socket.io/'))
      record(request.postData());
  });
  page.on('websocket', (socket) =>
    socket.on('framesent', (frame) => record(frame.payload)),
  );
  return attempts;
}

test('R4 logout ends shared-cookie tabs once, preserves drafts and another browser session', async ({
  page,
  context,
  browser,
}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page, 'R4 shared owner');
  const me = await (await page.request.get('/api/auth/me')).json();
  const boardId = await create(page);
  await startBoard(page, boardId);
  await composer(page).fill('Saved only for original actor');
  const second = await context.newPage();
  const passiveJoins = recordBoardJoins(second);
  second.on('pageerror', (error) => errors.push(error.message));
  await joinBoard(second, boardId);
  const independent = await browser.newContext();
  try {
    const observer = await independent.newPage();
    await login(observer, 'R4 independent participant');
    await joinBoard(observer, boardId);
    let logoutPosts = 0;
    context.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/auth/logout'
      )
        logoutPosts++;
    });
    await page.getByRole('button', { name: 'Выйти', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Продолжить как гость' }),
    ).toBeVisible();
    await expect(
      second.getByRole('button', { name: 'Продолжить как гость' }),
    ).toBeVisible();
    expect(logoutPosts).toBe(1);
    expect(
      (await (await page.request.get('/api/auth/me')).json()).user,
    ).toBeNull();
    expect(
      (await context.cookies()).some((cookie) => cookie.name === 'token'),
    ).toBe(true);
    await expect(observer.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await composer(observer).fill('Independent session still works');
    const stored = await page.evaluate(
      (sub) =>
        Object.entries(localStorage)
          .filter(([key]) => key.startsWith(`retro-card:${sub}:`))
          .map(([, value]) => value),
      me.user.sub,
    );
    expect(stored).toContain('Saved only for original actor');
    const joinsBeforeReplacement = passiveJoins.length;
    expect(joinsBeforeReplacement).toBeGreaterThan(0);
    await page.getByPlaceholder('Ваше имя').fill('R4 replacement guest');
    await page.getByRole('button', { name: 'Продолжить как гость' }).click();
    await expect(page.locator('.profile-link')).toContainText(
      'R4 replacement guest',
    );
    await joinBoard(page, boardId);
    await expect(composer(page)).toHaveValue('');
    await expect(second.locator('.profile-link')).toContainText(
      'R4 replacement guest',
    );
    await expect(second).toHaveURL(/\/myboards$/);
    expect(passiveJoins).toHaveLength(joinsBeforeReplacement);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(observer.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    expect(
      await page.evaluate(
        (sub) =>
          Object.entries(localStorage)
            .filter(([key]) => key.startsWith(`retro-card:${sub}:`))
            .map(([, value]) => value),
        me.user.sub,
      ),
    ).toContain('Saved only for original actor');
    expect(errors).toEqual([]);
  } finally {
    await independent.close();
  }
});

test('R4 stale tab discovers replacement cookie through expected sid and keeps original draft owner', async ({
  page,
}) => {
  await login(page, 'R4 original identity');
  const old = await (await page.request.get('/api/auth/me')).json();
  const boardId = await create(page);
  await startBoard(page, boardId);
  await composer(page).fill('Original actor draft');
  // Replace the shared cookie without a client hint to exercise the server fence.
  const loginResponse = await guestLoginRequest(page, 'R4 new identity');
  expect(loginResponse.ok()).toBe(true);
  const replacement = await loginResponse.json();
  expect(replacement.sessionId).not.toBe(old.sessionId);
  const denied = page.waitForResponse(
    (response) =>
      response.url().includes('/api/boards/my') && response.status() === 409,
  );
  await page.getByRole('link', { name: 'Мои доски', exact: true }).click();
  await denied;
  await expect(page.locator('.profile-link')).toContainText('R4 new identity');
  await expect(page).toHaveURL(/\/myboards$/);
  await joinBoard(page, boardId);
  await expect(composer(page)).toHaveValue('');
  const keys = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith('retro-card:')),
  );
  expect(
    keys.some((key) => key.startsWith(`retro-card:${old.user.sub}:`)),
  ).toBe(true);
  expect(
    keys.some((key) => key.startsWith(`retro-card:${replacement.user.sub}:`)),
  ).toBe(false);
});

test('R4 OAuth failure and login throttling use safe localized messages without automatic retries', async ({
  page,
}) => {
  await page.goto('/?authError=AUTH_OAUTH_FAILED');
  await expect(page.locator('.toast-region')).toContainText(
    'Не удалось завершить вход',
  );
  await expect(page).toHaveURL(/\/$/);
  let attempts = 0;
  await page.route('**/api/auth/guest', (route) => {
    attempts++;
    return route.fulfill({
      status: 429,
      json: {
        code: 'RATE_LIMITED',
        message: 'RATE_LIMITED',
        retryAfterMs: 1000,
      },
    });
  });
  await page.getByPlaceholder('Ваше имя').fill('R4 rate limited');
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page.locator('.toast-region')).toContainText(
    'Слишком много запросов',
  );
  expect(attempts).toBe(1);
  await expect(
    page.getByRole('button', { name: 'Продолжить как гость' }),
  ).toBeEnabled();
});

test('R4 pending and failed logout retains the exact editor and draft without a new START', async ({
  page,
}) => {
  const wire = await interceptBoard(page);
  await login(page, 'R4 logout failure editor');
  const boardId = await create(page);
  await startBoard(page, boardId);
  await wire.wait();
  const card = await addCard(page, 'R4 editor original');
  await beginEdit(page, card);
  const input = card.getByRole('textbox', {
    name: 'Редактировать карточку',
    exact: true,
  });
  await input.fill('R4 retained editor draft');
  const original = await input.elementHandle();
  const start = wire.commands
    .filter((entry) => entry.event === 'card:edit:start')
    .at(-1);
  let release;
  await page.route(
    '**/api/auth/logout',
    (route) =>
      new Promise((resolve) => {
        release = async () => {
          await route.fulfill({
            status: 503,
            json: { code: 'AUTH_UNAVAILABLE', message: 'AUTH_UNAVAILABLE' },
          });
          resolve();
        };
      }),
  );
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await expect(input).toHaveValue('R4 retained editor draft');
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  await release();
  await expect(page.locator('.toast-region')).toContainText(
    'Не удалось загрузить данные',
  );
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(input).toHaveValue('R4 retained editor draft');
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
  expect(
    wire.commands.filter((entry) => entry.event === 'card:edit:start'),
  ).toEqual([start]);
  await page.unroute('**/api/auth/logout');
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Продолжить как гость' }),
  ).toBeVisible();
});
