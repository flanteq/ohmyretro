import type { PoolClient } from 'pg';
import { activeBoardSql } from '../boards/trash/board-lifecycle';
import { columnColor } from '../columns/column-colors';
import type { AnalyticsReportTopic, AnalyticsStoredReport } from './jobs';

const PAGE_SIZE = 50;

type Source = AnalyticsReportTopic['sources'];
type Query = Pick<PoolClient, 'query'>;

type VisibleCard = {
  boardId: string | null;
  cardId: string;
  order: number | null;
  text: string | null;
  columnName: string | null;
  columnStyle: string | null;
  columnPosition: number | null;
  createdAt: string | null;
  meetingName: string | null;
  meetingDate: string | null;
  excluded: boolean;
  linkedTaskId?: string;
};

type VisiblePage = {
  cards: VisibleCard[];
  visibleDigest: string;
  afterVisible: boolean;
};

type CombinedCardsOptions = {
  topicId: string | null;
  includeExcluded: boolean;
};

export type PublishedCardsCursor = { after: string; revision: string };

export function combinedCard({
  cardId,
  order,
  text,
  columnName,
  columnStyle,
  columnPosition,
  createdAt,
  meetingName,
  meetingDate,
  excluded,
  linkedTaskId,
}: VisibleCard) {
  return {
    cardId,
    order,
    text,
    columnName,
    createdAt,
    meetingName,
    meetingDate,
    excluded,
    ...(linkedTaskId === undefined ? {} : { linkedTaskId }),
    columnColor:
      columnPosition === null
        ? null
        : columnColor(columnStyle, Math.max(0, columnPosition)),
  };
}

// Match BoardsService.roleGet on public/protected source boards.
export function analyticsBoardVisibleSql(user: '$3' | '$5' | '$6') {
  return `${activeBoardSql('b')} AND NOT b.is_guest
    AND (NULLIF(b.password_hash,'') IS NULL OR EXISTS (
      SELECT 1 FROM public.board_members a
      WHERE a.board_id=b.id AND a.user_id=${user} AND a.role IS NOT NULL
    ))`;
}

// Apply the board view's hide_ideas rule to cards during created/brainstorm.
export function analyticsCardVisibleSql(user: '$3' | '$5' | '$6') {
  return `${analyticsBoardVisibleSql(user)}
    AND (NOT (b.phase IN ('created','brainstorm') AND coalesce(b.hide_ideas,false))
      OR k.author_id=${user})`;
}

// $2 is the stored composition, when available. Legacy reports only have examples.
// $8 is the topic ID for filtering the examples against current exclusions.
export const ANALYTICS_INCLUDED_CARD_CANDIDATES_SQL = `
  SELECT m.board_id,m.card_id FROM retro_analytics.report_topic_members m
  WHERE m.series_id=$1 AND m.topic_id=$2 AND NOT EXISTS (
    SELECT 1 FROM retro_analytics.topic_card_exclusions e
    WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id
  )
  UNION
  SELECT example."boardId",example."cardId"
  FROM jsonb_to_recordset($3::jsonb) AS example("boardId" uuid,"cardId" uuid)
  WHERE $2::uuid IS NULL AND NOT EXISTS (
    SELECT 1 FROM retro_analytics.topic_card_exclusions e
    WHERE e.series_id=$1 AND e.topic_id=$8 AND e.card_id=example."cardId"
  )`;

