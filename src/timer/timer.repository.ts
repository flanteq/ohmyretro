import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';

@Injectable()
export class TimerRepository {
  constructor(
    @Inject('PG_POOL') private pool: Pool
  ) {}

  async get(
    boardId: string
  ) {
    const { rows } = await this.pool.query(
      `
      SELECT * FROM board_timer WHERE board_id = $1
      `,
      [boardId]
    );
    return rows[0] || null;
  }

  async start(
    boardId: string,
    minutes: number
  ) {
    await this.pool.query(
      `
      INSERT INTO board_timer (board_id, duration_minutes, is_running, started_at)
      VALUES ($1, $2, true, NOW())
      ON CONFLICT (board_id)
      DO UPDATE SET duration_minutes = $2, started_at = NOW()
      `,
      [boardId, minutes]
    );
  }

  async stop(
    boardId: string
  ) {
    await this.pool.query(
      `
      DELETE FROM board_timer
      WHERE board_id = $1
      `,
      [boardId]
    );
  }
}
