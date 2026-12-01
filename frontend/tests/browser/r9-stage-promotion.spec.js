import { test, expect } from '@playwright/test';
import { boardPost, guestLoginRequest } from './board-api';
import { interceptBoard } from './r3-helpers';

async function joined(page, name, url) {
  expect((await guestLoginRequest(page, name)).ok()).toBe(true);
  await page.goto(url);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function add(page, text) {
  const column = page.locator('.retro-column').first();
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
      // Participants have no right-slot DOM until a real promotion.
      page
        .locator('.board-right-content')
        .evaluateAll((nodes) =>
          nodes.every(
            (node) =>
              !node.inert &&
              node
                .getAnimations()
                .every((animation) => animation.playState !== 'running'),
          ),
        ),
    )
    .toBe(true);
}
async function ensurePeopleOpen(page) {
  const people = page.locator('[data-presentation-panel="people"]');
  if ((await people.getAttribute('aria-expanded')) !== 'true')
    await people.click();
  await expect(people).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.people-sidebar')).toBeVisible();
}
async function setNormalControls(page, open) {
  const trigger = page.locator('.controls-toggle');
  if ((await trigger.getAttribute('aria-expanded')) !== String(open))
    await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', String(open));
  await rightSettled(page);
  if (open) await expect(page.locator('#board-controls')).toBeVisible();
  else await expect(page.locator('#board-controls')).toBeHidden();
}
const ownerWires = new WeakMap();
async function changeRole(owner, role) {
  await ensurePeopleOpen(owner);
  await rightSettled(owner);
  const wire = ownerWires.get(owner);
  const before = wire.commands.length;
  const row = owner
    .locator('.participant-entry')
    .filter({ hasText: 'Promotion viewer' });
  const trigger = row.locator('.participant-trigger');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true')
    await trigger.click();
  await expect(row.locator('.participant-role-menu')).toBeVisible();
  await row.getByRole('menuitemradio', { name: role, exact: true }).click();
  await expect
    .poll(() =>
      wire.received.some(
        (entry) =>
          entry.command?.event === 'role:set' &&
          wire.commands.indexOf(entry.command) >= before &&
          entry.response?.ok &&
          entry.response?.status === 'applied',
      ),
    )
    .toBe(true);
  await expect(row.locator('.participant-role')).toHaveText(role);
  await expect(row.locator('.participant-role-menu')).toHaveCount(0);
}
async function cardsOpened(page) {
  // Assertions only: a promotion must open Cards without a test-side click.
  await expect(
    page.locator('[data-presentation-panel="cards"]'),
  ).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.presentation-picker')).toBeVisible();
  await rightSettled(page);
}
async function ensureCardsOpen(page) {
  const trigger = page.locator('[data-presentation-panel="cards"]');
  if ((await trigger.getAttribute('aria-expanded')) !== 'true')
    await trigger.click();
  await cardsOpened(page);
}
async function cardsClosed(page) {
  await expect(page.locator('.presentation-picker')).toBeHidden();
  await rightSettled(page);
}
async function closeCards(page) {
  await cardsOpened(page);
  await page.locator('[data-presentation-panel="cards"]').click();
  await expect(
    page.locator('[data-presentation-panel="cards"]'),
  ).toHaveAttribute('aria-expanded', 'false');
  await cardsClosed(page);
}
async function reconnect(wire, page) {
  const before = wire.connections;
  wire.disconnect();
  await expect.poll(() => wire.connections).toBeGreaterThan(before);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
for (const width of [1440, 390]) {
  test(`R9 stage: actual promotions open Cards, same-role reconnect and Switch preserve manual close at ${width}px`, async ({
    page: owner,
    browser,
    baseURL,
  }) => {
    test.setTimeout(150000);
    await owner.setViewportSize({ width, height: 1000 });
    ownerWires.set(owner, await interceptBoard(owner));
    expect((await guestLoginRequest(owner, 'Promotion owner')).ok()).toBe(true);
    const response = await boardPost(owner, '/api/boards', {
      data: {
        board_name: 'Stage promotion isolated',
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
    const first = await add(owner, 'First promotion target');
    const second = await add(owner, 'Second promotion target');
    const context = await browser.newContext({
      baseURL,
      viewport: { width, height: 1000 },
    });
    const errors = [];
    owner.on('pageerror', (error) => errors.push(error.message));
    try {
      const viewer = await context.newPage();
      viewer.on('pageerror', (error) => errors.push(error.message));
      const wire = await interceptBoard(viewer);
      await joined(viewer, 'Promotion viewer', owner.url());
      await wire.wait();
      await setNormalControls(owner, true);
      await owner
        .getByRole('button', { name: 'Другие переходы', exact: true })
        .click();
      await owner
        .getByRole('menuitem', { name: 'Обсуждение', exact: true })
        .click();
      await expect(owner.locator('.phase-label')).toHaveText('Обсуждение');
      await setNormalControls(owner, false);
      await owner
        .locator(`[data-card-id="${first}"] .card-menu > button`)
        .click();
      await owner
        .getByRole('menuitem', { name: 'Презентация', exact: true })
        .click();
      await expect(viewer.locator('.presentation-root')).toHaveAttribute(
        'data-card-id',
        first,
      );
      await cardsClosed(viewer);
      await ensurePeopleOpen(viewer);
      // A real promotion opens Cards even on mobile and closes the other drawer.
      await changeRole(owner, 'Модератор');
      await cardsOpened(viewer);
      if (width <= 1100)
        await expect(viewer.locator('.people-sidebar')).toHaveCount(0);
      await closeCards(viewer);
      await reconnect(wire, viewer);
      await cardsClosed(viewer);
      await ensureCardsOpen(owner);
      await owner
        .locator('.presentation-card-choice')
        .filter({ hasText: 'Second promotion target' })
        .click();
      await expect(viewer.locator('.presentation-root')).toHaveAttribute(
        'data-card-id',
        second,
      );
      await cardsClosed(viewer);
      // A second real promotion after demotion is a new intent in the same show.
      await changeRole(owner, 'Участник');
      await expect(
        viewer.locator('[data-presentation-panel="cards"]'),
      ).toHaveCount(0);
      await changeRole(owner, 'Модератор');
      await cardsOpened(viewer);
      await closeCards(viewer);
      await changeRole(owner, 'Наблюдатель');
      await expect(
        viewer.locator('[data-presentation-panel="cards"]'),
      ).toHaveCount(0);
      // A readonly participant also gains the picker on a real promotion.
      await changeRole(owner, 'Модератор');
      await cardsOpened(viewer);
      await closeCards(viewer);
      await reconnect(wire, viewer);
      await cardsClosed(viewer);
      await ensureCardsOpen(owner);
      await owner.locator('.presentation-picker .presentation-stop').click();
      await expect(viewer.locator('.board-page')).toHaveAttribute(
        'data-connection',
        'connected',
      );
      await expect(viewer.locator('.board-page')).not.toHaveClass(
        /is-presenting/,
      );
      await expect(viewer.locator('.presentation-picker')).toHaveCount(0);
      // The new show's initial role is a baseline, not a new promotion.
      await expect(owner.locator('.board-page')).not.toHaveClass(
        /is-presenting/,
      );
      await owner
        .locator(`[data-card-id="${first}"] .card-menu > button`)
        .scrollIntoViewIfNeeded();
      await owner.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      await owner
        .locator(`[data-card-id="${first}"] .card-menu > button`)
        .click();
      await owner
        .getByRole('menuitem', { name: 'Презентация', exact: true })
        .click();
      await expect(viewer.locator('.presentation-root')).toHaveAttribute(
        'data-card-id',
        first,
      );
      if (width <= 1100) await cardsClosed(viewer);
      else {
        await cardsOpened(viewer);
        await closeCards(viewer);
        await reconnect(wire, viewer);
        await cardsClosed(viewer);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}
