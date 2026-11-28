import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import type { LifecycleBoard } from './board-lifecycle';

@Injectable()
export class BoardTrashRepository {
  readonly retentionDays: number;
  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
  ) {
    this.retentionDays = config?.boards.trashRetentionDays ?? 14;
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
  async list(db: PoolClient, sub: string, requestedPage: number) {
    const row = (
      await db.query<{
        total: number;
        pages: number;
        page: number;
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
        `WITH visible AS MATERIALIZED (
        SELECT b.* FROM boards b JOIN board_members m ON m.board_id=b.id
        WHERE m.user_id=$1 AND m.role='owner' AND b.trashed_at IS NOT NULL AND NOT b.is_guest
      ), totals AS (SELECT count(*)::int AS total,GREATEST(1,ceil(count(*)/12.0)::int) AS pages FROM visible),
      paging AS (SELECT *,LEAST($2::int,pages) AS page FROM totals)
      SELECT p.*,COALESCE((SELECT json_agg(json_build_object(
        'id',v.id,'name',v.name,'phase',v.phase,'trashedAt',to_char(v.trashed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'purgeAfter',to_char(v.trash_purge_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'revision',v.commit_revision::text,'lifecycleGeneration',v.lifecycle_generation::text,
        'canRestore',v.trash_purge_at>statement_timestamp()) ORDER BY v.trashed_at DESC,v.id DESC)
        FROM (SELECT * FROM visible ORDER BY trashed_at DESC,id DESC LIMIT 12 OFFSET (p.page-1)*12) v),'[]'::json) AS items FROM paging p`,
        [sub, Math.min(requestedPage, 2147483647)],
      )
    ).rows[0];
    return {
      items: row.items,
      pagination: { total: row.total, pages: row.pages, page: row.page },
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
