import { test, expect } from '@playwright/test';
import pg from 'pg';
import { lookup } from 'node:dns/promises';
import { boardPost, guestLoginRequest } from './board-api';
import { beginEdit, interceptBoard } from './r3-helpers';

// Isolated synthetic fixtures only. These captures render the actual compiled
// board and save preferences through its normal profile UI.
test.setTimeout(180000);
const palettes = [
  ['default', 'Тёплый лён'],
  ['porcelain', 'Синий фарфор'],
  ['saffron', 'Серебро и шафран'],
  ['rosewood', 'Розовое дерево'],
  ['sage', 'Шалфей'],
  ['lavender', 'Лаванда'],
];

async function seededBoard(page, baseURL) {
  const database = new URL(process.env.DATABASE_URL || 'invalid:');
  const origin = new URL(baseURL);
  if (
    process.env.NODE_ENV !== 'test' ||
    !['postgres:', 'postgresql:'].includes(database.protocol) ||
    database.hostname !== 'db' ||
    database.port !== '5432' ||
    database.pathname !== '/retro_test' ||
    origin.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost'].includes(origin.hostname) ||
    origin.port !== '3000'
  )
    throw new Error(
      'R15 board fixtures require the isolated loopback app and db:5432/retro_test',
    );
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const {
      rows: [target],
    } = await pool.query(
      'SELECT current_database() AS database,host(inet_server_addr()) AS address,inet_server_port() AS port',
    );
    const addresses = await lookup('db', { all: true });
    if (
      target.database !== 'retro_test' ||
      target.port !== 5432 ||
      !addresses.some(({ address }) => address === target.address)
    )
      throw new Error('R15 fixture database identity check failed');
    expect((await guestLoginRequest(page, 'R15 · ведущая')).ok()).toBe(true);
    const response = await boardPost(page, '/api/boards', {
      data: {
        board_name: 'Ретро команды · палитры R15',
        columns: ['0', '1', '2', '3'],
        column_names: [
          'Что помогло',
          'Что изменить',
          'Следующие шаги',
          'Вопросы',
        ],
        column_colors: ['blue', 'coral', 'violet', 'mint'],
      },
    });
    expect(response.ok()).toBe(true);
    const { boardId } = await response.json();
    const { user } = await (await page.request.get('/api/auth/me')).json();
    const { rows: columns } = await pool.query(
      'SELECT id FROM board_columns WHERE board_id=$1 ORDER BY position',
      [boardId],
    );
    const {
      rows: [offline],
    } = await pool.query(
      "INSERT INTO users(type,name) VALUES ('guest','R15 · Анна Соколова') RETURNING id",
    );
    await pool.query(
      "INSERT INTO board_members(board_id,user_id,role) VALUES ($1,$2,'participant')",
      [boardId, offline.id],
    );
    async function card(column, author, text, parent = null, order = 0) {
      const {
        rows: [row],
      } = await pool.query(
        "INSERT INTO column_cards(column_id,author_id,text,parent_id,created_at) VALUES ($1,$2,$3,$4,now()+$5::int*interval '1 second') RETURNING id",
        [columns[column].id, author, text, parent, order],
      );
      return row.id;
    }
    const parentId = await card(0, user.sub, 'Релизы стали предсказуемее'),
      childId = await card(
        0,
        offline.id,
        'Автоматизировали проверку миграций',
        parentId,
      ),
      editId = await card(1, user.sub, 'Уточнить критерии готовности');
    await card(0, user.sub, 'Общий чек-лист помогает всей команде', parentId);
    await card(2, offline.id, 'Запланировать проверку восстановления');
    await card(3, user.sub, 'Как сохранить общий контекст между встречами?');
    for (let i = 0; i < 12; i++)
      await card(
        0,
        user.sub,
        `Тема ${i + 1}: небольшой шаг для следующей встречи`,
        null,
        i + 1,
      );
    await pool.query(
      'INSERT INTO card_comments(card_id,author_id,text) VALUES ($1,$2,$3),($4,$2,$5)',
      [
        parentId,
        offline.id,
        'Особенно помог общий чек-лист перед релизом.',
        childId,
        'Добавим проверку обратной совместимости.',
      ],
    );
    return { boardId, parentId, childId, editId };
  } finally {
    await pool.end();
  }
}
async function join(page, boardId) {
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  await expect(page.locator('.phase-label')).toHaveText('Сбор идей');
}
async function settle(page) {
  await expect(
    page.locator(
      '.sidebar-enter-active,.sidebar-leave-active,.card-group-enter-active,.card-group-leave-active,.card-comments-enter-active,.card-comments-leave-active',
    ),
  ).toHaveCount(0);
}
async function profileTab(page) {
  const profile = await page.context().newPage();
  await profile.goto('/profile');
  await expect(profile.locator('.profile-preferences')).toBeVisible();
  return profile;
}
async function choosePalette(page, profile, id, label) {
  if ((await profile.locator('html').getAttribute('data-palette')) !== id) {
    await profile.getByRole('button', { name: /^Палитра:/ }).click();
    await profile
      .getByRole('menuitemradio', { name: label, exact: true })
      .click();
    await profile
      .getByRole('button', { name: 'Сохранить', exact: true })
      .click();
    await expect(profile.locator('html')).toHaveAttribute('data-palette', id);
  }
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('html')).toHaveAttribute('data-palette', id);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function theme(page, value) {
  if ((await page.locator('html').getAttribute('data-theme')) !== value)
    await page
      .getByRole('button', { name: 'Сменить тему', exact: true })
      .click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', value);
}
const card = (page, id) => page.locator(`[data-card-id="${id}"]`);

