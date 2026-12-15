import { boardPost } from './board-api';
import { interceptBoard, parseSocketPacket } from './r3-helpers';
import { test, expect } from '@playwright/test';
import pg from 'pg';

async function login(page, name) {
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill(name);
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
}
async function openBoard(page, name = 'UX regression') {
  await login(page, 'UX owner');
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: name,
      columns: ['0', '1', '2'],
      column_names: ['Good', 'Improve', 'Next'],
      column_colors: ['blue', 'coral', 'violet'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  await expect(page.locator('.phase-launch')).toHaveCount(0);
  return boardId;
}
async function seed(page, boardId, callback) {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Requires isolated test database');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { user } = await (await page.request.get('/api/auth/me')).json();
    const { rows: columns } = await pool.query(
      'SELECT * FROM board_columns WHERE board_id = $1 ORDER BY position',
      [boardId],
    );
    await callback(pool, columns, user.sub);
  } finally {
    await pool.end();
  }
  await page.reload();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function add(page, index, text) {
  const column = page.locator('.retro-column').nth(index);
  await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  await expect(
    column.locator('.card-text').filter({ hasText: text }),
  ).toBeVisible();
}
async function dragStart(page, locator) {
  await expect(
    page.locator('.card-group-enter-active, .card-group-leave-active'),
  ).toHaveCount(0);
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + 35, box.y + 25);
  await page.mouse.down();
  await page.mouse.move(box.x + 45, box.y + 35, { steps: 5 });
}

test('board toolbar aligns its actions and sorting dropdown changes cards and remembers the selection', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  const boardId = await openBoard(page);
  await seed(page, boardId, async (pool, columns, userId) => {
    const texts = ['Oldest', 'Most votes', 'Most comments'];
    for (let index = 0; index < texts.length; index++) {
      const {
        rows: [card],
      } = await pool.query(
        'INSERT INTO column_cards (column_id, author_id, text, created_at) VALUES ($1, $2, $3, $4) RETURNING id',
        [columns[0].id, userId, texts[index], new Date(2026, 0, index + 1)],
      );
      if (index === 1)
        await pool.query(
          'INSERT INTO card_likes (card_id, author_id) VALUES ($1, $2)',
          [card.id, userId],
        );
      if (index === 2)
        await pool.query(
          'INSERT INTO card_comments (card_id, author_id, text) VALUES ($1, $2, $3)',
          [card.id, userId, 'A comment'],
        );
    }
  });
  const toolbar = page.locator('.board-toolbar');
  const trigger = toolbar.getByRole('button', { name: /^Сортировка:/ });
  const menu = toolbar.getByRole('menu', { name: 'Сортировка', exact: true });
  const cards = page.locator('.retro-column').first().locator('.card-text');
  await expect(page.locator('.board-heading .board-name-cue')).toHaveText(
    'UX regression',
  );
  await expect(page.locator('.board-heading .controls-toggle')).toHaveCount(0);
  await expect(toolbar.getByRole('combobox')).toHaveCount(0);
  await toolbar
    .getByRole('button', { name: 'Управление', exact: true })
    .click();
  const settings = toolbar.locator('.controls-toggle');
  await expect(settings.locator('span')).toHaveText('Управление');
  await expect(settings.locator('span')).toBeVisible();
  await expect(settings).toHaveClass(/\bsecondary\b/);
  await expect(settings).toHaveClass(/\bactive\b/);
  await expect(settings).toHaveCSS(
    'background-color',
    await toolbar
      .locator('.participants-toggle')
      .evaluate((button) => getComputedStyle(button).backgroundColor),
  );
  await page.getByRole('spinbutton', { name: 'Минуты', exact: true }).fill('4');
  await page.getByRole('button', { name: 'Запустить', exact: true }).click();
  await expect(toolbar.locator('.timer-pill')).toBeVisible();
  await toolbar
    .getByRole('button', { name: 'Управление', exact: true })
    .click();
  const checkAlignment = async () => {
    const boxes = await toolbar
      .locator(
        '.participants-toggle, .timer-pill, .sort-trigger, .board-toolbar-actions > button',
      )
      .evaluateAll((elements) =>
        elements
          .map((el) => {
            const box = el.getBoundingClientRect();
            return {
              height: box.height,
              center: box.y + box.height / 2,
              x: box.x,
            };
          })
          .filter((box) => box.height > 0),
      );
    expect(boxes).toHaveLength(page.viewportSize().width < 760 ? 4 : 6);
    expect(boxes.map((box) => box.height)).toEqual(
      Array(boxes.length).fill(32),
    );
    for (const box of boxes)
      expect(Math.abs(box.center - boxes[0].center)).toBeLessThanOrEqual(1);
    for (let index = 1; index < boxes.length; index++)
      expect(boxes[index].x).toBeGreaterThan(boxes[index - 1].x);
    const row = await toolbar.boundingBox();
    const actions = await toolbar
      .locator('.board-toolbar-actions')
      .boundingBox();
    expect(
      Math.abs(row.x + row.width - actions.x - actions.width),
    ).toBeLessThanOrEqual(1);
  };
  await checkAlignment();
  await expect(cards).toHaveText(['Oldest', 'Most votes', 'Most comments']);
  await trigger.click();
  await expect(
    menu.getByRole('menuitemradio', { name: 'По времени', exact: true }),
  ).toBeFocused();
  await menu
    .getByRole('menuitemradio', { name: 'По голосам', exact: true })
    .click();
  await expect(cards).toHaveText(['Most votes', 'Oldest', 'Most comments']);
  await trigger.click();
  await menu
    .getByRole('menuitemradio', { name: 'По комментариям', exact: true })
    .click();
  await expect(cards).toHaveText(['Most comments', 'Oldest', 'Most votes']);
  await trigger.click();
  await page.locator('.board-heading h1').click();
  await expect(menu).toHaveCount(0);
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(cards).toHaveText(['Oldest', 'Most votes', 'Most comments']);
  await trigger.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.reload();
  await expect(trigger).toHaveAttribute(
    'aria-label',
    'Сортировка: По комментариям',
  );
  await expect(cards).toHaveText(['Most comments', 'Oldest', 'Most votes']);
  await trigger.click();
  await expect(
    menu.getByRole('menuitemradio', { name: 'По комментариям', exact: true }),
  ).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({
    path: '/app/test-results/toolbar-light.png',
    animations: 'disabled',
  });
  await page.getByRole('button', { name: 'Сменить тему' }).click();
  await trigger.click();
  await page.screenshot({
    path: '/app/test-results/toolbar-dark.png',
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAlignment();
  await expect(settings.locator('span')).toBeHidden();
  await expect(settings).toBeVisible();
  await trigger.click();
  const bounds = await menu.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: '/app/test-results/toolbar-mobile.png',
    animations: 'disabled',
  });
});

