import { APP_CONFIG, type AppConfig } from '../config/app-config';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import { activeBoardSql } from '../boards/trash/board-lifecycle';
import { COLUMN_COLORS, columnColor } from '../columns/column-colors';
import {
  ActionItemCore,
  ActionItemSourceCard,
  AssigneeLabel,
  Metadata,
  PersonalActionItemCounts,
  PersonalActionItemDashboardQuery,
  PersonalActionItemRow,
  PersonalActionItemQuery,
  PersonalActionItemSectionsQuery,
  PersonalActionItemSectionRow,
} from './types';

const SELECT = `id,source_board_id AS "boardId",source_card_id AS "sourceCardId",title,description,
assignee_id AS "assigneeId",due_date::text AS "dueDate",status,version::text,
to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "updatedAt"`;
export const ACCESSIBLE = `(NULLIF(b.password_hash,'') IS NULL OR EXISTS(SELECT 1 FROM board_members acl WHERE acl.board_id=b.id AND acl.user_id=$1 AND acl.role IS NOT NULL))`;
@Injectable()
export class ActionItemsRepository {
  readonly timeZone: string;
  constructor(
    @Inject('PG_POOL') private readonly pool: Pool,
    @Optional() @Inject(APP_CONFIG) config?: AppConfig,
  ) {
    this.timeZone = config?.app.displayTimeZone ?? 'UTC';
  }
  async calendar(db: PoolClient) {
    const row = (
      await db.query<{ today: string; todayUtc: string }>(
        `WITH instant AS MATERIALIZED (SELECT clock_timestamp() AS now)
       SELECT (now AT TIME ZONE $1)::date::text AS today,
       (now AT TIME ZONE 'UTC')::date::text AS "todayUtc" FROM instant`,
        [this.timeZone],
      )
    ).rows[0];
    return { ...row, timeZone: this.timeZone };
  }
  async todayUtc(db: PoolClient) {
    return (await this.calendar(db)).todayUtc;
  }
  async today(db: PoolClient) {
    return (await this.calendar(db)).today;
  }
  async list(boardId: string, db?: PoolClient) {
    const budget = await this.counts(boardId, db);
    if (budget.total > 200 || BigInt(budget.bytes) > 524288n)
      throw new Error('ACTION_ITEM_LIMIT');
    return (
      await (db ?? this.pool).query<ActionItemCore>(
        `SELECT ${SELECT} FROM action_items WHERE source_board_id=$1 ORDER BY created_at,id`,
        [boardId],
      )
    ).rows;
  }
  async get(boardId: string, id: string, db: PoolClient) {
    return (
      (
        await db.query<ActionItemCore>(
          `SELECT ${SELECT} FROM action_items WHERE source_board_id=$1 AND id=$2`,
          [boardId, id],
        )
      ).rows[0] ?? null
    );
  }
  async sourceCard(
    item: ActionItemCore,
    db: PoolClient,
  ): Promise<ActionItemSourceCard | null> {
    if (!item.sourceCardId) return null;
    const card = (
      await db.query<{
        id: string;
        text: string;
        columnName: string;
        style: string;
        position: number;
      }>(
        `SELECT c.id,c.text,col.name AS "columnName",col.style,col.position FROM column_cards c
           JOIN board_columns col ON col.id=c.column_id
           WHERE c.id=$1 AND col.board_id=$2`,
        [item.sourceCardId, item.boardId],
      )
    ).rows[0];
    if (!card) return null;
    const color = columnColor(card.style, Math.max(0, card.position));
    return {
      id: card.id,
      text: card.text,
      columnName: card.columnName,
      columnColor: COLUMN_COLORS.find((value) => value === color) ?? null,
    };
  }
  async labels(ids: string[], db: PoolClient) {
    return (
      await db.query<AssigneeLabel>(
        'SELECT id,name,id::text AS discriminator FROM users WHERE id=ANY($1::uuid[])',
        [ids],
      )
    ).rows;
  }
  async candidates(boardId: string, db: PoolClient) {
    return (
      await db.query<AssigneeLabel>(
        `WITH known AS (SELECT user_id FROM board_admissions WHERE board_id=$1 UNION SELECT user_id FROM board_members WHERE board_id=$1 AND role IS NOT NULL)
      SELECT u.id,u.name,u.id::text AS discriminator FROM known k JOIN users u ON u.id=k.user_id JOIN boards b ON b.id=$1
      WHERE NULLIF(b.password_hash,'') IS NULL OR EXISTS(SELECT 1 FROM board_members m WHERE m.board_id=b.id AND m.user_id=u.id AND m.role IS NOT NULL) ORDER BY u.name,u.id`,
        [boardId],
      )
    ).rows;
  }
  async counts(boardId: string, db?: PoolClient) {
    return (
      await (db ?? this.pool).query<{
        total: number;
        open: number;
        done: number;
        bytes: string;
      }>(
        `SELECT count(*)::int AS total,count(*) FILTER(WHERE status IN ('open','in_progress'))::int AS open,count(*) FILTER(WHERE status='done')::int AS done,COALESCE(sum(octet_length(title)::bigint+octet_length(description)),0)::text AS bytes FROM action_items WHERE source_board_id=$1`,
        [boardId],
      )
    ).rows[0];
  }
  async create(
    boardId: string,
    sourceCardId: string | null,
    fields: Metadata,
    db: PoolClient,
  ) {
    const { rows } = await db.query<ActionItemCore>(
      `INSERT INTO action_items(source_board_id,source_card_id,title,description,assignee_id,due_date) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${SELECT}`,
      [
        boardId,
        sourceCardId,
        fields.title,
        fields.description,
        fields.assigneeId,
        fields.dueDate,
      ],
    );
    return rows[0];
  }
  async update(
    item: ActionItemCore,
    fields: Metadata & { status: string },
    db: PoolClient,
  ) {
    return (
      await db.query<ActionItemCore>(
        `UPDATE action_items SET title=$3,description=$4,assignee_id=$5,due_date=$6,
         cancelled_at=CASE WHEN $7='cancelled' THEN CASE WHEN status='cancelled' THEN cancelled_at ELSE clock_timestamp() END ELSE NULL END,
         status=$7,version=version+1,updated_at=clock_timestamp() WHERE source_board_id=$1 AND id=$2 RETURNING ${SELECT}`,
        [
          item.boardId,
          item.id,
          fields.title,
          fields.description,
          fields.assigneeId,
          fields.dueDate,
          fields.status,
        ],
      )
    ).rows[0];
  }
  async delete(boardId: string, id: string, db: PoolClient) {
    await db.query(
      'DELETE FROM action_items WHERE source_board_id=$1 AND id=$2',
      [boardId, id],
    );
  }
  async expiredCancelled() {
    return (
      await this.pool.query<{ id: string; boardId: string }>(
        `SELECT id,source_board_id AS "boardId" FROM action_items
       WHERE EXISTS(SELECT 1 FROM boards b WHERE b.id=source_board_id AND ${activeBoardSql()}) AND status='cancelled' AND cancelled_at<=clock_timestamp()-interval '168 hours'
       ORDER BY cancelled_at,source_board_id,id LIMIT 100`,
      )
    ).rows;
  }
  async purgeCancelled(boardId: string, ids: string[], db: PoolClient) {
    return (
      await db.query<{ id: string; boardId: string }>(
        `DELETE FROM action_items WHERE source_board_id=$1 AND id=ANY($2::uuid[])
       AND EXISTS(SELECT 1 FROM boards b WHERE b.id=source_board_id AND ${activeBoardSql()}) AND status='cancelled' AND cancelled_at<=clock_timestamp()-interval '168 hours'
       RETURNING id,source_board_id AS "boardId"`,
        [boardId, ids],
      )
    ).rows;
  }
  async detach(boardId: string, cardId: string, db: PoolClient) {
    return (
      await db.query<ActionItemCore>(
        `UPDATE action_items SET source_card_id=NULL,version=version+1,updated_at=clock_timestamp() WHERE source_board_id=$1 AND source_card_id=$2 RETURNING ${SELECT}`,
        [boardId, cardId],
      )
    ).rows;
  }
  async personal(
    sub: string,
    query: PersonalActionItemQuery | PersonalActionItemDashboardQuery,
    db: PoolClient,
  ) {
    // One SQL snapshot owns ACL, totals, normalized page and rows.
    const dashboard = 'view' in query;
    const order = (alias: string) => {
      const priority = dashboard ? '' : `${alias}.overdue DESC,`;
      const deadline =
        query.sort === 'deadline' ? `${alias}.due_date ASC NULLS LAST,` : '';
      return `${priority}${deadline}${alias}.board_created_at DESC,${alias}.source_board_id DESC,${alias}.created_at DESC,${alias}.id DESC`;
    };
    return (
      await db.query<{
        total: number;
        page: number;
        pages: number;
        items: PersonalActionItemRow[];
        today_utc: string;
        today: string;
        counts?: PersonalActionItemCounts;
      }>(
        `WITH utc AS MATERIALIZED (SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date AS utc_today, (statement_timestamp() AT TIME ZONE $4)::date AS today),
      accessible AS ${dashboard ? 'MATERIALIZED' : 'NOT MATERIALIZED'} (
      SELECT a.*,a.version::text AS wire_version,b.name AS board_name,b.phase AS board_phase,b.lifecycle_generation::text AS board_lifecycle_generation,b.anonymous AS board_anonymous,b.is_guest,
      to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS board_created_at,
      COALESCE(a.status IN ('open','in_progress') AND a.due_date<utc.today,false) AS overdue,
      COALESCE((SELECT role::text FROM board_members m WHERE m.board_id=b.id AND m.user_id=$1),'participant') AS viewer_role,
      u.name AS assignee_name FROM action_items a JOIN boards b ON b.id=a.source_board_id LEFT JOIN users u ON u.id=a.assignee_id CROSS JOIN utc
      WHERE ${activeBoardSql()} AND a.assignee_id=$1 AND ${ACCESSIBLE}),
      visible AS MATERIALIZED (
      SELECT * FROM accessible
      WHERE $3='all' OR ($3='unfinished' AND status IN ('open','in_progress'))
        OR ($3='overdue' AND overdue) OR status::text=$3),
      paging AS (SELECT count(*)::int AS total,GREATEST(1,ceil(count(*)/20.0)::int) AS pages FROM visible),
      p AS (SELECT *,LEAST($2::int,pages) AS page FROM paging)
      SELECT p.*,(SELECT utc_today::text FROM utc) AS today_utc,(SELECT today::text FROM utc) AS today,
      ${
        dashboard
          ? `(SELECT json_build_object(
        'all',count(*),
        'open',count(*) FILTER (WHERE status='open'),
        'in_progress',count(*) FILTER (WHERE status='in_progress'),
        'done',count(*) FILTER (WHERE status='done'),
        'overdue',count(*) FILTER (WHERE overdue),
        'cancelled',count(*) FILTER (WHERE status='cancelled')
      ) FROM accessible) AS counts,`
          : ''
      }
      COALESCE((SELECT json_agg(to_jsonb(r) || jsonb_build_object(
        'created_at',to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'updated_at',to_char(r.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'cancelled_at',to_char(r.cancelled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
        ORDER BY ${order('r')}) FROM (SELECT * FROM visible v ORDER BY ${order('v')} LIMIT 20 OFFSET ((SELECT page FROM p)-1)*20) r),'[]'::json) AS items FROM p`,
        [sub, query.page, query.filter, this.timeZone],
      )
    ).rows[0];
  }

