import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { ActionItemStatus, AssigneeLabel } from '../action-items/types';
import { columnColor } from '../columns/column-colors';
import type { AnalyticsReportTopic, AnalyticsStoredReport } from './jobs';
import {
  ANALYTICS_INCLUDED_CARD_CANDIDATES_SQL,
  analyticsCardVisibleSql,
  type PublishedCardsCursor,
} from './published-cards';
import { AnalyticsReviewError } from './review';

const PAGE_SIZE = 50;

type TaskRow = {
  id: string;
  title: string;
  description: string;
  status: ActionItemStatus;
  assignee: AssigneeLabel | null;
  dueDate: string | null;
  overdue: boolean;
  sourceCard: {
    cardId: string;
    text: string;
    meetingName: string;
    meetingDate: string;
    columnName: string;
    columnStyle: string;
    columnPosition: number;
  };
};

export type TopicTasksRequest = {
  topicKey: string;
  generationId?: string;
  cursor?: PublishedCardsCursor;
  taskId?: string;
  timeZone: string;
};

function projectTask({ sourceCard, ...row }: TaskRow) {
  const { columnStyle, columnPosition, ...card } = sourceCard;
  return {
    ...row,
    sourceCard: {
      ...card,
      columnColor: columnColor(columnStyle, Math.max(0, columnPosition)),
    },
  };
}

export async function readTopicTasks(
  db: Pick<PoolClient, 'query'>,
  {
    seriesId,
    userId,
    sessionId,
    report,
    topicId,
    membership,
    examples,
    request,
  }: {
    seriesId: string;
    userId: string;
    sessionId: string;
    report: AnalyticsStoredReport;
    topicId: string | null;
    membership: string | null;
    examples: AnalyticsReportTopic['sources'];
    request: TopicTasksRequest;
  },
) {
  const { topicKey, cursor, timeZone, taskId } = request;
  const {
    rows: [view],
  } = await db.query<{
    rows: TaskRow[];
    linkedTask: TaskRow | null;
    total: number;
    visibleDigest: string;
    afterVisible: boolean;
    today: string;
  }>(
    `WITH included AS (${ANALYTICS_INCLUDED_CARD_CANDIDATES_SQL}),
     calendar AS (SELECT (statement_timestamp() AT TIME ZONE $7)::date AS today),
     visible AS MATERIALIZED (
       SELECT a.id,k.id AS card_id,c.name AS column_name,c.style AS column_style,
         c.position AS column_position,coalesce(b.name,'') AS meeting_name,
         coalesce(source."createdAt",to_char(b.created_at AT TIME ZONE 'UTC',
           'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) AS meeting_date,
         CASE WHEN u.id IS NOT NULL THEN jsonb_build_object(
           'id',u.id,'name',u.name,'discriminator',u.id) END AS assignee,
         jsonb_build_array(a.id,a.xmin::text,k.xmin::text,c.xmin::text,u.xmin::text,b.name) AS row_version,
         row_number() OVER (ORDER BY b.created_at DESC,b.id DESC,a.created_at DESC,a.id DESC) AS position
       FROM included m
       JOIN public.column_cards k ON k.id=m.card_id
       JOIN public.board_columns c ON c.id=k.column_id
       JOIN public.boards b ON b.id=c.board_id AND b.id=m.board_id AND b.series_id=$1
       JOIN jsonb_to_recordset($4::jsonb) AS source(id uuid,"createdAt" text) ON source.id=b.id
       JOIN public.action_items a ON a.source_card_id=k.id AND a.source_board_id=b.id
       LEFT JOIN public.users u ON u.id=a.assignee_id
       WHERE ${analyticsCardVisibleSql('$5')}
     ), first_page AS (
       SELECT * FROM visible
       WHERE $6::uuid IS NULL OR position>(SELECT position FROM visible WHERE id=$6)
       ORDER BY position LIMIT $9
     ), requested AS (
       SELECT p.*,true AS in_page FROM first_page p
       UNION ALL
       SELECT v.*,false FROM visible v WHERE v.id=$10
         AND NOT EXISTS (SELECT 1 FROM first_page p WHERE p.id=v.id)
     ), projected AS (
       SELECT a.id,a.title,a.description,a.status,p.assignee,a.due_date::text AS "dueDate",
         coalesce(a.status IN ('open','in_progress') AND a.due_date<calendar.today,false) AS overdue,
         jsonb_build_object('cardId',k.id,'text',k.text,'columnName',p.column_name,
           'columnStyle',p.column_style,'columnPosition',p.column_position,
           'meetingName',p.meeting_name,'meetingDate',p.meeting_date) AS "sourceCard",
         p.position,p.in_page
       FROM requested p JOIN public.action_items a ON a.id=p.id
       JOIN public.column_cards k ON k.id=p.card_id CROSS JOIN calendar
     )
     SELECT coalesce((SELECT jsonb_agg(to_jsonb(p)-'position'-'in_page' ORDER BY p.position)
           FROM projected p WHERE in_page),
         '[]'::jsonb) AS rows,
       (SELECT to_jsonb(p)-'position'-'in_page' FROM projected p WHERE p.id=$10) AS "linkedTask",
       count(*)::int AS total,
       encode(sha256(convert_to(coalesce(string_agg(row_version::text,'' ORDER BY position),''),
         'UTF8')),'hex') AS "visibleDigest",
       ($6::uuid IS NULL OR coalesce(bool_or(id=$6),false)) AS "afterVisible",
       (SELECT today::text FROM calendar) AS today
     FROM visible`,
    [
      seriesId,
      membership,
      JSON.stringify(membership ? [] : examples),
      JSON.stringify(report.manifest),
      userId,
      cursor?.after ?? null,
      timeZone,
      topicId,
      PAGE_SIZE + 1,
      taskId ?? null,
    ],
  );
  const generationId = report.generationId;
  const revision = createHash('sha256')
    .update(
      JSON.stringify([
        'tasks',
        sessionId,
        generationId,
        topicKey,
        view.today,
        view.visibleDigest,
      ]),
    )
    .digest('hex');
  if (cursor && (cursor.revision !== revision || !view.afterVisible))
    throw new AnalyticsReviewError('ANALYTICS_REPORT_CHANGED');
  const rows = view.rows.slice(0, PAGE_SIZE).map(projectTask);
  return {
    generationId,
    revision,
    rows,
    nextAfter: view.rows.length > PAGE_SIZE ? rows.at(-1)!.id : null,
    total: view.total,
    ...(taskId && {
      linkedTask: view.linkedTask ? projectTask(view.linkedTask) : null,
    }),
  };
}
