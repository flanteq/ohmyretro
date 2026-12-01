import { test, expect } from '@playwright/test';
import { installComponentHost } from './component-host-fixture';

// Author-only component fixture: real card/menu/drag/policy; no server writes.
// Backend union, authorization and delivery are checked independently by QA.
test.skip(
  !process.env.R7_GROUP_AUTHOR_FIXTURE,
  'Requires the isolated component host; not a live-board test.',
);
const card = (page, id) => page.locator(`[data-card-id="${id}"]`);
const menuTrigger = (page, id) =>
  card(page, id).locator(
    ':scope > .card-face > .card-footer .card-menu > button',
  );
const commands = (page) => page.evaluate(() => window.r7g.commands);
const errors = new WeakMap();
async function configure(page, role, phase) {
  await page.evaluate(
    ({ role, phase }) => {
      window.r7g.role.value = role;
      window.r7g.board.state.board.phase = phase;
    },
    { role, phase },
  );
}
async function expand(page) {
  await card(page, 'source')
    .locator(':scope > .card-face > .card-footer .group-count')
    .click();
  await expect(card(page, 'child')).toBeVisible();
  await expect(page.locator('.card-group-enter-active')).toHaveCount(0);
}
async function beginDrag(page, id) {
  await card(page, id).dispatchEvent('dragstart', {
    dataTransfer: await page.evaluateHandle(() => new DataTransfer()),
  });
}
async function point(page, column, target, type = 'dragover') {
  const area = page.locator(`.retro-column[data-column="${column}"]`);
  const box = target
    ? await card(page, target).boundingBox()
    : await area.locator('.column-cards').boundingBox();
  await area.dispatchEvent(type, {
    dataTransfer: await page.evaluateHandle(() => new DataTransfer()),
    clientX: box.x + box.width / 2,
    clientY: target ? box.y + 25 : box.y + box.height - 10,
  });
}
test.beforeEach(async ({ page }) => {
  const currentErrors = [];
  errors.set(page, currentErrors);
  page.on('pageerror', (error) => currentErrors.push(error.message));
  await installComponentHost(page, 'group');
  await page.goto('/board/r7g');
  await expect(card(page, 'source')).toBeVisible();
});
test.afterEach(({ page }) => expect(errors.get(page)).toEqual([]));