test('phase menu survives an unchanged late snapshot and closes for real phase, readiness and role changes', async ({
  page,
  browser,
}) => {
  const wire = await interceptBoard(page);
  let heldVotingSnapshot = false;
  wire.filter = (entry) => {
    if (
      !heldVotingSnapshot &&
      entry.event === 'board:state' &&
      entry.payload.board?.phase === 'voting'
    ) {
      heldVotingSnapshot = true;
      return 'hold';
    }
  };
  const delivered = new Set();
  page.on('websocket', (socket) =>
    socket.on('framereceived', (frame) => {
      const packet = parseSocketPacket(frame.payload);
      if (packet?.event === 'board:state')
        delivered.add(packet.payload.requestId);
    }),
  );
  const boardId = await openBoard(page, 'Late phase snapshot');
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  const controls = page.locator('.phase-controls');
  const menu = controls.getByRole('menu');
  const trigger = controls.getByRole('button', {
    name: 'Другие переходы',
    exact: true,
  });
  await controls.locator('.phase-next').click();
  await expect(page.locator('.phase-label')).toHaveText('Голосование');
  await expect.poll(() => wire.held.length).toBe(1);
  await expect(trigger).toBeEnabled();
  await trigger.click();
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Сбор идей',
    'Завершить ретро',
  ]);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  wire.held[0].release();
  await expect
    .poll(() => delivered.has(wire.held[0].payload.requestId))
    .toBe(true);
  // Observe a rendered frame after native delivery, rather than waiting a fixed delay.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Сбор идей',
    'Завершить ретро',
  ]);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  wire.disconnect();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(trigger).toBeEnabled();
  await trigger.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  const moderatorContext = await browser.newContext({
    viewport: { width: 1440, height: 950 },
  });
  try {
    const moderator = await moderatorContext.newPage();
    await login(moderator, 'Phase moderator');
    await moderator.goto(`/board/${boardId}`);
    await expect(moderator.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const people = page.locator('.participants-toggle');
    if ((await people.getAttribute('aria-expanded')) !== 'true')
      await people.click();
    const row = page
      .locator('.participant-entry')
      .filter({ hasText: 'Phase moderator' });
    const setRole = async (label) => {
      await row.locator('.participant-trigger').click();
      await row
        .getByRole('menuitemradio', { name: label, exact: true })
        .click();
      await expect(row.locator('.participant-role')).toHaveText(label);
    };
    await setRole('Модератор');
    await moderator
      .getByRole('button', { name: 'Управление', exact: true })
      .click();
    const moderatorControls = moderator.locator('.phase-controls');
    const moderatorMenu = moderatorControls.getByRole('menu');
    const moderatorTrigger = moderatorControls.getByRole('button', {
      name: 'Другие переходы',
      exact: true,
    });
    await moderatorTrigger.click();
    await expect(moderatorMenu.getByRole('menuitem').first()).toBeFocused();
    const ownerControls = page.locator('.controls-toggle');
    if ((await ownerControls.getAttribute('aria-expanded')) !== 'true')
      await ownerControls.click();
    await page.locator('.phase-controls .phase-next').click();
    await expect(moderator.locator('.phase-label')).toHaveText('Обсуждение');
    await expect(moderatorMenu).toHaveCount(0);
    await moderatorTrigger.click();
    await expect(moderatorMenu.getByRole('menuitem').first()).toBeFocused();
    if ((await people.getAttribute('aria-expanded')) !== 'true')
      await people.click();
    await setRole('Участник');
    await expect(moderatorControls).toHaveCount(0);
    await expect(moderatorMenu).toHaveCount(0);
  } finally {
    await moderatorContext.close();
  }
});

test('participant role menu preserves an equal late users snapshot and closes for actual guard changes', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1440, height: 950 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const wire = await interceptBoard(page);
  const delivered = new Set();
  page.on('websocket', (socket) =>
    socket.on('framereceived', (frame) => {
      const packet = parseSocketPacket(frame.payload);
      if (packet?.event === 'board:state')
        delivered.add(packet.payload.requestId);
    }),
  );
  const boardId = await openBoard(page, 'Late participant role snapshot');
  await add(page, 0, 'Presentation guard target');
  const peerName = 'Role snapshot peer';
  const peerContext = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 950 },
  });
  const subjectContext = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 950 },
  });
  const moderatorContext = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 950 },
  });
  const remoteModerator = await moderatorContext.newPage();
  remoteModerator.on('pageerror', (error) => errors.push(error.message));
  const moderatorWire = await interceptBoard(remoteModerator);
  const frames = (target) =>
    target.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
  const roleRow = (target, name = peerName) =>
    target.locator('.participant-entry').filter({ hasText: name });
  const openRole = async (target, name = peerName) => {
    const people = target.locator('.participants-toggle');
    if ((await people.getAttribute('aria-expanded')) !== 'true')
      await people.click();
    await expect(
      target.locator('.sidebar-enter-active, .sidebar-leave-active'),
    ).toHaveCount(0);
    await roleRow(target, name).locator('.participant-trigger').click();
    await expect(roleRow(target, name).getByRole('menu')).toBeVisible();
  };
  const changeRole = async (target, transport, label, name = peerName) => {
    const acknowledgements = () =>
      transport.received.filter(
        (entry) => entry.response && entry.command?.event === 'role:set',
      ).length;
    const before = acknowledgements();
    await openRole(target, name);
    await roleRow(target, name)
      .getByRole('menuitemradio', { name: label, exact: true })
      .click();
    await expect.poll(acknowledgements).toBe(before + 1);
    await expect(roleRow(target, name).locator('.participant-role')).toHaveText(
      label,
    );
    await expect(roleRow(target, name).getByRole('menu')).toHaveCount(0);
    // Exclude the command's own asynchronous close before opening another menu.
    await frames(target);
  };
  try {
    const peer = await peerContext.newPage();
    peer.on('pageerror', (error) => errors.push(error.message));
    await login(peer, peerName);
    await peer.goto(`/board/${boardId}`);
    await expect(peer.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const moderatorName = 'Role snapshot moderator';
    await login(remoteModerator, moderatorName);
    await remoteModerator.goto(`/board/${boardId}`);
    await expect(remoteModerator.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(roleRow(page).locator('.participant-role')).toHaveText(
      'Участник',
    );
    await changeRole(page, wire, 'Модератор', moderatorName);
    let captured = false;
    wire.filter = (entry) => {
      if (
        !captured &&
        entry.event === 'board:state' &&
        entry.payload.users?.some(
          (user) => user.name === peerName && user.role === 'readonly',
        )
      ) {
        captured = true;
        return 'hold';
      }
    };
    await changeRole(page, wire, 'Наблюдатель');
    await expect.poll(() => wire.held.length).toBe(1);
    await page.evaluate(() => {
      window.roleMenuScrollEvents = [];
      document.addEventListener(
        'scroll',
        (event) =>
          window.roleMenuScrollEvents.push({
            tag: event.target.tagName,
            className: event.target.className,
            top: event.target.scrollTop,
          }),
        true,
      );
    });
    const inspect = () =>
      page.evaluate(() => {
        const roles = {
          Владелец: 'owner',
          Модератор: 'moderator',
          Участник: 'participant',
          Наблюдатель: 'readonly',
        };
        return {
          idRoles: [...document.querySelectorAll('.participant-entry')]
            .map((entry) => [
              entry.dataset.userId,
              roles[
                entry.querySelector('.participant-role').textContent.trim()
              ],
            ])
            .sort((a, b) => a[0].localeCompare(b[0])),
          connection: document.querySelector('.board-page').dataset.connection,
          presenting: document
            .querySelector('.board-page')
            .classList.contains('is-presenting'),
          scroll: {
            x: scrollX,
            y: scrollY,
            list: document.querySelector('.participant-list').scrollTop,
          },
          scrollEvents: window.roleMenuScrollEvents,
        };
      });
    const row = roleRow(page);
    const selected = row.getByRole('menuitemradio', {
      name: 'Наблюдатель',
      exact: true,
    });
    await openRole(page);
    await expect(selected).toBeFocused();
    await frames(page);
    const before = await inspect();
    const held = wire.held[0];
    expect(
      held.payload.users
        .map((user) => [user.id, user.role])
        .sort((a, b) => a[0].localeCompare(b[0])),
    ).toEqual(before.idRoles);
    held.release();
    await expect.poll(() => delivered.has(held.payload.requestId)).toBe(true);
    await frames(page);
    const after = await inspect();
    expect(after).toEqual(before);
    await expect(row.getByRole('menu')).toBeVisible();
    await expect(selected).toBeChecked();
    await expect(selected).toBeFocused();
    await testInfo.attach('native-equal-role-snapshot', {
      contentType: 'application/json',
      body: JSON.stringify({
        requestId: held.payload.requestId,
        before,
        after,
      }),
    });

    // Another actor performs the mutation: this client must close via its guard.
    await changeRole(remoteModerator, moderatorWire, 'Участник');
    await expect(row.getByRole('menu')).toHaveCount(0);
    await expect(row.locator('.participant-trigger')).toBeFocused();
    await openRole(page);
    wire.disconnect();
    await expect(page.locator('.board-page')).not.toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(row.getByRole('menu')).toHaveCount(0);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(row.locator('.participant-trigger')).toBeEnabled();

    await changeRole(page, wire, 'Модератор');
    const controls = remoteModerator.locator('.controls-toggle');
    if ((await controls.getAttribute('aria-expanded')) !== 'true')
      await controls.click();
    await expect(
      remoteModerator.locator('.sidebar-enter-active, .sidebar-leave-active'),
    ).toHaveCount(0);
    await remoteModerator
      .getByRole('button', { name: 'Другие переходы', exact: true })
      .click();
    await remoteModerator
      .getByRole('menuitem', { name: 'Обсуждение', exact: true })
      .click();
    await expect(peer.locator('.phase-label')).toHaveText('Обсуждение');
    await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
    await openRole(page);
    await peer.locator('.retro-card .card-menu > button').first().click();
    await peer
      .getByRole('menuitem', { name: 'Презентация', exact: true })
      .click();
    await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
    await expect(page.locator('.participant-role-menu')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          (peerId) => {
            const active = document.activeElement;
            return (
              active?.id === 'presentation-heading' ||
              active ===
                document.querySelector(
                  `[data-user-id="${peerId}"] .participant-trigger`,
                )
            );
          },
          held.payload.users.find((user) => user.name === peerName).id,
        ),
      )
      .toBe(true);
    await peer.locator('.presentation-picker .presentation-stop').click();
    await expect(page.locator('.board-page')).not.toHaveClass(/is-presenting/);
    await expect(peer.locator('.board-page')).not.toHaveClass(/is-presenting/);

    const subject = await subjectContext.newPage();
    subject.on('pageerror', (error) => errors.push(error.message));
    const subjectName = 'Role fallback subject';
    await login(subject, subjectName);
    await subject.goto(`/board/${boardId}`);
    await expect(
      roleRow(peer, subjectName).locator('.participant-role'),
    ).toHaveText('Участник');
    await openRole(peer, subjectName);
    await changeRole(page, wire, 'Участник');
    await expect(peer.locator('.participant-role-menu')).toHaveCount(0);
    await expect(peer.locator('.participants-panel h2')).toBeFocused();
    expect(errors).toEqual([]);
  } finally {
    await moderatorContext.close();
    await subjectContext.close();
    await peerContext.close();
  }
});

