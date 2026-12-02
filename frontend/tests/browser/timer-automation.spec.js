import { boardPost } from './board-api';
import 'reflect-metadata';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { runMigrations } from '../../../scripts/migrate.cjs';
import { BoardsRepository } from '../../../dist/boards/boards.repository.js';
import { TimerRepository } from '../../../dist/timer/timer.repository.js';
import { testConfig, databaseFromUrl } from '../../../test/config-fixture';

function testPool(options = {}) {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Requires the isolated test database');
  return new pg.Pool({
    ...options,
    connectionString: process.env.DATABASE_URL,
  });
}

async function dropTimerDatabase(admin, database) {
  if (!/^retro_timer_[a-f0-9]{12}$/.test(database))
    throw new Error('Unexpected timer fixture database');
  // Pool.end() can finish before PostgreSQL sees its idle clients disconnect.
  const deadline = Date.now() + 5000;
  while (
    (
      await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1', [
        database,
      ])
    ).rowCount
  ) {
    if (Date.now() >= deadline)
      throw new Error('Timer fixture database did not drain');
    await delay(10);
  }
  await admin.query(`DROP DATABASE ${database}`);
}

test('expired timers advance once, survive new repository instances and respect stopped, restarted and manually changed phases', async () => {
  const admin = testPool({
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
  });
  const database = `retro_timer_${randomBytes(6).toString('hex')}`;
  let databaseCreated = false;
  let pool;
  try {
    await admin.query(`CREATE DATABASE ${database}`);
    databaseCreated = true;
    const url = new URL(process.env.DATABASE_URL);
    url.pathname = `/${database}`;
    pool = new pg.Pool({ connectionString: url.href });
    const config = testConfig({ database: databaseFromUrl(url.href) });
    const boards = new BoardsRepository(pool, config);
    const timers = new TimerRepository(pool);
    await runMigrations({ config });
    async function create(phase) {
      const board = await boards.createBoard(
        'Automatic timer',
        false,
        null,
        null,
      );
      await boards.changePhase(board.id, phase);
      await timers.start(board.id, 7);
      return board.id;
    }
    const expiredStarts = new Map();
    async function expire(id) {
      const { rows } = await pool.query(
        "UPDATE board_timer SET started_at = NOW() - INTERVAL '8 minutes' WHERE board_id = $1 RETURNING started_at",
        [id],
      );
      expiredStarts.set(id, rows[0].started_at.toISOString());
    }
    const expected = new Map();
    for (const [phase, next] of [
      ['brainstorm', 'voting'],
      ['voting', 'discussion'],
      ['discussion', 'closed'],
    ]) {
      const id = await create(phase);
      await expire(id);
      expected.set(id, next);
    }
    const stopped = await create('brainstorm');
    await expire(stopped);
    await timers.stop(stopped);
    const future = await create('brainstorm');
    for (const phase of ['created', 'closed']) {
      const board = await boards.createBoard(
        'Inactive phase',
        false,
        null,
        null,
      );
      await boards.changePhase(board.id, phase);
      await pool.query(
        "INSERT INTO board_timer (board_id, duration_minutes, is_running, started_at) VALUES ($1, 7, true, NOW() - INTERVAL '8 minutes')",
        [board.id],
      );
    }
    // No in-memory timer state is needed to recover persisted deadlines.
    const recovered = new BoardsRepository(pool);
    const changed = await recovered.advanceExpiredTimers();
    expect(new Map(changed.map((board) => [board.id, board.phase]))).toEqual(
      expected,
    );
    for (const board of changed)
      expect({
        ...board.timers,
        started_at: new Date(board.timers.started_at).toISOString(),
      }).toEqual({
        duration_minutes: 7,
        started_at: expiredStarts.get(board.id),
        is_running: false,
      });
    expect(await boards.advanceExpiredTimers()).toEqual([]);
    expect((await boards.getBoardById(stopped)).phase).toBe('brainstorm');
    expect((await boards.getBoardById(stopped)).timers).toEqual({
      duration_minutes: 7,
      started_at: null,
      is_running: false,
    });
    expect((await boards.getBoardById(future)).phase).toBe('brainstorm');
    const concurrent = await create('brainstorm');
    await expire(concurrent);
    const races = await Promise.all([
      boards.advanceExpiredTimers(),
      recovered.advanceExpiredTimers(),
    ]);
    expect(races.flat().map((board) => board.id)).toEqual([concurrent]);
    expect((await boards.getBoardById(concurrent)).phase).toBe('voting');
    const restarting = await create('brainstorm');
    await expire(restarting);
    const blocker = await pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM boards WHERE id = $1 FOR UPDATE', [
        restarting,
      ]);
      expect(await boards.advanceExpiredTimers()).toEqual([]);
      const restart = timers.start(restarting, 7);
      await blocker.query('COMMIT');
      await restart;
    } finally {
      try {
        await blocker.query('ROLLBACK');
      } finally {
        blocker.release();
      }
    }
    expect(await boards.advanceExpiredTimers()).toEqual([]);
    expect((await boards.getBoardById(restarting)).phase).toBe('brainstorm');
    const closing = await create('discussion');
    await expire(closing);
    expect(
      (await boards.advanceExpiredTimers()).map((board) => board.id),
    ).toEqual([closing]);
    await expect(
      boards.changePhase(closing, 'brainstorm', 'discussion'),
    ).rejects.toThrow('PHASE_INVALID_TRANSITION');
    expect((await boards.getBoardById(closing)).phase).toBe('closed');
  } finally {
    try {
      await pool?.end();
      if (databaseCreated) await dropTimerDatabase(admin, database);
    } finally {
      await admin.end();
    }
  }
});

