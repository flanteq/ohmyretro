import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';

test('comment input keeps its full focus outline after expanding and reopening a stack', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill('Focus outline owner');
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Comment focus',
      columns: ['0', '1'],
      column_names: ['Ideas', 'Next'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  await page.goto(`/board/${boardId}`);
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  const people = page.locator('.participants-toggle');
  if ((await people.getAttribute('aria-expanded')) === 'true')
    await people.click();
  await expect(page.locator('.people-sidebar')).toHaveCount(0);
  const column = page.locator('.retro-column').first();
  for (const text of ['Parent idea', 'Related idea']) {
    await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
    await column
      .getByRole('button', { name: 'Добавить карточку', exact: true })
      .click();
    await expect(column.locator('.card-text', { hasText: text })).toBeVisible();
  }
  const parent = column
    .locator('.retro-card')
    .filter({ has: page.locator('.card-text', { hasText: /^Parent idea$/ }) });
  const related = column
    .locator('.retro-card')
    .filter({ has: page.locator('.card-text', { hasText: /^Related idea$/ }) });
  await related.locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Сгруппировать с…', exact: true })
    .click();
  await page
    .getByRole('menuitem', { name: 'Parent idea', exact: true })
    .click();
  await expect(parent).toHaveClass(/is-card-stack/);
  const footer = parent.locator(':scope > .card-face > .card-footer');
  await footer
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();
  const input = parent.locator('.comment-form input');
  await input.fill('Comment draft');
  async function settled() {
    await expect(
      parent.locator(
        '.card-comments-enter-active, .card-comments-leave-active, .card-group-enter-active, .card-group-leave-active',
      ),
    ).toHaveCount(0);
  }
  async function checkOutline(label) {
    await settled();
    await input.focus();
    await expect(input).toBeFocused();
    const clipped = await input.evaluate((field) => {
      const style = getComputedStyle(field),
        box = field.getBoundingClientRect();
      const extra =
        parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const ring = {
        left: box.left - extra,
        right: box.right + extra,
        top: box.top - extra,
        bottom: box.bottom + extra,
      };
      const clipped = [];
      for (let node = field.parentElement; node; node = node.parentElement) {
        const css = getComputedStyle(node),
          bounds = node.getBoundingClientRect();
        const clips = (value) =>
          ['hidden', 'clip', 'auto', 'scroll'].includes(value);
        if (
          (clips(css.overflowX) &&
            (ring.left < bounds.left - 0.5 ||
              ring.right > bounds.right + 0.5)) ||
          (clips(css.overflowY) &&
            (ring.top < bounds.top - 0.5 || ring.bottom > bounds.bottom + 0.5))
        )
          clipped.push(node.className || node.tagName);
      }
      return {
        extra,
        width: parseFloat(style.outlineWidth),
        offset: parseFloat(style.outlineOffset),
        clipped,
      };
    });
    await parent.screenshot({
      path: `/app/test-results/comment-focus-${testInfo.project.use.browserName || 'chromium'}-${label}.png`,
    });
    expect(clipped.width).toBe(2);
    expect(clipped.offset).toBe(1);
    expect(clipped.extra).toBe(3);
    expect(clipped.clipped).toEqual([]);
    await expect(input).toHaveValue('Comment draft');
  }
  await checkOutline('closed-stack');
  await footer.locator('.group-count').click();
  await checkOutline('open-stack');
  await footer
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();
  await settled();
  await footer
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();
  await checkOutline('reopened');
  for (const theme of ['light', 'dark']) {
    if (theme === 'dark')
      await page
        .getByRole('button', { name: 'Сменить тему', exact: true })
        .click();
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      await checkOutline(`${theme}-${width}`);
    }
  }
});
