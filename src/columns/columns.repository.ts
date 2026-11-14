export type ColumnRow = {
  id: string;
  board_id: string;
  name: string;
  style: string;
  position: number;
  created_at: Date;
};
import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';

@Injectable()
export class ColumnsRepository {
  constructor(@Inject('PG_POOL') private pool: Pool) {}

  async createColumn(
    boardId: string,
    name: string,
    style: string,
    position: number,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<ColumnRow>(
      `
      INSERT INTO board_columns (board_id, name, style, position)
      VALUES ($1, $2, $3, $4)
      RETURNING *
      `,
      [boardId, name, style, position],
    );
    return rows[0];
  }

  async getColumnsByBoard(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<ColumnRow>(
      `
      SELECT * FROM board_columns WHERE board_id = $1 ORDER BY position
      `,
      [boardId],
    );
    return rows;
  }
}
