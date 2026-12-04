import { boardPost, guestLoginRequest } from './board-api';
import { test, expect } from '@playwright/test';

const rgb = (hex) =>
  hex
    .slice(1)
    .match(/../g)
    .map((part) => parseInt(part, 16));
function contrast(a, b) {
  const luminance = (color) =>
    color
      .map((value) => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      })
      .reduce(
        (sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index],
        0,
      );
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
async function login(page) {
  const response = await guestLoginRequest(page, 'Column discussion owner');
  expect(response.ok()).toBe(true);
}
async function openBoard(page, presets) {
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Column footer and nested discussion',
      columns: presets.map((_, index) => String(index)),
      column_names: presets.map((preset) => `Ideas ${preset}`),
      column_colors: presets,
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
  const people = page.locator('.participants-toggle');
  if ((await people.getAttribute('aria-expanded')) === 'true')
    await people.click();
  await expect(page.locator('.people-sidebar')).toHaveCount(0);
  return boardId;
}
async function addCard(page, column, text) {
  await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  const card = column.locator('.retro-card').filter({
    has: page.locator('.card-text', { hasText: new RegExp(`^${text}$`) }),
  });
  await expect(card).toBeVisible();
  return card;
}
async function settle(card) {
  await expect(
    card.locator(
      '.card-comments-enter-active, .card-comments-leave-active, .card-group-enter-active, .card-group-leave-active',
    ),
  ).toHaveCount(0);
}
const commentToggle = (card) =>
  card
    .locator(':scope > .card-face > .card-footer')
    .getByRole('button', { name: 'Показать комментарии', exact: true });
async function addComment(card, text) {
  await card.locator('.comment-form input').fill(text);
  await card.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(card.locator('.comment-row p', { hasText: text })).toBeVisible();
  await expect(card.locator('.comment-form input')).toHaveValue('');
}

