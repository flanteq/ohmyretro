import { boardPost, guestLoginRequest } from './board-api';
import { test, expect } from '@playwright/test';

async function openBoard(page) {
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill('Motion owner');
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Animated retro',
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
  for (const text of ['First thought', 'Most votes', 'Third thought']) {
    const column = page.locator('.retro-column').first();
    await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
    await column
      .getByRole('button', { name: 'Добавить карточку', exact: true })
      .click();
    await expect(
      column.locator('.card-text').filter({ hasText: text }),
    ).toBeVisible();
  }
  return boardId;
}
const card = (page, text) =>
  page.locator('[data-card-id]').filter({
    has: page.locator('.card-text', { hasText: new RegExp(`^${text}$`) }),
  });
async function sort(page, label) {
  await page.getByRole('button', { name: /^Сортировка:/ }).click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
}
async function observeMotion(page) {
  // Observe the actual browser animations, without replacing their implementation.
  await page.evaluate(() => {
    window.cardMotions = [];
    window.cardMotionAppearance = (card) => {
      const face = getComputedStyle(card.querySelector('.card-face'));
      const footer = getComputedStyle(card.querySelector('.card-footer'));
      const action = getComputedStyle(card.querySelector('.card-action'));
      return {
        facePadding: face.padding,
        footerPadding: footer.padding,
        footerMargin: footer.margin,
        footerBackground: footer.backgroundColor,
        footerShadow: footer.boxShadow,
        actionHeight: action.minHeight,
      };
    };
    const animate = (window.originalCardAnimate ||= Element.prototype.animate);
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (!this.matches('.retro-card')) return animation;
      const record = {
        text: this.querySelector('.card-text').textContent,
        floating: this.classList.contains('card-motion-ghost'),
        frames: [],
        finished: false,
        cancelled: false,
        appearance: window.cardMotionAppearance(this),
        background: getComputedStyle(this.querySelector('.card-face'))
          .backgroundColor,
      };
      window.cardMotions.push(record);
      const sample = () => {
        const box = this.getBoundingClientRect();
        record.frames.push({ x: box.x, y: box.y, state: animation.playState });
        if (animation.playState === 'running') requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      animation.addEventListener('finish', () => {
        record.finished = true;
      });
      animation.addEventListener('cancel', () => {
        record.cancelled = true;
      });
      return animation;
    };
  });
}
async function settled(page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.cardMotions.every(
          (motion) => motion.finished || motion.cancelled,
        ),
      ),
    )
    .toBe(true);
  await expect(
    page.locator('.card-motion-layer, .card-moving, .card-motion-hidden'),
  ).toHaveCount(0);
}
async function move(page, text, column) {
  await card(page, text).locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Переместить в…', exact: true })
    .click();
  await page.getByRole('menuitem', { name: column, exact: true }).click();
}

