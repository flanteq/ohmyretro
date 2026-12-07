import type { BoardRow, BoardTimerRow } from '../boards/boards.types';
import {
  activeBoardSql,
  assertActiveBoard,
  assertGuestBoardUnexpired,
} from '../boards/trash/board-lifecycle';
import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

@Injectable()
export class TimerRepository {
  constructor(@Inject('PG_POOL') private pool: Pool) {}

  async get(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<BoardTimerRow>(
      `
      SELECT * FROM board_timer WHERE board_id = $1
      `,
      [boardId],
    );
    return rows[0] || null;
  }

  async start(
    boardId: string,
    minutes: number,
    client?: PoolClient,
  ): Promise<void> {
    if (!Number.isInteger(minutes) || minutes <= 0)
      throw new Error('TIMER_INVALID_DURATION');
    if (!client)
      return this.locked(boardId, (db) => this.start(boardId, minutes, db));
    const { rowCount } = await client.query(
      `
      WITH active_board AS (
        SELECT id FROM boards b
        WHERE id = $1 AND ${activeBoardSql()} AND phase IN ('brainstorm', 'voting', 'discussion')
        FOR UPDATE
      )
      INSERT INTO board_timer (board_id, duration_minutes, is_running, started_at)
      SELECT id, $2, true, NOW() FROM active_board
      ON CONFLICT (board_id)
      DO UPDATE SET duration_minutes = $2, is_running = true, started_at = NOW()
      `,
      [boardId, minutes],
    );
    if (!rowCount) throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');
  }

  async stop(boardId: string, client?: PoolClient): Promise<void> {
    if (!client) return this.locked(boardId, (db) => this.stop(boardId, db));
    await client.query(
      `
      UPDATE board_timer SET is_running = false, started_at = NULL
      WHERE board_id = $1
      `,
      [boardId],
    );
  }
  private async locked<T>(
    boardId: string,
    operation: (client: PoolClient) => Promise<T>,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<BoardRow>(
        'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
        [boardId],
      );
      assertActiveBoard(rows[0]);
      await assertGuestBoardUnexpired(client, rows[0]);
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
