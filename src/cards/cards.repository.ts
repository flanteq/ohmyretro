import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuthUser } from 'src/auth/auth.context';

@Injectable()
export class CardsRepository {
  constructor(
    @Inject('PG_POOL') private pool: Pool
  ) {}

  async assertColumnsOnBoard(boardId: string, columnIds: string[]) {
    const ids = [...new Set(columnIds)];
    const { rows } = await this.pool.query(
      'SELECT id FROM board_columns WHERE board_id = $1 AND id = ANY($2::uuid[])', [boardId, ids],
    );
    if (rows.length !== ids.length) throw new Error('ACCESS_DENIED');
  }

  async createCard(
    user: AuthUser,
    columnId: string,
    text: string
  ) {
    const { rows } = await this.pool.query(
      `
      INSERT INTO column_cards (column_id, text, author_id)
      VALUES ($1, $2, $3)
      RETURNING *
      `,
      [columnId, text, user.sub],
    );
    return rows[0];
  }

  async editCard(boardId: string, cardId: string, text: string) {
    const { rows } = await this.pool.query(
      'UPDATE column_cards SET text = $3 WHERE id = $2 AND column_id IN (SELECT id FROM board_columns WHERE board_id = $1) RETURNING id, text',
      [boardId, cardId, text],
    );
    if (!rows[0]) throw new Error('CARD_NOT_FOUND');
    return rows[0];
  }

  async getCardFamilyIds(boardId: string, cardId: string): Promise<string[]> {
    const { rows } = await this.pool.query(
      `WITH root AS (SELECT COALESCE(parent_id, id) AS id FROM column_cards WHERE id = $2)
       SELECT id FROM column_cards WHERE (id = (SELECT id FROM root) OR parent_id = (SELECT id FROM root))
       AND column_id IN (SELECT id FROM board_columns WHERE board_id = $1)`,
      [boardId, cardId],
    );
    return rows.map(row => row.id);
  }

  async deleteCard(
    boardId: string,
    cardId: string
  ) {
    const { rows } = await this.pool.query(
      `
      DELETE FROM column_cards WHERE id = $1 AND column_id IN (SELECT id FROM board_columns WHERE board_id = $2) RETURNING *
      `,
      [cardId, boardId],
    );
    return rows[0];
  }

  async ungroupChildren(
    boardId: string,
    cardId: string
  ) {
    const { rows } = await this.pool.query(
      `
      UPDATE column_cards
      SET parent_id = NULL
      WHERE
        parent_id = $1
        AND column_id IN
          (SELECT id FROM board_columns WHERE board_id = $2)
      RETURNING *
      `,
      [cardId, boardId]
    );
    return rows;
  }

  async regroupChildren(
    fromParent: string,
    fromColumn: string,
    toColumn: string,
    toParent: string
  ) {
    const { rows } = await this.pool.query(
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
      [fromParent, fromColumn, toColumn, toParent]
    );
    return rows;
  }

  async getCardsByBoard(boardId: string) {
    const { rows } = await this.pool.query(
      `
      SELECT
        c.*,
        u.name AS author_name,
        COALESCE(
          ARRAY_AGG(DISTINCT l.author_id) FILTER (WHERE l.author_id IS NOT NULL),
          '{}'
        ) AS likes,
        COUNT(DISTINCT cc.id) AS comments_count,
        COALESCE(child_counts.children_count, 0) AS children_count
      FROM column_cards c
      JOIN board_columns col ON c.column_id = col.id
      JOIN users u ON u.id = c.author_id
      LEFT JOIN card_likes l ON l.card_id = c.id
      LEFT JOIN card_comments cc ON cc.card_id = c.id
      LEFT JOIN (
        SELECT parent_id, COUNT(*) AS children_count
        FROM column_cards
        WHERE parent_id IS NOT NULL
        GROUP BY parent_id
      ) child_counts ON child_counts.parent_id = c.id
      WHERE col.board_id = $1
      GROUP BY
        c.id,
        u.name,
        col.position,
        child_counts.children_count
      ORDER BY
        COALESCE(child_counts.children_count, 0) DESC,
        col.position,
        CARDINALITY(
          COALESCE(
            ARRAY_AGG(DISTINCT l.author_id) FILTER (WHERE l.author_id IS NOT NULL),
            '{}'
          )
        ) DESC,
        c.created_at;
      `,
      [boardId],
    );

    return rows;
  }

