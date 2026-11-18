import type { CardRow, CardDetailsRow, MovedCardRow } from './cards.types';
import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuthUser } from 'src/auth/auth.context';

// Indexed aggregates run independently for each selected card: no likes ×
// comments intermediate rows and no all-board children aggregation.
export const CARD_DETAILS_SQL = `SELECT c.*,u.name AS author_name,
  COALESCE(l.likes,'{}'::uuid[]) AS likes,
  com.comments_count,children.children_count
  FROM column_cards c
  JOIN board_columns col ON c.column_id=col.id
  JOIN users u ON u.id=c.author_id
  LEFT JOIN LATERAL (SELECT ARRAY_AGG(author_id ORDER BY author_id) AS likes
    FROM card_likes WHERE card_id=c.id) l ON true
  LEFT JOIN LATERAL (SELECT COUNT(*) AS comments_count
    FROM card_comments WHERE card_id=c.id) com ON true
  LEFT JOIN LATERAL (SELECT COUNT(*) AS children_count
    FROM column_cards WHERE parent_id=c.id) children ON true`;

@Injectable()
export class CardsRepository {
  constructor(@Inject('PG_POOL') private pool: Pool) {}

  async assertColumnsOnBoard(
    boardId: string,
    columnIds: string[],
    client?: PoolClient,
  ) {
    const ids = [...new Set(columnIds)];
    const { rows } = await (client ?? this.pool).query<{ id: string }>(
      'SELECT id FROM board_columns WHERE board_id = $1 AND id = ANY($2::uuid[])',
      [boardId, ids],
    );
    if (rows.length !== ids.length) throw new Error('ACCESS_DENIED');
  }

  async createCard(
    user: AuthUser,
    columnId: string,
    text: string,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<CardRow>(
      `
      INSERT INTO column_cards (column_id, text, author_id)
      VALUES ($1, $2, $3)
      RETURNING *
      `,
      [columnId, text, user.sub],
    );
    return rows[0];
  }

  async editCard(
    boardId: string,
    cardId: string,
    text: string,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<
      Pick<CardRow, 'id' | 'text'>
    >(
      'UPDATE column_cards SET text = $3 WHERE id = $2 AND column_id IN (SELECT id FROM board_columns WHERE board_id = $1) RETURNING id, text',
      [boardId, cardId, text],
    );
    if (!rows[0]) throw new Error('CARD_NOT_FOUND');
    return rows[0];
  }

  async getCardFamilyIds(
    boardId: string,
    cardId: string,
    client?: PoolClient,
  ): Promise<string[]> {
    const { rows } = await (client ?? this.pool).query<{ id: string }>(
      `WITH root AS (SELECT COALESCE(parent_id, id) AS id FROM column_cards WHERE id = $2)
       SELECT id FROM column_cards WHERE (id = (SELECT id FROM root) OR parent_id = (SELECT id FROM root))
       AND column_id IN (SELECT id FROM board_columns WHERE board_id = $1)`,
      [boardId, cardId],
    );
    return rows.map((row) => row.id);
  }

  async deleteCard(boardId: string, cardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CardRow>(
      `
      DELETE FROM column_cards WHERE id = $1 AND column_id IN (SELECT id FROM board_columns WHERE board_id = $2) RETURNING *
      `,
      [cardId, boardId],
    );
    return rows[0];
  }

  async ungroupChildren(boardId: string, cardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CardRow>(
      `
      UPDATE column_cards
      SET parent_id = NULL
      WHERE
        parent_id = $1
        AND column_id IN
          (SELECT id FROM board_columns WHERE board_id = $2)
      RETURNING *
      `,
      [cardId, boardId],
    );
    return rows;
  }

  async regroupChildren(
    fromParent: string,
    fromColumn: string,
    toColumn: string,
    toParent: string,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<MovedCardRow>(
      `
      WITH old_row AS (
        SELECT id, parent_id
        FROM column_cards
        WHERE parent_id = $1
          AND column_id = $2
        FOR UPDATE
      )
      UPDATE column_cards cc
      SET column_id = $3,
          parent_id = $4
      FROM old_row
      WHERE cc.id = old_row.id
      RETURNING
        cc.*,
        old_row.parent_id AS old_parent;
      `,
      [fromParent, fromColumn, toColumn, toParent],
    );
    return rows;
  }

  async getCardsByBoard(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CardDetailsRow>(
      `${CARD_DETAILS_SQL} WHERE col.board_id=$1
       ORDER BY children_count DESC,col.position,CARDINALITY(COALESCE(l.likes,'{}'::uuid[])) DESC,c.created_at`,
      [boardId],
    );
    return rows;
  }

  async getCardById(boardId: string, cardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CardDetailsRow>(
      `${CARD_DETAILS_SQL} WHERE col.board_id=$1 AND c.id=$2`,
      [boardId, cardId],
    );
    return rows[0];
  }

