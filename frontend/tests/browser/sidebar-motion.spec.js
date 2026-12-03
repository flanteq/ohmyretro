import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';

async function openBoard(page) {
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill('Sidebar owner');
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Sidebar transitions',
      columns: ['0', '1', '2'],
      column_names: ['Good', 'Improve', 'Next'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  await page.addInitScript(() => {
    let closedControlsEntered = false;
    const observer = new MutationObserver(() => {
      const slot = document.querySelector('.board-right-slot');
      if (
        slot?.style.display === 'none' &&
        slot.classList.contains('controls-slot-enter-active')
      ) {
        closedControlsEntered = true;
        observer.disconnect();
      }
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributeFilter: ['class', 'style'],
    });
    window.checkClosedControlsTransition = () => {
      observer.disconnect();
      return closedControlsEntered;
    };
  });
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  expect(
    await page.evaluate(() => window.checkClosedControlsTransition()),
  ).toBe(false);
}
async function record(page) {
  await page.evaluate(() => {
    window.sidebarFrames = [];
    window.recordingSidebar = true;
    const sample = () => {
      if (!window.recordingSidebar) return;
      const columns = document.querySelector('.columns');
      const column = document.querySelector('.retro-column');
      window.sidebarFrames.push({
        width: columns.getBoundingClientRect().width,
        column: column.getBoundingClientRect().width,
        panels: [
          ...document.querySelectorAll('.people-sidebar, .board-right-slot'),
        ].map((panel) => ({
          width: panel.getBoundingClientRect().width,
          x: panel.getBoundingClientRect().x,
          opacity: Number(
            getComputedStyle(
              panel.querySelector('.board-right-content') ||
                panel.querySelector('aside'),
            ).opacity,
          ),
        })),
      });
      requestAnimationFrame(sample);
    };
    sample();
  });
}
async function finish(page) {
  await expect(
    page.locator(
      '.people-sidebar:is([class*="sidebar-enter-"], [class*="sidebar-leave-"]), ' +
        '.board-right-slot:is([class*="controls-slot-enter-"], [class*="controls-slot-leave-"])',
    ),
  ).toHaveCount(0);
  return page.evaluate(() => {
    window.recordingSidebar = false;
    return window.sidebarFrames;
  });
}
const participants = (page) => page.getByRole('button', { name: /Участники/ });
const settings = (page) =>
  page.getByRole('button', { name: 'Управление', exact: true });

test('both desktop sidebars animate column widths continuously and keep card drafts and comments', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 950 });
  await openBoard(page);
  const input = page
    .locator('.retro-column')
    .first()
    .getByRole('textbox', { name: /Добавить карточку/ });
  await input.fill('A thought');
  await page
    .locator('.retro-column')
    .first()
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  const card = page.locator('[data-card-id]');
  await card.getByRole('button', { name: 'Показать комментарии' }).click();
  await card.getByPlaceholder('Напишите комментарий...').fill('Unsent comment');
  await input.fill('Unsent thought');
  await page.evaluate(() => {
    window.originalCard = document.querySelector('[data-card-id]');
  });
  const wide = (await page.locator('.columns').boundingBox()).width;
  for (const trigger of [
    settings(page),
    participants(page),
    participants(page),
    settings(page),
  ]) {
    const expanded = await trigger.getAttribute('aria-expanded');
    const before = (await page.locator('.columns').boundingBox()).width;
    await record(page);
    await trigger.click();
    await expect(trigger).toHaveAttribute(
      'aria-expanded',
      expanded === 'true' ? 'false' : 'true',
    );
    const frames = await finish(page);
    const after = (await page.locator('.columns').boundingBox()).width;
    expect(Math.abs(after - before)).toBeGreaterThan(200);
    expect(new Set(frames.map((frame) => frame.width)).size).toBeGreaterThan(4);
    expect(new Set(frames.map((frame) => frame.column)).size).toBeGreaterThan(
      4,
    );
    for (const frame of frames) {
      expect(frame.width).toBeGreaterThanOrEqual(Math.min(before, after) - 1);
      expect(frame.width).toBeLessThanOrEqual(Math.max(before, after) + 1);
    }
  }
  expect((await page.locator('.columns').boundingBox()).width).toBeCloseTo(
    wide,
    0,
  );
  await expect(input).toHaveValue('Unsent thought');
  await expect(card.getByPlaceholder('Напишите комментарий...')).toHaveValue(
    'Unsent comment',
  );
  expect(
    await page.evaluate(
      () => window.originalCard === document.querySelector('[data-card-id]'),
    ),
  ).toBe(true);
  await expect(
    page.locator('.card-motion-layer, .card-motion-hidden'),
  ).toHaveCount(0);
  // A quick reversal must not leave a panel invisible or inert.
  await participants(page).click();
  await participants(page).click();
  await expect(page.locator('.participants-panel')).toBeVisible();
  await finish(page);
  expect(await page.locator('.people-sidebar').evaluate((el) => el.inert)).toBe(
    false,
  );
  await expect(page.locator('.participants-panel')).toHaveCSS('opacity', '1');

  const controls = settings(page);
  await controls.click();
  await controls.click();
  await controls.click();
  await expect(controls).toHaveAttribute('aria-expanded', 'true');
  await finish(page);
  const slot = page.locator('.board-right-slot');
  await expect(slot).toBeVisible();
  await expect(slot).not.toHaveAttribute('aria-hidden', 'true');
  expect(await slot.evaluate((element) => element.inert)).toBe(false);
});

test('mobile sidebar overlays fade and slide without resizing columns; reduced motion disables transitions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBoard(page);
  const before = await page.locator('.columns').boundingBox();
  for (const [trigger, panel] of [
    [participants(page), '.participants-panel'],
    [settings(page), '.board-aside'],
  ]) {
    await record(page);
    await trigger.click();
    await expect(page.locator(panel)).toBeVisible();
    const frames = await finish(page);
    expect(
      frames.some((frame) =>
        frame.panels.some((panel) => panel.opacity > 0 && panel.opacity < 1),
      ),
    ).toBe(true);
    expect(
      new Set(
        frames.flatMap((frame) =>
          frame.panels.map((panel) => Math.round(panel.x)),
        ),
      ).size,
    ).toBeGreaterThan(2);
    for (const frame of frames)
      expect(frame.width).toBeCloseTo(before.width, 0);
    const after = await page.locator('.columns').boundingBox();
    expect(after.x).toBeCloseTo(before.x, 0);
    expect(after.width).toBeCloseTo(before.width, 0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await trigger.click();
    if (panel === '.board-aside')
      await expect(page.locator(panel)).toBeHidden();
    else await expect(page.locator(panel)).toHaveCount(0);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await settings(page).click();
  await expect(page.locator('.board-aside')).toBeVisible();
  await finish(page);
  expect(
    await page
      .locator('.board-right-slot')
      .evaluate((el) => getComputedStyle(el).transitionDuration),
  ).toBe('0s');
  await settings(page).click();
  await expect(page.locator('.board-aside')).toBeHidden();
});