test('phase split button follows the flow and offers only alternative transitions in its menu', async ({
  page,
}) => {
  await openBoard(page);
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  const controls = page.locator('.phase-controls');
  const next = controls.locator('.phase-next');
  const trigger = controls.getByRole('button', {
    name: 'Другие переходы',
    exact: true,
  });
  const menu = controls.getByRole('menu');
  await expect(next).toHaveText('Голосование');
  await expect(controls.locator('.phase-split > button')).toHaveCount(2);
  await expect(
    page.getByRole('button', { name: 'Завершить ретроспективу?', exact: true }),
  ).toHaveCount(0);
  await trigger.click();
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Обсуждение',
    'Завершить ретро',
  ]);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await page.locator('.board-aside h2').click();
  await expect(menu).toHaveCount(0);
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
  await expect(menu).toHaveCount(0);
  await expect(next).toHaveText('Завершить ретро');
  await trigger.click();
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Сбор идей',
    'Голосование',
  ]);
  await menu.getByRole('menuitem', { name: 'Сбор идей', exact: true }).click();
  await expect(next).toHaveText('Голосование');
  await next.click();
  await expect(page.locator('.phase-label')).toHaveText('Голосование');
  await expect(next).toHaveText('Обсуждение');
  await trigger.click();
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Сбор идей',
    'Завершить ретро',
  ]);
  await page.screenshot({ path: '/app/test-results/phase-controls-light.png' });
  await page.getByRole('button', { name: 'Сменить тему' }).click();
  await trigger.click();
  await page.screenshot({ path: '/app/test-results/phase-controls-dark.png' });
  await page.keyboard.press('Escape');
  await next.click();
  await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
  await next.click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Назад', exact: true })
    .click();
  await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
  await next.click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Завершить ретро', exact: true })
    .click();
  await expect(page.locator('.phase-label')).toHaveText('Завершено');
  await expect(controls).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Открыть снова', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Открыть снова', exact: true })
    .click();
  await expect(page.locator('.phase-launch')).toBeVisible();
  await expect(controls).toHaveCount(0);
});

test('voting keeps other like buttons stable and comments work through active phases', async ({
  page,
}) => {
  await openBoard(page);
  await expect(page.locator('.votes-pill')).toHaveCount(0);
  await add(page, 0, 'First topic');
  await add(page, 0, 'Second topic');
  const card = page.locator('.retro-card').first();
  await card.getByRole('button', { name: 'Показать комментарии' }).click();
  await expect(card.locator('.comment-form')).toBeVisible();
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  await page.getByRole('button', { name: 'Голосование', exact: true }).click();
  await expect(page.locator('.votes-pill')).toBeVisible();
  const otherLike = page
    .locator('.retro-card')
    .nth(1)
    .getByRole('button', { name: 'Проголосовать за карточку' });
  await expect(otherLike).toBeEnabled();
  await otherLike.evaluate((element) => {
    window.likeChanges = [];
    window.likeObserver = new MutationObserver((records) => {
      window.likeChanges.push(...records.map((record) => record.attributeName));
    });
    window.likeObserver.observe(element, {
      attributes: true,
      attributeFilter: ['disabled', 'class', 'style'],
    });
  });
  const like = card.getByRole('button', { name: 'Проголосовать за карточку' });
  for (const pressed of ['true', 'false']) {
    await like.click();
    await expect(like).toHaveAttribute('aria-pressed', pressed);
    await expect(like).toBeEnabled();
  }
  expect(
    await page.evaluate(() => {
      window.likeObserver.disconnect();
      return window.likeChanges;
    }),
  ).toEqual([]);
  await card
    .getByPlaceholder('Напишите комментарий...')
    .fill('Clarification while voting');
  await card.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(card.getByText('Clarification while voting')).toBeVisible();
  await page.getByRole('button', { name: 'Обсуждение', exact: true }).click();
  await expect(page.locator('.votes-pill')).toHaveCount(0);
  await expect(card.locator('.comment-form')).toBeVisible();
  await card
    .getByPlaceholder('Напишите комментарий...')
    .fill('Follow-up during discussion');
  await card.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(card.getByText('Follow-up during discussion')).toBeVisible();
  const boardId = page.url().split('/').pop();
  expect((await boardPost(page, `/api/boards/${boardId}/close`)).ok()).toBe(
    true,
  );
  await expect(page.locator('.phase-label')).toHaveText('Завершено');
  await expect(page.locator('.comment-form')).toHaveCount(0);
  await expect(page.locator('.votes-pill')).toHaveCount(0);
  await expect(card.getByText('Clarification while voting')).toBeVisible();
});