test('all seven column presets keep theme-based author footers readable in both themes and compact widths', async ({
  page,
}, testInfo) => {
  const errors = [],
    measurements = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await login(page);
  // Use supported board sizes, with all seven actual saved presets across two boards.
  for (const presets of [
    ['blue', 'coral', 'violet', 'mint'],
    ['amber', 'cyan', 'slate'],
  ]) {
    await openBoard(page, presets);
    for (const [index, preset] of presets.entries()) {
      await addCard(
        page,
        page.locator('.retro-column').nth(index),
        `Topic ${preset}`,
      );
    }
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (value) => (document.documentElement.dataset.theme = value),
        theme,
      );
      for (const width of [1440, 390, 320]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const preset of presets) {
          const column = page.locator(`.retro-column[data-color="${preset}"]`);
          const footer = column.locator('.card-footer').first();
          const sample = await footer.evaluate((element) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const context = canvas.getContext('2d', {
              willReadFrequently: true,
            });
            const color = (value) => {
              context.clearRect(0, 0, 1, 1);
              context.fillStyle = value;
              context.fillRect(0, 0, 1, 1);
              return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
            };
            const style = getComputedStyle(element),
              action = element.querySelector('.card-action');
            const actionStyle = getComputedStyle(action),
              controls = element.querySelector('.card-controls');
            return {
              background: color(style.backgroundColor),
              foreground: color(actionStyle.color),
              focus: color(style.getPropertyValue('--focus')),
              primary: color(style.getPropertyValue('--primary')),
              primarySoft: color(style.getPropertyValue('--primary-soft')),
              compact: element.classList.contains('compact-card-footer'),
              padding: [
                parseFloat(style.paddingLeft),
                parseFloat(style.paddingRight),
              ],
              radius: parseFloat(style.borderTopLeftRadius),
              cardRadius: parseFloat(style.getPropertyValue('--radius-card')),
              border: parseFloat(style.borderTopWidth),
              overflow: element.scrollWidth > element.clientWidth,
              contentRight:
                element.getBoundingClientRect().right -
                parseFloat(style.paddingRight) -
                parseFloat(style.borderRightWidth),
              controlsRight: controls.getBoundingClientRect().right,
              disabledOpacity: getComputedStyle(
                element.querySelector('.card-action:disabled'),
              ).opacity,
            };
          });
          const surface = rgb(theme === 'light' ? '#fffbf5' : '#2d2520');
          const themeLine = rgb(theme === 'light' ? '#d6c5b4' : '#655143');
          const expected = themeLine.map((channel, index) =>
            Math.round(channel * 0.33 + surface[index] * 0.67),
          );
          sample.background.forEach((channel, index) =>
            expect(Math.abs(channel - expected[index])).toBeLessThanOrEqual(1),
          );
          expect(
            contrast(sample.foreground, sample.background),
          ).toBeGreaterThanOrEqual(4.5);
          expect(
            contrast(sample.focus, sample.background),
          ).toBeGreaterThanOrEqual(3);
          expect(
            contrast(sample.primary, sample.primarySoft),
          ).toBeGreaterThanOrEqual(4.5);
          expect(Number(sample.disabledOpacity)).toBe(0.45);
          if (width <= 360) expect(sample.compact).toBe(true);
          expect(sample.padding).toEqual(width <= 360 ? [2, 2] : [0, 0]);
          expect(sample.radius).toBe(sample.cardRadius);
          expect(sample.border).toBe(0);
          expect(sample.overflow).toBe(false);
          expect(sample.controlsRight).toBeCloseTo(sample.contentRight, 0);
          measurements.push({ theme, width, preset, ...sample });
          if (preset === 'mint') {
            await footer.scrollIntoViewIfNeeded();
            const card = column.locator('.retro-card').first();
            await commentToggle(card).click();
            await settle(card);
            await expect(commentToggle(card)).toHaveClass(/selected/);
            const selected = await commentToggle(card).evaluate((button) => ({
              color: getComputedStyle(button).color,
              background: getComputedStyle(button).backgroundColor,
              opacity: getComputedStyle(button).opacity,
            }));
            await expect(commentToggle(card)).toHaveCSS(
              'color',
              theme === 'light' ? 'rgb(152, 72, 46)' : 'rgb(239, 176, 146)',
            );
            await expect(commentToggle(card)).toHaveCSS(
              'background-color',
              theme === 'light' ? 'rgb(238, 224, 208)' : 'rgb(71, 52, 42)',
            );
            expect(selected.opacity).toBe('1');
            await card.screenshot({
              path: testInfo.outputPath(`mint-footer-${theme}-${width}.png`),
            });
            await commentToggle(card).click();
            await settle(card);
          }
        }
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      }
    }
  }
  expect(measurements).toHaveLength(42);
  await testInfo.attach('footer-presets', {
    body: JSON.stringify(measurements, null, 2),
    contentType: 'application/json',
  });
  expect(errors).toEqual([]);
});

