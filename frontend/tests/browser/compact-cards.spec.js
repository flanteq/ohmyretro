import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';
import pg from 'pg';

test('compact card footers keep controls aligned and mobile columns leave a preview of the next column', async ({
  page,
}) => {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Requires the isolated test database');
  const longName = 'Очень длинное имя автора карточки';
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill(longName);
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Compact cards',
      columns: ['0', '1', '2'],
      column_names: ['Good', 'Improve', 'Next'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  const { user } = await (await page.request.get('/api/auth/me')).json();
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let parentId, childId;
  try {
    const {
      rows: [column],
    } = await pool.query(
      'SELECT id FROM board_columns WHERE board_id = $1 ORDER BY position LIMIT 1',
      [boardId],
    );
    const {
      rows: [shortAuthor],
    } = await pool.query(
      "INSERT INTO users (type, name) VALUES ('guest', 'Я') RETURNING id",
    );
    await pool.query(
      "INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, 'participant')",
      [boardId, shortAuthor.id],
    );
    const {
      rows: [parent],
    } = await pool.query(
      'INSERT INTO column_cards (column_id, author_id, text) VALUES ($1, $2, $3) RETURNING id',
      [column.id, user.sub, 'A compact stack'],
    );
    parentId = parent.id;
    const {
      rows: [child],
    } = await pool.query(
      'INSERT INTO column_cards (column_id, author_id, text, parent_id) VALUES ($1, $2, $3, $4) RETURNING id',
      [column.id, shortAuthor.id, 'Nested card', parentId],
    );
    childId = child.id;
    await pool.query(
      "INSERT INTO column_cards(column_id, author_id, text, parent_id) SELECT $1, $2, 'Nested extra ' || n, $3 FROM generate_series(1, 11) n",
      [column.id, shortAuthor.id, parentId],
    );
    await pool.query(
      "WITH authors AS (INSERT INTO users(type, name) SELECT 'guest', 'Counter probe ' || n FROM generate_series(1, 50) n RETURNING id) INSERT INTO card_likes(card_id, author_id) SELECT card, a.id FROM authors a CROSS JOIN unnest($1::uuid[]) card",
      [[parentId, childId]],
    );
    for (const id of [parentId, childId]) {
      await pool.query(
        "INSERT INTO card_comments(card_id, author_id, text) SELECT $1, $2, 'Historical comment ' || n FROM generate_series(1, 12) n",
        [id, user.sub],
      );
    }
    await pool.query(
      'INSERT INTO column_cards (column_id, author_id, text) VALUES ($1, $2, $3)',
      [column.id, shortAuthor.id, 'Another card'],
    );
  } finally {
    await pool.end();
  }
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  await expect(page.locator('.phase-launch')).toHaveCount(0);
  const people = page.locator('.participants-toggle');
  if ((await people.getAttribute('aria-expanded')) === 'true')
    await people.click();
  await expect(page.locator('.people-sidebar')).toHaveCount(0);
  const parent = page.locator(`[data-card-id="${parentId}"]`);
  const rootFooter = parent.locator(':scope > .card-face > .card-footer');
  await expect(rootFooter.locator('.group-count')).toHaveText('12');
  await rootFooter.locator('.group-count').click();
  const nested = parent.locator(`[data-card-id="${childId}"]`);
  await expect(nested).toBeVisible();

  for (const theme of ['light', 'dark']) {
    if (theme === 'dark')
      await page
        .getByRole('button', { name: 'Сменить тему', exact: true })
        .click();
    for (const width of [1440, 900, 760, 390, 320]) {
      await page.setViewportSize({ width, height: 950 });
      // Include native scrollbar gutters in the visible space on both sides.
      const columnBox = await page
        .locator('.retro-column')
        .first()
        .boundingBox();
      const cardBox = await parent.boundingBox();
      expect(cardBox.x - columnBox.x).toBeCloseTo(
        columnBox.x + columnBox.width - cardBox.x - cardBox.width,
        0,
      );
      await expect(rootFooter.locator('.card-author')).toHaveAttribute(
        'title',
        longName,
      );
      for (const footer of [
        rootFooter,
        nested.locator(':scope > .card-face > .card-footer'),
      ]) {
        await expect(
          footer.locator('.card-actions .card-action span'),
        ).toHaveText(['50', '12']);
        const geometry = await footer.evaluate((footer) => {
          const box = (selector) => {
            const r = footer.querySelector(selector).getBoundingClientRect();
            return { x: r.x, right: r.right, center: r.y + r.height / 2 };
          };
          const style = getComputedStyle(footer);
          return {
            compact: footer.classList.contains('compact-card-footer'),
            padding: parseFloat(style.paddingRight),
            border: parseFloat(style.borderTopWidth),
            radius: parseFloat(style.borderTopLeftRadius),
            cardRadius: parseFloat(style.getPropertyValue('--radius-card')),
            contentRight:
              footer.getBoundingClientRect().right -
              parseFloat(style.paddingRight) -
              parseFloat(style.borderRightWidth),
            avatar: box('.card-author'),
            actions: box('.card-actions'),
            controls: box('.card-controls'),
            right: footer.getBoundingClientRect().right,
            overflow: footer.scrollWidth > footer.clientWidth,
          };
        });
        expect(geometry.overflow, JSON.stringify({ width, geometry })).toBe(
          false,
        );
        expect(geometry.actions.x - geometry.avatar.right).toBeCloseTo(
          width <= 360 ? 2 : 4,
          0,
        );
        expect(geometry.actions.center).toBeCloseTo(geometry.avatar.center, 0);
        expect(geometry.controls.center).toBeCloseTo(geometry.avatar.center, 0);
        expect(geometry.padding).toBe(width <= 360 ? 2 : 0);
        expect(geometry.border).toBe(0);
        expect(geometry.radius).toBe(geometry.cardRadius);
        expect(geometry.controls.right).toBeCloseTo(geometry.contentRight, 0);
        if (footer === rootFooter) {
          const second = page
            .locator('.retro-column')
            .first()
            .locator(':scope > .column-cards > .retro-card')
            .nth(1);
          expect(
            (await second.locator('.card-actions').boundingBox()).x,
          ).toBeCloseTo(geometry.actions.x, 0);
        }
      }
      if (width <= 760) {
        expect(
          (await page.locator('.retro-column').first().boundingBox()).width,
        ).toBeCloseTo(width * 0.8, 0);
        const next = await page.locator('.retro-column').nth(1).boundingBox();
        expect(next.x).toBeLessThan(width - 12);
      }
      await rootFooter.locator('.card-author').click();
      await expect(parent.locator('.card-author-info')).toHaveText(longName);
      await rootFooter.locator('.card-menu > button').click();
      await expect(parent.locator('.card-author-info')).toHaveCount(0);
      await page.keyboard.press('Escape');
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (width === 390)
        await page.screenshot({
          path: '/app/test-results/compact-cards-mobile.png',
        });
      if (width === 1440)
        await page.screenshot({
          path: '/app/test-results/compact-cards-desktop.png',
        });
    }
  }
  const emptyChild = parent
    .locator('.nested-card')
    .filter({ hasText: 'Nested extra 11' });
  await expect(emptyChild).toBeVisible();
  await expect(emptyChild.locator('.card-actions')).toHaveCount(0);
  expect(
    await emptyChild
      .locator(':scope > .card-face > .card-footer')
      .evaluate((footer) => footer.scrollWidth <= footer.clientWidth),
  ).toBe(true);
  await expect(emptyChild.locator('.card-author')).toHaveAttribute(
    'title',
    'Я',
  );
});