test('server advances phases for both clients and with no board viewers, stopping the next timer and cancelling unsaved edits', async ({
  page,
  browser,
}) => {
  const pool = testPool();
  const context = await browser.newContext();
  try {
    await page.goto('/');
    await page.getByPlaceholder('Ваше имя').fill('Automatic timer owner');
    await page.getByRole('button', { name: 'Продолжить как гость' }).click();
    await expect(page).toHaveURL(/\/myboards$/);
    const response = await boardPost(page, '/api/boards', {
      data: {
        board_name: 'Automatic timer',
        columns: ['0', '1'],
        column_names: ['Ideas', 'Next'],
      },
    });
    expect(response.ok()).toBe(true);
    const { boardId } = await response.json();
    const url = `/board/${boardId}`;
    await page.goto(url);
    await page
      .getByRole('button', { name: 'Начать сбор идей', exact: true })
      .click();
    const column = page.locator('.retro-column').first();
    await column
      .getByRole('textbox', { name: /Добавить карточку/ })
      .fill('Saved thought');
    await column
      .getByRole('button', { name: 'Добавить карточку', exact: true })
      .click();
    const card = page.locator('.retro-card').first();
    const visitor = await context.newPage();
    await visitor.goto('/');
    await visitor
      .getByPlaceholder('Ваше имя')
      .fill('Automatic timer participant');
    await visitor.getByRole('button', { name: 'Продолжить как гость' }).click();
    await expect(visitor).toHaveURL(/\/myboards$/);
    await visitor.goto(url);
    await expect(visitor.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const settings = page.getByRole('button', {
      name: 'Управление',
      exact: true,
    });
    async function start() {
      if ((await settings.getAttribute('aria-expanded')) !== 'true')
        await settings.click();
      await expect(page.locator('.timer-auto-transition input')).toBeChecked();
      await expect(page.locator('.timer-auto-transition input')).toBeEnabled();
      await page
        .getByRole('spinbutton', { name: 'Минуты', exact: true })
        .fill('3');
      await page
        .getByRole('button', { name: 'Запустить', exact: true })
        .click();
      await expect(page.locator('.timer-pill')).toHaveAttribute(
        'data-timer-state',
        'running',
      );
    }
    async function expire() {
      await pool.query(
        "UPDATE board_timer SET started_at = NOW() - INTERVAL '3 minutes 5 seconds' WHERE board_id = $1",
        [boardId],
      );
    }
    await start();
    await expire();
    for (const client of [page, visitor]) {
      await expect(client.locator('.phase-label')).toHaveText('Голосование');
      await expect(client.locator('.timer-pill')).toHaveAttribute(
        'data-timer-state',
        'expired',
      );
      await expect(client.locator('.timer-pill')).toHaveText('0:00');
    }
    await start();
    await page.goto('/myboards');
    await context.setOffline(true);
    await expire();
    await expect
      .poll(
        async () =>
          (
            await pool.query('SELECT phase FROM boards WHERE id = $1', [
              boardId,
            ])
          ).rows[0].phase,
      )
      .toBe('discussion');
    await context.setOffline(false);
    for (const client of [page, visitor]) {
      await client.goto(url);
      await expect(client.locator('.phase-label')).toHaveText('Обсуждение');
      await expect(client.locator('.timer-pill')).toHaveAttribute(
        'data-timer-state',
        'expired',
      );
    }
    // Current policy permits authoring only during collection. Return through
    // the real phase menu before checking that timer expiry cancels the lease.
    await card.locator('.card-menu > button').click();
    await expect(
      page.getByRole('menuitem', {
        name: 'Редактировать карточку',
        exact: true,
      }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await settings.click();
    await expect(
      page.locator('.controls-slot-enter-active, .controls-slot-leave-active'),
    ).toHaveCount(0);
    await page
      .getByRole('button', { name: 'Другие переходы', exact: true })
      .click();
    await page
      .getByRole('menuitem', { name: 'Сбор идей', exact: true })
      .click();
    await expect(page.locator('.phase-label')).toHaveText('Сбор идей');
    await start();
    await settings.click();
    await expect(page.locator('#board-controls')).toBeHidden();
    const cardActions = card.locator('.card-menu > button');
    await cardActions.scrollIntoViewIfNeeded();
    await cardActions.click();
    await expect(cardActions).toHaveAttribute('aria-expanded', 'true');
    await page
      .getByRole('menuitem', { name: 'Редактировать карточку', exact: true })
      .click();
    await card
      .getByRole('textbox', { name: 'Редактировать карточку', exact: true })
      .fill('Unsaved text');
    await expect(visitor.locator('.card-edit-badge')).toBeVisible();
    await expire();
    for (const client of [page, visitor]) {
      await expect(client.locator('.phase-label')).toHaveText('Голосование');
      await expect(client.locator('.timer-pill')).toHaveAttribute(
        'data-timer-state',
        'expired',
      );
      await expect(
        client.locator('.card-edit-form, .card-edit-badge'),
      ).toHaveCount(0);
      await expect(client.locator('.card-text')).toHaveText('Saved thought');
    }
    await settings.click();
    await expect(
      page.locator('.controls-slot-enter-active, .controls-slot-leave-active'),
    ).toHaveCount(0);
    await page.locator('#board-controls .phase-next').click();
    await expect(page.locator('.phase-label')).toHaveText('Обсуждение');
    await start();
    await expire();
    for (const client of [page, visitor]) {
      await expect(client.locator('.phase-label')).toHaveText('Завершено');
      await expect(client.locator('.timer-pill')).toHaveAttribute(
        'data-timer-state',
        'expired',
      );
      await expect(
        client.locator('.card-edit-form, .card-edit-badge'),
      ).toHaveCount(0);
      await expect(client.locator('.card-text')).toHaveText('Saved thought');
    }
  } finally {
    await context.close();
    await pool.end();
  }
});