test('grouped child comments omit form spacing while keeping independent folds, root focus and reduced motion', async ({
  page,
}, testInfo) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1100 });
  await login(page);
  const boardId = await openBoard(page, ['mint', 'slate']);
  const column = page.locator('.retro-column').first();
  const root = await addCard(page, column, 'Root topic');
  const related = await addCard(page, column, 'Related topic');
  // Existing discussion is created before grouping; grouped children cannot receive new comments.
  await commentToggle(related).click();
  await settle(related);
  await addComment(related, 'Existing related comment');
  await addComment(related, 'Second related comment');
  await commentToggle(related).click();
  await settle(related);
  await related.locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Сгруппировать с…', exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Root topic', exact: true }).click();
  await expect(root).toHaveClass(/is-card-stack/);
  const group = root.locator(':scope > .card-face > .card-footer .group-count');
  await group.click();
  await settle(root);
  const child = root.locator('.nested-card');
  await expect(child).toHaveCount(1);
  await commentToggle(root).click();
  await settle(root);
  await root
    .locator(':scope > .card-face > .comments .comment-form input')
    .fill('Root comment');
  await root
    .locator(':scope > .card-face > .comments')
    .getByRole('button', { name: 'Отправить', exact: true })
    .click();
  const rootInput = root.locator(
    ':scope > .card-face > .comments .comment-form input',
  );
  await expect(rootInput).toHaveValue('');
  await rootInput.fill('Keep root draft');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(
      (value) => (document.documentElement.dataset.theme = value),
      theme,
    );
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 1100 });
      await commentToggle(child).click();
      await settle(root);
      await expect(child.locator('.comment-row')).toHaveCount(2);
      await expect(child.locator('.comment-form')).toHaveCount(0);
      const geometry = await child.evaluate((card) => {
        const face = card.querySelector('.card-face'),
          last = card.querySelector('.comment-row:last-child');
        return {
          lastPadding: getComputedStyle(last).paddingBottom,
          firstPadding: getComputedStyle(card.querySelector('.comment-row'))
            .paddingBottom,
          bottomGap:
            face.getBoundingClientRect().bottom -
            parseFloat(getComputedStyle(face).borderBottomWidth) -
            last.querySelector('p').getBoundingClientRect().bottom,
          overflow: face.scrollWidth > face.clientWidth,
        };
      });
      expect(geometry.lastPadding).toBe('0px');
      expect(geometry.firstPadding).toBe('8px');
      expect(geometry.bottomGap).toBeCloseTo(10, 0);
      expect(geometry.overflow).toBe(false);
      await expect(rootInput).toHaveValue('Keep root draft');
      await rootInput.focus();
      await expect(rootInput).toBeFocused();
      const rootGeometry = await rootInput.evaluate((input) => {
        const face = input.closest('.card-face'),
          style = getComputedStyle(input);
        return {
          outline: parseFloat(style.outlineWidth),
          offset: parseFloat(style.outlineOffset),
          gap:
            face.getBoundingClientRect().bottom -
            parseFloat(getComputedStyle(face).borderBottomWidth) -
            input.getBoundingClientRect().bottom -
            parseFloat(style.outlineWidth) -
            parseFloat(style.outlineOffset),
          rowPadding: getComputedStyle(
            face.querySelector(':scope > .comments .comment-row'),
          ).paddingBottom,
        };
      });
      expect(rootGeometry).toEqual({
        outline: 2,
        offset: 1,
        gap: 3,
        rowPadding: '8px',
      });
      await child.screenshot({
        path: testInfo.outputPath(`child-comments-${theme}-${width}.png`),
      });
      const recordMotion = theme === 'light' && width === 1440;
      if (recordMotion)
        await child.evaluate((card) => {
          window.childCommentFrames = [];
          window.recordChildComments = true;
          const sample = () => {
            if (!window.recordChildComments) return;
            window.childCommentFrames.push(card.getBoundingClientRect().height);
            requestAnimationFrame(sample);
          };
          sample();
        });
      await commentToggle(child).click();
      await expect(child.locator('.comments')).toHaveAttribute('inert', '');
      await settle(root);
      await expect(child.locator('.comments')).toHaveCount(0);
      if (recordMotion) {
        const frames = await page.evaluate(() => {
          window.recordChildComments = false;
          return window.childCommentFrames;
        });
        expect(new Set(frames.map(Math.round)).size).toBeGreaterThan(4);
      }
      await expect(rootInput).toHaveValue('Keep root draft');
      await expect(group).toHaveAttribute('aria-expanded', 'true');
    }
  }
  await group.click();
  await settle(root);
  await expect(child).toHaveCount(0);
  await expect(rootInput).toHaveValue('Keep root draft');
  await group.click();
  await settle(root);
  await commentToggle(child).click();
  await settle(root);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await commentToggle(child).click();
  await settle(root);
  await commentToggle(child).click();
  await settle(root);
  await expect(child.locator('.comments')).toHaveCSS(
    'transition-duration',
    '0s',
  );
  // The same spacing rule follows actual form availability for a root in a non-commenting phase.
  const close = await boardPost(page, `/api/boards/${boardId}/close`);
  expect(close.ok()).toBe(true);
  await expect(page.locator('.phase-label')).toHaveText('Завершено');
  await expect(rootInput).toHaveCount(0);
  await expect(
    root.locator(':scope > .card-face > .comments .comment-row'),
  ).toHaveCSS('padding-bottom', '0px');
  expect(errors).toEqual([]);
});