test('actual populated board: six palettes × light/dark × 1440/390, plus search and presentation', async ({
  page,
  baseURL,
}, testInfo) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = await seededBoard(page, baseURL);
  await join(page, fixture.boardId);
  const parent = card(page, fixture.parentId);
  await parent
    .getByRole('button', { name: 'Показать группу', exact: true })
    .click();
  await parent
    .locator(':scope > .card-face > .card-footer')
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();
  await expect(parent.locator('.comment-row').first()).toContainText(
    'Общий чек-лист',
    { ignoreCase: true },
  );
  const profile = await profileTab(page);
  const measurements = [];
  try {
    for (const [id, label] of palettes) {
      await choosePalette(page, profile, id, label);
      for (const mode of ['light', 'dark']) {
        await theme(page, mode);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          const people = page.locator('.participants-toggle');
          if (
            ((await people.getAttribute('aria-expanded')) === 'true') !==
            (width === 1440)
          )
            await people.click();
          await settle(page);
          await expect(card(page, fixture.childId)).toBeVisible();
          if (width === 1440) {
            await expect(
              page.locator('.participant-presence.online'),
            ).toHaveCount(1);
            await expect(
              page.locator('.participant-presence:not(.online)'),
            ).toHaveCount(1);
          }
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth + 1,
            ),
          ).toBe(true);
          const metrics = await page
            .locator('.retro-column')
            .first()
            .evaluate((element) => {
              const box = element.getBoundingClientRect(),
                style = getComputedStyle(document.documentElement);
              return {
                width: box.width,
                height: box.height,
                font: style.fontFamily,
                bg: style.getPropertyValue('--bg').trim(),
                primary: style.getPropertyValue('--primary').trim(),
              };
            });
          measurements.push({ palette: id, theme: mode, width, ...metrics });
          await page.screenshot({
            path: testInfo.outputPath(`board-${id}-${mode}-${width}.png`),
            fullPage: true,
          });
        }
      }
    }
    await page.locator('.board-search-trigger').click();
    await page
      .getByRole('searchbox', { name: 'Текст карточки', exact: true })
      .fill('миграций');
    await expect(page.getByRole('dialog')).toContainText('Совпадение в стопке');
    await page.screenshot({
      path: testInfo.outputPath('board-search-lavender-dark-390.png'),
    });
    await page.keyboard.press('Escape');
    const controls = page.locator('.controls-toggle');
    if ((await controls.getAttribute('aria-expanded')) !== 'true')
      await controls.click();
    await page
      .getByRole('button', { name: 'Другие переходы', exact: true })
      .click();
    await page
      .getByRole('menuitem', { name: 'Обсуждение', exact: true })
      .click();
    await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
    if ((await controls.getAttribute('aria-expanded')) === 'true')
      await controls.click();
    await parent
      .locator(':scope > .card-face > .card-footer .card-menu > button')
      .click();
    await page
      .getByRole('menuitem', { name: 'Презентация', exact: true })
      .click();
    await expect(page.locator('.presentation-root')).toHaveAttribute(
      'data-card-id',
      fixture.parentId,
    );
    await settle(page);
    await page.screenshot({
      path: testInfo.outputPath('board-presentation-lavender-dark-390.png'),
    });
    await choosePalette(page, profile, 'porcelain', 'Синий фарфор');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await theme(page, 'light');
    await settle(page);
    await expect(page.locator('.presentation-root')).toHaveAttribute(
      'data-card-id',
      fixture.parentId,
    );
    await page.screenshot({
      path: testInfo.outputPath('board-presentation-porcelain-light-1440.png'),
    });
    await testInfo.attach('palette-measurements', {
      body: JSON.stringify(measurements, null, 2),
      contentType: 'application/json',
    });
    expect(errors).toEqual([]);
  } finally {
    await profile.close();
  }
});

