import {
  activeBoardSql,
  assertActiveBoard,
  assertGuestBoardUnexpired,
  expiredGuestBoardSql,
  guestBoardRemainingMs,
} from './trash/board-lifecycle';
import { summaryListSql, type SummaryListRead } from '../ai-summary/read-model';
import { APP_CONFIG, type AppConfig } from '../config/app-config';
import type {
  BoardRow,
  BoardWithTimer,
  BoardListRow,
  BoardPhaseState,
  BoardTimer,
  BoardTimerSnapshot,
  BoardTimerRow,
} from './boards.types';
import type { MyBoardsQuery } from './my-boards-query';
import type { BoardRole } from './boards.policy';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AuthUser } from '../auth/auth.context';
import { RetroPhase } from './boards.policy';
import { BoardTransaction } from './board-transaction';
import { AiSummaryService } from '../ai-summary/service';
import type { SeriesSummary } from './series/types';

export const MY_BOARDS_PAGE_SIZE = 8;
const MY_BOARDS_UNIFIED_PAGE_SIZE = 12;
type CommitHook = { run: () => void; failed: (error: unknown) => void };

@Injectable()
export class BoardsRepository {
  private readonly commitHooks = new WeakMap<
    PoolClient,
    Map<string, CommitHook>
  >();
  readonly timeZone: string;
  constructor(
    @Inject('PG_POOL') private pool: Pool,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
    @Optional() private readonly aiSummary?: AiSummaryService,
  ) {
    this.timeZone = config?.app.displayTimeZone ?? 'UTC';
  }

  afterCommit(
    client: PoolClient,
    key: string,
    run: () => void,
    failed: (error: unknown) => void,
  ) {
    let hooks = this.commitHooks.get(client);
    if (!hooks)
      this.commitHooks.set(client, (hooks = new Map<string, CommitHook>()));
    hooks.set(key, { run, failed });
  }

  async transaction<T>(
    operation: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let committing = false;
    try {
      await client.query('BEGIN');
      const result = await operation(client);
      committing = true;
      const commit = await client.query('COMMIT');
      committing = false;
      if (commit?.command === 'ROLLBACK')
        throw new Error('TRANSACTION_ROLLED_BACK');
      const hooks = this.commitHooks.get(client);
      this.commitHooks.delete(client);
      for (const hook of hooks?.values() ?? []) {
        try {
          hook.run();
        } catch (error) {
          try {
            hook.failed(error);
          } catch {
            console.warn('[board] Post-commit recovery callback failed');
          }
        }
      }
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
      this.commitHooks.delete(client);
      client.release();
    }
  }