  async getCardById(
    boardId: string,
    cardId: string
  ) {
    const { rows } = await this.pool.query(
      `
      SELECT
        c.*,
        u.name AS author_name,
        COALESCE(
          ARRAY_AGG(DISTINCT l.author_id) FILTER (WHERE l.author_id IS NOT NULL),
          '{}'
        ) AS likes,
        COUNT(DISTINCT cc.id) AS comments_count,
        COALESCE(child_counts.children_count, 0) AS children_count
      FROM column_cards c
      JOIN board_columns col ON c.column_id = col.id
      JOIN users u ON u.id = c.author_id
      LEFT JOIN card_likes l ON l.card_id = c.id
      LEFT JOIN card_comments cc ON cc.card_id = c.id
      LEFT JOIN (
        SELECT parent_id, COUNT(*) AS children_count
        FROM column_cards
        WHERE parent_id IS NOT NULL
        GROUP BY parent_id
      ) child_counts ON child_counts.parent_id = c.id
      WHERE col.board_id = $1
        AND c.id = $2
      GROUP BY
        c.id,
        u.name,
        col.position,
        child_counts.children_count;
      `,
      [boardId, cardId],
    );

    return rows[0];
  }

/*  async toggleLike(
    user: AuthUser,
    cardId: string
  ) {
    const exists = await this.pool.query(
      `
      SELECT 1 FROM card_likes WHERE card_id = $1 AND author_id = $2
      `,
      [cardId, user.sub],
    );

    if ((exists.rowCount ?? 0) > 0) {
      await this.pool.query(
        `
        DELETE FROM card_likes WHERE card_id = $1 AND author_id = $2
        `,
        [cardId, user.sub],
      );
    } else {
      await this.pool.query(
        `
        INSERT INTO card_likes (card_id, author_id) VALUES ($1, $2)
        `,
        [cardId, user.sub],
      );
    }

    const { rows } = await this.pool.query(
      `
      SELECT
        c.*,
        u.name AS author_name,
        COALESCE(
          ARRAY_AGG(l.author_id) FILTER (WHERE l.author_id IS NOT NULL),
          '{}'
        ) AS likes
      FROM column_cards c
      JOIN users u ON u.id = c.author_id
      LEFT JOIN card_likes l ON l.card_id = c.id
      WHERE c.id = $1
      GROUP BY
        c.id,
        u.name;
      `,
      [cardId],
    );
    return rows[0];
  }*/

  async toggleLike(user: AuthUser, cardId: string) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const exists = await client.query(
        `
        SELECT 1
        FROM card_likes
        WHERE card_id = $1 AND author_id = $2
        FOR UPDATE
        `,
        [cardId, user.sub],
      );
      const isUnlike = (exists.rowCount ?? 0) > 0;
      if (isUnlike) {
        await client.query(
          `
          DELETE FROM card_likes
          WHERE card_id = $1 AND author_id = $2
          `,
          [cardId, user.sub],
        );
      } else {
        const { rows: limitRows } = await client.query(
          `
          WITH board_of_card AS (
            SELECT b.id, b.max_likes
            FROM column_cards cc
            JOIN board_columns bc ON bc.id = cc.column_id
            JOIN boards b ON b.id = bc.board_id
            WHERE cc.id = $1
            FOR UPDATE
          ),
          user_likes AS (
            SELECT COUNT(*) as cnt
            FROM card_likes cl
            JOIN column_cards cc ON cc.id = cl.card_id
            JOIN board_columns bc ON bc.id = cc.column_id
            WHERE bc.board_id = (SELECT id FROM board_of_card)
              AND cl.author_id = $2
          )
          SELECT max_likes, cnt
          FROM board_of_card, user_likes
          `,
          [cardId, user.sub],
        );
        const { max_likes, cnt } = limitRows[0];
        if (max_likes !== null && cnt >= max_likes) {
          throw new Error('LIKE_LIMIT_REACHED');
        }
        await client.query(
          `
          INSERT INTO card_likes (card_id, author_id)
          VALUES ($1, $2)
          `,
          [cardId, user.sub],
        );
      }
      const { rows } = await client.query(
        `
        SELECT
          c.*,
          u.name AS author_name,
          COALESCE(
            ARRAY_AGG(l.author_id) FILTER (WHERE l.author_id IS NOT NULL),
            '{}'
          ) AS likes
        FROM column_cards c
        JOIN users u ON u.id = c.author_id
        LEFT JOIN card_likes l ON l.card_id = c.id
        WHERE c.id = $1
        GROUP BY c.id, u.name
        `,
        [cardId],
      );

      await client.query('COMMIT');
      return rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async moveCard(
    fromColumn: string,
    toColumn: string,
    cardId: string
  ) {
    const { rows } = await this.pool.query(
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
      [fromColumn, toColumn, cardId]
    );
    return rows[0];
  }

  async moveChildren(
    cardId: string,
    toColumn: string
  ) {
    const { rows } = await this.pool.query(
      `
      UPDATE column_cards
      SET column_id = $2
      WHERE parent_id = $1
      RETURNING *
      `,
      [cardId, toColumn]
    )
    return rows;
  }

  async groupCard(
    cardId: string,
    fromColumn: string,
    toColumn: string,
    toCard: string
  ) {
    const { rows } = await this.pool.query(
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
      [cardId, fromColumn, toColumn, toCard]
    );
    return rows[0];
  }
}
