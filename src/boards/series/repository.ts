import { APP_CONFIG, type AppConfig } from '../../config/app-config';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { BoardRow } from '../boards.types';
import type { BoardRole } from '../boards.policy';
import type { MySeriesEntry, SeriesSummary } from './types';
import type { ActionItemCore } from '../../action-items/types';
import { ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL } from '../../ai-analytics/report-availability';
import {
  activeBoardSql,
  assertGuestBoardUnexpired,
} from '../trash/board-lifecycle';

const ACL = `(NULLIF(b.password_hash,'') IS NULL OR m.role IS NOT NULL)`;
const ANCHOR = `anchor AS MATERIALIZED (
 SELECT b.*,COALESCE(m.role::text,CASE WHEN NULLIF(b.password_hash,'') IS NULL THEN 'participant' END) AS viewer_role
 FROM boards b LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=$1
 WHERE b.id=$2 AND ${activeBoardSql()}
), allowed AS MATERIALIZED(SELECT * FROM anchor WHERE viewer_role IS NOT NULL)`;
export type SeriesReadRow = {
  found: boolean;
  accessible: boolean;
  lifecycleGeneration?: string;
  series: SeriesSummary | null;
  total: number;
  pages: number;
  page: number;
  items: Record<string, unknown>[];
  todayUtc: string;
  today: string;
  timeZone: string;
};
@Injectable()
export class SeriesRepository {
  readonly timeZone: string;
  constructor(@Optional() @Inject(APP_CONFIG) config?: AppConfig) {
    this.timeZone = config?.app.displayTimeZone ?? 'UTC';
  }
  async mine(db: PoolClient, sub: string, includeAnalytics = false) {
    // The catalog uses the same registered participation and current access as
    // analytics. Once admitted, the history ACL defines the visible meetings
    // and their dates for sorting.
    const { rows } = await db.query<MySeriesEntry>(
      `WITH anchors AS (
         SELECT DISTINCT ON (b.series_id) b.series_id, b.id, b.created_at
         FROM board_members m JOIN boards b ON b.id=m.board_id
         WHERE m.user_id=$1 AND m.qualified_at IS NOT NULL
           AND b.series_id IS NOT NULL AND NOT b.is_guest
           AND ${activeBoardSql()} AND ${ACL}
         ORDER BY b.series_id, b.created_at DESC, b.id DESC
       )
       SELECT s.id, s.name, a.id AS "boardId",
         (count(*) FILTER (WHERE ${ACL}))::int AS "accessibleMeetingCount",
         bool_and(m.role IS NOT DISTINCT FROM 'owner' AND NOT EXISTS (
           SELECT 1 FROM board_members other_owner
           WHERE other_owner.board_id=b.id AND other_owner.role='owner'
             AND other_owner.user_id<>$1
         )) AS "isOwner"${
           includeAnalytics
             ? `,
         EXISTS (SELECT 1 FROM retro_analytics.reports r
           WHERE r.series_id=s.id AND ${ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL}
         ) AS "analyticsReportAvailable",
         (SELECT CASE state
            WHEN 'queued' THEN 'queued'
            WHEN 'running' THEN 'running'
            WHEN 'failed' THEN 'failed'
            WHEN 'expired' THEN 'failed'
          END
          FROM retro_analytics.jobs
          WHERE series_id=s.id AND owner_id=$1
          ORDER BY created_at DESC,id DESC LIMIT 1
         ) AS "analyticsJobStatus"`
             : ''
         }
       FROM anchors a
       JOIN retro_series s ON s.id=a.series_id
       JOIN boards b ON b.series_id=s.id AND NOT b.is_guest AND ${activeBoardSql()}
       LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=$1
       GROUP BY s.id, a.id, a.created_at
       ORDER BY max(b.created_at) FILTER (WHERE b.phase='closed' AND ${ACL}) DESC NULLS LAST,
         CASE WHEN NOT bool_or(b.phase='closed' AND ${ACL})
           THEN max(b.created_at) FILTER (WHERE ${ACL}) END DESC NULLS LAST,
         s.id`,
      [sub],
    );
    return rows;
  }
  async lock(db: PoolClient, seriesId: string) {
    const { rows } = await db.query<SeriesSummary>(
      'SELECT id,name FROM retro_series WHERE id=$1 FOR UPDATE',
      [seriesId],
    );
    return rows[0];
  }
  async lockOwnedMeetings(db: PoolClient, seriesId: string, userId: string) {
    // The series lock guards the active set. Lifecycle writers acquire the
    // board lock first, so lock only the owner memberships here.
    const { rows } = await db.query<{ id: string; owners: string[] }>(
      `SELECT b.id, ARRAY(
         SELECT m.user_id FROM board_members m
         WHERE m.board_id=b.id AND m.role='owner'
         ORDER BY m.user_id FOR SHARE
       ) AS owners
       FROM boards b
       WHERE b.series_id=$1 AND NOT b.is_guest AND ${activeBoardSql()}
       ORDER BY b.id`,
      [seriesId],
    );
    if (!rows.length) throw new Error('SERIES_NOT_FOUND');
    if (rows.some(({ owners }) => owners.length !== 1 || owners[0] !== userId))
      throw new Error('ACCESS_DENIED');
    return rows.map(({ id }) => id);
  }
  async rename(db: PoolClient, seriesId: string, name: string) {
    const { rows } = await db.query<SeriesSummary>(
      'UPDATE retro_series SET name=$2 WHERE id=$1 RETURNING id,name',
      [seriesId, name],
    );
    return rows[0];
  }
  async slot(db: PoolClient, parentId: string) {
    // Separate statement AFTER series lock, never a subquery of its lock acquisition.
    const node = (
      await db.query<{ continuation_version: string }>(
        'SELECT continuation_version::text FROM retro_series_nodes WHERE id=$1',
        [parentId],
      )
    ).rows[0];
    const state = (
      await db.query<{
        child_id: string | null;
        tail_id: string | null;
        live: boolean;
      }>(
        `WITH RECURSIVE branch AS (
      SELECT id,1 AS depth FROM retro_series_nodes WHERE previous_node_id=$1 AND NOT superseded
      UNION ALL SELECT n.id,p.depth+1 FROM retro_series_nodes n JOIN branch p ON n.previous_node_id=p.id WHERE NOT n.superseded
    ) SELECT (SELECT id FROM retro_series_nodes WHERE previous_node_id=$1 AND NOT superseded) AS child_id,
      (SELECT id FROM branch ORDER BY depth DESC LIMIT 1) AS tail_id,
      EXISTS(SELECT 1 FROM branch p JOIN boards b ON b.id=p.id WHERE ${activeBoardSql()}) AS live`,
        [parentId],
      )
    ).rows[0];
    return {
      version: node?.continuation_version ?? '0',
      childId: state.child_id,
      tailId: state.tail_id ?? parentId,
      live: state.live,
    };
  }
  async board(db: PoolClient, id: string, sub: string, lock = false) {
    // One existing board only; conflict/replay never calls this with lock=true for child.
    const b = (
      await db.query<BoardRow>(
        `SELECT * FROM boards WHERE id=$1 AND trashed_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
        [id],
      )
    ).rows[0];
    if (!b) return null;
    await assertGuestBoardUnexpired(db, b);
    const member = (
      await db.query<{ role: BoardRole }>(
        `SELECT role FROM board_members WHERE board_id=$1 AND user_id=$2 AND role IS NOT NULL`,
        [id, sub],
      )
    ).rows[0];
    return {
      board: b,
      role: member?.role ?? (b.password_hash ? null : ('participant' as const)),
    };
  }
  async disclosure(
    db: PoolClient,
    sub: string,
    parentId: string,
    childId: string,
  ) {
    // All disclosed values and both current ACLs belong to this statement snapshot.
    return (
      (
        await db.query<{ id: string; name: string; series_id: string }>(
          `SELECT b.id,b.name,b.series_id FROM boards b
      LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=$1
      WHERE b.id=$3 AND ${activeBoardSql()} AND ${ACL} AND NOT EXISTS(
        SELECT 1 FROM boards p LEFT JOIN board_members pm ON pm.board_id=p.id AND pm.user_id=$1
        WHERE p.id=$2 AND (NOT ${activeBoardSql('p')} OR (NULLIF(p.password_hash,'') IS NOT NULL AND pm.role IS NULL)))
    `,
          [sub, parentId, childId],
        )
      ).rows[0] ?? null
    );
  }
  async context(db: PoolClient, sub: string, id: string) {
    return (
      await db.query<{
        found: boolean;
        accessible: boolean;
        board: BoardRow | null;
        role: BoardRole | null;
        series: SeriesSummary | null;
        version: string;
        childId: string | null;
        live: boolean;
        existingBoard: { id: string; name: string; url: string } | null;
        columns: { name: string; color: string }[];
      }>(
        `WITH RECURSIVE ${ANCHOR}, branch AS (
      SELECT n.id,1 AS depth FROM retro_series_nodes n JOIN allowed a ON n.previous_node_id=a.id WHERE NOT n.superseded
      UNION ALL SELECT n.id,p.depth+1 FROM retro_series_nodes n JOIN branch p ON n.previous_node_id=p.id WHERE NOT n.superseded
    ), first_live AS MATERIALIZED (
      SELECT b.* FROM branch p JOIN boards b ON b.id=p.id WHERE ${activeBoardSql()} ORDER BY p.depth LIMIT 1
    ) SELECT EXISTS(SELECT 1 FROM anchor) AS found,EXISTS(SELECT 1 FROM allowed) AS accessible,(SELECT lifecycle_generation::text FROM allowed) AS "lifecycleGeneration",
      (SELECT to_jsonb(a) || jsonb_build_object(
        'created_at',to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'expires_at',to_char(a.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'last_activity_at',to_char(a.last_activity_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM allowed a) AS board,(SELECT viewer_role FROM allowed) AS role,
      (SELECT json_build_object('id',s.id,'name',s.name) FROM retro_series s JOIN allowed a ON a.series_id=s.id) AS series,
      COALESCE((SELECT continuation_version::text FROM retro_series_nodes n JOIN allowed a ON a.id=n.id),'0') AS version,
      (SELECT n.id FROM retro_series_nodes n JOIN allowed a ON n.previous_node_id=a.id WHERE NOT n.superseded) AS "childId",
      EXISTS(SELECT 1 FROM branch p JOIN boards b ON b.id=p.id WHERE ${activeBoardSql()}) AS live,
      (SELECT json_build_object('id',b.id,'name',b.name,'url','/board/'||b.id) FROM first_live b
        LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=$1 WHERE ${ACL}) AS "existingBoard",
      COALESCE((SELECT json_agg(json_build_object('name',c.name,'color',c.style) ORDER BY c.position,c.id) FROM board_columns c JOIN allowed a ON a.id=c.board_id),'[]'::json) AS columns`,
        [sub, id],
      )
    ).rows[0];
  }
  async history(db: PoolClient, sub: string, id: string, page: number) {
    return (
      await db.query<SeriesReadRow>(
        `WITH RECURSIVE ${ANCHOR}, visible AS MATERIALIZED(
      SELECT b.id,b.name,b.phase,b.created_at,b.anonymous,b.lifecycle_generation FROM allowed a JOIN boards b ON b.series_id=a.series_id
      LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=$1 WHERE ${activeBoardSql()} AND ${ACL}
    ), totals AS(SELECT count(*)::int AS total,GREATEST(1,ceil(count(*)::numeric/8)::int) AS pages FROM visible),
    paging AS(SELECT *,LEAST($3::int,pages) AS page FROM totals)
    SELECT EXISTS(SELECT 1 FROM anchor) AS found,EXISTS(SELECT 1 FROM allowed) AS accessible,(SELECT lifecycle_generation::text FROM allowed) AS "lifecycleGeneration",
      (SELECT json_build_object('id',s.id,'name',s.name) FROM retro_series s JOIN allowed a ON a.series_id=s.id) AS series,p.*,
      COALESCE((SELECT json_agg(json_build_object('id',v.id,'name',v.name,'phase',v.phase,'lifecycleGeneration',v.lifecycle_generation::text,'createdAt',to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'anonymous',v.anonymous) ORDER BY v.created_at DESC,v.id DESC)
      FROM (SELECT * FROM visible ORDER BY created_at DESC,id DESC LIMIT 8 OFFSET ((p.page-1)*8)) v),'[]'::json) AS items FROM paging p`,
        [sub, id, Math.min(page, 2147483647)],
      )
    ).rows[0];
  }
  async inherited(db: PoolClient, sub: string, id: string, page: number) {
    return (
      await db.query<SeriesReadRow>(
        `WITH RECURSIVE ${ANCHOR}, ancestors AS(
      SELECT n.previous_node_id AS id FROM retro_series_nodes n JOIN allowed a ON a.id=n.id WHERE n.previous_node_id IS NOT NULL
      UNION ALL SELECT n.previous_node_id FROM retro_series_nodes n JOIN ancestors a ON n.id=a.id WHERE n.previous_node_id IS NOT NULL
    ), visible AS MATERIALIZED(
      SELECT i.*,i.version::text AS wire_version,b.name AS board_name,b.phase AS board_phase,b.lifecycle_generation::text AS board_lifecycle_generation,b.created_at AS board_created_at,b.anonymous AS board_anonymous,b.is_guest,
       COALESCE(m.role::text,'participant') AS viewer_role,u.name AS assignee_name
      FROM ancestors p JOIN boards b ON b.id=p.id JOIN action_items i ON i.source_board_id=b.id
      LEFT JOIN board_members m ON m.board_id=b.id AND m.user_id=$1 LEFT JOIN users u ON u.id=i.assignee_id
      WHERE ${activeBoardSql()} AND ${ACL} AND i.status IN('open','in_progress')
    ), totals AS(SELECT count(*)::int AS total,GREATEST(1,ceil(count(*)::numeric/20)::int) AS pages FROM visible),
    paging AS(SELECT *,LEAST($3::int,pages) AS page FROM totals)
    SELECT EXISTS(SELECT 1 FROM anchor) AS found,EXISTS(SELECT 1 FROM allowed) AS accessible,(SELECT lifecycle_generation::text FROM allowed) AS "lifecycleGeneration",
      (SELECT json_build_object('id',s.id,'name',s.name) FROM retro_series s JOIN allowed a ON a.series_id=s.id) AS series,
      (statement_timestamp() AT TIME ZONE 'UTC')::date::text AS "todayUtc",(statement_timestamp() AT TIME ZONE $4)::date::text AS today,$4::text AS "timeZone",p.*,
      COALESCE((SELECT json_agg(to_jsonb(v) || jsonb_build_object(
        'board_created_at',to_char(v.board_created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'created_at',to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updated_at',to_char(v.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'cancelled_at',to_char(v.cancelled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
        ORDER BY v.board_created_at DESC,v.source_board_id DESC,v.created_at,v.id) FROM(
        SELECT *,due_date::text AS due_date_wire FROM visible ORDER BY board_created_at DESC,source_board_id DESC,created_at,id LIMIT 20 OFFSET ((p.page-1)*20)
      )v),'[]'::json) AS items FROM paging p`,
        [sub, id, Math.min(page, 2147483647), this.timeZone],
      )
    ).rows[0];
  }
}
// SQL result converted without further DB reads; capabilities use the same ACL snapshot.
export type InheritedRow = {
  board_anonymous: boolean;
  id: string;
  source_board_id: string;
  source_card_id: string | null;
  title: string;
  description: string;
  assignee_id: string | null;
  due_date_wire: string | null;
  status: ActionItemCore['status'];
  wire_version: string;
  created_at: string;
  updated_at: string;
  assignee_name: string | null;
  viewer_role: BoardRole;
  board_name: string;
  board_phase: BoardRow['phase'];
  board_lifecycle_generation?: string;
  board_created_at: string;
  is_guest: boolean;
};
