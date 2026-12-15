import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import type { LifecycleBoard } from './board-lifecycle';

const TRASH_PAGE_SIZE = 5;
const ownedTrashSql = `SELECT b.* FROM boards b JOIN board_members m ON m.board_id=b.id
  WHERE m.user_id=$1 AND m.role='owner' AND b.trashed_at IS NOT NULL AND NOT b.is_guest`;
const snapshotSql = `encode(sha256(convert_to($1::uuid::text || '|' || COALESCE(string_agg(
  id::text || ':' || commit_revision::text || ':' || lifecycle_generation::text, ',' ORDER BY id
), ''), 'UTF8')), 'hex')`;

@Injectable()
export class BoardTrashRepository {
  readonly retentionDays: number;
  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
  ) {
    this.retentionDays = config?.boards.trashRetentionDays ?? 14;
  }
  async lockTrashOwner(db: PoolClient, sub: string) {
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('board-trash-owner:' || $1::uuid::text,0))",
      [sub],
    );
  }
  async lock(db: PoolClient, id: string): Promise<LifecycleBoard | null> {
    return (
      (
        await db.query<LifecycleBoard>(
          'SELECT * FROM boards WHERE id=$1 FOR UPDATE',
          [id],
        )
      ).rows[0] ?? null
    );
  }
  async owner(db: PoolClient, id: string, sub: string): Promise<boolean> {
    return (
      (
        await db.query(
          "SELECT 1 FROM board_members WHERE board_id=$1 AND user_id=$2 AND role='owner'",
          [id, sub],
        )
      ).rowCount === 1
    );
  }
  async lockSeries(db: PoolClient, board: LifecycleBoard): Promise<void> {
    if (board.series_id)
      await db.query('SELECT id FROM retro_series WHERE id=$1 FOR UPDATE', [
        board.series_id,
      ]);
  }
  async lockOwnedTrash(db: PoolClient, sub: string, ids: string[]) {
    const { rows } = await db.query<LifecycleBoard>(
      `SELECT * FROM boards WHERE id=ANY($1::uuid[]) AND trashed_at IS NOT NULL AND NOT is_guest
       ORDER BY id FOR UPDATE`,
      [ids],
    );
    if (rows.length !== ids.length)
      throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');
    const { rowCount } = await db.query(
      `SELECT board_id FROM board_members WHERE board_id=ANY($1::uuid[]) AND user_id=$2 AND role='owner'
       ORDER BY board_id FOR SHARE`,
      [ids, sub],
    );
    if (rowCount !== ids.length)
      throw new Error('BOARD_DELETE_CONFIRMATION_CHANGED');
    return rows;
  }
  async lockTrashSeries(db: PoolClient, boards: LifecycleBoard[]) {
    const ids = boards.flatMap(({ series_id }) =>
      series_id ? [series_id] : [],
    );
    if (ids.length)
      await db.query(
        'SELECT id FROM retro_series WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [ids],
      );
  }
  async snapshot(db: PoolClient, sub: string) {
    const { rows } = await db.query<{ snapshot: string; ids: string[] }>(
      `SELECT ${snapshotSql} AS snapshot, COALESCE(array_agg(id ORDER BY id), '{}'::uuid[]) AS ids
       FROM (${ownedTrashSql}) visible`,
      [sub],
    );
    return rows[0];
  }
  async list(db: PoolClient, sub: string, requestedPage: number) {
    const row = (
      await db.query<{
        total: number;
        pages: number;
        page: number;
        snapshot: string;
        items: {
          id: string;
          name: string;
          phase: string;
          trashedAt: string;
          purgeAfter: string;
          revision: string;
          lifecycleGeneration: string;
          canRestore: boolean;
        }[];
      }>(
        `WITH visible AS MATERIALIZED (${ownedTrashSql}), totals AS (
        SELECT count(*)::int AS total,GREATEST(1,ceil(count(*)::numeric/$3::int)::int) AS pages,${snapshotSql} AS snapshot
        FROM visible
      ),
      paging AS (SELECT *,LEAST($2::int,pages) AS page FROM totals)
      SELECT p.*,COALESCE((SELECT json_agg(json_build_object(
        'id',v.id,'name',v.name,'phase',v.phase,'trashedAt',to_char(v.trashed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'purgeAfter',to_char(v.trash_purge_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'revision',v.commit_revision::text,'lifecycleGeneration',v.lifecycle_generation::text,
        'canRestore',v.trash_purge_at>statement_timestamp()) ORDER BY v.trashed_at DESC,v.id DESC)
        FROM (SELECT * FROM visible ORDER BY trashed_at DESC,id DESC LIMIT $3::int OFFSET (p.page-1)*$3::int) v),'[]'::json) AS items FROM paging p`,
        [sub, Math.min(requestedPage, 2147483647), TRASH_PAGE_SIZE],
      )
    ).rows[0];
    return {
      items: row.items,
      pagination: { total: row.total, pages: row.pages, page: row.page },
      snapshot: row.snapshot,
    };
  }
  /** Caller owns session, current owner/phase/AI guards, board then series locks. */
  async markTrashed(
    db: PoolClient,
    board: LifecycleBoard,
    actor: string,
  ): Promise<LifecycleBoard> {
    if (board.is_guest || board.trashed_at !== null)
      throw new Error('BOARD_NOT_FOUND');
    const row = (
      await db.query<LifecycleBoard>(
        `WITH stamp AS (SELECT statement_timestamp() AS at)
      UPDATE boards SET trashed_at=stamp.at,trash_purge_at=stamp.at+$4::int*interval '24 hours',trashed_by=$2,
        lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1
      FROM stamp WHERE id=$1 AND trashed_at IS NULL AND lifecycle_generation=$3 AND NOT is_guest RETURNING boards.*`,
        [board.id, actor, board.lifecycle_generation, this.retentionDays],
      )
    ).rows[0];
    if (!row) throw new Error('BOARD_LIFECYCLE_STALE');
    await db.query(
      'UPDATE board_timer SET is_running=false,started_at=NULL WHERE board_id=$1',
      [board.id],
    );
    if (board.series_id)
      await db.query('SELECT retro_series_touch_ancestors($1)', [board.id]);
    return row;
  }
  async restore(
    db: PoolClient,
    board: LifecycleBoard,
  ): Promise<LifecycleBoard> {
    if (board.trashed_at === null) throw new Error('BOARD_NOT_TRASHED');
    const row = (
      await db.query<LifecycleBoard>(
        `UPDATE boards SET trashed_at=NULL,trash_purge_at=NULL,trashed_by=NULL,
      lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1
      WHERE id=$1 AND trashed_at IS NOT NULL AND lifecycle_generation=$2 AND trash_purge_at>statement_timestamp() RETURNING *`,
        [board.id, board.lifecycle_generation],
      )
    ).rows[0];
    if (!row) throw new Error('BOARD_TRASH_EXPIRED');
    await db.query(
      'UPDATE board_timer SET is_running=false,started_at=NULL WHERE board_id=$1',
      [board.id],
    );
    if (board.series_id)
      await db.query('SELECT retro_series_touch_ancestors($1)', [board.id]);
    return row;
  }
  async purge(
    db: PoolClient,
    board: LifecycleBoard,
    expiredOnly = false,
  ): Promise<boolean> {
    return (
      (
        await db.query(
          `DELETE FROM boards WHERE id=$1 AND trashed_at IS NOT NULL AND NOT is_guest
      AND lifecycle_generation=$2 AND (NOT $3::boolean OR trash_purge_at<=statement_timestamp())`,
          [board.id, board.lifecycle_generation, expiredOnly],
        )
      ).rowCount === 1
    );
  }
  async expiredBatch(
    limit = 50,
  ): Promise<{ id: string; generation: string }[]> {
    return (
      await this.pool.query<{ id: string; generation: string }>(
        `SELECT id,lifecycle_generation::text AS generation FROM boards
      WHERE trashed_at IS NOT NULL AND trash_purge_at<=statement_timestamp() AND NOT is_guest
      ORDER BY trash_purge_at,id LIMIT $1`,
        [Math.min(Math.max(1, limit), 100)],
      )
    ).rows;
  }
}
