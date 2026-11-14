import type { CommentRow } from './comments.types';
import { Injectable, Inject } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { AuthUser } from '../auth/auth.context';

@Injectable()
export class CommentsRepository {
  constructor(@Inject('PG_POOL') private pool: Pool) {}

  async createComment(
    author: AuthUser,
    cardId: string,
    text: string,
    client?: PoolClient,
  ) {
    const id = randomUUID();

    const { rows } = await (client ?? this.pool).query<CommentRow>(
      `
      INSERT INTO card_comments (id, card_id, author_id, text)
      VALUES ($1, $2, $3, $4)
      RETURNING *
      `,
      [id, cardId, author.sub, text],
    );

    return rows[0];
  }

  async deleteComment(cardId: string, commentId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CommentRow>(
      `
      DELETE FROM card_comments
      WHERE id = $1
            AND card_id = $2
      RETURNING *
      `,
      [commentId, cardId],
    );
    return rows[0];
  }

  async getCommentById(cardId: string, commentId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CommentRow>(
      `
      SELECT *
      FROM card_comments
      WHERE card_id = $1
            AND id = $2
      ORDER BY created_at ASC
      `,
      [cardId, commentId],
    );
    return rows[0];
  }

  async getCommentsByBoard(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CommentRow>(
      `
      SELECT cc.*
      FROM card_comments cc
      JOIN column_cards c ON c.id = cc.card_id
      JOIN board_columns col ON col.id = c.column_id
      WHERE col.board_id = $1
      ORDER BY cc.created_at;
      `,
      [boardId],
    );
    return rows;
  }
}