test('drop preview follows the mouse, distinguishes grouping, and clears on cancel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await openBoard(page);
  await add(page, 0, 'Dragged thought');
  await add(page, 1, 'Group target');
  const source = page
    .locator('.card-text')
    .filter({ hasText: /^Dragged thought$/ })
    .locator('xpath=ancestor::article[1]');
  const target = page
    .locator('.card-text')
    .filter({ hasText: /^Group target$/ })
    .locator('xpath=ancestor::article[1]');
  const second = page.locator('.retro-column').nth(1);
  const empty = await second.locator('.column-cards').boundingBox();
  await dragStart(page, source);
  await page.mouse.move(empty.x + 50, empty.y + empty.height - 25, {
    steps: 15,
  });
  await expect(second).toHaveClass(/is-drop-column/);
  await expect(page.locator('.column-drop-cue')).toHaveText(
    'Переместить в колонку',
  );
  const box = await target.boundingBox();
  await page.mouse.move(box.x + 60, box.y + 40, { steps: 15 });
  await expect(target).toHaveClass(/is-drop-card/);
  await expect(second).not.toHaveClass(/is-drop-column/);
  await page.screenshot({ path: '/app/test-results/drop-group.png' });
  await page.mouse.up();
  await expect(target).toHaveClass(/is-card-stack/);
  await page.screenshot({ path: '/app/test-results/card-stack.png' });
  await expect(page.locator('.is-drop-card, .is-drop-column')).toHaveCount(0);
  expect(
    await target.evaluate((el) => getComputedStyle(el, '::after').content),
  ).toBe('""');
  await target.getByRole('button', { name: 'Показать группу' }).click();
  const child = page.locator('.nested-card');
  await expect(
    child.locator('.card-text').filter({ hasText: /^Dragged thought$/ }),
  ).toBeVisible();
  await expect(child.locator('.card-actions, .comments')).toHaveCount(0);
  await dragStart(page, child);
  await page.mouse.move(empty.x + 50, empty.y + empty.height - 25, {
    steps: 15,
  });
  await expect(second).toHaveClass(/is-drop-column/);
  await page.mouse.up();
  await expect(page.locator('.nested-card')).toHaveCount(0);
  await expect(second.locator('.retro-card')).toHaveCount(2);
  const moved = second
    .locator('.card-text')
    .filter({ hasText: /^Dragged thought$/ })
    .locator('xpath=ancestor::article[1]');
  const first = page.locator('.retro-column').first();
  const firstBox = await first.locator('.column-cards').boundingBox();
  await dragStart(page, moved);
  await page.mouse.move(firstBox.x + 40, firstBox.y + 80, { steps: 15 });
  await expect(first).toHaveClass(/is-drop-column/);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.is-drop-card, .is-drop-column')).toHaveCount(0);
  await expect(
    second.locator('.card-text').filter({ hasText: /^Dragged thought$/ }),
  ).toBeVisible();
  await dragStart(page, moved);
  await page.mouse.move(firstBox.x + 40, firstBox.y + 80, { steps: 15 });
  await expect(first).toHaveClass(/is-drop-column/);
  await page.mouse.up();
  await expect(
    first.locator('.card-text').filter({ hasText: /^Dragged thought$/ }),
  ).toBeVisible();
  await page.reload();
  await expect(
    first.locator('.card-text').filter({ hasText: /^Dragged thought$/ }),
  ).toBeVisible();
  const movedBack = first.locator('.retro-card');
  await dragStart(page, movedBack);
  const blank = await second.locator('.column-cards').boundingBox();
  await page.mouse.move(blank.x + 50, blank.y + blank.height - 25, {
    steps: 15,
  });
  await expect(second).toHaveClass(/is-drop-column/);
  const id = page.url().split('/').pop();
  expect((await boardPost(page, `/api/boards/${id}/close`)).ok()).toBe(true);
  await expect(
    page.locator('.is-drop-card, .is-drop-column, .card-grabbed'),
  ).toHaveCount(0);
  await page.mouse.up();
  await expect(page.locator('.toast-error')).toHaveCount(0);
});

