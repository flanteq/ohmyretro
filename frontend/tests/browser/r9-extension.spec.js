import { test, expect } from '@playwright/test';
import { boardPost, guestLoginRequest } from './board-api';

test.use({ actionTimeout: 30000 });
async function closeContexts(contexts) {
  await Promise.all(
    contexts.map(
      (context) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, 5000);
          context
            .close()
            .catch(() => {})
            .finally(() => {
              clearTimeout(timer);
              resolve();
            });
        }),
    ),
  );
}

const item = (page, id) => page.locator(`.retro-card[data-card-id="${id}"]`);
async function connected(page, url, name) {
  expect((await guestLoginRequest(page, name)).ok()).toBe(true);
  await page.goto(url);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function add(page, text, columnIndex = 0) {
  const column = page.locator('.retro-column').nth(columnIndex);
  await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  const card = page
    .locator('.retro-card')
    .filter({ has: page.locator('.card-text', { hasText: text }) });
  await expect(card).toHaveCount(1);
  return card.getAttribute('data-card-id');
}
async function rightSettled(page) {
  await expect(
    page.locator(
      '.controls-slot-enter-active, .controls-slot-leave-active, .sidebar-enter-active, .sidebar-leave-active',
    ),
  ).toHaveCount(0);
  await expect
    .poll(() =>
      page.locator('.board-right-content').evaluate((node) => node.inert),
    )
    .toBe(false);
  await expect
    .poll(() =>
      page
        .locator('.board-right-slot')
        .evaluate((node) =>
          node
            .getAnimations()
            .some((animation) => animation.playState === 'running'),
        ),
    )
    .toBe(false);
}
async function openCards(page) {
  await rightSettled(page);
  const trigger = page.locator('[data-presentation-panel="cards"]');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true')
    await trigger.click();
  await rightSettled(page);
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.presentation-picker')).toBeVisible();
}
for (const width of [1440, 390]) {
  test(`R9 extensions: pinned draft/follow, fixed slot, readonly social at ${width}px`, async ({
    page: owner,
    browser,
    baseURL,
  }) => {
    test.setTimeout(180000);
    const errors = [];
    owner.on('pageerror', (error) => errors.push(error.message));
    await owner.setViewportSize({ width, height: 1000 });
    expect((await guestLoginRequest(owner, 'Extension owner')).ok()).toBe(true);
    const nextColumn =
      'Что попробуем изменить в работе команды в следующем спринте';
    const response = await boardPost(owner, '/api/boards', {
      data: {
        board_name: 'Extension isolated browser',
        columns: ['0', '1'],
        column_names: ['Ideas', nextColumn],
        column_colors: ['blue', 'blue'],
      },
    });
    expect(response.ok()).toBe(true);
    const { boardId } = await response.json();
    await owner.goto(`/board/${boardId}`);
    await expect(owner.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await owner
      .getByRole('button', { name: 'Начать сбор идей', exact: true })
      .click();
    const alpha = await add(
      owner,
      'Alpha. ' +
        'Длинный текст для совместного чтения и проверки прокрутки.\n'.repeat(
          60,
        ),
    );
    const beta = await add(owner, 'Beta: короткая карточка', 1);
    await item(owner, alpha)
      .getByRole('button', { name: 'Показать комментарии', exact: true })
      .click();
    const beforeInput = item(owner, alpha).getByPlaceholder(
      'Напишите комментарий...',
    );
    await beforeInput.fill('Draft before presentation');
    const inputNode = await beforeInput.elementHandle();
    const writerContext = await browser.newContext({
      baseURL,
      viewport: { width, height: 1000 },
    });
    const readerContext = await browser.newContext({
      baseURL,
      viewport: { width, height: 1000 },
    });
    try {
      const writer = await writerContext.newPage(),
        reader = await readerContext.newPage();
      for (const page of [writer, reader])
        page.on('pageerror', (error) => errors.push(error.message));
      await connected(writer, owner.url(), 'Extension writer');
      await connected(reader, owner.url(), 'Extension reader');
      const peopleToggle = owner.locator('.participants-toggle');
      if ((await peopleToggle.getAttribute('aria-expanded')) !== 'true')
        await peopleToggle.click();
      const readerRow = owner
        .locator('.participant-entry')
        .filter({ hasText: 'Extension reader' });
      await readerRow.locator('.participant-trigger').click();
      await readerRow
        .getByRole('menuitemradio', { name: 'Наблюдатель', exact: true })
        .click();
      if (
        width <= 1100 &&
        (await peopleToggle.getAttribute('aria-expanded')) === 'true'
      ) {
        await peopleToggle.click();
        await expect(owner.locator('.people-sidebar')).toHaveCount(0);
      }
      await owner.locator('.controls-toggle').click();
      await rightSettled(owner);
      await owner
        .getByRole('button', { name: 'Другие переходы', exact: true })
        .click();
      await owner
        .getByRole('menuitem', { name: 'Обсуждение', exact: true })
        .click();
      await expect(owner.locator('.phase-label')).toHaveText('Обсуждение');
      await owner.locator('.controls-toggle').click();
      await rightSettled(owner);
      await item(owner, alpha).locator('.card-menu > button').click();
      await owner
        .getByRole('menuitem', { name: 'Презентация', exact: true })
        .click();
      for (const page of [owner, writer, reader])
        await expect(page.locator('.presentation-root')).toHaveAttribute(
          'data-card-id',
          alpha,
        );
      for (const page of [owner, writer, reader]) {
        await expect(page.locator('#presentation-heading')).toHaveText(
          'Режим презентации · Ideas',
        );
        await expect(page.locator('.presentation-toolbar')).not.toContainText(
          'Все участники видят эту карточку',
        );
        await expect
          .poll(() =>
            page.evaluate(() => {
              const heading = document
                .querySelector('#presentation-heading')
                .getBoundingClientRect();
              const stage = document
                .querySelector('.columns')
                .getBoundingClientRect();
              return Math.abs(
                heading.left + heading.width / 2 - stage.left - stage.width / 2,
              );
            }),
          )
          .toBeLessThanOrEqual(1);
      }
      const root = owner.locator('.presentation-root'),
        composer = root.locator('.presentation-composer .comment-form');
      await expect(composer).toBeVisible();
      await expect(root.locator('.comment-form')).toHaveCount(1);
      expect(
        await inputNode.evaluate(
          (node) =>
            node ===
            document.querySelector('.presentation-root .comment-form input'),
        ),
      ).toBe(true);
      await expect(composer.locator('input')).toHaveValue(
        'Draft before presentation',
      );
      const geometry = await root.evaluate((node) => {
        const frame = node.getBoundingClientRect(),
          content = node.querySelector('.card-content').getBoundingClientRect(),
          form = node.querySelector('.comment-form').getBoundingClientRect();
        return {
          height: frame.height,
          screen: innerHeight,
          scrollBottom: content.bottom,
          formTop: form.top,
          formBottom: form.bottom,
        };
      });
      expect(geometry.height).toBeLessThanOrEqual(geometry.screen * 0.75 + 1);
      expect(geometry.scrollBottom).toBeLessThanOrEqual(geometry.formTop + 1);
      expect(geometry.formBottom).toBeLessThanOrEqual(geometry.screen);
      await composer.locator('input').focus();
      await root.locator('.card-content').evaluate((node) => {
        node.scrollTop = 0;
        node.dispatchEvent(new Event('scroll'));
      });
      await writer
        .locator('.presentation-root .comment-form input')
        .fill('Foreign append while owner reads above');
      await writer.locator('.presentation-root .comment-form button').click();
      await expect(root.locator('.comment-row')).toContainText([
        'Foreign append while owner reads above',
      ]);
      await expect(root.locator('.presentation-new-comments')).toBeVisible();
      expect(
        await root.locator('.card-content').evaluate((node) => node.scrollTop),
      ).toBe(0);
      await expect(composer.locator('input')).toBeFocused();
      await composer.locator('input').fill('Own confirmed comment');
      await composer.locator('input').press('Enter');
      await expect(composer.locator('input')).toHaveValue('');
      await expect
        .poll(() =>
          root
            .locator('.card-content')
            .evaluate(
              (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
            ),
        )
        .toBeLessThanOrEqual(2);
      await expect(composer.locator('input')).toBeFocused();

      await openCards(owner);
      await owner.locator('.presentation-picker .sort-trigger').click();
      await owner
        .getByRole('menuitemradio', { name: 'По комментариям', exact: true })
        .click();
      await owner.locator('.presentation-search input').fill('Alpha');
      await owner.evaluate(() => {
        window.extensionPanelFrames = [];
        window.extensionPanelSampling = true;
        const visible = (node) =>
          node &&
          getComputedStyle(node).display !== 'none' &&
          node.getClientRects().length > 0;
        function sample() {
          const root = document
              .querySelector('.presentation-root')
              .getBoundingClientRect(),
            stage = document.querySelector('.columns').getBoundingClientRect();
          window.extensionPanelFrames.push({
            left: root.left,
            width: root.width,
            stageLeft: stage.left,
            stageWidth: stage.width,
            overlap:
              visible(document.querySelector('.presentation-picker')) &&
              visible(document.querySelector('.controls-sidebar')),
          });
          if (window.extensionPanelSampling) requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      });
      await owner.locator('[data-presentation-panel="controls"]').click();
      await expect(owner.locator('#board-controls')).toBeVisible();
      await rightSettled(owner);
      const minutes = owner.getByRole('spinbutton', {
        name: 'Минуты',
        exact: true,
      });
      const start = minutes.locator('..').locator('button').first();
      for (const value of ['0', '241']) {
        await minutes.fill(value);
        await expect(minutes).toHaveAttribute('aria-invalid', 'true');
        await expect(minutes).toHaveAccessibleDescription(
          'Введите целое число от 1 до 240.',
        );
        await expect(start).toBeDisabled();
      }
      await minutes.fill('10');
      await expect(minutes).not.toHaveAttribute('aria-invalid');
      await start.click();
      for (const page of [owner, writer, reader])
        await expect(page.locator('.presentation-phase-timer')).toBeVisible();
      const controls = await owner
        .locator('.presentation-controls')
        .evaluate((node) => {
          const box = (selector) => {
            const rect = node.querySelector(selector).getBoundingClientRect();
            return { left: rect.left, right: rect.right, height: rect.height };
          };
          return {
            people: box('[data-presentation-panel="people"]'),
            timer: box('.presentation-phase-timer'),
            cards: box('[data-presentation-panel="cards"]'),
            gear: box('[data-presentation-panel="controls"]'),
            viewport: innerWidth,
          };
        });
      for (const name of ['people', 'cards', 'gear'])
        expect(controls[name].height).toBe(32);
      expect(controls.people.right).toBeLessThanOrEqual(controls.timer.left);
      expect(controls.timer.right).toBeLessThanOrEqual(controls.cards.left);
      expect(controls.gear.right).toBeLessThanOrEqual(controls.viewport);
      await expect(
        owner.locator('[data-presentation-panel="controls"]'),
      ).toHaveClass(/active/);
      await expect(
        owner.locator('[data-presentation-panel="cards"]'),
      ).not.toHaveClass(/active/);
      await owner.locator('[data-presentation-panel="cards"]').click();
      await expect(owner.locator('.presentation-picker')).toBeVisible();
      await rightSettled(owner);
      await expect(owner.locator('.presentation-current')).toHaveCount(0);
      await expect(
        owner.locator('.presentation-controls .presentation-stop'),
      ).toHaveCount(0);
      await expect(
        owner.locator('[data-presentation-panel="cards"]'),
      ).toHaveAttribute('aria-label', 'Презентация');
      const stopPlacement = await owner
        .locator('.presentation-picker')
        .evaluate((node) => {
          const stop = node
            .querySelector('.presentation-stop')
            .getBoundingClientRect();
          const search = node
            .querySelector('.presentation-search')
            .getBoundingClientRect();
          return stop.bottom <= search.top;
        });
      expect(stopPlacement).toBe(true);
      const frames = await owner.evaluate(() => {
        window.extensionPanelSampling = false;
        return window.extensionPanelFrames;
      });
      expect(frames.length).toBeGreaterThan(2);
      expect(frames.some((frame) => frame.overlap)).toBe(false);
      for (const property of ['left', 'width', 'stageLeft', 'stageWidth'])
        expect(
          Math.max(...frames.map((frame) => frame[property])) -
            Math.min(...frames.map((frame) => frame[property])),
        ).toBeLessThanOrEqual(1);
      await expect(owner.locator('.presentation-search input')).toHaveValue(
        'Alpha',
      );
      await expect(
        owner.locator('.presentation-picker .sort-trigger-label'),
      ).toHaveText('По комментариям');
      // An open phase menu owns Escape; a closed one lets the panel handle it.
      const gear = owner.locator('[data-presentation-panel="controls"]');
      await gear.click();
      await expect(owner.locator('#board-controls')).toBeVisible();
      await rightSettled(owner);
      const phaseMenu = owner.locator('#board-controls .phase-menu-trigger');
      await phaseMenu.click();
      await expect(owner.locator('#board-controls .phase-menu')).toBeVisible();
      await owner
        .locator('#board-controls .phase-menu button')
        .first()
        .press('Escape');
      await expect(owner.locator('#board-controls .phase-menu')).toHaveCount(0);
      await expect(owner.locator('#board-controls')).toBeVisible();
      await expect(phaseMenu).toBeFocused();
      await expect(owner.locator('.board-page')).toHaveClass(/is-presenting/);
      await owner.locator('#board-controls .phase-next').focus();
      await owner.locator('#board-controls .phase-next').press('Escape');
      await expect(owner.locator('#board-controls')).toBeHidden();
      await rightSettled(owner);
      await expect(owner.locator('.presentation-picker')).toBeHidden();
      await expect(gear).toBeFocused();
      await expect(owner.locator('.board-page')).toHaveClass(/is-presenting/);
      await openCards(owner);
      await expect(owner.locator('.presentation-search input')).toHaveValue(
        'Alpha',
      );
      await expect(
        owner.locator('.presentation-picker .sort-trigger-label'),
      ).toHaveText('По комментариям');
      await owner.locator('.presentation-search input').fill('');
      const remaining = () =>
        owner.locator('.presentation-phase-timer').evaluate((node) => {
          const [minutes, seconds] = node.textContent
            .trim()
            .split(':')
            .map(Number);
          return minutes * 60 + seconds;
        });
      await expect.poll(remaining).toBeLessThan(600);
      const beforeSwitch = await remaining();
      await owner
        .locator('.presentation-card-choice')
        .filter({ hasText: 'Beta: короткая карточка' })
        .click();
      for (const page of [owner, writer, reader]) {
        await expect(page.locator('.presentation-root')).toHaveAttribute(
          'data-card-id',
          beta,
        );
        await expect(page.locator('#presentation-heading')).toHaveText(
          `Режим презентации · ${nextColumn}`,
        );
      }
      expect(await remaining()).toBeLessThanOrEqual(beforeSwitch);
      await openCards(owner);
      await expect(
        owner
          .locator('.presentation-card-choice')
          .filter({ hasText: 'Alpha.' }),
      ).toContainText('Показывали');
      await owner
        .locator('.presentation-card-choice')
        .filter({ hasText: 'Alpha.' })
        .click();
      await expect(owner.locator('.presentation-root')).toHaveAttribute(
        'data-card-id',
        alpha,
      );
      expect(
        await inputNode.evaluate(
          (node) =>
            node ===
            document.querySelector('.presentation-root .comment-form input'),
        ),
      ).toBe(true);

      await expect(
        reader.locator('.presentation-root .comment-form'),
      ).toHaveCount(0);
      await expect(
        reader.locator('[data-presentation-panel="cards"]'),
      ).toHaveCount(0);
      await expect(
        reader.locator('[data-presentation-panel="controls"]'),
      ).toHaveCount(0);
      await expect(reader.locator('.presentation-own-hand')).toHaveText(
        'Попросить слово',
      );
      await reader.locator('.presentation-own-hand').click();
      await expect(reader.locator('.presentation-own-hand')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      if (
        (await owner
          .locator('[data-presentation-panel="people"]')
          .getAttribute('aria-expanded')) !== 'true'
      )
        await owner.locator('[data-presentation-panel="people"]').click();
      const hand = owner
        .locator('.participant-queue .participant-entry')
        .filter({ hasText: 'Extension reader' });
      await expect(hand).toHaveCount(1);
      await expect(
        owner
          .locator('.participant-entry')
          .filter({ hasText: 'Extension reader' }),
      ).toHaveCount(1);
      await expect(owner.locator('.participant-role-menu')).toHaveCount(0);
      await expect(
        owner.locator('[data-presentation-panel="people"]'),
      ).toHaveClass(/active/);
      const roleTrigger = hand.locator('.participant-trigger');
      await roleTrigger.click();
      await expect(hand.locator('.participant-role-menu')).toBeVisible();
      await hand
        .getByRole('menuitemradio', { name: 'Наблюдатель', exact: true })
        .press('Escape');
      await expect(hand.locator('.participant-role-menu')).toHaveCount(0);
      await expect(roleTrigger).toBeFocused();
      await expect(owner.locator('.people-sidebar')).toBeVisible();
      // Ordinary role:set works during a presentation and leaves the hand queued.
      await roleTrigger.click();
      await hand
        .getByRole('menuitemradio', { name: 'Участник', exact: true })
        .click();
      await expect(
        reader.locator('.presentation-root .comment-form'),
      ).toBeVisible();
      await expect(reader.locator('.presentation-own-hand')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(reader.locator('.participant-trigger')).toHaveCount(0);
      await roleTrigger.click();
      await hand
        .getByRole('menuitemradio', { name: 'Наблюдатель', exact: true })
        .click();
      await expect(
        reader.locator('.presentation-root .comment-form'),
      ).toHaveCount(0);
      await expect(reader.locator('.presentation-own-hand')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(
        await hand
          .locator('.lower-hand')
          .evaluate((node) => node.parentElement.closest('button')),
      ).toBeNull();
      await hand.locator('.lower-hand').click();
      await expect(owner.locator('.participant-role-menu')).toHaveCount(0);
      await expect(reader.locator('.presentation-own-hand')).toHaveAttribute(
        'aria-pressed',
        'false',
      );
      await expect(
        owner
          .locator('.participant-queue .participant-entry')
          .filter({ hasText: 'Extension reader' }),
      ).toHaveCount(0);
      const effects = owner.locator('.presentation-effects-toggle');
      await expect(effects).toHaveAttribute('aria-label', 'Эффекты реакций');
      await expect(effects).toHaveAttribute('aria-pressed', 'true');
      await expect(effects).toHaveAttribute('title', 'Скрыть эффекты реакций');
      await expect(effects).toHaveClass(/active/);
      await effects.click();
      await expect(effects).toHaveAttribute('aria-pressed', 'false');
      await expect(effects).toHaveAttribute(
        'title',
        'Показать эффекты реакций',
      );
      await expect(effects).not.toHaveClass(/active/);
      await expect(owner.locator('.presentation-reaction-layer')).toHaveCount(
        0,
      );
      await effects.press('Enter');
      await expect(effects).toHaveAttribute('aria-pressed', 'true');
      const focused = owner.locator('.presentation-root .comment-form input');
      await focused.focus();
      if (width <= 760) {
        await reader
          .getByRole('button', { name: 'Реакции', exact: true })
          .click();
        await reader
          .getByRole('menuitem', { name: 'Нравится', exact: true })
          .click();
      } else
        await reader
          .locator('.presentation-reactions-desktop')
          .getByRole('button', { name: 'Нравится', exact: true })
          .click();
      await expect(
        owner.locator('.presentation-reaction-particle'),
      ).toHaveCount(12);
      const burst = await owner
        .locator('.presentation-reaction-layer')
        .evaluate((node) => {
          const stage = document
            .querySelector('.columns')
            .getBoundingClientRect();
          const layer = node.getBoundingClientRect();
          return {
            left: layer.left,
            right: layer.right,
            stageLeft: stage.left,
            stageRight: stage.right,
            positions: [...node.children]
              .map(
                (particle) =>
                  (particle.offsetLeft + particle.offsetWidth / 2) /
                  layer.width,
              )
              .sort((a, b) => a - b),
            pointerEvents: getComputedStyle(node).pointerEvents,
          };
        });
      expect(Math.abs(burst.left - burst.stageLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(burst.right - burst.stageRight)).toBeLessThanOrEqual(1);
      expect(burst.positions[0]).toBeLessThan(0.15);
      expect(burst.positions[11]).toBeGreaterThan(0.85);
      for (let index = 1; index < burst.positions.length; index++) {
        expect(
          burst.positions[index] - burst.positions[index - 1],
        ).toBeGreaterThan(0.02);
        expect(
          burst.positions[index] - burst.positions[index - 1],
        ).toBeLessThan(0.14);
      }
      expect(burst.pointerEvents).toBe('none');
      await expect(
        reader.locator('.presentation-participation'),
      ).not.toContainText(/\d+s/);
      await expect(reader.locator('.reaction-countdown')).toHaveCount(0);
      const reactionButton =
        width <= 760
          ? reader.getByRole('button', { name: 'Реакции', exact: true })
          : reader
              .locator('.presentation-reactions-desktop')
              .getByRole('button', { name: 'Нравится', exact: true });
      await expect(reactionButton).toBeDisabled();
      await expect(focused).toBeFocused();
      expect(errors).toEqual([]);
    } finally {
      await closeContexts([writerContext, readerContext]);
    }
  });
}

test('R9 new phase confirmation replaces a suspended delete intent, cancel/accept never revive or execute it', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  test.setTimeout(120000);
  await owner.setViewportSize({ width: 1440, height: 1000 });
  const errors = [],
    destructive = [];
  owner.on('pageerror', (error) => errors.push(error.message));
  owner.on('websocket', (socket) =>
    socket.on('framesent', (frame) => {
      if (
        typeof frame.payload === 'string' &&
        frame.payload.includes('"card:delete"')
      )
        destructive.push('card:delete');
    }),
  );
  expect((await guestLoginRequest(owner, 'Confirmation owner')).ok()).toBe(
    true,
  );
  const response = await boardPost(owner, '/api/boards', {
    data: {
      board_name: 'Confirmation intent isolation',
      columns: ['0', '1'],
      column_names: ['Ideas', 'Next'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  await owner.goto(`/board/${boardId}`);
  await expect(owner.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await owner
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  const target = await add(owner, 'Presentation target'),
    other = await add(owner, 'Unrelated card must survive');
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 1000 },
  });
  try {
    const moderator = await context.newPage();
    moderator.on('pageerror', (error) => errors.push(error.message));
    await connected(moderator, owner.url(), 'Confirmation moderator');
    const people = owner.locator('.participants-toggle');
    if ((await people.getAttribute('aria-expanded')) !== 'true')
      await people.click();
    const row = owner
      .locator('.participant-entry')
      .filter({ hasText: 'Confirmation moderator' });
    await row.locator('.participant-trigger').click();
    await row
      .getByRole('menuitemradio', { name: 'Модератор', exact: true })
      .click();
    await owner.locator('.controls-toggle').click();
    await rightSettled(owner);
    await owner
      .getByRole('button', { name: 'Другие переходы', exact: true })
      .click();
    await owner
      .getByRole('menuitem', { name: 'Обсуждение', exact: true })
      .click();
    await expect(owner.locator('.phase-label')).toHaveText('Обсуждение');
    await expect(moderator.locator('.phase-label')).toHaveText('Обсуждение');
    // A phase intent begun before presentation has no presentation whitelist.
    await owner.locator('#board-controls .phase-next').click();
    const priorPhaseDialog = owner.getByRole('dialog', {
      name: 'Завершить ретроспективу?',
      exact: true,
    });
    await expect(priorPhaseDialog).toBeVisible();
    const priorPhaseNative = await priorPhaseDialog.elementHandle();
    await item(moderator, target).locator('.card-menu > button').click();
    await moderator
      .getByRole('menuitem', { name: 'Презентация', exact: true })
      .click();
    await expect(owner.locator('.board-page')).toHaveClass(/is-presenting/);
    expect(
      await priorPhaseNative.evaluate((node) => node.isConnected && !node.open),
    ).toBe(true);
    await openCards(moderator);
    await moderator
      .getByRole('button', { name: 'Завершить показ', exact: true })
      .click();
    await expect(priorPhaseDialog).toBeVisible();
    expect(
      await priorPhaseNative.evaluate((node) => node.isConnected && node.open),
    ).toBe(true);
    await priorPhaseDialog
      .getByRole('button', { name: 'Назад', exact: true })
      .click();
    await expect(owner.locator('dialog.confirmation-dialog')).toHaveCount(0);
    await expect(owner.locator('.phase-label')).toHaveText('Обсуждение');
    await owner.locator('.controls-toggle').click();
    await rightSettled(owner);
    await item(owner, other).locator('.card-menu > button').click();
    await owner.getByRole('menuitem', { name: 'Удалить', exact: true }).click();
    const oldDialog = owner.getByRole('dialog', {
      name: 'Удалить карточку?',
      exact: true,
    });
    await expect(oldDialog).toBeVisible();
    const oldNative = await oldDialog.elementHandle();
    await item(moderator, target).locator('.card-menu > button').click();
    await moderator
      .getByRole('menuitem', { name: 'Презентация', exact: true })
      .click();
    await expect(owner.locator('.board-page')).toHaveClass(/is-presenting/);
    expect(
      await oldNative.evaluate((node) => node.isConnected && !node.open),
    ).toBe(true);
    await owner.locator('[data-presentation-panel="controls"]').click();
    await expect(owner.locator('#board-controls')).toBeVisible();
    await rightSettled(owner);
    await owner.locator('#board-controls .phase-next').click();
    const phaseDialog = owner.getByRole('dialog', {
      name: 'Завершить ретроспективу?',
      exact: true,
    });
    await expect(phaseDialog).toBeVisible();
    const cancelledNative = await phaseDialog.elementHandle();
    expect(await oldNative.evaluate((node) => node.isConnected)).toBe(false);
    await phaseDialog
      .getByRole('button', { name: 'Назад', exact: true })
      .click();
    await expect(owner.locator('dialog.confirmation-dialog')).toHaveCount(0);
    expect(await cancelledNative.evaluate((node) => node.isConnected)).toBe(
      false,
    );
    await expect(owner.locator('.board-page')).toHaveClass(/is-presenting/);
    await expect(owner.locator('.presentation-root')).toHaveAttribute(
      'data-card-id',
      target,
    );
    await expect(item(owner, other)).toHaveCount(1);
    expect(destructive).toEqual([]);
    await owner.locator('#board-controls .phase-next').click();
    await expect(phaseDialog).toBeVisible();
    await phaseDialog
      .getByRole('button', { name: 'Завершить ретро', exact: true })
      .click();
    for (const page of [owner, moderator]) {
      await expect(page.locator('.board-page')).not.toHaveClass(
        /is-presenting/,
      );
      await expect(page.locator('.phase-label')).not.toHaveText('Обсуждение');
      await expect(item(page, other)).toHaveCount(1);
    }
    await expect(owner.locator('dialog.confirmation-dialog')).toHaveCount(0);
    expect(await oldNative.evaluate((node) => node.isConnected)).toBe(false);
    expect(destructive).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await closeContexts([context]);
  }
});
