import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';

test('comments expand and collapse smoothly, keep drafts through rapid toggles and respect reduced motion', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill('Comments owner');
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Comment animation',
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
  const column = page.locator('.retro-column').first();
  for (const text of ['Comments card', 'Below the comments']) {
    await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
    await column
      .getByRole('button', { name: 'Добавить карточку', exact: true })
      .click();
    await expect(column.locator('.card-text', { hasText: text })).toBeVisible();
  }
  const card = column.locator('.retro-card').filter({
    has: page.locator('.card-text', { hasText: /^Comments card$/ }),
  });
  const below = column.locator('.retro-card').filter({
    has: page.locator('.card-text', { hasText: /^Below the comments$/ }),
  });
  const toggle = card.getByRole('button', {
    name: 'Показать комментарии',
    exact: true,
  });
  const input = card.locator('.comment-form input');
  async function settled() {
    await expect(
      card.locator('.card-comments-enter-active, .card-comments-leave-active'),
    ).toHaveCount(0);
  }
  await toggle.click();
  await settled();
  for (const text of [
    'First comment',
    'Another comment with enough text to give the animation a visible height.',
  ]) {
    await input.fill(text);
    await card.getByRole('button', { name: 'Отправить', exact: true }).click();
    await expect(
      card.locator('.comment-row p', { hasText: text }),
    ).toBeVisible();
  }
  await input.fill('Keep my comment draft');
  async function record() {
    await card.evaluate((element) => {
      window.commentFrames = [];
      window.recordingComments = true;
      const sample = () => {
        if (!window.recordingComments) return;
        window.commentFrames.push(element.getBoundingClientRect().height);
        requestAnimationFrame(sample);
      };
      sample();
    });
  }
  async function stop() {
    await settled();
    return page.evaluate(() => {
      window.recordingComments = false;
      return window.commentFrames;
    });
  }
  const open = await card.boundingBox(),
    belowOpen = await below.boundingBox();
  await record();
  await toggle.click();
  await expect(card.locator('.comments')).toHaveAttribute('inert', '');
  const closing = await stop();
  expect(new Set(closing.map(Math.round)).size).toBeGreaterThan(4);
  await expect(card.locator('.comments')).toHaveCount(0);
  const closed = await card.boundingBox(),
    belowClosed = await below.boundingBox();
  expect(open.height - closed.height).toBeGreaterThan(80);
  expect(belowOpen.y - belowClosed.y).toBeCloseTo(
    open.height - closed.height,
    0,
  );
  await record();
  await toggle.click();
  const opening = await stop();
  expect(new Set(opening.map(Math.round)).size).toBeGreaterThan(4);
  await expect(input).toHaveValue('Keep my comment draft');
  expect(await card.locator('.comments').evaluate((el) => el.inert)).toBe(
    false,
  );
  await toggle.evaluate(async (button) => {
    button.click();
    await new Promise(requestAnimationFrame);
    button.click();
  });
  await settled();
  await expect(input).toHaveValue('Keep my comment draft');
  expect(await card.locator('.comments').evaluate((el) => el.inert)).toBe(
    false,
  );
  await toggle.click();
  await settled();
  await page.setViewportSize({ width: 390, height: 950 });
  const people = page.locator('.participants-toggle');
  if ((await people.getAttribute('aria-expanded')) === 'true')
    await people.click();
  await expect(page.locator('.people-sidebar')).toHaveCount(0);
  await toggle.click();
  await settled();
  await expect(input).toHaveValue('Keep my comment draft');
  expect(
    await card
      .locator('.comments-content')
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await toggle.click();
  await settled();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await toggle.click();
  await settled();
  await expect(card.locator('.comments')).toHaveCSS(
    'transition-duration',
    '0s',
  );
});
