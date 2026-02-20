import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { AuthUser } from 'src/auth/auth.context';

@Injectable()
export class CardsRepository {
  constructor(
    @Inject('PG_POOL') private pool: Pool
  ) {}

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

  async deleteCard(
    boardId: string,
    cardId: string
  ) {
    const { rows } = await this.pool.query(
      `
      DELETE FROM column_cards WHERE id = $1 AND column_id IN (SELECT column_id FROM board_columns WHERE board_id = $2) RETURNING *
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
          (SELECT column_id FROM board_columns WHERE board_id = $2)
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

  async toggleLike(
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
