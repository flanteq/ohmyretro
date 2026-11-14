import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';
import pg from 'pg';

test('sidebar radii match columns on desktop and mobile, and stacks open and close smoothly', async ({
  page,
}) => {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Requires the isolated test database');
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill('Stack owner');
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Stack motion',
      columns: ['0', '1'],
      column_names: ['Good', 'Next'],
    },
  });
  const { boardId } = await response.json();
  const { user } = await (await page.request.get('/api/auth/me')).json();
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let parentId;
  try {
    const {
      rows: [column],
    } = await pool.query(
      'SELECT id FROM board_columns WHERE board_id = $1 ORDER BY position LIMIT 1',
      [boardId],
    );
    const {
      rows: [parent],
    } = await pool.query(
      'INSERT INTO column_cards (column_id, author_id, text) VALUES ($1, $2, $3) RETURNING id',
      [column.id, user.sub, 'Stack parent'],
    );
    parentId = parent.id;
    for (const text of [
      'First nested thought',
      'Second nested thought\nWith another line',
    ])
      await pool.query(
        'INSERT INTO column_cards (column_id, author_id, text, parent_id) VALUES ($1, $2, $3, $4)',
        [column.id, user.sub, text, parent.id],
      );
    await pool.query(
      'INSERT INTO column_cards (column_id, author_id, text) VALUES ($1, $2, $3)',
      [column.id, user.sub, 'Below the stack'],
    );
  } finally {
    await pool.end();
  }
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  const people = page.getByRole('button', { name: /Участники/ });
  const controls = page.getByRole('button', {
    name: 'Управление',
    exact: true,
  });
  for (const width of [1600, 390]) {
    await page.setViewportSize({ width, height: 950 });
    if ((await people.getAttribute('aria-expanded')) === 'false')
      await people.click();
    await controls.click();
    await expect(
      page.locator('.sidebar-enter-active, .sidebar-leave-active'),
    ).toHaveCount(0);
    const radii = await page
      .locator('.participants-panel, .board-aside, .retro-column')
      .evaluateAll((elements) =>
        elements.map((element) => getComputedStyle(element).borderRadius),
      );
    expect(new Set(radii)).toEqual(new Set(['6px']));
    const widths = await page
      .locator('.participants-panel, .board-aside')
      .evaluateAll((panels) =>
        panels.map((panel) => panel.getBoundingClientRect().width),
      );
    expect(widths[0]).toBeCloseTo(widths[1], 0);
    await controls.click();
    await people.click();
    await expect(page.locator('.board-sidebar')).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1600, height: 950 });
  const parent = page.locator(`[data-card-id="${parentId}"]`);
  const height = () =>
    parent.evaluate((element) => element.getBoundingClientRect().height);
  const closedHeight = await height();
  async function record() {
    await parent.evaluate((element) => {
      window.stackFrames = [];
      window.recordingStack = true;
      const sample = () => {
        if (!window.recordingStack) return;
        window.stackFrames.push(element.getBoundingClientRect().height);
        requestAnimationFrame(sample);
      };
      sample();
    });
  }
  async function stop() {
    await expect(
      parent.locator('.card-group-enter-active, .card-group-leave-active'),
    ).toHaveCount(0);
    return page.evaluate(() => {
      window.recordingStack = false;
      return window.stackFrames;
    });
  }
  await record();
  await parent
    .getByRole('button', { name: 'Показать группу', exact: true })
    .click();
  const opening = await stop();
  await expect(parent.locator('.nested-card')).toHaveCount(2);
  expect(new Set(opening.map(Math.round)).size).toBeGreaterThan(4);
  expect(await height()).toBeGreaterThan(closedHeight + 100);
  await record();
  await parent
    .getByRole('button', { name: 'Свернуть группу', exact: true })
    .click();
  const closing = await stop();
  expect(new Set(closing.map(Math.round)).size).toBeGreaterThan(4);
  await expect(parent.locator('.nested-card')).toHaveCount(0);
  expect(await height()).toBeCloseTo(closedHeight, 0);
  expect(
    await parent.evaluate((element) => [
      getComputedStyle(element, '::before').bottom,
      getComputedStyle(element, '::after').bottom,
    ]),
  ).toEqual(['-4px', '-8px']);
  await parent
    .getByRole('button', { name: 'Показать группу', exact: true })
    .click();
  await parent
    .getByRole('button', { name: 'Свернуть группу', exact: true })
    .click();
  await parent
    .getByRole('button', { name: 'Показать группу', exact: true })
    .click();
  await stop();
  expect(
    await parent.locator('.card-children').evaluate((element) => element.inert),
  ).toBe(false);
  await expect(parent.locator('.nested-card')).toHaveCount(2);
  await parent
    .getByRole('button', { name: 'Свернуть группу', exact: true })
    .click();
  await stop();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await parent
    .getByRole('button', { name: 'Показать группу', exact: true })
    .click();
  await stop();
  expect(
    await parent
      .locator('.card-children')
      .evaluate((element) => getComputedStyle(element).transitionDuration),
  ).toBe('0s');
});
