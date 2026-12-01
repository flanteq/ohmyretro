import { test, expect } from '@playwright/test';
import { boardPost, guestLoginRequest } from './board-api';
import { interceptBoard } from './r3-helpers';

test.setTimeout(90000);
const pageErrors = [];
test.beforeEach(({ page }) => {
  pageErrors.length = 0;
  page.on('pageerror', (error) => pageErrors.push(error.message));
});
test.afterEach(() => expect(pageErrors).toEqual([]));
const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
async function click(page, locator) {
  await expect(
    page.locator(
      '.controls-slot-enter-active, .controls-slot-leave-active, .sidebar-enter-active, .sidebar-leave-active',
    ),
  ).toHaveCount(0);
  await locator.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await locator.click();
}
async function join(page, name, url) {
  page.on('pageerror', (error) => pageErrors.push(error.message));
  expect((await guestLoginRequest(page, name)).ok()).toBe(true);
  await page.goto(url);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function createBoard(page) {
  expect((await guestLoginRequest(page, 'R9 owner')).ok()).toBe(true);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'R9 presentation',
      columns: ['0', '1'],
      column_names: ['Ideas', 'Next'],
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
  await expect(page.locator('.phase-label')).toHaveText('Сбор идей');
  return page.url();
}
async function addCard(page, text) {
  const column = page.locator('.retro-column').first();
  await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  const item = page
    .locator('.retro-card')
    .filter({ has: page.locator('.card-text', { hasText: text }) });
  await expect(item).toHaveCount(1);
  return item.getAttribute('data-card-id');
}
async function role(owner, name, label) {
  const toggle = owner.locator('.participants-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await click(owner, toggle);
  const entry = owner.locator('.participant-entry').filter({ hasText: name });
  await click(owner, entry.locator('.participant-trigger'));
  await entry.getByRole('menuitemradio', { name: label, exact: true }).click();
  await expect(entry.locator('.participant-role')).toHaveText(label);
}
async function discussion(page) {
  const controls = page.locator('.controls-toggle');
  if ((await controls.getAttribute('aria-expanded')) !== 'true')
    await click(page, controls);
  await click(
    page,
    page.getByRole('button', { name: 'Другие переходы', exact: true }),
  );
  await page.getByRole('menuitem', { name: 'Обсуждение', exact: true }).click();
  await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
  await click(page, controls);
}
async function present(page, id) {
  await click(
    page,
    card(page, id).locator(
      ':scope > .card-face > .card-footer .card-menu > button',
    ),
  );
  await page
    .getByRole('menuitem', { name: 'Презентация', exact: true })
    .click();
  await expect(page.locator('.board-page')).toHaveClass(/is-presenting/);
  await expect(page.locator('.presentation-root')).toHaveAttribute(
    'data-card-id',
    id,
  );
}
async function stopPresentation(page) {
  const toggle = page.locator('[data-presentation-panel="cards"]');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
  const stop = page.locator('.presentation-picker .presentation-stop');
  await expect(stop).toBeVisible();
  await stop.click();
}
async function settled(page) {
  await expect(
    page.locator(
      '.card-group-enter-active, .card-group-leave-active, .card-comments-enter-active, .card-comments-leave-active',
    ),
  ).toHaveCount(0);
}
async function toggleChildHistory(page, id, open) {
  const item = card(page, id);
  const toggle = item.getByRole('button', {
    name: 'Показать комментарии',
    exact: true,
  });
  await toggle.scrollIntoViewIfNeeded();
  await toggle.focus();
  // Sample the existing grid transition rather than inserting a timed sleep.
  await item.evaluate((node) => {
    const samples = { running: true, heights: [] };
    window.r9ChildMotion = samples;
    function sample() {
      samples.heights.push(
        node
          .querySelector(':scope > .card-face > .comments')
          ?.getBoundingClientRect().height || 0,
      );
      if (samples.running) requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', String(open));
  const comments = item.locator(':scope > .card-face > .comments');
  if (open) await expect(comments).toContainText('Historical child comment');
  else await expect(comments).toHaveCount(0);
  await settled(page);
  const heights = await page.evaluate(() => {
    window.r9ChildMotion.running = false;
    return window.r9ChildMotion.heights;
  });
  const full = Math.max(...heights);
  expect(full).toBeGreaterThan(0);
  expect(heights.some((height) => height > 0 && height < full - 1)).toBe(true);
}

for (const [width, theme] of [
  [1440, 'light'],
  [390, 'dark'],
]) {
  test(`R9 same stack, forced parent comments, local readonly child history and personal restore ${width} ${theme}`, async ({
    page: owner,
    browser,
    baseURL,
  }) => {
    await owner.setViewportSize({ width, height: 1000 });
    await owner.emulateMedia({ reducedMotion: 'no-preference' });
    await owner.addInitScript(
      (theme) => localStorage.setItem('retro-theme', theme),
      theme,
    );
    const url = await createBoard(owner);
    const parentId = await addCard(owner, 'Parent discussion idea');
    const childId = await addCard(owner, 'Child in the stack');
    const emptyChildId = await addCard(
      owner,
      'Child without historical comments',
    );
    const otherId = await addCard(owner, 'Another selected idea');
    // Presentation starts collapsed independently of this ordinary expansion;
    // historical child comments remain read-only when locally revealed.
    await click(
      owner,
      card(owner, childId).getByRole('button', {
        name: 'Показать комментарии',
        exact: true,
      }),
    );
    await card(owner, childId)
      .getByPlaceholder('Напишите комментарий...')
      .fill('Historical child comment');
    await card(owner, childId)
      .getByRole('button', { name: 'Отправить', exact: true })
      .click();
    await expect(card(owner, childId)).toContainText(
      'Historical child comment',
    );
    for (const id of [childId, emptyChildId]) {
      await click(owner, card(owner, id).locator('.card-menu > button'));
      await owner
        .getByRole('menuitem', { name: 'Сгруппировать с…', exact: true })
        .click();
      await owner
        .getByRole('menuitem', { name: 'Parent discussion idea', exact: true })
        .click();
      await expect(card(owner, id)).toHaveCount(0);
    }
    await click(
      owner,
      card(owner, parentId).getByRole('button', {
        name: 'Показать группу',
        exact: true,
      }),
    );
    await expect(card(owner, childId)).toBeVisible();
    await click(
      owner,
      card(owner, childId).getByRole('button', {
        name: 'Показать комментарии',
        exact: true,
      }),
    );
    await settled(owner);
    const rootNode = await card(owner, parentId).elementHandle(),
      childNode = await card(owner, childId).elementHandle();
    // Existing private edit is retained in the same object/input across the
    // discussion ban, with no persistent draft mechanism or automatic save.
    await click(owner, card(owner, otherId).locator('.card-menu > button'));
    await owner
      .getByRole('menuitem', { name: 'Редактировать карточку', exact: true })
      .click();
    const draft = card(owner, otherId).getByRole('textbox', {
      name: 'Редактировать карточку',
      exact: true,
    });
    await draft.fill('Private retained R9 input');
    const draftNode = await draft.elementHandle();
    await discussion(owner);
    await expect(draft).toHaveAttribute('readonly', '');
    await expect(draft).toHaveValue('Private retained R9 input');
    const participantContext = await browser.newContext({
      baseURL,
      viewport: { width, height: 1000 },
    });
    const readonlyContext = await browser.newContext({
      baseURL,
      viewport: { width, height: 1000 },
    });
    const lateContext = await browser.newContext({
      baseURL,
      viewport: { width, height: 1000 },
    });
    try {
      const participant = await participantContext.newPage(),
        reader = await readonlyContext.newPage();
      await join(participant, 'R9 participant', url);
      await join(reader, 'R9 reader', url);
      await role(owner, 'R9 reader', 'Наблюдатель');
      await click(owner, owner.locator('.participants-toggle'));
      await click(
        participant,
        card(participant, parentId).getByRole('button', {
          name: 'Показать комментарии',
          exact: true,
        }),
      );
      const parentInput = card(participant, parentId).getByPlaceholder(
        'Напишите комментарий...',
      );
      await parentInput.fill('Retained parent draft');
      const inputNode = await parentInput.elementHandle();
      await present(owner, parentId);
      for (const client of [owner, participant, reader]) {
        await expect(client.locator('.presentation-root')).toHaveAttribute(
          'data-card-id',
          parentId,
        );
        await expect(client.locator('.presentation-child')).toHaveCount(2);
        await expect(
          card(client, emptyChildId).locator('.card-action'),
        ).toHaveCount(0);
        await expect(
          client.locator(
            '.presentation-root .card-menu, .presentation-root > .card-face > .card-footer .card-action, .presentation-root .card-edit-form, .presentation-child .comments',
          ),
        ).toHaveCount(0);
        const childToggle = card(client, childId).getByRole('button', {
          name: 'Показать комментарии',
          exact: true,
        });
        await expect(childToggle).toHaveText('1');
        await expect(childToggle).toHaveAttribute('aria-expanded', 'false');
        await expect(
          card(client, childId).locator(
            '.card-action[aria-pressed], .comment-form, .comment-heading button',
          ),
        ).toHaveCount(0);
        await expect(client.locator('.presentation-root')).not.toContainText(
          'Historical child comment',
        );
        await expect(client.locator('.presentation-root')).toHaveAttribute(
          'draggable',
          'false',
        );
        await client.keyboard.press('Escape');
        await expect(client.locator('.board-page')).toHaveClass(
          /is-presenting/,
        );
      }
      expect(await rootNode.evaluate((node) => node.isConnected)).toBe(true);
      expect(await childNode.evaluate((node) => node.isConnected)).toBe(true);
      expect(await inputNode.evaluate((node) => node.isConnected)).toBe(true);
      await expect(parentInput).toHaveValue('Retained parent draft');
      await expect(
        reader.locator('.presentation-root .comment-form'),
      ).toHaveCount(0);
      await expect(
        participant.getByRole('button', {
          name: 'Завершить показ',
          exact: true,
        }),
      ).toHaveCount(0);
      await toggleChildHistory(owner, childId, true);
      for (const client of [participant, reader])
        await expect(card(client, childId).locator('.comments')).toHaveCount(0);
      await expect(
        card(owner, childId).locator('.comment-form, .comment-heading button'),
      ).toHaveCount(0);
      await toggleChildHistory(owner, childId, false);
      await click(
        reader,
        card(reader, childId).getByRole('button', {
          name: 'Показать комментарии',
          exact: true,
        }),
      );
      await expect(card(reader, childId).locator('.comments')).toContainText(
        'Historical child comment',
      );
      await settled(reader);
      await expect(
        card(reader, childId).locator(
          '.comment-form, .comment-heading button, .card-menu',
        ),
      ).toHaveCount(0);
      for (const client of [owner, participant])
        await expect(card(client, childId).locator('.comments')).toHaveCount(0);
      // The parent form stays mounted and open during every local child toggle.
      await expect(parentInput).toHaveValue('Retained parent draft');
      await click(
        participant,
        card(participant, parentId).getByRole('button', {
          name: 'Отправить',
          exact: true,
        }),
      );
      await expect(parentInput).toHaveValue('');
      await expect(
        owner.locator(
          '.presentation-root > .card-face > .card-content > .comments',
        ),
      ).toContainText('Retained parent draft');
      await expect(card(reader, childId).locator('.comments')).toContainText(
        'Historical child comment',
      );
      await expect(
        card(reader, childId).getByRole('button', {
          name: 'Показать комментарии',
          exact: true,
        }),
      ).toHaveAttribute('aria-expanded', 'true');
      const late = await lateContext.newPage();
      await join(late, 'R9 late join', url);
      await expect(late.locator('.presentation-root')).toHaveAttribute(
        'data-card-id',
        parentId,
      );
      await expect(late.locator('.presentation-child')).toHaveCount(2);
      await expect(
        card(late, childId).getByRole('button', {
          name: 'Показать комментарии',
          exact: true,
        }),
      ).toHaveAttribute('aria-expanded', 'false');
      const geometry = await owner
        .locator('.presentation-root')
        .evaluate((node) => ({
          width: node.getBoundingClientRect().width,
          left: node.getBoundingClientRect().left,
          right: node.getBoundingClientRect().right,
          screen: innerWidth,
          font: getComputedStyle(
            node.querySelector(
              ':scope > .card-face > .card-content > .card-text',
            ),
          ).fontSize,
        }));
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.screen);
      expect(geometry.width).toBeLessThanOrEqual(720);
      expect(geometry.font).toBe(width > 760 ? '20px' : '18px');
      await owner.screenshot({
        path: test.info().outputPath(`presentation-${width}-${theme}.png`),
        fullPage: true,
      });
      await stopPresentation(owner);
      for (const client of [owner, participant, reader, late])
        await expect(client.locator('.board-page')).not.toHaveClass(
          /is-presenting/,
        );
      expect(await rootNode.evaluate((node) => node.isConnected)).toBe(true);
      expect(await childNode.evaluate((node) => node.isConnected)).toBe(true);
      await expect(card(owner, childId)).toContainText(
        'Historical child comment',
      );
      await expect(
        card(participant, parentId).locator('.card-children'),
      ).toHaveCount(0);
      await expect(card(participant, parentId)).toContainText(
        'Retained parent draft',
      );
      expect(await draftNode.evaluate((node) => node.isConnected)).toBe(true);
      await expect(draft).toHaveValue('Private retained R9 input');
      await expect(draft).toHaveAttribute('readonly', '');
      await expect(
        card(owner, otherId).getByRole('button', {
          name: 'Сохранить',
          exact: true,
        }),
      ).toHaveCount(0);
      await card(owner, otherId)
        .getByRole('button', { name: 'Отмена', exact: true })
        .click();
      await expect(card(owner, otherId).locator('.card-text')).toHaveText(
        'Another selected idea',
      );
      await present(owner, parentId);
      for (const client of [owner, participant, reader, late]) {
        await expect(
          card(client, childId).getByRole('button', {
            name: 'Показать комментарии',
            exact: true,
          }),
        ).toHaveAttribute('aria-expanded', 'false');
        await expect(card(client, childId).locator('.comments')).toHaveCount(0);
      }
      await stopPresentation(owner);
      await expect(owner.locator('.board-page')).not.toHaveClass(
        /is-presenting/,
      );
      await present(owner, otherId);
      await expect(participant.locator('.presentation-root')).toHaveAttribute(
        'data-card-id',
        otherId,
      );
      await stopPresentation(owner);
    } finally {
      await participantContext.close();
      await readonlyContext.close();
      await lateContext.close();
    }
  });
}

test('R9 remote start keeps an existing confirmation mounted, Stop restores it and Cancel performs no destructive action', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  const url = await createBoard(owner),
    target = await addCard(owner, 'Modal preservation target');
  await discussion(owner);
  const destructive = [];
  const boardPath = new URL(url).pathname.replace('/board/', '/api/boards/');
  owner.on('request', (request) => {
    if (
      request.method() === 'DELETE' &&
      new URL(request.url()).pathname === boardPath
    )
      destructive.push(request.url());
  });
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 1000 },
  });
  try {
    const leader = await context.newPage();
    await join(leader, 'R9 second leader', url);
    await role(owner, 'R9 second leader', 'Модератор');
    // This is a guest board: action-item creation is intentionally unavailable.
    // Exercise its real pending confirmation, retaining a separate comment draft.
    await click(
      owner,
      card(owner, target).getByRole('button', {
        name: 'Показать комментарии',
        exact: true,
      }),
    );
    const comment = card(owner, target).getByPlaceholder(
      'Напишите комментарий...',
    );
    await comment.fill('Existing parent comment draft');
    const input = await comment.elementHandle();
    await click(owner, owner.locator('.controls-toggle'));
    const remove = owner.getByRole('button', {
      name: 'Удалить доску',
      exact: true,
    });
    await click(owner, remove);
    const dialog = owner.getByRole('dialog', {
      name: /^Удалить доску и все её карточки/,
    });
    await expect(dialog).toBeVisible();
    const native = await dialog.elementHandle();
    await expect(remove).toBeDisabled();
    await present(leader, target);
    await expect(owner.locator('.board-page')).toHaveClass(/is-presenting/);
    expect(
      await native.evaluate((node) => node.isConnected && !node.open),
    ).toBe(true);
    expect(
      await input.evaluate(
        (node) =>
          node.isConnected && node.value === 'Existing parent comment draft',
      ),
    ).toBe(true);
    expect(destructive).toEqual([]);
    await stopPresentation(leader);
    await expect(dialog).toBeVisible();
    expect(await native.evaluate((node) => node.isConnected && node.open)).toBe(
      true,
    );
    // Still disabled proves the original pending controller was not cancelled
    // and reopened as a second confirmation when native close() suspended it.
    await expect(remove).toBeDisabled();
    await expect(comment).toHaveValue('Existing parent comment draft');
    await dialog
      .getByRole('button', { name: 'Не удалять', exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeEnabled();
    await expect(
      card(owner, target).locator(':scope > .card-face > .card-text'),
    ).toHaveText('Modal preservation target');
    expect(destructive).toEqual([]);
  } finally {
    await context.close();
  }
});

test('R9 retained local expansions survive another root remounting in a new column during a held Stop', async ({
  page: owner,
  browser,
  baseURL,
}) => {
  const url = await createBoard(owner);
  const targetId = await addCard(owner, 'Selected presentation root');
  const otherId = await addCard(owner, 'Other movable root');
  const childId = await addCard(owner, 'Other root child');
  await click(owner, card(owner, childId).locator('.card-menu > button'));
  await owner
    .getByRole('menuitem', { name: 'Сгруппировать с…', exact: true })
    .click();
  await owner
    .getByRole('menuitem', { name: 'Other movable root', exact: true })
    .click();
  await discussion(owner);
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 1000 },
  });
  const viewer = await context.newPage(),
    wire = await interceptBoard(viewer);
  try {
    await join(viewer, 'R9 local view owner', url);
    await wire.wait();
    await click(
      viewer,
      card(viewer, otherId).getByRole('button', {
        name: 'Показать группу',
        exact: true,
      }),
    );
    await click(
      viewer,
      card(viewer, otherId)
        .locator(':scope > .card-face > .card-footer')
        .getByRole('button', { name: 'Показать комментарии', exact: true }),
    );
    const input = card(viewer, otherId).getByPlaceholder(
      'Напишите комментарий...',
    );
    await input.fill('Existing comment draft on movable root');
    await settled(viewer);
    const previous = await card(viewer, otherId).elementHandle();
    await present(owner, targetId);
    await expect(viewer.locator('.presentation-root')).toHaveAttribute(
      'data-card-id',
      targetId,
    );
    // Only delivery is held. The owner performs both mutations through its
    // ordinary UI after Stop; there is no extra socket for the same identity.
    wire.filter = (entry) =>
      entry.event === 'board:state' ||
      (entry.event === 'board:event' &&
        entry.payload.changes.some(
          (change) => change.event === 'state:presentation',
        ))
        ? 'hold'
        : null;
    await stopPresentation(owner);
    await expect.poll(() => wire.held.length).toBeGreaterThan(0);
    await click(owner, card(owner, otherId).locator('.card-menu > button'));
    await owner
      .getByRole('menuitem', { name: 'Переместить в…', exact: true })
      .click();
    await owner.getByRole('menuitem', { name: 'Next', exact: true }).click();
    await expect(
      owner
        .locator('.retro-column')
        .nth(1)
        .locator(`[data-card-id="${otherId}"]`),
    ).toBeVisible();
    wire.filter = null;
    for (const frame of wire.held.splice(0)) frame.release();
    await expect(viewer.locator('.board-page')).not.toHaveClass(
      /is-presenting/,
    );
    await expect(
      viewer
        .locator('.retro-column')
        .nth(1)
        .locator(`[data-card-id="${otherId}"]`),
    ).toBeVisible();
    expect(await previous.evaluate((node) => node.isConnected)).toBe(false);
    await expect(
      card(viewer, otherId).getByRole('button', {
        name: 'Свернуть группу',
        exact: true,
      }),
    ).toHaveAttribute('aria-expanded', 'true');
    await expect(card(viewer, childId)).toBeVisible();
    await expect(
      card(viewer, otherId).locator(':scope > .card-face > .comments'),
    ).toBeVisible();
    await expect(
      card(viewer, otherId).getByPlaceholder('Напишите комментарий...'),
    ).toHaveValue('Existing comment draft on movable root');
  } finally {
    wire.filter = null;
    for (const frame of wire.held.splice(0)) frame.release();
    await context.close();
  }
});
