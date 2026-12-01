import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';
import pg from 'pg';

test('expanded stacks precede parent comments and keep each discussion attached to its card', async ({
  page,
}) => {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Requires the isolated test database');
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill('Максим Лаптев');
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Ретро команды',
      columns: ['0', '1', '2'],
      column_names: [
        'Что прошло хорошо',
        'Что можно улучшить',
        'Следующие шаги',
      ],
      column_colors: ['blue', 'coral', 'violet'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  const { user } = await (await page.request.get('/api/auth/me')).json();
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  let parentId, childId;
  const longName = 'Сергей Александрович Константинопольский';
  try {
    const {
      rows: [column],
    } = await pool.query(
      'SELECT id FROM board_columns WHERE board_id = $1 ORDER BY position LIMIT 1',
      [boardId],
    );
    async function member(name) {
      const {
        rows: [author],
      } = await pool.query(
        "INSERT INTO users (type, name) VALUES ('guest', $1) RETURNING id",
        [name],
      );
      await pool.query(
        "INSERT INTO board_members (board_id, user_id, role) VALUES ($1, $2, 'participant')",
        [boardId, author.id],
      );
      return author.id;
    }
    const anna = await member('Анна Соколова'),
      sergey = await member(longName);
    async function card(text, author, parent = null) {
      const {
        rows: [created],
      } = await pool.query(
        'INSERT INTO column_cards (column_id, author_id, text, parent_id) VALUES ($1, $2, $3, $4) RETURNING id',
        [column.id, author, text, parent],
      );
      return created.id;
    }
    async function comment(id, author, text) {
      await pool.query(
        'INSERT INTO card_comments (card_id, author_id, text) VALUES ($1, $2, $3)',
        [id, author, text],
      );
    }
    parentId = await card('Релизы стали предсказуемее', user.sub);
    childId = await card('Автоматизировали проверку миграций', anna, parentId);
    await card('Меньше ручных действий при выпуске', user.sub, parentId);
    await comment(
      parentId,
      anna,
      'Особенно помог общий чек-лист перед релизом.',
    );
    await comment(
      parentId,
      user.sub,
      'На следующем ретро сравним время подготовки релиза.',
    );
    await comment(
      childId,
      sergey,
      'Стоит добавить проверку обратной совместимости.',
    );
  } finally {
    await pool.end();
  }
  await page.goto(`/board/${boardId}`);
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  const people = page.locator('.participants-toggle');
  if ((await people.getAttribute('aria-expanded')) === 'true')
    await people.click();
  await expect(page.locator('.people-sidebar')).toHaveCount(0);
  await expect(people).toHaveAttribute('aria-expanded', 'false');
  const parent = page.locator(`[data-card-id="${parentId}"]`);
  const footer = parent.locator(':scope > .card-face > .card-footer');
  const comments = parent.locator(':scope > .card-face > .comments');
  const children = parent.locator(':scope > .card-face > .card-children');
  async function settled() {
    await expect(
      parent.locator(
        '.card-group-enter-active, .card-group-leave-active, .card-comments-enter-active, .card-comments-leave-active',
      ),
    ).toHaveCount(0);
  }
  await footer
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();
  await settled();
  await expect(comments.locator('.comments-divider')).toHaveText('Комментарии');
  await comments
    .locator('input')
    .fill('Черновик комментария к основной карточке');
  const before = await footer.boundingBox();
  await footer.locator('.group-count').click();
  await settled();
  expect(await footer.boundingBox()).toEqual(before);
  await expect(comments.locator('.comments-divider')).toHaveText('Комментарии');
  await expect(comments.locator('.comment-row')).toHaveCount(2);
  const child = page.locator(`[data-card-id="${childId}"]`);
  await child
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();
  await settled();
  await expect(child.locator('.comment-name')).toHaveText(longName);
  await expect(child.locator('.comment-name')).toHaveAttribute(
    'title',
    longName,
  );
  await expect(comments).not.toContainText('Стоит добавить проверку');
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 1200 });
    await settled();
    const groupBox = await children.boundingBox(),
      commentsBox = await comments.boundingBox();
    expect(groupBox.y).toBeGreaterThan((await footer.boundingBox()).y);
    expect(groupBox.y + groupBox.height).toBeLessThanOrEqual(commentsBox.y);
    await expect(comments.locator('input')).toHaveValue(
      'Черновик комментария к основной карточке',
    );
    expect(
      await parent
        .locator('.card-face')
        .evaluateAll((faces) =>
          faces.every((face) => face.scrollWidth <= face.clientWidth),
        ),
    ).toBe(true);
    const row = child.locator('.comment-row');
    const name = row.locator('.comment-name'),
      text = row.locator('p');
    await expect(name).toHaveCSS('font-size', '12px');
    await expect(text).toHaveCSS('font-size', '13px');
    expect((await name.boundingBox()).x).toBeCloseTo(
      (await text.boundingBox()).x,
      0,
    );
    const remove = await row
      .getByRole('button', { name: 'Удалить', exact: true })
      .boundingBox();
    const nameBox = await name.boundingBox();
    expect(remove.y + remove.height / 2).toBeCloseTo(
      nameBox.y + nameBox.height / 2,
      0,
    );
    await page.locator('.board-heading h1').click();
    if (width === 1440) {
      await parent.screenshot({
        path: '/app/test-results/card-composition-desktop.png',
      });
      await page
        .getByRole('button', { name: 'Сменить тему', exact: true })
        .click();
      await parent.screenshot({
        path: '/app/test-results/card-composition-dark.png',
      });
      await page
        .getByRole('button', { name: 'Сменить тему', exact: true })
        .click();
    }
    if (width === 390)
      await parent.screenshot({
        path: '/app/test-results/card-composition-mobile.png',
      });
  }
  await footer.locator('.group-count').click();
  await settled();
  await expect(comments.locator('.comments-divider')).toHaveText('Комментарии');
  await expect(comments.locator('.comment-row')).toHaveCount(2);
  await expect(comments.locator('input')).toHaveValue(
    'Черновик комментария к основной карточке',
  );
});