test('sorting interpolates card positions, and cross-column moves animate for both connected tabs', async ({
  page,
  browser,
}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1600, height: 950 });
  await openBoard(page);
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  await page.locator('.phase-next').click();
  await expect(page.locator('.phase-label')).toHaveText('Голосование');
  await card(page, 'Most votes')
    .getByRole('button', { name: 'Проголосовать за карточку', exact: true })
    .click();
  await observeMotion(page);
  await sort(page, 'По голосам');
  await expect(
    page.locator('.retro-column').first().locator('.card-text'),
  ).toHaveText(['Most votes', 'First thought', 'Third thought']);
  await settled(page);
  const sorting = await page.evaluate(() =>
    window.cardMotions.filter((motion) => motion.finished),
  );
  expect(sorting.length).toBeGreaterThanOrEqual(2);
  for (const motion of sorting) {
    expect(motion.floating).toBe(false);
    const y = motion.frames.map((frame) => frame.y);
    expect(Math.max(...y) - Math.min(...y)).toBeGreaterThan(20);
    expect(
      motion.frames.filter((frame) => frame.state === 'running').length,
    ).toBeGreaterThan(2);
  }
  // A second sort should continue from current visual positions and clean up both runs.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.matches('.retro-card')) animation.playbackRate = 0.05;
      return animation;
    };
  });
  await sort(page, 'По времени');
  await expect(page.locator('.card-moving')).toHaveCount(2);
  await sort(page, 'По голосам');
  await page.evaluate(() =>
    document.getAnimations().forEach((animation) => {
      animation.playbackRate = 1;
    }),
  );
  await settled(page);
  expect(
    await page.evaluate(() =>
      window.cardMotions.some((motion) => motion.cancelled),
    ),
  ).toBe(true);
  await page.evaluate(() => {
    Element.prototype.animate = window.originalCardAnimate;
  });
  // Changes received over the socket use exactly the same animation path.
  await page
    .getByRole('button', { name: 'Другие переходы', exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Сбор идей', exact: true }).click();
  await expect(page.locator('.phase-label')).toHaveText('Сбор идей');
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  const other = await browser.newPage();
  expect((await guestLoginRequest(other, 'Motion observer')).ok()).toBe(true);
  await other.setViewportSize({ width: 1600, height: 950 });
  await other.goto(page.url());
  await expect(other.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await observeMotion(page);
  await observeMotion(other);
  const sourceColor = await card(page, 'Most votes')
    .locator('.card-face')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  const sourceAppearance = await card(page, 'Most votes').evaluate((element) =>
    window.cardMotionAppearance(element),
  );
  await move(page, 'Most votes', 'Improve');
  for (const tab of [page, other]) {
    await expect(
      tab.locator('.retro-column').nth(1).locator('.card-text'),
    ).toHaveText('Most votes');
    await settled(tab);
    const flight = await tab.evaluate(() =>
      window.cardMotions.find(
        (motion) => motion.floating && motion.text === 'Most votes',
      ),
    );
    expect(flight).toBeTruthy();
    expect(flight.finished).toBe(true);
    expect(flight.background).toBe(sourceColor);
    expect(flight.appearance).toEqual(sourceAppearance);
    const x = flight.frames.map((frame) => frame.x);
    expect(Math.max(...x) - Math.min(...x)).toBeGreaterThan(100);
  }
  await observeMotion(page);
  const dragAppearance = await card(page, 'Most votes').evaluate((element) =>
    window.cardMotionAppearance(element),
  );
  await card(page, 'Most votes').dragTo(
    page.locator('.retro-column').nth(2).locator('.column-heading'),
  );
  await expect(
    page.locator('.retro-column').nth(2).locator('.card-text'),
  ).toHaveText('Most votes');
  await settled(page);
  const dragFlight = await page.evaluate(() =>
    window.cardMotions.find((motion) => motion.floating && motion.finished),
  );
  expect(dragFlight).toBeTruthy();
  expect(dragFlight.appearance).toEqual(dragAppearance);
  expect(errors).toEqual([]);
  await other.close();
});

test('reduced motion skips animations; scrolling and starting a drag cancel in-flight motion cleanly', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await openBoard(page);
  await observeMotion(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await move(page, 'First thought', 'Improve');
  await expect(
    page.locator('.retro-column').nth(1).locator('.card-text'),
  ).toHaveText('First thought');
  expect(await page.evaluate(() => window.cardMotions)).toEqual([]);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => {
    // Hold the real animation long enough to exercise interruption deterministically.
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.matches('.retro-card')) animation.playbackRate = 0.05;
      return animation;
    };
  });
  await move(page, 'First thought', 'Next');
  await expect(page.locator('.card-motion-layer')).toHaveCount(1);
  await page.evaluate(() =>
    document.querySelector('.column-cards').dispatchEvent(new Event('scroll')),
  );
  await settled(page);
  await move(page, 'First thought', 'Improve');
  await expect(page.locator('.card-motion-layer')).toHaveCount(1);
  // Native dragstart must clear transforms/copies before resolving drop targets.
  const source = card(page, 'Third thought');
  await source.dispatchEvent('dragstart', {
    dataTransfer: await page.evaluateHandle(() => new DataTransfer()),
  });
  await expect(
    page.locator('.card-motion-layer, .card-moving, .card-motion-hidden'),
  ).toHaveCount(0);
  await expect(source).toHaveClass(/card-grabbed/);
  await page.keyboard.press('Escape');
  await expect(source).not.toHaveClass(/card-grabbed/);
  await move(page, 'First thought', 'Next');
  await expect(page.locator('.card-motion-layer')).toHaveCount(1);
  await page.goto('/myboards');
  await expect(page.locator('.card-motion-layer')).toHaveCount(0);
});