test('profile palette save preserves the mounted board, composer draft, scroll and active edit lease', async ({
  page,
  baseURL,
}, testInfo) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  const fixture = await seededBoard(page, baseURL);
  const wire = await interceptBoard(page);
  await join(page, fixture.boardId);
  const input = await beginEdit(page, card(page, fixture.editId));
  await input.fill('Личный черновик редактора R15');
  const composer = page
    .locator('.retro-column')
    .first()
    .getByRole('textbox', { name: /Добавить карточку/ });
  await composer.fill('Новая идея: ещё не опубликована');
  const list = page.locator('.column-cards').first();
  await list.evaluate((element) => {
    element.scrollTop = 80;
  });
  const scroll = await list.evaluate((element) => element.scrollTop);
  expect(scroll).toBeGreaterThan(0);
  const boardNode = await page.locator('.board-page').elementHandle(),
    inputNode = await input.elementHandle();
  const start = wire.received.find(
    (entry) =>
      entry.command?.event === 'card:edit:start' &&
      entry.response?.edit?.cardId === fixture.editId,
  );
  expect(start?.response.edit.editId).toBeTruthy();
  const editId = start.response.edit.editId,
    connectionCount = wire.connections;
  const initialCommands = wire.commands.length;
  const profile = await profileTab(page);
  try {
    await choosePalette(page, profile, 'porcelain', 'Синий фарфор');
    await expect(input).toHaveValue('Личный черновик редактора R15');
    await expect(input).toBeEditable();
    await expect(composer).toHaveValue('Новая идея: ещё не опубликована');
    expect(
      await boardNode.evaluate(
        (node) => node === document.querySelector('.board-page'),
      ),
    ).toBe(true);
    expect(
      await inputNode.evaluate(
        (node) => node === document.querySelector('.card-edit-form textarea'),
      ),
    ).toBe(true);
    expect(await list.evaluate((element) => element.scrollTop)).toBe(scroll);
    expect(wire.connections).toBe(connectionCount);
    expect(
      wire.commands
        .slice(initialCommands)
        .filter((entry) =>
          ['card:edit:start', 'card:edit:cancel'].includes(entry.event),
        ),
    ).toEqual([]);
    await expect
      .poll(
        () =>
          wire.received.some(
            (entry) =>
              entry.command?.event === 'card:edit:heartbeat' &&
              entry.command.payload.editId === editId &&
              entry.response?.ok === true,
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('palette-change-retained-editor.png'),
      fullPage: true,
    });
    await card(page, fixture.editId)
      .getByRole('button', { name: 'Сохранить', exact: true })
      .click();
    await expect(card(page, fixture.editId).locator('.card-text')).toHaveText(
      'Личный черновик редактора R15',
    );
    expect(
      wire.commands.findLast((entry) => entry.event === 'card:edit:save')
        ?.payload.editId,
    ).toBe(editId);
    await expect(composer).toHaveValue('Новая идея: ещё не опубликована');
    expect(errors).toEqual([]);
  } finally {
    await profile.close();
  }
});
