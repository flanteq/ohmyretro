import type {
  BoardRow,
  BoardWithTimer,
  BoardListRow,
  BoardPhaseState,
  BoardTimer,
  BoardTimerSnapshot,
  BoardTimerRow,
} from './boards.types';
import type { BoardRole } from './boards.policy';
import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuthUser } from '../auth/auth.context';
import { RetroPhase } from './boards.policy';
import { BoardTransaction } from './board-transaction';

@Injectable()
export class BoardsRepository {
  constructor(@Inject('PG_POOL') private pool: Pool) {}

  async transaction<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let committing = false;
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      committing = true;
      await client.query('COMMIT');
      return result;
    } catch (error: unknown) {
      const failure = error as {
        severity?: string;
        code?: string;
        commitUnknown?: boolean;
      };
      if (
        committing &&
        (failure.severity !== 'ERROR' ||
          !/^[0-9A-Z]{5}$/.test(failure.code ?? '') ||
          /^08/.test(failure.code ?? ''))
      )
        failure.commitUnknown = true;
      try {
        await client.query('ROLLBACK');
      } catch {
        /* Preserve ambiguous COMMIT classification. */
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async withBoardTransaction<T>(
    boardId: string,
    operation: (context: BoardTransaction) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      const { rows } = await client.query<BoardRow>(
        'SELECT * FROM boards WHERE id = $1 FOR UPDATE',
        [boardId],
      );
      if (!rows[0]) throw new Error('BOARD_NOT_FOUND');
      return operation({ client, board: rows[0] });
    });
  }

  async createBoard(
    name: string,
    is_guest: boolean,
    expires_at: Date | null,
    password_hash: string | null,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<BoardRow>(
      `
      INSERT INTO boards (name, is_guest, expires_at, password_hash) VALUES ($1, $2, $3, $4) RETURNING *
      `,
      [name, is_guest, expires_at, password_hash],
    );
    return rows[0];
  }

  async addOwner(
    boardId: string,
    user: AuthUser,
    client?: PoolClient,
  ): Promise<{
    board_id: string;
    user_id: string;
    role: BoardRole;
    created_at: Date;
  }> {
    if (!client)
      return this.withBoardTransaction(boardId, ({ client }) =>
        this.addOwner(boardId, user, client),
      );
    const { rows } = await (client ?? this.pool).query<{
      board_id: string;
      user_id: string;
      role: BoardRole;
      created_at: Date;
    }>(
      `
        INSERT INTO board_members(board_id, user_id, role) VALUES ($1, $2, $3) RETURNING *
      `,
      [boardId, user.sub, 'owner'],
    );
    await this.recordParticipation(boardId, user.sub, 'owner', client);
    return rows[0];
  }

  async recordParticipation(
    boardId: string,
    userId: string,
    basis: 'join' | 'owner' | 'moderator',
    client: PoolClient,
  ) {
    await client.query(
      `INSERT INTO board_participation(board_id,user_id,basis) VALUES($1,$2,$3)
       ON CONFLICT(board_id,user_id) DO NOTHING`,
      [boardId, userId, basis],
    );
  }

  async getBoardRoles(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<{
      user_id: string;
      role: BoardRole;
    }>(
      `
        SELECT user_id, role FROM board_members WHERE board_id = $1
      `,
      [boardId],
    );

    return rows;
  }

  async getBoardsByUser(
    user: AuthUser,
    role: 'owner' | 'participant',
    limit: number,
    offset: number,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<BoardListRow>(
      `
      WITH participant_boards AS (
        SELECT bc.board_id AS id FROM board_columns bc
        JOIN column_cards cc ON cc.column_id=bc.id WHERE cc.author_id=$1
        UNION
        SELECT bc.board_id AS id FROM card_comments com
        JOIN column_cards cc ON cc.id=com.card_id
        JOIN board_columns bc ON bc.id=cc.column_id WHERE com.author_id=$1
        UNION
        SELECT bc.board_id AS id FROM card_likes cl
        JOIN column_cards cc ON cc.id=cl.card_id
        JOIN board_columns bc ON bc.id=cc.column_id WHERE cl.author_id=$1
      ),
      member_boards AS (
        SELECT
          bm.board_id,
          bm.role
        FROM board_members bm
        WHERE bm.user_id = $1
      ),
      all_related_boards AS (
        SELECT id FROM participant_boards
        UNION
        SELECT board_id FROM member_boards
      ),
      boards_with_role AS (
        SELECT
          b.*,
          owner.id AS owner_id,
          owner.name AS owner_name,
          COUNT(DISTINCT bc.id) AS columns_count,
          COUNT(DISTINCT cc.id) AS cards_count,
          COALESCE(mb.role, 'participant') AS role

        FROM all_related_boards arb
        JOIN boards b ON b.id = arb.id
        LEFT JOIN board_members owner_member
          ON owner_member.board_id = b.id
          AND owner_member.role = 'owner'
        LEFT JOIN users owner
          ON owner.id = owner_member.user_id
        LEFT JOIN member_boards mb
          ON mb.board_id = b.id

        LEFT JOIN board_columns bc ON bc.board_id = b.id
        LEFT JOIN column_cards cc ON cc.column_id = bc.id

        GROUP BY b.id, owner.id, mb.role
      )
      SELECT *
      FROM boards_with_role
      WHERE CASE WHEN role = 'owner' THEN 'owner' ELSE 'participant' END = $2
      ORDER BY created_at DESC
      LIMIT $3 OFFSET $4;
      `,
      [user.sub, role, limit, offset],
    );

    return rows;
  }

  async countBoardsByUser(user: AuthUser, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<{
      role: 'owner' | 'participant';
      total: number;
    }>(
      `
      WITH participant_boards AS (
        SELECT bc.board_id AS id FROM board_columns bc
        JOIN column_cards cc ON cc.column_id=bc.id WHERE cc.author_id=$1
        UNION
        SELECT bc.board_id AS id FROM card_comments com
        JOIN column_cards cc ON cc.id=com.card_id
        JOIN board_columns bc ON bc.id=cc.column_id WHERE com.author_id=$1
        UNION
        SELECT bc.board_id AS id FROM card_likes cl
        JOIN column_cards cc ON cc.id=cl.card_id
        JOIN board_columns bc ON bc.id=cc.column_id WHERE cl.author_id=$1
      ),
      member_boards AS (
        SELECT
          bm.board_id,
          bm.role
        FROM board_members bm
        WHERE bm.user_id = $1
      ),
      all_related_boards AS (
        SELECT id FROM participant_boards
        UNION
        SELECT board_id FROM member_boards
      )
      SELECT
        CASE
          WHEN mb.role = 'owner' THEN 'owner'
          ELSE 'participant'
        END AS role,
        COUNT(*)::int AS total
      FROM all_related_boards arb
      LEFT JOIN member_boards mb
        ON mb.board_id = arb.id
      GROUP BY role;
      `,
      [user.sub],
    );

    return {
      owner: rows.find((r) => r.role === 'owner')?.total ?? 0,
      participant: rows.find((r) => r.role === 'participant')?.total ?? 0,
    };
  }

  async getAllUserBoards(user: AuthUser, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<{ id: string }>(
      `
      SELECT board_id AS id FROM board_members WHERE user_id=$1 AND role='owner'
      UNION
      SELECT col.board_id AS id FROM column_cards c
      JOIN board_columns col ON col.id=c.column_id WHERE c.author_id=$1
      UNION
      SELECT col.board_id AS id FROM card_comments cc
      JOIN column_cards c ON c.id=cc.card_id
      JOIN board_columns col ON col.id=c.column_id WHERE cc.author_id=$1
      UNION
      SELECT col.board_id AS id FROM card_likes cl
      JOIN column_cards c ON c.id=cl.card_id
      JOIN board_columns col ON col.id=c.column_id WHERE cl.author_id=$1
      `,
      [user.sub],
    );

    return rows.map((r) => r.id);
  }

  async deleteBoard(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<BoardRow>(
      `
      DELETE FROM boards WHERE id = $1 RETURNING *
      `,
      [boardId],
    );
    return rows[0];
  }

  async getBoardById(
    boardId: string,
    client?: PoolClient,
  ): Promise<BoardWithTimer | null> {
    const { rows } = await (client ?? this.pool).query<
      BoardRow & { timer?: BoardTimerSnapshot | null }
    >(
      `
      SELECT
        b.*,
        json_build_object(
          'duration_minutes', t.duration_minutes,
          'started_at', t.started_at,
          'is_running', t.is_running
        ) AS timer
      FROM boards b
      LEFT JOIN board_timer t ON t.board_id = b.id
      WHERE b.id = $1
      `,
      [boardId],
    );

    if (!rows[0]) return null;

    const result: BoardWithTimer & { timer?: BoardTimerSnapshot | null } = {
      ...rows[0],
      timers: rows[0].timer ? rows[0].timer : [],
    };
    delete result.timer;
    return result;
  }

  async getBoardPassword(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<
      Pick<BoardRow, 'password_hash'>
    >(`SELECT password_hash FROM boards WHERE id = $1`, [boardId]);
    return rows[0];
  }

  async getCleanupBoardIds(expired: boolean): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      expired
        ? 'SELECT id FROM boards WHERE is_guest AND expires_at < now() ORDER BY id'
        : "SELECT id FROM boards WHERE phase <> 'closed' ORDER BY id",
    );
    return rows.map((row) => row.id);
  }

  async cleanupBoard(
    boardId: string,
    expired: true,
  ): Promise<{ id: string } | null>;
  async cleanupBoard(
    boardId: string,
    expired: false,
  ): Promise<BoardPhaseState | null>;
  async cleanupBoard(boardId: string, expired: boolean) {
    return this.transaction(async (client) => {
      const locked = await client.query(
        'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
        [boardId],
      );
      if (!locked.rowCount) return null;
      if (expired) {
        const removed = await client.query<{ id: string }>(
          'DELETE FROM boards WHERE id=$1 AND is_guest AND expires_at<now() RETURNING id',
          [boardId],
        );
        return removed.rows[0] ?? null;
      }
      const changed = await client.query<BoardPhaseState>(
        `UPDATE boards b SET phase='closed',commit_revision=commit_revision+1 WHERE b.id=$1 AND b.phase<>'closed'
        AND b.last_activity_at<now()-INTERVAL '12 hours'
        RETURNING id,name,phase,max_likes,created_at,is_guest,expires_at,commit_revision`,
        [boardId],
      );
      if (!changed.rowCount) return null;
      const timers = await client.query<BoardTimer>(
        'UPDATE board_timer SET is_running=false,started_at=NULL WHERE board_id=$1 RETURNING duration_minutes,started_at,is_running',
        [boardId],
      );
      return { ...changed.rows[0], timers: timers.rows[0] ?? null };
    });
  }

  async deleteExpiredBoards(): Promise<number> {
    let changed = 0;
    for (const id of await this.getCleanupBoardIds(true))
      if (await this.cleanupBoard(id, true)) changed++;
    return changed;
  }

  async closeInactiveBoards(): Promise<number> {
    let changed = 0;
    for (const id of await this.getCleanupBoardIds(false))
      if (await this.cleanupBoard(id, false)) changed++;
    return changed;
  }

  async roleSet(
    boardId: string,
    userId: string,
    role: BoardRole,
    boardType: string,
    client?: PoolClient,
  ): Promise<{ user_id: string; role: BoardRole }> {
    if (!client)
      return this.withBoardTransaction(boardId, ({ client }) =>
        this.roleSet(boardId, userId, role, boardType, client),
      );
    const ownerCheck = await client.query(
      `
      SELECT 1
      FROM board_members
      WHERE board_id = $1 AND user_id = $2 AND role = 'owner'
      `,
      [boardId, userId],
    );

    if ((ownerCheck.rowCount ?? 0) > 0) {
      throw new Error('ROLE_OWNER_IMMUTABLE');
    }
    if (boardType === 'public') {
      if (role === 'participant') {
        await client.query(
          `
          DELETE FROM board_members
          WHERE board_id = $1 AND user_id = $2
          `,
          [boardId, userId],
        );
        return { user_id: userId, role: 'participant' };
      }
      await client.query(
        `
        INSERT INTO board_members (board_id, user_id, role)
        VALUES ($1, $2, $3)
        ON CONFLICT (board_id, user_id)
        DO UPDATE SET role = EXCLUDED.role
        `,
        [boardId, userId, role],
      );
      if (role === 'moderator')
        await this.recordParticipation(boardId, userId, 'moderator', client);
      return { user_id: userId, role };
    }
    if (boardType === 'protected') {
      await client.query(
        `
        INSERT INTO board_members (board_id, user_id, role)
        VALUES ($1, $2, $3)
        ON CONFLICT (board_id, user_id)
        DO UPDATE SET role = EXCLUDED.role
        `,
        [boardId, userId, role],
      );
      if (role === 'moderator')
        await this.recordParticipation(boardId, userId, 'moderator', client);
      return { user_id: userId, role };
    }

    throw new Error('BOARD_INVALID_TYPE');
  }

  async roleGet(boardId: string, userId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<{ role: BoardRole }>(
      `
      SELECT role
      FROM board_members
      WHERE board_id = $1 AND user_id = $2
      `,
      [boardId, userId],
    );
    return rows[0];
  }

  async getUserLikesCount(
    boardId: string,
    user: AuthUser,
    client?: PoolClient,
  ) {
    const { rows } = await (client ?? this.pool).query<{ count: string }>(
      `
      SELECT COUNT(*)
        FROM card_likes cl
        JOIN column_cards cc ON cc.id = cl.card_id
        JOIN board_columns bc ON bc.id = cc.column_id
        WHERE bc.board_id = $1
          AND cl.author_id = $2;
      `,
      [boardId, user.sub],
    );
    return rows[0];
  }

  async setLikesLimit(boardId: string, limit: number, client?: PoolClient) {
    const value = limit > 0 ? limit : null;
    const { rows } = await (client ?? this.pool).query<
      Pick<BoardRow, 'id' | 'max_likes'>
    >(
      `
      UPDATE boards
      SET max_likes = $2
      WHERE id = $1
      RETURNING id, max_likes
      `,
      [boardId, value],
    );
    return rows[0];
  }

  async changePhase(
    boardId: string,
    phase: RetroPhase,
    expectedPhase?: RetroPhase,
    client?: PoolClient,
  ) {
    const operation = async (client: PoolClient) => {
      // Lock the board before resetting its timer, matching timer:start's lock order.
      // Separate statements also see a first timer inserted while this update waited.
      const { rows } = await client.query<BoardPhaseState>(
        `
          UPDATE boards
          SET phase = $2
          WHERE id = $1 AND ($3::board_phase IS NULL OR phase = $3)
          RETURNING id, name, phase, max_likes, created_at, is_guest, expires_at
        `,
        [boardId, phase, expectedPhase ?? null],
      );
      if (!rows[0]) {
        if (expectedPhase) throw new Error('PHASE_INVALID_TRANSITION');
        return undefined;
      }
      const { rows: timers } = await client.query<BoardTimer>(
        `UPDATE board_timer SET is_running = false, started_at = NULL
         WHERE board_id = $1 RETURNING duration_minutes, started_at, is_running`,
        [boardId],
      );
      return { ...rows[0], timers: timers[0] ?? null };
    };
    return client ? operation(client) : this.transaction(operation);
  }

  async getExpiredTimerIds(): Promise<string[]> {
    const { rows } = await this.pool.query<{
      id: string;
    }>(`SELECT b.id FROM boards b JOIN board_timer t ON t.board_id=b.id
      WHERE b.phase IN ('brainstorm','voting','discussion') AND t.is_running AND t.started_at IS NOT NULL
      AND t.started_at+t.duration_minutes*INTERVAL '1 minute'<=clock_timestamp() ORDER BY b.id LIMIT 100`);
    return rows.map((row) => row.id);
  }

  async getRunningTimerIds(): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      'SELECT board_id AS id FROM board_timer WHERE is_running ORDER BY board_id',
    );
    return rows.map((row) => row.id);
  }

  async advanceExpiredTimers(boardId?: string, shouldAdvance?: () => boolean) {
    return this.transaction(async (client) => {
      // All phase changes and timer starts lock boards before timers. Other workers
      // skip these boards; the next statement rechecks timers after any concurrent stop.
      const { rows: candidates } = await client.query<{ id: string }>(
        `SELECT b.id FROM boards b
         WHERE b.phase IN ('brainstorm', 'voting', 'discussion') AND ($1::uuid IS NULL OR b.id=$1)
           AND EXISTS (
             SELECT 1 FROM board_timer t WHERE t.board_id = b.id
               AND t.is_running AND t.started_at IS NOT NULL
               AND t.started_at + t.duration_minutes * INTERVAL '1 minute' <= clock_timestamp()
           )
         ORDER BY b.id LIMIT 100 FOR UPDATE OF b SKIP LOCKED`,
        [boardId ?? null],
      );
      if (!candidates.length) return [];
      // Runtime grace may expire while the SQL board lock is waiting.
      if (shouldAdvance && !shouldAdvance()) return [];
      const { rows: timers } = await client.query<BoardTimerRow>(
        `UPDATE board_timer SET is_running = false, started_at = NULL
         WHERE board_id = ANY($1::uuid[]) AND is_running AND started_at IS NOT NULL
           AND started_at + duration_minutes * INTERVAL '1 minute' <= clock_timestamp()
         RETURNING board_id, duration_minutes, started_at, is_running`,
        [candidates.map((board) => board.id)],
      );
      if (!timers.length) return [];
      const { rows: boards } = await client.query<BoardPhaseState>(
        `UPDATE boards SET commit_revision=commit_revision+1, phase = CASE phase
           WHEN 'brainstorm' THEN 'voting'::board_phase
           WHEN 'voting' THEN 'discussion'::board_phase
           WHEN 'discussion' THEN 'closed'::board_phase
         END
         WHERE id = ANY($1::uuid[])
         RETURNING id, name, phase, max_likes, created_at, is_guest, expires_at, commit_revision`,
        [timers.map((timer) => timer.board_id)],
      );
      const byBoard = new Map(
        timers.map(({ board_id, ...timer }) => [board_id, timer]),
      );
      return boards.map((board) => ({
        ...board,
        timers: byBoard.get(board.id),
      }));
    });
  }
}
