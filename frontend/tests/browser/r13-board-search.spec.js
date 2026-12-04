import { test, expect } from '@playwright/test';
import {
  loginGuest,
  createBoard,
  startBoard,
  addCard,
  beginEdit,
} from './r3-helpers';

// Isolated test server only: normal board UI creates all cards and stack changes.
test.setTimeout(90000);
const trigger = (page) => page.locator('.board-search-trigger');
const popup = (page) => page.locator('dialog.board-search-popover');
const input = (page) => popup(page).getByRole('searchbox');

async function setup(page, theme = 'light') {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript((theme) => {
    document.cookie = 'lang=ru; path=/';
    localStorage.setItem('retro-theme', theme);
  }, theme);
  await loginGuest(page, 'R13 search owner');
  const id = await createBoard(page, 'R13 local search');
  await startBoard(page, id);
  return { id, errors };
}

async function toolbarFits(page) {
  const people = page.locator('.participants-toggle');
  const count = people.locator('.count');
  await expect(people).toHaveAccessibleName(/^Участники: \d+$/);
  if (page.viewportSize().width <= 470) {
    await expect(count).toBeHidden();
  } else {
    await expect(count).toBeVisible();
    await expect(count).toHaveText(/^\d+$/);
    const countBox = await count.boundingBox();
    const buttonBox = await people.boundingBox();
    expect(countBox.x).toBeGreaterThanOrEqual(buttonBox.x);
    expect(countBox.x + countBox.width).toBeLessThanOrEqual(
      buttonBox.x + buttonBox.width,
    );
  }
  const metrics = await page
    .locator('.board-page > .board-toolbar')
    .evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const controls = [...node.children]
        .map((child) => child.getBoundingClientRect())
        .filter((box) => box.width && box.height);
      return {
        overflow: node.scrollWidth - node.clientWidth,
        left: Math.min(...controls.map((box) => box.left)) - bounds.left,
        right: Math.max(...controls.map((box) => box.right)) - bounds.right,
        rows:
          Math.max(...controls.map((box) => box.bottom)) -
          Math.min(...controls.map((box) => box.top)),
      };
    });
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  expect(metrics.left).toBeGreaterThanOrEqual(-1);
  expect(metrics.right).toBeLessThanOrEqual(1);
  expect(metrics.rows).toBeLessThanOrEqual(33);
}

