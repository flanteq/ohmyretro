import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';
import { issuePhotoAccountBrowserSession } from './r4-session-fixture';
import { interceptBoard, parseSocketPacket } from './r3-helpers';

async function login(page, name = 'Browser tester') {
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill(name);
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
}
async function create(page, name = 'Sprint browser test', password = '') {
  await page.getByRole('button', { name: 'Новая доска' }).click();
  await page.getByPlaceholder('Например, ретро спринта 24').fill(name);
  if (password)
    await page.getByPlaceholder('Пароль, если нужен').fill(password);
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page).toHaveURL(/\/board\//);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function enterBrainstorm(page) {
  await expect(page.locator('.board-aside')).toBeHidden();
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  await expect(page.locator('.phase-launch')).toHaveCount(0);
  await expect(page.locator('.board-heading .phase-label')).toHaveText(
    'Сбор идей',
  );
  await expect(page.locator('.warmup')).toHaveCount(0);
}

test('guest board, drafts, cards, comments, voting, reconnect and direct routes', async ({
  page,
  context,
}) => {
  const wire = await interceptBoard(page);
  const pollingAdmissions = [];
  page.on('request', (request) => {
    if (!new URL(request.url()).pathname.startsWith('/socket.io/')) return;
    for (const raw of (request.postData() || '').split('\x1e')) {
      const packet = parseSocketPacket(raw);
      if (packet?.event === 'board:join')
        pollingAdmissions.push({ ...packet, time: Date.now() });
    }
  });
  const admissions = () =>
    [
      ...pollingAdmissions,
      ...wire.commands.filter((entry) => entry.event === 'board:join'),
    ].sort((left, right) => left.time - right.time);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await login(page);
  await create(page);
  const boardUrl = page.url();
  await page.screenshot({
    path: '/app/test-results/board-start.png',
    fullPage: true,
  });
  await enterBrainstorm(page);
  const firstColumn = page.locator('.retro-column').first();
  await firstColumn
    .getByRole('textbox', { name: /Добавить карточку/ })
    .fill('A useful thought');
  await firstColumn
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  await expect(page.locator('.retro-card')).toHaveCount(1);
  await expect(
    firstColumn.getByRole('textbox', { name: /Добавить карточку/ }),
  ).toHaveValue('');
  const card = page.locator('.retro-card').first();
  await card.getByRole('button', { name: 'Показать комментарии' }).click();
  await card
    .getByPlaceholder('Напишите комментарий...')
    .fill('A useful comment');
  await card.getByRole('button', { name: 'Отправить' }).click();
  await expect(card.getByText('A useful comment')).toBeVisible();
  await firstColumn
    .getByRole('textbox', { name: /Добавить карточку/ })
    .fill('Preserved draft');
  await page.reload();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(
    page
      .locator('.retro-column')
      .first()
      .getByRole('textbox', { name: /Добавить карточку/ }),
  ).toHaveValue('Preserved draft');
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  await page.getByRole('button', { name: 'Голосование', exact: true }).click();
  await expect(page.locator('.board-heading .phase-label')).toHaveText(
    'Голосование',
  );
  await card.getByRole('button', { name: 'Проголосовать за карточку' }).click();
  await expect(
    card.getByRole('button', { name: 'Проголосовать за карточку' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await wire.wait();
  const beforeOffline = admissions();
  const admissionId = beforeOffline.at(-1).payload.admissionId;
  expect(admissionId).toEqual(expect.any(String));
  await context.setOffline(true);
  // Network emulation can leave an existing WebSocket alive on localhost.
  // Close the actual transport so this scenario exercises reconnect and resume.
  wire.disconnect();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'offline',
  );
  await expect(page.locator('.connection-banner')).toContainText(
    'Потеряно соединение с сервером',
  );
  await context.setOffline(false);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
    {
      timeout: 20000,
    },
  );
  const resumed = admissions().slice(beforeOffline.length);
  expect(resumed.length).toBeGreaterThan(0);
  expect(
    resumed.every(
      (entry) =>
        entry.payload.admissionId === admissionId &&
        entry.payload.admissionMode === 'resume',
    ),
  ).toBe(true);
  await expect(card.locator('.card-text')).toHaveText('A useful thought');
  await expect(
    card.getByRole('button', { name: 'Проголосовать за карточку' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await card.getByRole('button', { name: 'Показать комментарии' }).click();
  await expect(card.getByText('A useful comment')).toBeVisible();
  await page.goto('/profile');
  await expect(
    page.getByRole('heading', { name: 'Профиль', exact: true }),
  ).toBeVisible();
  await page.goto(boardUrl);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(page.locator('.retro-card')).toHaveCount(1);
  await page.screenshot({
    path: '/app/test-results/board-desktop.png',
    fullPage: true,
  });
  expect(errors).toEqual([]);
});

test('protected board requires its password for a second user', async ({
  page,
  browser,
}) => {
  await login(page, 'Protected owner');
  await create(page, 'Private retro', 'board-password');
  await expect(page.locator('.phase-launch')).not.toContainText('Ваша роль');
  await expect(page.locator('.warmup')).toBeVisible();
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    const gaps = await page.locator('.warmup').evaluate((element) => {
      const warmup = element.getBoundingClientRect();
      const launch = element.previousElementSibling.getBoundingClientRect();
      const button = element.nextElementSibling
        .querySelector('button')
        .getBoundingClientRect();
      const column = document
        .querySelector('.retro-column')
        .getBoundingClientRect();
      return {
        before: warmup.top - launch.bottom,
        after: button.top - warmup.bottom,
        belowToolbar: column.top - button.bottom,
      };
    });
    expect(gaps.before).toBeGreaterThanOrEqual(10);
    expect(Math.abs(gaps.before - gaps.after)).toBeLessThanOrEqual(1);
    expect(Math.abs(gaps.after - gaps.belowToolbar)).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(
    await page
      .locator('.warmup')
      .evaluate(
        (element) =>
          element.previousElementSibling.classList.contains('phase-launch') &&
          element.nextElementSibling.classList.contains('board-toolbar'),
      ),
  ).toBe(true);
  await expect(page.locator('.votes-pill')).toHaveCount(0);
  await expect(page.locator('.warmup-questions p')).toHaveCount(2);
  await page
    .getByRole('button', { name: 'Обновить вопросы', exact: true })
    .click();
  await expect(page.locator('.warmup-questions p')).toHaveCount(2);
  const url = page.url();
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  await visitor.goto(url);
  await expect(visitor.getByPlaceholder('Ваше имя')).toBeVisible();
  await visitor.getByPlaceholder('Ваше имя').fill('Visitor');
  await visitor.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(
    visitor.getByRole('heading', { name: 'Private retro' }),
  ).toBeVisible();
  await expect(visitor.locator('.retro-column')).toHaveCount(0);
  await visitor.getByLabel('Пароль', { exact: true }).fill('wrong-password');
  await visitor
    .getByRole('button', { name: 'Присоединиться', exact: true })
    .click();
  await expect(visitor.getByText('Неверный пароль')).toBeVisible();
  await visitor.getByLabel('Пароль', { exact: true }).fill('board-password');
  await visitor
    .getByRole('button', { name: 'Присоединиться', exact: true })
    .click();
  await expect(visitor.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(visitor.locator('.retro-column')).toHaveCount(3);
  await expect(
    visitor.getByText('Сбор идей запускает владелец или модератор доски.'),
  ).toBeVisible();
  await expect(visitor.locator('.phase-launch')).not.toContainText('Ваша роль');
  await expect(visitor.locator('.warmup')).toBeVisible();
  await expect(
    visitor.getByRole('button', { name: 'Начать сбор идей', exact: true }),
  ).toHaveCount(0);
  await enterBrainstorm(page);
  await expect(visitor.locator('.board-heading .phase-label')).toHaveText(
    'Сбор идей',
  );
  await expect(visitor.locator('.card-composer')).toHaveCount(3);
  await expect(visitor.locator('.warmup')).toHaveCount(0);
  await expect(visitor.locator('.board-move-hint')).toHaveCount(0);
  await expect(page.locator('.board-move-hint')).toHaveCount(0);
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  await expect(page.locator('.board-aside .board-move-hint')).toHaveCount(0);
  await expect(page.locator('.board-move-hint')).toHaveCount(0);
  await visitorContext.close();
});

test('responsive login, new board and preferences without legacy assets', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const legacy = [];
  page.on('request', (request) => {
    if (/bootstrap|fontawesome|\.hbs/.test(request.url()))
      legacy.push(request.url());
  });
  await login(page, 'Mobile tester');
  await create(page, 'Mobile retro');
  await enterBrainstorm(page);
  await page
    .locator('.retro-column')
    .first()
    .getByRole('textbox', { name: /Добавить карточку/ })
    .fill('A mobile thought');
  await page
    .locator('.retro-column')
    .first()
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  await expect(page.getByText('A mobile thought')).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const originalTextColor = await page
    .locator('body')
    .evaluate((element) => getComputedStyle(element).color);
  await page.getByRole('button', { name: 'Сменить тему' }).click();
  await expect(page.locator('body')).not.toHaveCSS('color', originalTextColor);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Язык', exact: true }).click();
  await page.getByRole('menuitemradio', { name: /English/ }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.screenshot({
    path: '/app/test-results/board-mobile.png',
    fullPage: true,
  });
  expect(legacy).toEqual([]);
});

test('grouping and moving cards with menus, then closing without exposing a password hash', async ({
  page,
}) => {
  await login(page, 'Grouping tester');
  await create(page, 'Grouping retro', 'private-password');
  await enterBrainstorm(page);
  for (const [index, text] of [
    [0, 'Idea A'],
    [1, 'Idea B'],
  ]) {
    const column = page.locator('.retro-column').nth(index);
    await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
    await column
      .getByRole('button', { name: 'Добавить карточку', exact: true })
      .click();
    await expect(
      page
        .locator('.retro-card')
        .filter({ has: page.locator('.card-text', { hasText: text }) }),
    ).toHaveCount(1);
  }
  const firstCard = page
    .locator('.retro-card')
    .filter({ has: page.locator('.card-text', { hasText: 'Idea A' }) });
  await firstCard.locator('.card-menu > button').click();
  await page.getByRole('menuitem', { name: 'Сгруппировать с…' }).click();
  await page.getByRole('menuitem', { name: 'Idea B', exact: true }).click();
  await expect(
    page.locator('.retro-column').nth(0).locator('.retro-card'),
  ).toHaveCount(0);
  await page.locator('.group-count').click();
  const child = page.locator('.nested-card');
  await expect(child.getByText('Idea A', { exact: true })).toBeVisible();
  await child.locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Разгруппировать', exact: true })
    .click();
  await expect(page.locator('.nested-card')).toHaveCount(0);
  await expect(
    page.locator('.retro-column').nth(1).locator('.retro-card'),
  ).toHaveCount(2);
  const promoted = page
    .locator('.retro-card')
    .filter({ has: page.locator('.card-text', { hasText: 'Idea A' }) });
  await promoted.locator('.card-menu > button').click();
  const firstColumnName = await page
    .locator('.retro-column')
    .first()
    .locator('h2')
    .textContent();
  await page.getByRole('menuitem', { name: 'Переместить в…' }).click();
  await page
    .getByRole('menuitem', { name: firstColumnName, exact: true })
    .click();
  await expect(
    page.locator('.retro-column').first().getByText('Idea A'),
  ).toBeVisible();
  const id = page.url().split('/').pop();
  const response = await boardPost(page, `/api/boards/${id}/close`);
  expect(response.ok()).toBe(true);
  expect((await response.json()).board).not.toHaveProperty('password_hash');
  await expect(page.locator('.board-heading .phase-label')).toHaveText(
    'Завершено',
  );
});

test('profile photo cropping and upload for an authenticated account', async ({
  page,
  context,
  baseURL,
}) => {
  const account = await issuePhotoAccountBrowserSession(context, baseURL);
  expect(account.user.type).toBe('google');
  await page.goto('/profile');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 300;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#548c65';
    ctx.fillRect(0, 0, 200, 300);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByLabel('Загрузить фото', { exact: true }).setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('canvas')).toBeVisible();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Сохранить', exact: true })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.profile-identity img')).toHaveAttribute(
    'src',
    /\/avatars\//,
  );
  await page.reload();
  await expect(page.locator('.profile-identity img')).toHaveAttribute(
    'src',
    /\/avatars\//,
  );
  await page.getByRole('button', { name: 'Удалить фото', exact: true }).click();
  await expect(page.locator('.profile-identity img')).toHaveCount(0);
});
