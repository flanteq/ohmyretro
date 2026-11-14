import { boardPost } from './board-api';
import 'reflect-metadata';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { BoardsRepository } from '../../../dist/boards/boards.repository.js';
import { TimerRepository } from '../../../dist/timer/timer.repository.js';

function testPool() {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Timer tests require the isolated retro_test database');
  return new pg.Pool({ connectionString: process.env.DATABASE_URL });
}

test('timer storage resets with every phase, preserves duration and restarts safely', async () => {
  const pool = testPool();
  const boards = new BoardsRepository(pool);
  const timers = new TimerRepository(pool);
  const board = await boards.createBoard('Timer storage', false, null, null);
  const reset = { duration_minutes: 7, started_at: null, is_running: false };
  const repair = readFileSync(
    'migrations/003_reset_inactive_timers.sql',
    'utf8',
  );
  try {
    await expect(timers.start(board.id, 7)).rejects.toThrow(
      'ACTION_NOT_ALLOWED_IN_PHASE',
    );
    expect(
      (await boards.changePhase(board.id, 'brainstorm')).timers,
    ).toBeNull();
    for (const phase of ['voting', 'discussion', 'closed', 'created']) {
      if (phase !== 'created') {
        await timers.start(board.id, 7);
        expect((await timers.get(board.id)).is_running).toBe(true);
      }
      const changed = await boards.changePhase(board.id, phase);
      expect(changed.timers).toEqual(reset);
      expect(await timers.get(board.id)).toMatchObject(reset);
      expect((await boards.getBoardById(board.id)).timers).toEqual(reset);
    }
    await pool.query(
      'UPDATE board_timer SET is_running = true, started_at = NOW() WHERE board_id = $1',
      [board.id],
    );
    await pool.query(repair);
    await pool.query(repair);
    expect(await timers.get(board.id)).toMatchObject(reset);
    await boards.changePhase(board.id, 'brainstorm');
    await timers.start(board.id, 7);
    await pool.query(repair);
    expect((await timers.get(board.id)).is_running).toBe(true);
    await timers.stop(board.id);
    expect(await timers.get(board.id)).toMatchObject(reset);
    await timers.start(board.id, 7);
    expect(await timers.get(board.id)).toMatchObject({
      duration_minutes: 7,
      is_running: true,
    });
    await pool.query(
      "UPDATE boards SET created_at = NOW() - INTERVAL '2 days', last_activity_at = NOW() - INTERVAL '2 days' WHERE id = $1",
      [board.id],
    );
    await boards.closeInactiveBoards();
    expect((await boards.getBoardById(board.id)).phase).toBe('closed');
    expect(await timers.get(board.id)).toMatchObject(reset);
    await expect(timers.start(board.id, 7)).rejects.toThrow(
      'ACTION_NOT_ALLOWED_IN_PHASE',
    );
    await boards.changePhase(board.id, 'brainstorm');
    const results = await Promise.allSettled([
      boards.changePhase(board.id, 'closed'),
      timers.start(board.id, 7),
    ]);
    expect(results[0].status).toBe('fulfilled');
    if (results[1].status === 'rejected')
      expect(results[1].reason.message).toBe('ACTION_NOT_ALLOWED_IN_PHASE');
    expect((await boards.getBoardById(board.id)).phase).toBe('closed');
    expect(await timers.get(board.id)).toMatchObject(reset);
    await pool.query('DELETE FROM board_timer WHERE board_id = $1', [board.id]);
    await boards.changePhase(board.id, 'brainstorm');
    const firstStart = await Promise.allSettled([
      timers.start(board.id, 7),
      boards.changePhase(board.id, 'closed'),
    ]);
    expect(firstStart[1].status).toBe('fulfilled');
    if (firstStart[0].status === 'rejected')
      expect(firstStart[0].reason.message).toBe('ACTION_NOT_ALLOWED_IN_PHASE');
    expect((await boards.getBoardById(board.id)).phase).toBe('closed');
    expect((await timers.get(board.id))?.is_running ?? false).toBe(false);
  } finally {
    await boards.deleteBoard(board.id);
    await pool.end();
  }
});