  async personalSections(
    sub: string,
    query: PersonalActionItemSectionsQuery,
    db: PoolClient,
  ) {
    const order = (alias: string) =>
      `CASE WHEN p.section='overdue' OR $5::text='deadline' THEN ${alias}.due_date END ASC NULLS LAST,${alias}.board_created_at DESC,${alias}.source_board_id DESC,${alias}.created_at DESC,${alias}.id DESC`;
    return (
      await db.query<PersonalActionItemSectionRow>(
        `WITH utc AS MATERIALIZED (SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date AS utc_today, (statement_timestamp() AT TIME ZONE $6)::date AS today),
      accessible AS MATERIALIZED (
        SELECT a.*,a.version::text AS wire_version,b.name AS board_name,b.phase AS board_phase,b.lifecycle_generation::text AS board_lifecycle_generation,b.anonymous AS board_anonymous,b.is_guest,
          to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS board_created_at,
          COALESCE(a.status IN ('open','in_progress') AND a.due_date<utc.today,false) AS overdue,
          COALESCE((SELECT role::text FROM board_members m WHERE m.board_id=b.id AND m.user_id=$1),'participant') AS viewer_role,
          u.name AS assignee_name
        FROM action_items a JOIN boards b ON b.id=a.source_board_id
        LEFT JOIN users u ON u.id=a.assignee_id CROSS JOIN utc
        WHERE ${activeBoardSql()} AND a.assignee_id=$1 AND ${ACCESSIBLE}),
      visible AS MATERIALIZED (
        SELECT *,CASE WHEN overdue THEN 'overdue' ELSE 'tasks' END AS section FROM accessible
        WHERE overdue OR $4::text='all' OR ($4='unfinished' AND status IN ('open','in_progress')) OR status::text=$4),
      totals AS (
        SELECT g.section,count(v.id)::int AS total,GREATEST(1,ceil(count(v.id)/20.0)::int) AS pages
        FROM (VALUES('overdue'),('tasks')) g(section)
        LEFT JOIN visible v ON v.section=g.section GROUP BY g.section),
      paging AS (
        SELECT *,LEAST(CASE WHEN section='overdue' THEN $2::int ELSE $3::int END,pages) AS page FROM totals)
      SELECT p.*,(SELECT utc_today::text FROM utc) AS today_utc,(SELECT today::text FROM utc) AS today,
        (SELECT count(*)::int FROM accessible WHERE status IN ('open','in_progress')) AS active_total,
        COALESCE((SELECT json_agg(to_jsonb(r) || jsonb_build_object(
          'created_at',to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'updated_at',to_char(r.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
          'cancelled_at',to_char(r.cancelled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
          ORDER BY ${order('r')}) FROM (
          SELECT * FROM visible v WHERE v.section=p.section ORDER BY ${order('v')}
          LIMIT 20 OFFSET (p.page-1)*20
        ) r),'[]'::json) AS items FROM paging p ORDER BY p.section`,
        [
          sub,
          query.overduePage,
          query.tasksPage,
          query.tasksFilter,
          query.sort,
          this.timeZone,
        ],
      )
    ).rows;
  }
}