export async function visibleAnalyticsCards(
  db: Query,
  seriesId: string,
  userId: string,
  manifest: AnalyticsStoredReport['manifest'],
  topicId: string | null,
  examples: Source,
  after?: string,
  combined?: CombinedCardsOptions,
) {
  const {
    rows: [view],
  } = await db.query<VisiblePage>(
    `WITH included AS (${ANALYTICS_INCLUDED_CARD_CANDIDATES_SQL}), candidates AS (
       SELECT board_id,card_id,false AS excluded FROM included
       UNION ALL
       SELECT NULL,e.card_id,true FROM retro_analytics.topic_card_exclusions e
       WHERE $9::boolean AND e.series_id=$1 AND e.topic_id=$8
     ), visible AS MATERIALIZED (
       SELECT m.card_id AS "cardId",m.excluded,
         CASE WHEN p.allowed THEN b.id END AS "boardId",
         CASE WHEN p.allowed THEN source."order" END AS "order",
         CASE WHEN p.allowed THEN k.text END AS text,
         CASE WHEN p.allowed THEN c.name END AS "columnName",
         CASE WHEN p.allowed THEN c.style END AS "columnStyle",
         CASE WHEN p.allowed THEN c.position END AS "columnPosition",
         CASE WHEN p.allowed THEN b.name END AS "meetingName",
         CASE WHEN p.allowed THEN coalesce(source."createdAt",
           to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END AS "meetingDate",
         CASE WHEN p.allowed THEN to_char(k.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS "createdAt",
         CASE WHEN $10 AND p.allowed THEN coalesce(source."createdAt"::timestamptz,b.created_at) END AS meeting_at,
         CASE WHEN p.allowed THEN k.created_at END AS card_at,
         CASE WHEN p.allowed THEN k.xmin::text END AS card_version,
         CASE WHEN p.allowed THEN c.xmin::text END AS column_version
       FROM candidates m
       LEFT JOIN public.column_cards k ON k.id=m.card_id
       LEFT JOIN public.board_columns c ON c.id=k.column_id
       LEFT JOIN public.boards b ON b.id=c.board_id AND b.series_id=$1
       LEFT JOIN jsonb_to_recordset($4::jsonb) AS source(id uuid,"order" int,"createdAt" text) ON source.id=b.id
       CROSS JOIN LATERAL (
         SELECT b.id IS NOT NULL AND (${analyticsCardVisibleSql('$5')})
           AND (m.excluded OR (m.board_id=b.id AND source.id IS NOT NULL)) AS allowed
       ) p
       WHERE p.allowed OR m.excluded
     ), linked_tasks AS (
       SELECT DISTINCT ON (a.source_card_id) a.source_card_id,a.id AS "linkedTaskId"
       FROM visible v JOIN public.action_items a
         ON a.source_card_id=v."cardId" AND a.source_board_id=v."boardId"
       WHERE $10 AND NOT v.excluded
       ORDER BY a.source_card_id,a.created_at DESC,a.id DESC
     ), ranked AS MATERIALIZED (
       SELECT v.*,t."linkedTaskId",row_number() OVER (ORDER BY
         CASE WHEN $10 THEN meeting_at END,
         CASE WHEN $10 THEN "order" END,
         CASE WHEN $10 THEN "boardId" END,
         CASE WHEN $10 THEN card_at END,
         "cardId"
       ) AS position
       FROM visible v LEFT JOIN linked_tasks t ON t.source_card_id=v."cardId"
     ), page AS (
       SELECT "boardId","cardId","order",text,"columnName","columnStyle","columnPosition",
         "createdAt","meetingName","meetingDate",excluded,"linkedTaskId",position
       FROM ranked WHERE $6::uuid IS NULL OR CASE WHEN $10
         THEN position>(SELECT position FROM ranked WHERE "cardId"=$6)
         ELSE "cardId">$6
       END
       ORDER BY position LIMIT $7
     )
     SELECT coalesce((SELECT jsonb_agg(
       CASE WHEN "linkedTaskId" IS NULL THEN to_jsonb(page)-'position'-'linkedTaskId'
         ELSE to_jsonb(page)-'position' END ORDER BY position) FROM page),'[]'::jsonb) AS cards,
       encode(sha256(convert_to(coalesce(string_agg(
         CASE WHEN $10 THEN jsonb_build_array("cardId","boardId","order","meetingName","meetingDate",
           card_version,column_version,excluded,"linkedTaskId")::text
         ELSE concat("cardId","boardId",':',card_version,':',column_version,';') END,
         '' ORDER BY position
       ),''),'UTF8')),'hex') AS "visibleDigest",
       ($6::uuid IS NULL OR coalesce(bool_or("cardId"=$6),false)) AS "afterVisible"
     FROM ranked`,
    [
      seriesId,
      topicId,
      JSON.stringify(examples),
      JSON.stringify(manifest),
      userId,
      after ?? null,
      PAGE_SIZE + 1,
      combined?.topicId ?? null,
      combined?.includeExcluded ?? false,
      Boolean(combined),
    ],
  );
  const rows = view.cards.slice(0, PAGE_SIZE);
  return {
    visibleDigest: view.visibleDigest,
    afterVisible: view.afterVisible,
    rows,
    nextAfter: view.cards.length > PAGE_SIZE ? rows.at(-1)!.cardId : null,
  };
}