for (const width of [320, 390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test(`R13 search placement and keyboard ${width} ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const { errors } = await setup(page, theme);
      const target = await addCard(page, 'Published release plan');
      await addCard(page, 'Unrelated idea remains on the board');
      const controls = page.locator('.controls-toggle');
      await controls.click();
      await page
        .getByRole('button', { name: 'Запустить', exact: true })
        .click();
      await controls.click();
      await expect(
        page.locator('.timer-pill').filter({ visible: true }),
      ).toBeVisible();
      await toolbarFits(page);
      const sort = await page
        .locator('.sort-trigger')
        .getAttribute('aria-label');
      const participantState = await page
        .locator('.participants-toggle')
        .getAttribute('aria-expanded');
      const cardCount = await page.locator('.retro-card').count();
      await trigger(page).focus();
      await trigger(page).press('Enter');
      await expect(input(page)).toBeFocused();
      await input(page).fill(' release ');
      await expect(popup(page).locator('.board-search-result')).toHaveCount(1);
      await expect(page.locator('.retro-card')).toHaveCount(cardCount);
      const box = await popup(page).boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(15);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 15);
      await input(page).press('Enter');
      await expect(popup(page)).toHaveCount(0);
      await expect(target).toBeFocused();
      await expect(page.locator('.sort-trigger')).toHaveAttribute(
        'aria-label',
        sort,
      );
      await expect(page.locator('.participants-toggle')).toHaveAttribute(
        'aria-expanded',
        participantState,
      );
      await expect(controls).toHaveAttribute('aria-expanded', 'false');
      await trigger(page).click();
      await expect(input(page)).toHaveValue('');
      await input(page).fill('no result');
      await expect(popup(page).locator('.board-search-status')).toHaveText(
        'Не найдено среди видимых карточек.',
      );
      await input(page).press('Escape');
      await expect(popup(page)).toHaveCount(0);
      await expect(trigger(page)).toBeFocused();
      await trigger(page).click();
      await expect(input(page)).toHaveValue('');
      await input(page).fill('release');
      await popup(page).locator('.board-search-result').focus();
      await page.keyboard.press('Escape');
      await expect(popup(page)).toHaveCount(0);
      await expect(trigger(page)).toBeFocused();
      await trigger(page).click();
      await page.mouse.click(1, 1);
      await expect(popup(page)).toHaveCount(0);
      await expect(trigger(page)).toBeFocused();
      expect(errors).toEqual([]);
    });
  }
}

test('R13 child navigation keeps editor and composer drafts and only explicitly expands its stack', async ({
  page,
}) => {
  const { errors } = await setup(page);
  const parent = await addCard(page, 'Root without the searched word');
  const child = await addCard(page, 'Needle in a child');
  const childId = await child.getAttribute('data-card-id');
  const other = await addCard(page, 'Published other idea');
  await child.locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Сгруппировать с…', exact: true })
    .click();
  await page
    .getByRole('menuitem', {
      name: 'Root without the searched word',
      exact: true,
    })
    .click();
  await expect(page.locator(`[data-card-id="${childId}"]`)).toHaveCount(0);
  const editor = await beginEdit(page, other);
  await editor.fill('Private draft needle');
  const editorNode = await editor.elementHandle();
  const composer = page.locator('.card-composer textarea').first();
  await composer.fill('Unpublished composer needle');
  await trigger(page).click();
  await input(page).fill('needle');
  await expect(popup(page).locator('.board-search-result')).toHaveCount(1);
  await expect(popup(page)).toContainText('Совпадение в стопке');
  await expect(page.locator(`[data-card-id="${childId}"]`)).toHaveCount(0);
  await popup(page).locator('.board-search-result').click();
  await expect(page.locator(`[data-card-id="${childId}"]`)).toBeFocused();
  await expect(editor).toHaveValue('Private draft needle');
  expect(
    await editor.evaluate((node, original) => node === original, editorNode),
  ).toBe(true);
  await expect(composer).toHaveValue('Unpublished composer needle');
  await expect(
    parent.getByRole('button', { name: 'Свернуть группу', exact: true }),
  ).toBeVisible();
  await expect(parent).toHaveClass(/is-search-ancestor/);
  expect(await parent.evaluate((node) => getComputedStyle(node).opacity)).toBe(
    '1',
  );
  expect(
    await page
      .locator(`[data-card-id="${childId}"]`)
      .evaluate((node) => getComputedStyle(node).opacity),
  ).toBe('1');
  // Clicking an actual editor clears emphasis and keeps that editor usable.
  await editor.click();
  await expect(page.locator('.has-search-selection')).toHaveCount(0);
  await expect(editor).toHaveValue('Private draft needle');
  await editor.fill('Private draft after clearing selection');
  await expect(editor).toHaveValue('Private draft after clearing selection');
  expect(errors).toEqual([]);
});

async function chooseSearch(page, term) {
  await trigger(page).click();
  await input(page).fill(term);
  await expect(popup(page).locator('.board-search-result')).toHaveCount(1);
  await popup(page).locator('.board-search-result').click();
  await expect(popup(page)).toHaveCount(0);
}

async function visualCardBounds(page, id) {
  return page.locator(`[data-card-id="${id}"]`).evaluate((node) => {
    const card = node.getBoundingClientRect();
    const list = node.closest('.column-cards');
    const box = list.getBoundingClientRect();
    const columns = node.closest('.columns').getBoundingClientRect();
    const layers = node.classList.contains('is-card-stack') ? 8 : 0;
    return {
      top: card.top - 4,
      bottom: card.bottom + layers + 4,
      left: card.left - 4,
      right: card.right + 4,
      visibleTop: Math.max(box.top + list.clientTop, 0),
      visibleBottom: Math.min(
        box.top + list.clientTop + list.clientHeight,
        innerHeight,
      ),
      visibleLeft: Math.max(columns.left, 0),
      visibleRight: Math.min(columns.right, innerWidth),
    };
  });
}

async function expectVisualCardVisible(page, id) {
  await expect
    .poll(async () => {
      const b = await visualCardBounds(page, id);
      return (
        b.top >= b.visibleTop - 1 &&
        b.bottom <= b.visibleBottom + 1 &&
        b.left >= b.visibleLeft - 1 &&
        b.right <= b.visibleRight + 1
      );
    })
    .toBe(true);
}

for (const width of [1440, 390, 320]) {
  for (const theme of ['light', 'dark']) {
    test(`R13 selected first/middle/last stack stays visible and click clears ${width} ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({
        reducedMotion: width === 320 ? 'reduce' : 'no-preference',
      });
      const { errors } = await setup(page, theme);
      const first = await addCard(
        page,
        'EDGE_FIRST ' + 'A visible first idea. '.repeat(8),
      );
      await addCard(page, 'Filler before the middle. '.repeat(12));
      const middle = await addCard(
        page,
        'EDGE_MIDDLE ' + 'An idea in the middle. '.repeat(8),
      );
      for (let i = 0; i < 4; i++)
        await addCard(
          page,
          `Filler ${i}. ` + 'Enough content to scroll. '.repeat(10),
        );
      const stack = await addCard(
        page,
        'EDGE_STACK ' + 'The last root. '.repeat(8),
      );
      const stackText = await stack
        .locator(':scope > .card-face > .card-text')
        .textContent();
      const child = await addCard(page, 'EDGE_CHILD published child');
      const sibling = await addCard(page, 'Other published child');
      const firstId = await first.getAttribute('data-card-id');
      const middleId = await middle.getAttribute('data-card-id');
      const stackId = await stack.getAttribute('data-card-id');
      const childId = await child.getAttribute('data-card-id');
      const siblingId = await sibling.getAttribute('data-card-id');
      for (const [node, id] of [
        [child, childId],
        [sibling, siblingId],
      ]) {
        const menu = node.locator('.card-menu > button');
        // Let scroll events settle before Enter; the dropdown closes on outer scroll.
        await menu.scrollIntoViewIfNeeded();
        await expect
          .poll(() =>
            menu.evaluate(async (button) => {
              const list = button.closest('.column-cards');
              const scrollTop = list.scrollTop;
              const { x, y } = button.getBoundingClientRect();
              let scrolled = false;
              const markScroll = () => (scrolled = true);
              document.addEventListener('scroll', markScroll, true);
              await new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(resolve)),
              );
              document.removeEventListener('scroll', markScroll, true);
              const bounds = button.getBoundingClientRect();
              return (
                button.isConnected &&
                !scrolled &&
                scrollTop === list.scrollTop &&
                x === bounds.x &&
                y === bounds.y
              );
            }),
          )
          .toBe(true);
        await menu.evaluate((button) => button.focus({ preventScroll: true }));
        await expect(menu).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(menu).toHaveAttribute('aria-expanded', 'true');
        await page
          .getByRole('menuitem', { name: 'Сгруппировать с…', exact: true })
          .click();
        await page
          .getByRole('menuitem', { name: stackText.slice(0, 120), exact: true })
          .click();
        await expect(page.locator(`[data-card-id="${id}"]`)).toHaveCount(0);
        await expect(stack).toHaveClass(/is-card-stack/);
      }
      await expect(stack).toHaveClass(/is-card-stack/);
      for (const [term, id] of [
        ['EDGE_FIRST', firstId],
        ['EDGE_MIDDLE', middleId],
        ['EDGE_STACK', stackId],
      ]) {
        await chooseSearch(page, term);
        const selected = page.locator(`[data-card-id="${id}"]`);
        await expect(selected).toHaveClass(/is-search-target/);
        await expectVisualCardVisible(page, id);
        expect(
          await selected.evaluate((node) => getComputedStyle(node).opacity),
        ).toBe('1');
        expect(
          await selected.evaluate((node) => node.matches(':focus-visible')),
        ).toBe(false);
        await expect(page.locator('.is-search-target')).toHaveCount(1);
        expect(
          await page
            .locator('.is-search-dimmed')
            .first()
            .evaluate((node) => Number(getComputedStyle(node).opacity)),
        ).toBe(0.45);
        if (id === stackId) {
          expect(
            await selected.evaluate((node) => [
              getComputedStyle(node, '::before').opacity,
              getComputedStyle(node, '::after').opacity,
            ]),
          ).toEqual(['1', '1']);
        }
      }
      await chooseSearch(page, 'EDGE_CHILD');
      await expectVisualCardVisible(page, childId);
      await expect(stack).toHaveClass(/is-search-ancestor/);
      const selectedChild = page.locator(`[data-card-id="${childId}"]`);
      await expect(selectedChild).toHaveClass(/is-search-target/);
      expect(
        await stack.evaluate((node) => getComputedStyle(node).opacity),
      ).toBe('1');
      expect(
        await selectedChild.evaluate((node) => getComputedStyle(node).opacity),
      ).toBe('1');
      const otherChild = page.locator(`[data-card-id="${siblingId}"]`);
      expect(
        await otherChild.evaluate((node) =>
          Number(getComputedStyle(node).opacity),
        ),
      ).toBe(0.45);
      expect(
        await otherChild.evaluate((node) =>
          node.parentElement
            .closest('.retro-card')
            .classList.contains('is-search-dimmed'),
        ),
      ).toBe(false);
      // The actual card click clears selection without stopping its normal action.
      await stack
        .getByRole('button', { name: 'Свернуть группу', exact: true })
        .click();
      await expect(stack).toHaveClass(/is-card-stack/);
      await expect(
        page.locator(
          '.has-search-selection,.is-search-dimmed,.is-search-target,.is-search-ancestor',
        ),
      ).toHaveCount(0);
      // Ordinary focus (including the shared D10 fallback) never creates dimming.
      await first.focus();
      await first.press('Tab');
      await expect(page.locator('.has-search-selection')).toHaveCount(0);
      await chooseSearch(page, 'EDGE_FIRST');
      await page.locator('.column-heading').first().click();
      await expect(
        page.locator(
          '.has-search-selection,.is-search-dimmed,.is-search-target',
        ),
      ).toHaveCount(0);
      const tall = await addCard(
        page,
        'EDGE_TALL\n' + 'A long published idea.\n'.repeat(70),
      );
      const tallId = await tall.getAttribute('data-card-id');
      await chooseSearch(page, 'EDGE_TALL');
      await expect
        .poll(async () => {
          const b = await visualCardBounds(page, tallId);
          return b.top >= b.visibleTop - 1 && b.top <= b.visibleTop + 8;
        })
        .toBe(true);
      expect(errors).toEqual([]);
    });
  }
}