  async consolidateFamilyLikes(
    boardId: string,
    rootId: string,
    client: PoolClient,
  ) {
    // The caller owns session, board and ordered family locks. Separate
    // statements ensure the final read sees both insertion and deletion.
    await client.query(
      `INSERT INTO card_likes(card_id,author_id,created_at)
       SELECT $2,l.author_id,min(l.created_at)
       FROM card_likes l JOIN column_cards c ON c.id=l.card_id
       JOIN board_columns col ON col.id=c.column_id
       WHERE col.board_id=$1 AND c.parent_id=$2
       GROUP BY l.author_id ON CONFLICT(card_id,author_id) DO NOTHING`,
      [boardId, rootId],
    );
    await client.query(
      `DELETE FROM card_likes l USING column_cards c,board_columns col
       WHERE l.card_id=c.id AND c.column_id=col.id
         AND col.board_id=$1 AND c.parent_id=$2`,
      [boardId, rootId],
    );
  }

  async getFamilyCards(boardId: string, rootId: string, client: PoolClient) {
    return (
      await client.query<CardDetailsRow>(
        `${CARD_DETAILS_SQL} WHERE col.board_id=$1 AND (c.id=$2 OR c.parent_id=$2) ORDER BY c.id`,
        [boardId, rootId],
      )
    ).rows;
  }

  async setLike(
    user: AuthUser,
    cardId: string,
    liked: boolean,
    client?: PoolClient,
  ) {
    const operation = async (db: PoolClient) => {
      const located = await db.query<{ board_id: string }>(
        'SELECT col.board_id FROM column_cards c JOIN board_columns col ON col.id = c.column_id WHERE c.id = $1',
        [cardId],
      );
      if (!located.rows[0]) throw new Error('CARD_NOT_FOUND');
      const boardId = located.rows[0].board_id;
      // Acquire the lock first. Every following statement sees commits made while waiting.
      const locked = await db.query<{ id: string; max_likes: number | null }>(
        'SELECT id, max_likes FROM boards WHERE id = $1 FOR UPDATE',
        [boardId],
      );
      if (!locked.rows[0]) throw new Error('BOARD_NOT_FOUND');
      const card = await db.query(
        'SELECT c.id FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE c.id=$1 AND col.board_id=$2 FOR UPDATE OF c',
        [cardId, boardId],
      );
      if (!card.rows[0]) throw new Error('CARD_NOT_FOUND');
      const exists = await db.query(
        'SELECT 1 FROM card_likes WHERE card_id=$1 AND author_id=$2',
        [cardId, user.sub],
      );
      if (!!exists.rowCount === liked)
        return this.getCardById(boardId, cardId, db);
      if (!liked) {
        await db.query(
          'DELETE FROM card_likes WHERE card_id=$1 AND author_id=$2',
          [cardId, user.sub],
        );
      } else {
        const counted = await db.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM card_likes l
           JOIN column_cards c ON c.id=l.card_id JOIN board_columns col ON col.id=c.column_id
           WHERE col.board_id=$1 AND l.author_id=$2`,
          [boardId, user.sub],
        );
        if (
          locked.rows[0].max_likes !== null &&
          counted.rows[0].count >= locked.rows[0].max_likes
        )
          throw new Error('LIKE_LIMIT_REACHED');
        await db.query(
          'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
          [cardId, user.sub],
        );
      }
      return this.getCardById(boardId, cardId, db);
    };
    if (client) return operation(client);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const result = await operation(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  // Internal compatibility for older repository-level callers; public wire is desired-state only.
  async toggleLike(user: AuthUser, cardId: string, client?: PoolClient) {
    const operation = async (db: PoolClient) => {
      const located = await db.query<{ board_id: string }>(
        'SELECT col.board_id FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE c.id=$1',
        [cardId],
      );
      if (!located.rows[0]) throw new Error('CARD_NOT_FOUND');
      await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        located.rows[0].board_id,
      ]);
      const current = await db.query(
        'SELECT 1 FROM card_likes WHERE card_id=$1 AND author_id=$2',
        [cardId, user.sub],
      );
      return this.setLike(user, cardId, !current.rowCount, db);
    };
    if (client) return operation(client);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const value = await operation(db);
      await db.query('COMMIT');
      return value;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  async moveCard(
    fromColumn: string,
    toColumn: string,
    cardId: string,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<MovedCardRow>(
      `
      WITH old_row AS (
        SELECT id, parent_id
        FROM column_cards
        WHERE id = $3
          AND column_id = $1
        FOR UPDATE
      )
      UPDATE column_cards cc
      SET column_id = $2,
          parent_id = NULL
      FROM old_row
      WHERE cc.id = old_row.id
      RETURNING
        cc.*,
        old_row.parent_id AS old_parent;
      `,
      [fromColumn, toColumn, cardId],
    );
    return rows[0];
  }

  async moveChildren(cardId: string, toColumn: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<CardRow>(
      `
      UPDATE column_cards
      SET column_id = $2
      WHERE parent_id = $1
      RETURNING *
      `,
      [cardId, toColumn],
    );
    return rows;
  }

  async groupCard(
    cardId: string,
    fromColumn: string,
    toColumn: string,
    toCard: string,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<MovedCardRow>(
      `
      WITH old_row AS (
        SELECT id, parent_id
        FROM column_cards
        WHERE id = $1
          AND column_id = $2
        FOR UPDATE
      )
      UPDATE column_cards cc
      SET column_id = $3,
          parent_id = $4
      FROM old_row
      WHERE cc.id = old_row.id
      RETURNING
        cc.*,
        old_row.parent_id AS old_parent;
      `,
      [cardId, fromColumn, toColumn, toCard],
    );
    return rows[0];
  }
}