async function login(page, name) {
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill(name);
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
}

test('timer resets for both participants, persists after reload and gently warns in the last minute', async ({
  page,
  browser,
}) => {
  await login(page, 'Timer owner');
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Timer flow',
      columns: ['0', '1'],
      column_names: ['Thoughts', 'Next steps'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  const url = `/board/${boardId}`;
  await page.goto(url);
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  await expect(
    page.getByRole('spinbutton', {
      name: 'Лимит голосов на участника',
      exact: true,
    }),
  ).toBeVisible();
  const minutes = page.getByRole('spinbutton', { name: 'Минуты', exact: true });
  const start = page.getByRole('button', { name: 'Запустить', exact: true });
  const stop = page.getByRole('button', { name: 'Остановить', exact: true });
  const pill = page.locator('.timer-pill');
  await minutes.fill('3');
  await start.click();
  await expect(pill).toBeVisible();
  await expect(pill).not.toHaveClass(/is-warning/);
  await minutes.fill('1');
  await start.click();
  await expect(pill).toHaveClass(/is-warning/);
  expect(await pill.evaluate((el) => getComputedStyle(el).animationName)).toBe(
    'timer-warning-pulse',
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await pill.evaluate((el) => getComputedStyle(el).animationName)).toBe(
    'none',
  );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const visitorContext = await browser.newContext();
  try {
    const visitor = await visitorContext.newPage();
    await login(visitor, 'Timer participant');
    await visitor.goto(url);
    await expect(visitor.locator('.timer-pill')).toHaveClass(/is-warning/);
    await page.locator('.phase-next').click();
    await expect(page.locator('.phase-label')).toHaveText('Голосование');
    for (const client of [page, visitor]) {
      await expect(client.locator('.timer-pill')).toHaveClass(/is-stopped/);
      await expect(client.locator('.timer-pill')).toHaveText('1:00');
      await expect(client.locator('.timer-pill')).not.toHaveClass(/is-warning/);
    }
    await page.reload();
    await expect(pill).toHaveText('1:00');
    await expect(pill).toHaveClass(/is-stopped/);
    await page.getByRole('button', { name: 'Управление', exact: true }).click();
    await expect(minutes).toHaveValue('1');
    await start.click();
    await expect(pill).toHaveClass(/is-warning/);
    await stop.click();
    await expect(pill).toHaveClass(/is-stopped/);
    await expect(pill).toHaveText('1:00');
    await start.click();
    await expect(pill).toHaveClass(/is-warning/);
    expect((await boardPost(page, `/api/boards/${boardId}/close`)).ok()).toBe(
      true,
    );
    await expect(page.locator('.phase-label')).toHaveText('Ретро завершено');
    expect((await boardPost(page, `/api/boards/${boardId}/reopen`)).ok()).toBe(
      true,
    );
    for (const client of [page, visitor]) {
      await expect(client.locator('.phase-label')).toHaveText('Подготовка');
      await expect(client.locator('.timer-pill')).toHaveClass(/is-stopped/);
      await expect(client.locator('.timer-pill')).toHaveText('1:00');
    }
    await page
      .getByRole('button', { name: 'Начать сбор идей', exact: true })
      .click();
    await start.click();
    await expect(pill).toHaveClass(/is-warning/);
    const pool = testPool();
    try {
      await pool.query(
        "UPDATE board_timer SET started_at = NOW() - INTERVAL '65 seconds' WHERE board_id = $1",
        [boardId],
      );
    } finally {
      await pool.end();
    }
    await page.reload();
    await expect(page.locator('.phase-label')).toHaveText('Голосование');
    await expect(pill).toHaveText('1:00');
    await expect(pill).toHaveClass(/is-stopped/);
    await expect(pill).not.toHaveClass(/is-warning/);
  } finally {
    await visitorContext.close();
  }
});