for (const width of [1440, 390])
  for (const theme of ['light', 'dark']) {
    test(`discussion menu keeps separate permissions and keyboard focus ${width} ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 950 });
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        theme,
      );
      for (const role of ['owner', 'moderator']) {
        await configure(page, role, 'discussion');
        await expect(card(page, 'source')).toHaveAttribute('draggable', 'true');
        const trigger = menuTrigger(page, 'source');
        await trigger.focus();
        await trigger.press('Enter');
        await expect(
          page.getByRole('menuitem', { name: 'Сгруппировать с…', exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole('menuitem', { name: 'Переместить в…', exact: true }),
        ).toBeVisible();
        await page
          .getByRole('menuitem', { name: 'Сгруппировать с…', exact: true })
          .press('Enter');
        await page
          .getByRole('menuitem', { name: 'Target idea', exact: true })
          .press('Enter');
        await expect(trigger).toBeFocused();
        expect((await commands(page)).at(-1)).toEqual({
          event: 'card:group',
          payload: {
            cardId: 'source',
            fromColumn: 'one',
            toColumn: 'two',
            toCard: 'target',
          },
        });
      }
      await expand(page);
      const childTrigger = menuTrigger(page, 'child');
      await childTrigger.click();
      await expect(
        page.getByRole('menuitem', { name: 'Разгруппировать', exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole('menuitem', { name: 'Переместить в…', exact: true }),
      ).toBeVisible();
      await page
        .getByRole('menuitem', { name: 'Разгруппировать', exact: true })
        .click();
      expect((await commands(page)).at(-1)).toEqual({
        event: 'card:move',
        payload: { cardId: 'child', fromColumn: 'one', toColumn: 'one' },
      });
      await menuTrigger(page, 'source').click();
      await page.screenshot({
        path: test.info().outputPath(`discussion-${width}-${theme}.png`),
      });
      await page.keyboard.press('Escape');
      await expect(menuTrigger(page, 'source')).toBeFocused();
      for (const role of ['participant', 'readonly']) {
        await configure(page, role, 'discussion');
        await expect(card(page, 'source')).toHaveAttribute(
          'draggable',
          'false',
        );
        await expect(card(page, 'child')).toHaveAttribute('draggable', 'false');
        if (role === 'participant') {
          await menuTrigger(page, 'source').click();
          await expect(
            page.getByRole('menuitem', {
              name: 'Редактировать карточку',
              exact: true,
            }),
          ).toHaveCount(0);
          await expect(
            page.getByRole('menuitem', {
              name: 'Сгруппировать с…',
              exact: true,
            }),
          ).toHaveCount(0);
          await expect(
            page.getByRole('menuitem', {
              name: 'Разгруппировать',
              exact: true,
            }),
          ).toHaveCount(0);
          await page.keyboard.press('Escape');
        }
      }
    });
  }

test('G2 leaders retain canonical placement in active phases; closed locks content until owner reopen', async ({
  page,
}) => {
  await expand(page);
  for (const phase of ['created', 'brainstorm', 'voting', 'discussion']) {
    for (const role of ['owner', 'moderator']) {
      await configure(page, role, phase);
      for (const [id, column, target] of [
        ['source', 'two', null],
        ['source', 'two', 'target'],
        ['child', 'two', null],
        ['child', 'one', null],
      ]) {
        await beginDrag(page, id);
        await point(page, column, target);
        expect(
          await page.evaluate(() => window.r7g.board.drag.state.target),
        ).not.toBeNull();
        await point(page, column, target, 'drop');
        expect((await commands(page)).at(-1)).toEqual({
          event: target ? 'card:group' : 'card:move',
          payload: {
            cardId: id,
            fromColumn: 'one',
            toColumn: column,
            ...(target ? { toCard: target } : {}),
          },
        });
      }
    }
  }
  expect(await commands(page)).toHaveLength(32);
  for (const role of ['owner', 'moderator', 'participant', 'readonly']) {
    await configure(page, role, 'closed');
    for (const id of ['source', 'child']) {
      await expect(card(page, id)).toHaveAttribute('draggable', 'false');
      await beginDrag(page, id);
      await point(page, 'two', 'target', 'drop');
      expect(
        await page.evaluate(() => window.r7g.board.drag.state.cardId),
      ).toBeNull();
    }
    expect(await commands(page)).toHaveLength(32);
  }
  await configure(page, 'owner', 'brainstorm');
  await beginDrag(page, 'source');
  await point(page, 'two', 'target', 'drop');
  expect((await commands(page)).at(-1)).toEqual({
    event: 'card:group',
    payload: {
      cardId: 'source',
      fromColumn: 'one',
      toColumn: 'two',
      toCard: 'target',
    },
  });
  expect(await commands(page)).toHaveLength(33);
});

test('G2 uses actual source author, mixed-family source ownership and fresh role/phase/locks at drop', async ({
  page,
}) => {
  await configure(page, 'participant', 'brainstorm');
  await page.evaluate(
    () =>
      (window.r7g.board.state.cards.find((c) => c.id === 'child').author =
        'foreign'),
  );
  await beginDrag(page, 'source');
  await point(page, 'two', 'target');
  await point(page, 'two', 'target', 'drop');
  expect((await commands(page)).at(-1)).toMatchObject({
    event: 'card:group',
    payload: { cardId: 'source', toCard: 'target' },
  });
  await beginDrag(page, 'source');
  await point(page, 'two', 'target');
  await page.evaluate(() => {
    window.r7g.board.state.cards.find((c) => c.id === 'source').author =
      'foreign';
    window.r7g.board.state.cards.find((c) => c.id === 'target').author = 'user';
  });
  expect(
    await page.evaluate(() => window.r7g.board.drag.state.cardId),
  ).toBeNull();
  await beginDrag(page, 'source');
  await point(page, 'two', 'target', 'drop');
  expect(await commands(page)).toHaveLength(1);
  await page.evaluate(
    () =>
      (window.r7g.board.state.cards.find((c) => c.id === 'source').author =
        'user'),
  );
  await beginDrag(page, 'source');
  await point(page, 'two', 'target');
  await configure(page, 'participant', 'discussion');
  expect(
    await page.evaluate(() => window.r7g.board.drag.state.cardId),
  ).toBeNull();
  expect((await page.evaluate(() => window.r7g.presences)).at(-1).event).toBe(
    'card:grab',
  );
  await configure(page, 'moderator', 'discussion');
  await beginDrag(page, 'source');
  await point(page, 'two', 'target');
  await page.evaluate(() => window.r7g.locked.add('target'));
  await point(page, 'two', 'target', 'drop');
  expect(await commands(page)).toHaveLength(1);
  await page.evaluate(() => window.r7g.locked.clear());
  await beginDrag(page, 'source');
  await point(page, 'two', 'target');
  await configure(page, 'readonly', 'brainstorm');
  await point(page, 'two', 'target', 'drop');
  expect(await commands(page)).toHaveLength(1);
});

test('brainstorm retains ordinary move and English menu; locks block new drag without interrupting an existing editor', async ({
  page,
}) => {
  await configure(page, 'participant', 'brainstorm');
  await page.evaluate(() => (window.r7g.locale.value = 'en'));
  await menuTrigger(page, 'source').click();
  await expect(
    page.getByRole('menuitem', { name: 'Edit card', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Move to…', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Group with…', exact: true }),
  ).toBeVisible();
  await page.getByRole('menuitem', { name: 'Move to…', exact: true }).click();
  await page
    .getByRole('menuitem', { name: 'Second column', exact: true })
    .click();
  expect(await commands(page)).toEqual([
    {
      event: 'card:move',
      payload: { cardId: 'source', fromColumn: 'one', toColumn: 'two' },
    },
  ]);
  await page.evaluate(() => {
    window.r7g.board.activeEdit.value = {
      cardId: 'other',
      editId: 'own-edit',
      text: 'Own retained draft',
    };
    window.r7g.locked.add('source');
  });
  await expect(card(page, 'source')).toHaveAttribute('draggable', 'false');
  await beginDrag(page, 'source');
  expect(
    await page.evaluate(() => window.r7g.board.drag.state.cardId),
  ).toBeNull();
  expect(await page.evaluate(() => window.r7g.board.activeEdit.value)).toEqual({
    cardId: 'other',
    editId: 'own-edit',
    text: 'Own retained draft',
  });
  expect(await commands(page)).toHaveLength(1);
});