  async withBoardTransaction<T>(
    boardId: string,
    operation: (context: BoardTransaction) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (client) => {
      const board = await this.lockActiveBoard(client, boardId);
      return operation({ client, board });
    });
  }

  async lockActiveBoard(
    client: PoolClient,
    boardId: string,
  ): Promise<BoardRow> {
    const {
      rows: [board],
    } = await client.query<BoardRow>(
      'SELECT * FROM boards WHERE id = $1 FOR UPDATE',
      [boardId],
    );
    assertActiveBoard(board);
    await assertGuestBoardUnexpired(client, board);
    return board;
  }

  async lockBoardOwner(client: PoolClient, boardId: string, userId: string) {
    const { rowCount } = await client.query(
      `SELECT 1 FROM board_members
       WHERE board_id=$1 AND user_id=$2 AND role='owner' FOR SHARE`,
      [boardId, userId],
    );
    if (rowCount !== 1) throw new Error('ACCESS_DENIED');
  }

  async renameBoard(client: PoolClient, boardId: string, name: string) {
    const {
      rows: [board],
    } = await client.query<Pick<BoardRow, 'id' | 'name'>>(
      `UPDATE boards b SET name=$2
       WHERE b.id=$1 AND ${activeBoardSql()} RETURNING b.id,b.name`,
      [boardId, name],
    );
    if (!board) throw new Error('BOARD_NOT_FOUND');
    return board;
  }

  guestBoardRemainingMs(boardId: string) {
    return guestBoardRemainingMs(this.pool, boardId);
  }

  async createBoard(
    name: string,
    is_guest: boolean,
    expires_at: Date | null,
    password_hash: string | null,
    client?: PoolClient,
    visibility: {
      hide_ideas?: boolean;
      hide_votes?: boolean;
      anonymous?: boolean;
    } = {},
  ) {
    const { rows } = await (client ?? this.pool).query<BoardRow>(
      `
      INSERT INTO boards (name, is_guest, expires_at, password_hash,hide_ideas,hide_votes,anonymous) VALUES ($1, $2, $3, $4,$5,$6,$7) RETURNING *
      `,
      [
        name,
        is_guest,
        expires_at,
        password_hash,
        visibility.hide_ideas ?? false,
        visibility.hide_votes ?? false,
        visibility.anonymous ?? false,
      ],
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
        INSERT INTO board_members(board_id, user_id, role,qualified_at,basis) VALUES ($1, $2, $3,clock_timestamp(),'owner') RETURNING *
      `,
      [boardId, user.sub, 'owner'],
    );
    return rows[0];
  }

  async recordParticipation(
    boardId: string,
    userId: string,
    basis: 'active_phase' | 'owner' | 'moderator',
    client: PoolClient,
  ) {
    await client.query(
      `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
       SELECT $1,$2,NULL,clock_timestamp(),$3
       WHERE EXISTS(SELECT 1 FROM boards b WHERE b.id=$1 AND ${activeBoardSql()})
         AND NOT EXISTS(SELECT 1 FROM board_members WHERE board_id=$1 AND user_id=$2 AND qualified_at IS NOT NULL)
       ON CONFLICT(board_id,user_id) DO UPDATE SET qualified_at=EXCLUDED.qualified_at,basis=EXCLUDED.basis
       WHERE board_members.qualified_at IS NULL`,
      [boardId, userId, basis],
    );
  }

  async getBoardRoles(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<{
      user_id: string;
      role: BoardRole;
    }>(
      `
        SELECT user_id, role FROM board_members WHERE board_id = $1 AND role IS NOT NULL
      `,
      [boardId],
    );

    return rows;
  }

  async qualifyOnlineParticipants(
    boardId: string,
    candidates: { userId: string; sessionId: string; admissionId: string }[],
    client: PoolClient,
  ) {
    if (!candidates.length) return;
    await client.query(
      `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
      SELECT b.id,p.user_id,NULL,clock_timestamp(),'active_phase'
      FROM unnest($2::uuid[],$3::text[],$4::uuid[]) AS p(user_id,session_id,admission_id)
      JOIN boards b ON b.id=$1 AND ${activeBoardSql()} AND b.phase IN ('brainstorm','voting','discussion')
      JOIN auth_sessions s ON s.id=p.session_id AND s.user_id=p.user_id
      JOIN board_admissions a ON a.board_id=b.id AND a.user_id=p.user_id AND a.admission_id=p.admission_id
      LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=p.user_id
      WHERE s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
        AND (NULLIF(b.password_hash,'') IS NULL OR m.role IS NOT NULL)
        AND m.qualified_at IS NULL
      ON CONFLICT(board_id,user_id) DO UPDATE SET qualified_at=EXCLUDED.qualified_at,basis=EXCLUDED.basis
      WHERE board_members.qualified_at IS NULL`,
      [
        boardId,
        candidates.map((c) => c.userId),
        candidates.map((c) => c.sessionId),
        candidates.map((c) => c.admissionId),
      ],
    );
  }

  async getBoardsByUser(
    user: AuthUser,
    role: 'owner' | 'participant',
    limit: number,
    offset: number,
    client?: PoolClient,
  ) {
    return (
      await (client ?? this.pool).query<BoardListRow>(
        `WITH page AS (
        SELECT b.*,COALESCE(m.role::text,'participant') AS role
        FROM board_members m JOIN boards b ON b.id=m.board_id
        WHERE ${activeBoardSql()} AND m.user_id=$1 AND m.qualified_at IS NOT NULL
          AND (NULLIF(b.password_hash,'') IS NULL OR m.role IS NOT NULL)
          AND CASE WHEN m.role='owner' THEN 'owner' ELSE 'participant' END=$2
        ORDER BY b.created_at DESC,b.id DESC LIMIT $3 OFFSET $4
      ) SELECT page.*,u.id AS owner_id,u.name AS owner_name,
        (SELECT count(*)::text FROM board_columns c WHERE c.board_id=page.id) AS columns_count,
        (SELECT count(*)::text FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE col.board_id=page.id) AS cards_count,
        (SELECT count(*)::text FROM board_members members WHERE members.board_id=page.id) AS members_count
      FROM page LEFT JOIN board_members owner ON owner.board_id=page.id AND owner.role='owner'
      LEFT JOIN users u ON u.id=owner.user_id ORDER BY page.created_at DESC,page.id DESC`,
        [user.sub, role, limit, offset],
      )
    ).rows;
  }

  async myBoards(
    user: AuthUser,
    ownerPage: number,
    participantPage: number,
    filter: string,
    db: PoolClient,
    query: MyBoardsQuery = {},
    timeZone = this.timeZone,
  ) {
    const direction = query.sort === 'oldest' ? 'ASC' : 'DESC';
    return (
      await db.query<{
        series_options: import('./series/types').SeriesSummary[];
        group_role: 'all' | 'owner' | 'participant';
        total: number;
        pages: number;
        page: number;
        boards: (BoardListRow & { ai_summary: SummaryListRead })[];
      }>(
        `WITH related AS (
      SELECT board_id FROM board_members WHERE user_id=$1 AND qualified_at IS NOT NULL),
      counts AS (SELECT a.source_board_id,count(*)::int AS total,count(*) FILTER(WHERE a.status IN ('open','in_progress'))::int AS open,count(*) FILTER(WHERE a.status='done')::int AS done FROM action_items a JOIN related r ON r.board_id=a.source_board_id GROUP BY a.source_board_id),
      accessible AS MATERIALIZED (SELECT b.*,CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id',s.id,'name',s.name) END AS series,COALESCE(m.role::text,'participant') AS role,u.id AS owner_id,u.name AS owner_name,
        COALESCE(a.total,0) AS "actionItemsTotal",COALESCE(a.open,0) AS "actionItemsOpen",COALESCE(a.done,0) AS "actionItemsDone",
        CASE WHEN m.role='owner' THEN 'owner' ELSE 'participant' END AS group_role
        FROM related r JOIN boards b ON b.id=r.board_id LEFT JOIN retro_series s ON s.id=b.series_id LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=$1
        LEFT JOIN board_members own ON own.board_id=b.id AND own.role='owner' LEFT JOIN users u ON u.id=own.user_id LEFT JOIN counts a ON a.source_board_id=b.id
        WHERE ${activeBoardSql()} AND (NULLIF(b.password_hash,'') IS NULL OR m.role IS NOT NULL)),
      visible AS MATERIALIZED (SELECT * FROM accessible WHERE ($4='all' OR ($4='any' AND "actionItemsTotal">0) OR ($4='open' AND "actionItemsOpen">0))
       AND ($6::text IS NULL OR name ILIKE $6 ESCAPE E'\\\\')
       AND ($7::text IS NULL OR created_at>=($7::date::timestamp AT TIME ZONE $14))
       AND ($8::text IS NULL OR created_at<(($8::date+1)::timestamp AT TIME ZONE $14))
       AND ($9::text IS NULL OR ($9='open' AND phase::text<>'closed') OR phase::text=$9)
       AND ($10::text IS NULL OR ($10='none' AND series_id IS NULL) OR series_id::text=$10)
       AND ($13::text IS NULL OR role=$13)
       AND ($15::text IS NULL OR EXISTS(SELECT 1 FROM board_ai_summaries saved WHERE saved.board_id=accessible.id)=($15='any'))),
      totals AS (SELECT g.group_role,count(v.id)::int AS total,GREATEST(1,ceil(count(v.id)::numeric/$5::int)::int) AS pages FROM (VALUES('all'),('owner'),('participant')) g(group_role) LEFT JOIN visible v ON g.group_role='all' OR v.group_role=g.group_role
        WHERE CASE WHEN $11::text='all' THEN g.group_role='all' ELSE g.group_role<>'all' END GROUP BY g.group_role),
      paging AS (SELECT *,LEAST(CASE WHEN group_role='all' THEN $12::int WHEN group_role='owner' THEN $2::int ELSE $3::int END,pages) AS page FROM totals)
      SELECT p.*,(SELECT COALESCE(json_agg(o ORDER BY o.name,o.id),'[]'::json) FROM (SELECT DISTINCT s.id,s.name FROM accessible a JOIN retro_series s ON s.id=a.series_id) o) AS series_options,COALESCE((SELECT json_agg(to_jsonb(row) || jsonb_build_object(
          'commit_revision',row.commit_revision::text,
          'created_at',to_char(row.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'expires_at',to_char(row.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'last_activity_at',to_char(row.last_activity_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
          ORDER BY row.created_at ${direction},row.id ${direction}) FROM (
        SELECT selected.*,${summaryListSql('selected.id', 'selected.role')} AS ai_summary,
          (SELECT count(*)::text FROM board_columns c WHERE c.board_id=selected.id) AS columns_count,
          (SELECT count(*)::text FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE col.board_id=selected.id) AS cards_count,
          (SELECT count(*)::text FROM board_members members WHERE members.board_id=selected.id) AS members_count
        FROM (SELECT v.* FROM visible v WHERE p.group_role='all' OR v.group_role=p.group_role ORDER BY created_at ${direction},id ${direction} LIMIT $5::int OFFSET (p.page-1)*$5::int) selected
      ) row),'[]'::json) AS boards FROM paging p ORDER BY CASE WHEN p.group_role='owner' THEN 0 ELSE 1 END`,
        [
          user.sub,
          Math.min(ownerPage, 2147483647),
          Math.min(participantPage, 2147483647),
          filter,
          query.view === 'all'
            ? MY_BOARDS_UNIFIED_PAGE_SIZE
            : MY_BOARDS_PAGE_SIZE,
          query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : null,
          query.createdFrom ?? null,
          query.createdTo ?? null,
          query.phase ?? null,
          query.series ?? null,
          query.view ?? null,
          Math.min(query.page ?? 1, 2147483647),
          query.role ?? null,
          timeZone,
          query.aiSummary ?? null,
        ],
      )
    ).rows;
  }

  async countBoardsByUser(user: AuthUser, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<{
      role: 'owner' | 'participant';
      total: number;
    }>(
      `SELECT CASE WHEN m.role='owner' THEN 'owner' ELSE 'participant' END AS role,count(*)::int AS total
       FROM board_members m JOIN boards b ON b.id=m.board_id
       WHERE ${activeBoardSql()} AND m.user_id=$1 AND m.qualified_at IS NOT NULL
         AND (NULLIF(b.password_hash,'') IS NULL OR m.role IS NOT NULL)
       GROUP BY 1`,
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
      WITH related AS (
        SELECT board_id FROM board_members WHERE user_id=$1 AND role='owner'
        UNION
        SELECT col.board_id FROM column_cards c
        JOIN board_columns col ON col.id=c.column_id WHERE c.author_id=$1
        UNION
        SELECT col.board_id FROM card_comments cc
        JOIN column_cards c ON c.id=cc.card_id
        JOIN board_columns col ON col.id=c.column_id WHERE cc.author_id=$1
        UNION
        SELECT col.board_id FROM card_likes cl
        JOIN column_cards c ON c.id=cl.card_id
        JOIN board_columns col ON col.id=c.column_id WHERE cl.author_id=$1
      ) SELECT b.id FROM related r JOIN boards b ON b.id=r.board_id WHERE ${activeBoardSql()}
      `,
      [user.sub],
    );

    return rows.map((r) => r.id);
  }

  async deleteBoard(
    boardId: string,
    client?: PoolClient,
  ): Promise<BoardRow | undefined> {
    if (this.aiSummary && !client)
      return this.withBoardTransaction(boardId, ({ client }) =>
        this.deleteBoard(boardId, client),
      );
    if (this.aiSummary && client) {
      const board = await this.aiSummary.repo.board(client, boardId);
      if (board) await this.aiSummary.beforeDelete(client, board);
    }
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
        CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id',s.id,'name',s.name) END AS series,
        json_build_object(
          'duration_minutes', t.duration_minutes,
          'started_at', to_char(t.started_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'is_running', t.is_running
        ) AS timer
      FROM boards b
      LEFT JOIN retro_series s ON s.id=b.series_id
      LEFT JOIN board_timer t ON t.board_id = b.id
      WHERE b.id = $1 AND ${activeBoardSql()}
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

  async getSeries(client: PoolClient, seriesId?: string | null) {
    if (!seriesId) return null;
    const { rows } = await client.query<SeriesSummary>(
      'SELECT id,name FROM retro_series WHERE id=$1',
      [seriesId],
    );
    return rows[0] ?? null;
  }

  async getBoardPassword(boardId: string, client?: PoolClient) {
    const { rows } = await (client ?? this.pool).query<
      Pick<BoardRow, 'password_hash'>
    >(
      `SELECT password_hash FROM boards b WHERE id = $1 AND ${activeBoardSql()}`,
      [boardId],
    );
    return rows[0];
  }

  async getCleanupBoardIds(expired: boolean): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      expired
        ? `SELECT id FROM boards b WHERE ${expiredGuestBoardSql()} ORDER BY id`
        : `SELECT id FROM boards b WHERE ${activeBoardSql()} AND phase <> 'closed' ORDER BY id`,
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
    beforeChange?: (context: BoardTransaction) => Promise<void>,
  ): Promise<BoardPhaseState | null>;
  async cleanupBoard(
    boardId: string,
    expired: boolean,
    beforeChange?: (context: BoardTransaction) => Promise<void>,
  ) {
    return this.transaction(async (client) => {
      await client.query("SET LOCAL lock_timeout='2s'");
      const {
        rows: [board],
      } = await client.query<BoardRow>(
        'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
        [boardId],
      );
      if (!board) return null;
      if (expired) {
        const { rows } = await client.query<{ removable: boolean }>(
          `SELECT ${expiredGuestBoardSql()} AS removable FROM boards b WHERE id=$1`,
          [boardId],
        );
        if (!rows[0]?.removable) return null;
        if (this.aiSummary) {
          await this.aiSummary.beforeDelete(client, board);
        }
        const removed = await client.query<{ id: string }>(
          `DELETE FROM boards b WHERE id=$1 AND ${expiredGuestBoardSql()} RETURNING id`,
          [boardId],
        );
        return removed.rows[0] ?? null;
      }
      if (beforeChange) {
        assertActiveBoard(board);
        await assertGuestBoardUnexpired(client, board);
        await beforeChange({ board, client });
      }
      const changed = await client.query<BoardPhaseState>(
        `UPDATE boards b SET phase='closed',hide_ideas=false,hide_votes=false,commit_revision=commit_revision+1 WHERE b.id=$1 AND ${activeBoardSql()} AND b.phase<>'closed'
        AND b.last_activity_at<now()-INTERVAL '12 hours'
        RETURNING id,name,phase,max_likes,created_at,is_guest,expires_at,commit_revision,hide_ideas,hide_votes,anonymous`,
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
          UPDATE board_members SET role=NULL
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
        AND role IS NOT NULL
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

  // Caller holds the board row lock. Keep this a separate statement after the
  // lock wait so READ COMMITTED observes preceding card/like writers.
  async hasVisibilityEntities(
    boardId: string,
    mode: 'ideas' | 'votes',
    client: PoolClient,
  ) {
    const { rows } = await client.query<{ has_entities: boolean }>(
      mode === 'ideas'
        ? `SELECT EXISTS(SELECT 1 FROM board_columns col
           JOIN column_cards c ON c.column_id=col.id
           WHERE col.board_id=$1) AS has_entities`
        : `SELECT EXISTS(SELECT 1 FROM board_columns col
           JOIN column_cards c ON c.column_id=col.id
           JOIN card_likes l ON l.card_id=c.id
           WHERE col.board_id=$1) AS has_entities`,
      [boardId],
    );
    return rows[0].has_entities;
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
      if (this.aiSummary) {
        const board = await this.aiSummary.repo.board(client, boardId);
        if (board) await this.aiSummary.beforePhase(client, board, phase);
      }
      const { rows } = await client.query<BoardPhaseState>(
        `
          UPDATE boards
          SET phase = $2,
            hide_ideas = CASE WHEN $2::board_phase IN ('voting','discussion','closed') THEN false ELSE hide_ideas END,
            hide_votes = CASE WHEN $2::board_phase IN ('discussion','closed') THEN false ELSE hide_votes END
          WHERE id = $1 AND ($3::board_phase IS NULL OR phase = $3)
          RETURNING id, name, phase, max_likes, created_at, is_guest, expires_at,hide_ideas,hide_votes,anonymous,timer_auto_transition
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
      WHERE ${activeBoardSql()} AND b.phase IN ('brainstorm','voting','discussion') AND t.is_running AND t.started_at IS NOT NULL
      AND t.started_at+t.duration_minutes*INTERVAL '1 minute'<=clock_timestamp() ORDER BY b.id LIMIT 100`);
    return rows.map((row) => row.id);
  }

  async getRunningTimerIds(): Promise<string[]> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT t.board_id AS id FROM board_timer t JOIN boards b ON b.id=t.board_id WHERE ${activeBoardSql()} AND t.is_running ORDER BY t.board_id`,
    );
    return rows.map((row) => row.id);
  }

  async advanceExpiredTimers(boardId?: string, shouldAdvance?: () => boolean) {
    return this.transaction(async (client) => {
      // All phase changes and timer starts lock boards before timers. Other workers
      // skip these boards; the next statement rechecks timers after any concurrent stop.
      const { rows: candidates } = await client.query<{ id: string }>(
        `SELECT b.id FROM boards b
         WHERE ${activeBoardSql()} AND b.phase IN ('brainstorm', 'voting', 'discussion') AND ($1::uuid IS NULL OR b.id=$1)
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
        `UPDATE board_timer SET is_running = false
         WHERE board_id = ANY($1::uuid[]) AND is_running AND started_at IS NOT NULL
           AND started_at + duration_minutes * INTERVAL '1 minute' <= clock_timestamp()
           AND EXISTS (SELECT 1 FROM boards b WHERE b.id=board_timer.board_id AND ${activeBoardSql()})
         RETURNING board_id, duration_minutes, started_at, is_running`,
        [candidates.map((board) => board.id)],
      );
      if (!timers.length) return [];
      const { rows: boards } = await client.query<BoardPhaseState>(
        `UPDATE boards SET commit_revision=commit_revision+1,
           hide_ideas=CASE WHEN timer_auto_transition THEN false ELSE hide_ideas END,
           hide_votes=CASE WHEN timer_auto_transition AND phase IN ('voting','discussion') THEN false ELSE hide_votes END,
           phase = CASE WHEN NOT timer_auto_transition THEN phase ELSE CASE phase
           WHEN 'brainstorm' THEN 'voting'::board_phase
           WHEN 'voting' THEN 'discussion'::board_phase
           WHEN 'discussion' THEN 'closed'::board_phase
         END END
         WHERE id = ANY($1::uuid[])
         RETURNING id, name, phase, max_likes, created_at, is_guest, expires_at,hide_ideas,hide_votes,anonymous,timer_auto_transition, commit_revision`,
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