test('long columns scroll independently and nested comment removal leaves no separators', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const boardId = await openBoard(page);
  await seed(page, boardId, async (pool, columns, userId) => {
    const {
      rows: [parent],
    } = await pool.query(
      'INSERT INTO column_cards (column_id, author_id, text) VALUES ($1, $2, $3) RETURNING id',
      [columns[0].id, userId, 'Stack parent'],
    );
    const {
      rows: [child],
    } = await pool.query(
      'INSERT INTO column_cards (column_id, author_id, text, parent_id) VALUES ($1, $2, $3, $4) RETURNING id',
      [columns[0].id, userId, 'Nested thought', parent.id],
    );
    await pool.query(
      'INSERT INTO card_comments (card_id, author_id, text) VALUES ($1, $2, $3)',
      [child.id, userId, 'Last nested comment'],
    );
    await pool.query(
      "INSERT INTO column_cards (column_id, author_id, text) SELECT $1, $2, 'Long column ' || n FROM generate_series(1, 35) n",
      [columns[1].id, userId],
    );
  });
  await page.getByRole('button', { name: 'Показать группу' }).click();
  const child = page.locator('.nested-card');
  await child.getByRole('button', { name: 'Показать комментарии' }).click();
  await expect(child.getByText('Last nested comment')).toBeVisible();
  await child
    .locator('.comment-row')
    .getByRole('button', { name: 'Удалить', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Удалить', exact: true })
    .click();
  await expect(child.locator('.card-actions, .comments')).toHaveCount(0);
  const second = page.locator('.retro-column').nth(1);
  const scroll = second.locator('.column-cards');
  expect(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
    true,
  );
  await scroll.hover();
  await page.mouse.wheel(0, 3000);
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  expect(
    await page.evaluate(() => ({
      top: window.scrollY,
      overflow: document.documentElement.scrollHeight > innerHeight,
    })),
  ).toEqual({ top: 0, overflow: false });
  await expect(second.locator('.column-heading')).toBeInViewport();
  await expect(second.locator('.card-composer')).toBeInViewport();
  const bg = await child
    .locator(':scope > .card-face')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(
    await second
      .locator('.retro-card > .card-face')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe(bg);
  await page.screenshot({ path: '/app/test-results/board-ux.png' });
  await page.getByRole('button', { name: 'Сменить тему' }).click();
  expect(
    await child
      .locator(':scope > .card-face')
      .evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe(bg);
});

test('role dropdown overlays participants without shifting or scrolling the list and stays inside the viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const boardId = await openBoard(page);
  await seed(page, boardId, async (pool) => {
    for (let index = 0; index < 18; index++) {
      const {
        rows: [user],
      } = await pool.query(
        "INSERT INTO users (type, name) VALUES ('guest', $1) RETURNING id",
        [`Menu participant ${index + 1}`],
      );
      await pool.query(
        "INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, 'participant')",
        [boardId, user.id],
      );
    }
  });
  const list = page.locator('.participant-list');
  const triggers = list.locator('.participant-trigger');
  const menu = page.locator('.participant-role-menu');
  await expect(triggers).toHaveCount(18);
  const geometry = () =>
    list.evaluate((element) => ({
      top: element.scrollTop,
      height: element.scrollHeight,
      rows: [...element.querySelectorAll('.participant-row')].map((row) => {
        const box = row.getBoundingClientRect();
        return { y: box.y, height: box.height };
      }),
    }));
  const before = await geometry();
  await triggers.first().click();
  await expect(menu).toBeVisible();
  expect(await geometry()).toEqual(before);
  await expect(
    menu.getByRole('menuitemradio', { name: 'Участник', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(
    menu.getByRole('menuitemradio', { name: 'Наблюдатель', exact: true }),
  ).toBeFocused();
  expect(await geometry()).toEqual(before);
  await page.locator('.participants-panel').screenshot({
    path: '/app/test-results/role-dropdown.png',
    animations: 'disabled',
  });
  await triggers.last().scrollIntoViewIfNeeded();
  await expect(menu).toHaveCount(0);
  const atBottom = await geometry();
  await triggers.last().click();
  await expect(menu).toBeVisible();
  expect(await geometry()).toEqual(atBottom);
  const popup = await menu.boundingBox();
  const anchor = await triggers.last().boundingBox();
  expect(popup.y + popup.height).toBeLessThanOrEqual(anchor.y);
  const lastOption = menu.getByRole('menuitemradio', {
    name: 'Наблюдатель',
    exact: true,
  });
  await expect(lastOption).toBeInViewport({ ratio: 1 });
  await lastOption.click();
  await expect(menu).toHaveCount(0);
  await expect(triggers.last()).toContainText('Наблюдатель');
  await triggers.last().click();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(triggers.last()).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await triggers.first().scrollIntoViewIfNeeded();
  await triggers.first().click();
  await expect(menu).toBeVisible();
  const mobile = await menu.boundingBox();
  expect(mobile.x).toBeGreaterThanOrEqual(0);
  expect(mobile.x + mobile.width).toBeLessThanOrEqual(390);
  expect(mobile.y).toBeGreaterThanOrEqual(0);
  expect(mobile.y + mobile.height).toBeLessThanOrEqual(844);
  await page.getByRole('button', { name: /^Сортировка:/ }).click();
  await expect(menu).toHaveCount(0);
});

test('participants appear once and roles change from a row menu during brainstorming', async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openBoard(page);
  await add(page, 0, 'Topic with comments');
  const card = page.locator('.retro-card').first();
  await card.getByRole('button', { name: 'Показать комментарии' }).click();
  for (const text of ['Keep this comment', 'Delete this comment']) {
    await card.getByPlaceholder('Напишите комментарий...').fill(text);
    await card.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect(card.getByText(text)).toBeVisible();
  }
  const deleteButtons = card.locator('.comment-row button');
  await expect(deleteButtons).toHaveCount(2);
  const url = page.url();
  const visitorContext = await browser.newContext({
    viewport: { width: 1400, height: 900 },
  });
  try {
    const visitor = await visitorContext.newPage();
    await login(visitor, 'UX participant');
    await visitor.goto(url);
    await expect(visitor.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(visitor.locator('.warmup')).toHaveCount(0);
    await expect(
      visitor.getByRole('button', { name: 'Управление', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator('.participants-panel .participant-row'),
    ).toHaveCount(2);
    await page.getByRole('button', { name: 'Управление', exact: true }).click();
    await expect(page.locator('.board-aside .participant-row')).toHaveCount(0);
    await expect(page.locator('.online-users')).toHaveCount(0);
    const row = page
      .locator('.participant-entry')
      .filter({ hasText: 'UX participant' });
    await expect(row.getByRole('combobox')).toHaveCount(0);
    await expect(row.locator('.participant-presence')).toHaveAttribute(
      'aria-label',
      'В сети',
    );
    await expect(row.locator('.participant-presence')).toHaveAttribute(
      'title',
      'В сети',
    );
    await expect(row.locator('.participant-presence')).toBeEmpty();
    await expect(row.locator('.participant-presence')).toHaveClass(/online/);
    const trigger = row.getByRole('button', { name: /UX participant/ });
    await trigger.click();
    await expect(row.getByRole('menu')).toBeVisible();
    await row.getByRole('menu').click({ position: { x: 2, y: 2 } });
    await expect(row.getByRole('menu')).toBeVisible();
    // Outside the menu, but still inside the participants sidebar.
    await page.locator('.participants-panel h2').click();
    await expect(row.getByRole('menu')).toHaveCount(0);
    await trigger.click();
    // The role popup can cover the neighbouring row; use the exposed sidebar
    // gutter beside that row to exercise a real outside pointer dismissal.
    const ownerBounds = await page
      .locator('.participant-row')
      .filter({ hasText: 'UX owner' })
      .boundingBox();
    const panelBounds = await page.locator('.participants-panel').boundingBox();
    await page.mouse.click(
      panelBounds.x + 4,
      ownerBounds.y + ownerBounds.height / 2,
    );
    await expect(row.getByRole('menu')).toHaveCount(0);
    await trigger.click();
    await page.locator('.board-title-line').click();
    await expect(row.getByRole('menu')).toHaveCount(0);
    await trigger.click();
    await trigger.click();
    await expect(row.getByRole('menu')).toHaveCount(0);
    await trigger.click();
    await deleteButtons.evaluateAll((buttons) => {
      window.commentDeleteChanges = [];
      window.commentDeleteObserver = new MutationObserver((records) => {
        window.commentDeleteChanges.push(
          ...records.map((record) => record.attributeName),
        );
      });
      for (const button of buttons)
        window.commentDeleteObserver.observe(button, {
          attributes: true,
          attributeFilter: ['disabled', 'class', 'style'],
        });
    });
    await row
      .getByRole('menuitemradio', { name: 'Наблюдатель', exact: true })
      .click();
    await expect(row).toContainText('Наблюдатель');
    expect((await row.locator('.participant-role').boundingBox()).height).toBe(
      16,
    );
    await expect(row.getByRole('menu')).toHaveCount(0);
    expect(
      await page.evaluate(() => {
        window.commentDeleteObserver.disconnect();
        return window.commentDeleteChanges;
      }),
    ).toEqual([]);
    await expect(deleteButtons.first()).toBeEnabled();
    await expect(deleteButtons.last()).toBeEnabled();
    await card
      .locator('.comment-row')
      .filter({ hasText: 'Delete this comment' })
      .getByRole('button', { name: 'Удалить', exact: true })
      .click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Удалить', exact: true })
      .click();
    await expect(card.getByText('Delete this comment')).toHaveCount(0);
    await expect(card.getByText('Keep this comment')).toBeVisible();
    await expect(visitor.locator('.card-composer')).toHaveCount(0);
    await page.getByRole('button', { name: /Участники/ }).click();
    await expect(page.locator('.participants-panel')).toHaveCount(0);
    await expect(page.locator('.warmup')).toHaveCount(0);
    await page.getByRole('button', { name: /Участники/ }).click();
    await row.getByRole('button', { name: /UX participant/ }).click();
    await page.keyboard.press('Escape');
    await expect(row.getByRole('menu')).toHaveCount(0);
    await visitor.reload();
    await expect(visitor.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(visitor.locator('.card-composer')).toHaveCount(0);
    await visitor.close();
    // Presence has an 8-second reconnect grace period on the server.
    await expect(row.locator('.participant-presence')).toHaveAttribute(
      'aria-label',
      'Не в сети',
      { timeout: 12000 },
    );
    await expect(row.locator('.participant-presence')).not.toHaveClass(
      /online/,
    );
    await expect(row.locator('.participant-presence')).toHaveAttribute(
      'title',
      'Не в сети',
    );
    expect(
      (await row.locator('.participant-avatar .avatar').boundingBox()).width,
    ).toBe(36);
    expect(
      (await row.locator('.participant-presence').boundingBox()).width,
    ).toBe(12);
    await expect(row.locator('.participant-presence')).toHaveCSS(
      'border-top-width',
      '2px',
    );
    await page.locator('.participants-panel').screenshot({
      path: '/app/test-results/participant-presence-light.png',
      animations: 'disabled',
    });
    await page.getByRole('button', { name: 'Сменить тему' }).click();
    await page.locator('.participants-panel').screenshot({
      path: '/app/test-results/participant-presence-dark.png',
      animations: 'disabled',
    });
  } finally {
    await visitorContext.close();
  }
});

test('column color presets survive creation and a fresh board snapshot', async ({
  page,
}) => {
  await login(page, 'Color owner');
  await page.getByRole('button', { name: 'Новая доска' }).click();
  await page
    .getByPlaceholder('Например, ретро спринта 24')
    .fill('Preset colors');
  await page
    .getByRole('button', { name: 'Цвет колонки 1: Синий', exact: true })
    .click();
  await page
    .getByRole('menuitemradio', { name: 'Янтарный', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Цвет колонки 2: Коралловый', exact: true })
    .click();
  await page
    .getByRole('menuitemradio', { name: 'Голубой', exact: true })
    .click();
  await page.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page).toHaveURL(/\/board\//);
  await expect(page.locator('.retro-column').first()).toHaveAttribute(
    'data-color',
    'amber',
  );
  await page.reload();
  await expect(page.locator('.retro-column').first()).toHaveAttribute(
    'data-color',
    'amber',
  );
  await expect(page.locator('.retro-column').nth(1)).toHaveAttribute(
    'data-color',
    'cyan',
  );
});

test('stack faces have a 3% accent tint without overlaid layers, and sidebars align with columns', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 950 });
  const boardId = await openBoard(page);
  const title = await page.locator('.board-title-line h1').boundingBox();
  const phase = await page
    .locator('.board-title-line .phase-label')
    .boundingBox();
  expect(
    Math.abs(title.y + title.height / 2 - phase.y - phase.height / 2),
  ).toBeLessThanOrEqual(1);
  expect(
    (await page.locator('.board-heading').boundingBox()).height,
  ).toBeLessThanOrEqual(48);
  await seed(page, boardId, async (pool, columns, userId) => {
    for (const column of columns) {
      const {
        rows: [parent],
      } = await pool.query(
        'INSERT INTO column_cards (column_id, author_id, text) VALUES ($1, $2, $3) RETURNING id',
        [column.id, userId, `Stack in ${column.name}`],
      );
      await pool.query(
        'INSERT INTO column_cards (column_id, author_id, text, parent_id) VALUES ($1, $2, $3, $4)',
        [column.id, userId, 'Child', parent.id],
      );
    }
  });
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  for (const theme of ['light', 'dark']) {
    for (const column of await page.locator('.retro-column').all()) {
      const face = column.locator('.is-card-stack > .card-face');
      const expected = await column.evaluate((el) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = getComputedStyle(el)
          .getPropertyValue('--surface')
          .trim();
        ctx.fillRect(0, 0, 1, 1);
        ctx.globalAlpha = 0.03;
        ctx.fillStyle = getComputedStyle(el)
          .getPropertyValue('--column-accent')
          .trim();
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      });
      const expectedColumn = await column.evaluate((el) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = getComputedStyle(el).getPropertyValue('--bg').trim();
        ctx.fillRect(0, 0, 1, 1);
        ctx.globalAlpha = 0.07;
        ctx.fillStyle = getComputedStyle(el)
          .getPropertyValue('--column-accent')
          .trim();
        ctx.fillRect(0, 0, 1, 1);
        const expected = [...ctx.getImageData(0, 0, 1, 1).data];
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0, 0, 1, 1);
        return { expected, actual: [...ctx.getImageData(0, 0, 1, 1).data] };
      });
      expectedColumn.actual.forEach((value, channel) =>
        expect(
          Math.abs(value - expectedColumn.expected[channel]),
        ).toBeLessThanOrEqual(2),
      );
      const screenshot = await face.screenshot();
      const geometry = await face.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          width: box.width,
          height: box.height,
          paddingBottom: parseFloat(style.paddingBottom),
          borderBottom: parseFloat(style.borderBottomWidth),
          left:
            parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
          right:
            box.width -
            parseFloat(style.borderRightWidth) -
            parseFloat(style.paddingRight),
        };
      });
      expect(geometry.paddingBottom).toBeGreaterThan(0);
      expect(geometry.right).toBeGreaterThan(geometry.left);
      const pixels = await page.evaluate(
        async ({ base64, geometry }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${base64}`;
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = image.width;
          canvas.height = image.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(image, 0, 0);
          const scaleX = image.width / geometry.width;
          const scaleY = image.height / geometry.height;
          // Sample the lower half of the padding, below the footer's shadow.
          const top = Math.ceil(
            (geometry.height -
              geometry.borderBottom -
              geometry.paddingBottom / 2) *
              scaleY,
          );
          const bottom =
            Math.floor((geometry.height - geometry.borderBottom) * scaleY) - 1;
          const pixels = [];
          for (let y = top; y <= bottom; y++) {
            for (let i = 0; i < 7; i++) {
              const x = Math.floor(
                (geometry.left +
                  ((geometry.right - geometry.left) * (i + 0.5)) / 7) *
                  scaleX,
              );
              pixels.push([...ctx.getImageData(x, y, 1, 1).data]);
            }
          }
          return pixels;
        },
        { base64: screenshot.toString('base64'), geometry },
      );
      expect(pixels.length).toBeGreaterThan(0);
      // Allow two RGB levels for CSS/Canvas blending and PNG rounding.
      for (const pixel of pixels) {
        pixel.forEach((value, channel) =>
          expect(Math.abs(value - expected[channel])).toBeLessThanOrEqual(2),
        );
      }
    }
    await page.screenshot({
      path: `/app/test-results/board-polish-${theme}.png`,
    });
    if (theme === 'light')
      await page.getByRole('button', { name: 'Сменить тему' }).click();
  }
  // Check a fitting layout, horizontal overflow, and mobile overlays.
  const column = page.locator('.retro-column').first();
  const panels = [
    [
      page.getByRole('button', { name: /Участники/ }),
      page.locator('.participants-panel'),
    ],
    [
      page.getByRole('button', { name: 'Управление', exact: true }),
      page.locator('.board-aside'),
    ],
  ];
  for (const width of [1800, 1280, 1000, 390]) {
    await page.setViewportSize({ width, height: 950 });
    for (const [trigger, panel] of panels) {
      if ((await trigger.getAttribute('aria-expanded')) !== 'true')
        await trigger.click();
      await expect(panel).toBeVisible();
      await expect
        .poll(async () => {
          const [columnBox, panelBox] = await Promise.all([
            column.boundingBox(),
            panel.boundingBox(),
          ]);
          if (!columnBox || !panelBox) return Infinity;
          return Math.max(
            Math.abs(panelBox.y - columnBox.y),
            Math.abs(
              panelBox.y + panelBox.height - columnBox.y - columnBox.height,
            ),
          );
        })
        .toBeLessThanOrEqual(1);
    }
  }
});

test('language dropdown closes outside, supports keyboard selection and persists the language', async ({
  page,
}) => {
  await openBoard(page);
  const trigger = page.getByRole('button', { name: 'Язык', exact: true });
  await expect(
    page.getByRole('combobox', { name: 'Язык', exact: true }),
  ).toHaveCount(0);
  await expect(trigger.locator('[data-flag="ru"]')).toBeVisible();
  await trigger.click();
  await expect(page.locator('.language-menu')).toBeVisible();
  await expect(page.locator('.language-menu [data-flag]')).toHaveCount(2);
  await page.locator('.board-heading h1').click();
  await expect(page.locator('.language-menu')).toHaveCount(0);
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.locator('.language-menu')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(
    page.getByRole('button', { name: 'Language', exact: true }),
  ).toHaveAttribute('data-language', 'en');
  await expect(page.locator('.language-menu')).toHaveCount(0);
  await expect(
    page.locator('.language-trigger [data-flag="en"]'),
  ).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(
    page.locator('.connection-status, .connection-banner'),
  ).toHaveCount(0);
});

test('inter-card gaps stay on the upper card without reflow, and the actual drop uses that target', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await openBoard(page);
  await add(page, 0, 'Gap source');
  await add(page, 1, 'Upper target');
  await add(
    page,
    1,
    'Lower target\n' + 'A line below the drop hint.\n'.repeat(15),
  );
  const source = page
    .locator('.card-text')
    .filter({ hasText: /^Gap source$/ })
    .locator('xpath=ancestor::article[1]');
  const upper = page
    .locator('.card-text')
    .filter({ hasText: /^Upper target$/ })
    .locator('xpath=ancestor::article[1]');
  const lower = page
    .locator('.card-text')
    .filter({ hasText: /^Lower target/ })
    .locator('xpath=ancestor::article[1]');
  const column = page.locator('.retro-column').nth(1);
  const beforeUpper = await upper.boundingBox(),
    beforeLower = await lower.boundingBox();
  const x = beforeUpper.x + beforeUpper.width / 2;
  const gap = {
    top: beforeUpper.y + beforeUpper.height,
    bottom: beforeLower.y,
  };
  expect(gap.bottom - gap.top).toBeGreaterThan(1);
  const initialBackground = await column.evaluate(
    (el) => getComputedStyle(el).backgroundColor,
  );
  await dragStart(page, source);
  for (const area of [
    column.locator('.column-heading'),
    column.locator('.card-composer'),
  ]) {
    const box = await area.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
      steps: 10,
    });
    await expect(column).toHaveClass(/is-drop-column/);
    await expect(upper).toHaveCSS('opacity', '0.28');
    await expect(column.locator('.column-drop-overlay')).toHaveCSS(
      'pointer-events',
      'none',
    );
    const columnBox = await column.boundingBox(),
      cueBox = await column.locator('.column-drop-cue').boundingBox();
    expect(
      Math.abs(
        cueBox.y + cueBox.height / 2 - columnBox.y - columnBox.height / 2,
      ),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(cueBox.x + cueBox.width / 2 - columnBox.x - columnBox.width / 2),
    ).toBeLessThanOrEqual(1);
    expect(await upper.boundingBox()).toEqual(beforeUpper);
    expect(await lower.boundingBox()).toEqual(beforeLower);
  }

  // The centered hint is over the lower card, but must never intercept it.
  const cue = await column.locator('.column-drop-cue').boundingBox();
  expect(cue.y + cue.height / 2).toBeGreaterThan(beforeLower.y);
  expect(cue.y + cue.height / 2).toBeLessThan(
    beforeLower.y + beforeLower.height,
  );
  await page.screenshot({ path: '/app/test-results/drop-column-dimmed.png' });
  await page.mouse.move(cue.x + cue.width / 2, cue.y + cue.height / 2, {
    steps: 10,
  });
  await expect(lower).toHaveClass(/is-drop-card/);
  await expect(column.locator('.column-drop-overlay')).toHaveCount(0);
  await expect(upper).toHaveCSS('opacity', '1');
  const cards = column.locator('.column-cards');
  const listBox = await cards.boundingBox();
  const lowerBox = await lower.boundingBox();
  const blankTop = lowerBox.y + lowerBox.height;
  const blankBottom = listBox.y + listBox.height;
  expect(blankBottom - blankTop).toBeGreaterThan(2);
  const blankY = (blankTop + blankBottom) / 2;
  expect(
    await cards.evaluate(
      (list, { x, y }) => {
        const hit = document.elementFromPoint(x, y);
        return (
          hit?.closest('.column-cards') === list &&
          !hit.closest('[data-card-id]')
        );
      },
      { x, y: blankY },
    ),
  ).toBe(true);
  await page.mouse.move(x, blankY, { steps: 15 });
  await expect(column).toHaveClass(/is-drop-column/);
  expect(await upper.boundingBox()).toEqual(beforeUpper);
  expect(await lower.boundingBox()).toEqual(beforeLower);
  expect(
    await column.evaluate((el) => getComputedStyle(el).backgroundColor),
  ).toBe(initialBackground);
  for (const y of [
    gap.top + 1,
    gap.bottom - 1,
    gap.top + 2,
    gap.bottom - 0.5,
  ]) {
    await page.mouse.move(x, y, { steps: 5 });
    await expect(upper).toHaveClass(/is-drop-card/);
    await expect(column).not.toHaveClass(/is-drop-column/);
    expect(await upper.boundingBox()).toEqual(beforeUpper);
    expect(await lower.boundingBox()).toEqual(beforeLower);
  }
  await page.mouse.move(x, beforeLower.y + 4, { steps: 5 });
  await expect(lower).toHaveClass(/is-drop-card/);
  await page.mouse.move(x, gap.top + 2, { steps: 5 });
  await expect(upper).toHaveClass(/is-drop-card/);
  await page.screenshot({ path: '/app/test-results/drop-gap.png' });
  await page.mouse.up();
  await expect(upper).toHaveClass(/is-card-stack/);
  await expect(lower).not.toHaveClass(/is-card-stack/);
  await upper.getByRole('button', { name: 'Показать группу' }).click();
  await expect(upper.locator('.nested-card .card-text')).toHaveText(
    'Gap source',
  );
});

test('participant rows stay opaque during card and comment commands', async ({
  page,
  browser,
  browserName,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await openBoard(page, 'Test');
  const visitorContext = await browser.newContext();
  try {
    const visitor = await visitorContext.newPage();
    await login(visitor, 'Visual participant');
    await visitor.goto(page.url());
    await expect(visitor.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const row = page
      .locator('.participant-row')
      .filter({ hasText: 'Visual participant' });
    await expect(row).toHaveCount(1);
    await expect(row).toBeEnabled();
    await row.evaluate((element) => {
      window.__participantVisuals = {
        disabledChanges: 0,
        opacities: [],
        replaced: false,
      };
      const record = () => {
        window.__participantVisuals.opacities.push(
          getComputedStyle(element).opacity,
        );
        if (!element.isConnected) window.__participantVisuals.replaced = true;
      };
      record();
      const observer = new MutationObserver((mutations) => {
        window.__participantVisuals.disabledChanges += mutations.filter(
          (mutation) =>
            mutation.target === element &&
            mutation.attributeName === 'disabled',
        ).length;
        record();
      });
      observer.observe(element.closest('.participants-panel'), {
        subtree: true,
        childList: true,
        attributes: true,
      });
      window.__participantObserver = observer;
    });
    await add(page, 0, 'Visual regression thought');
    const card = page
      .locator('.card-text')
      .filter({ hasText: /^Visual regression thought$/ })
      .locator('xpath=ancestor::article[1]');
    await card.getByRole('button', { name: 'Показать комментарии' }).click();
    await card
      .getByPlaceholder('Напишите комментарий...')
      .fill('Visual regression comment');
    await card.getByRole('button', { name: 'Отправить' }).click();
    await expect(card.locator('.comment-row')).toContainText(
      'Visual regression comment',
    );
    await card.locator('.card-menu > button').click();
    const second = page.locator('.retro-column').nth(1);
    await page.getByRole('menuitem', { name: 'Переместить в…' }).click();
    await page
      .getByRole('menuitem', {
        name: await second.locator('h2').textContent(),
        exact: true,
      })
      .click();
    await expect(second.locator('.card-text')).toHaveText(
      'Visual regression thought',
    );
    await expect(row).toHaveCSS('opacity', '1');
    const observed = await page.evaluate(() => {
      window.__participantObserver.disconnect();
      return window.__participantVisuals;
    });
    expect(observed.disabledChanges).toBe(0);
    expect(observed.replaced).toBe(false);
    expect(observed.opacities.every((opacity) => opacity === '1')).toBe(true);
    for (const width of [1600, 390]) {
      await page.setViewportSize({ width, height: 950 });
      const title = page.locator('.board-heading-title h1');
      await expect(title).toHaveText('Test');
      expect(
        await title.evaluate((element) => ({
          x: getComputedStyle(element).overflowX,
          y: getComputedStyle(element).overflowY,
          // Glyph ink can exceed a line box by a pixel; it must not create a scroll container.
          scrollTop: ((element.scrollTop = 10), element.scrollTop),
          scrollLeft: ((element.scrollLeft = 10), element.scrollLeft),
        })),
      ).toEqual({ x: 'visible', y: 'visible', scrollTop: 0, scrollLeft: 0 });
    }
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.screenshot({
      path: `/app/test-results/participant-${browserName}.png`,
    });
  } finally {
    await visitorContext.close();
  }
});

test('card action menus close outside and on dots, and HTML confirmations cancel safely before deleting', async ({
  page,
}) => {
  const nativeDialogs = [],
    errors = [];
  page.on('dialog', async (dialog) => {
    nativeDialogs.push(dialog.message());
    await dialog.dismiss();
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1600, height: 950 });
  await openBoard(page);
  await add(page, 0, 'Keep until confirmed');
  // Keep this trigger outside the menu, which now also contains Edit.
  await add(page, 1, 'Another thought');
  const card = page.locator('.retro-card').filter({
    has: page.locator('.card-text', { hasText: /^Keep until confirmed$/ }),
  });
  const other = page.locator('.retro-card').filter({
    has: page.locator('.card-text', { hasText: /^Another thought$/ }),
  });
  const trigger = card.locator('.card-menu > button');
  const menu = page.getByRole('menu', { name: 'Действия', exact: true });
  await trigger.click();
  await expect(menu).toBeVisible();
  await trigger.click();
  await expect(menu).toHaveCount(0);
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Переместить в…' }).click();
  await expect(
    menu.getByRole('menuitem', { name: 'Improve', exact: true }),
  ).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Назад', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Сгруппировать с…' }).click();
  await expect(
    menu.getByRole('menuitem', { name: 'Another thought', exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: '/app/test-results/card-group-menu.png' });
  await trigger.click();
  await expect(menu).toHaveCount(0);
  await trigger.click();
  await other.locator('.card-menu > button').click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toHaveCount(1);
  await page.locator('.board-heading h1').click();
  await expect(menu).toHaveCount(0);
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /Участники/ }).click();
  await trigger.click();
  const mobileMenu = await menu.boundingBox();
  expect(mobileMenu.x).toBeGreaterThanOrEqual(0);
  expect(mobileMenu.x + mobileMenu.width).toBeLessThanOrEqual(390);
  expect(mobileMenu.y + mobileMenu.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: '/app/test-results/card-actions-mobile.png' });
  await trigger.click();
  await page.setViewportSize({ width: 1600, height: 950 });
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Удалить', exact: true }).click();
  const dialog = page.getByRole('dialog', {
    name: 'Удалить карточку?',
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Не удалять', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Удалить', exact: true }).click();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.modal-header button')).toHaveCount(0);
  await expect(card).toBeVisible();
  await dialog.getByRole('button', { name: 'Не удалять', exact: true }).click();
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Показать комментарии' }).click();
  await card
    .getByPlaceholder('Напишите комментарий...')
    .fill('Delete after confirmation');
  await card.getByRole('button', { name: 'Отправить', exact: true }).click();
  const comment = card.locator('.comment-row');
  await expect(comment).toBeVisible();
  await comment.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Не удалять', exact: true })
    .click();
  await expect(comment).toBeVisible();
  await comment.getByRole('button', { name: 'Удалить', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Удалить', exact: true })
    .click();
  await expect(comment).toHaveCount(0);
  await page.getByRole('button', { name: 'Сменить тему', exact: true }).click();
  await trigger.click();
  await page.getByRole('menuitem', { name: 'Удалить', exact: true }).click();
  await page.screenshot({ path: '/app/test-results/confirmation-dark.png' });
  await dialog.getByRole('button', { name: 'Удалить', exact: true }).click();
  await expect(card).toHaveCount(0);
  await page.goto('/myboards');
  const tile = page.locator('.board-tile').filter({ hasText: 'UX regression' });
  await tile.getByRole('button', { name: 'Действия', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Удалить', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Не удалять', exact: true })
    .click();
  await expect(tile).toBeVisible();
  await tile.getByRole('button', { name: 'Действия', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Удалить', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Удалить', exact: true })
    .click();
  await expect(tile).toHaveCount(0);
  expect(nativeDialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test('template and color dropdowns work inside the creation dialog and profile language uses a dropdown', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, 'Dropdown owner');
  await page.getByRole('button', { name: 'Новая доска', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('select')).toHaveCount(0);
  const template = dialog.getByRole('button', {
    name: /^Шаблон ретро: /,
  });
  await template.click();
  await expect(dialog.getByRole('menu')).toBeVisible();
  await dialog.getByRole('menuitemradio', { name: '4L', exact: true }).click();
  await expect(template).toHaveAccessibleName('Шаблон ретро: 4L');
  await expect(
    dialog.getByRole('textbox', { name: 'Название колонки 4', exact: true }),
  ).toHaveValue('Хотелось бы');
  await expect(
    dialog.getByRole('button', { name: /^Цвет колонки 4:/ }),
  ).toBeEnabled();
  await expect(
    dialog.getByRole('button', { name: /^Цвет колонки 5:/ }),
  ).toHaveCount(0);
  const color = dialog.getByRole('button', {
    name: /^Цвет колонки 4:/,
  });
  await color.click();
  const menu = dialog.getByRole('menu');
  const box = await menu.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: '/app/test-results/creation-dropdown-mobile.png',
  });
  await menu
    .getByRole('menuitemradio', { name: 'Янтарный', exact: true })
    .click();
  await expect(color).toHaveAccessibleName('Цвет колонки 4: Янтарный');
  await color.click();
  await color.click();
  await expect(menu).toHaveCount(0);
  await template.click();
  await dialog.getByRole('heading').click();
  await expect(dialog).toBeVisible();
  await expect(menu).toHaveCount(0);
  await template.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(template).toBeFocused();
  await dialog.getByRole('button', { name: 'Отмена', exact: true }).click();
  await page
    .locator('.confirmation-dialog')
    .getByRole('button', { name: 'Не сохранять', exact: true })
    .click();
  await page.goto('/profile');
  await expect(page.locator('select')).toHaveCount(0);
  const language = page
    .locator('.profile-language')
    .getByRole('button', { name: /^Язык:/ });
  await language.click();
  await page
    .getByRole('menuitemradio', { name: 'English', exact: true })
    .click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});
