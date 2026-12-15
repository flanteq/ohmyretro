import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { activeBoardSql } from '../boards/trash/board-lifecycle';

const VERSION = 'analytics-source-v1';
const MIN_MEETINGS = 2;

export const ANALYTICS_SOURCE_LIMITS = Object.freeze({
  lineageNodes: 1024,
  activeMeetings: 128,
  columns: 2048,
  cards: 2000,
  bytes: 4 * 1024 * 1024,
});

export type AnalyticsSourceErrorCode =
  | 'ANALYTICS_SOURCE_NOT_FOUND'
  | 'ANALYTICS_SOURCE_FORBIDDEN'
  | 'ANALYTICS_SOURCE_INCONSISTENT'
  | 'ANALYTICS_SOURCE_LIMIT'
  | 'ANALYTICS_SOURCE_SELECTION_INVALID'
  | 'ANALYTICS_SOURCE_TOO_FEW_MEETINGS';

export class AnalyticsSourceError extends Error {
  constructor(readonly code: AnalyticsSourceErrorCode) {
    super(code);
  }
}

type AnalyticsSourceColumn = {
  id: string;
  name: string;
  position: number;
};

type AnalyticsSourceCard = {
  id: string;
  columnId: string;
  parentId: string | null;
  createdAt: string;
  text: string;
};

type SourceMeetingRows = {
  id: string;
  order: number;
  createdAt: string;
  lifecycleGeneration: string;
  columns: readonly AnalyticsSourceColumn[];
  cards: readonly AnalyticsSourceCard[];
};

export type AnalyticsSourceMeeting = SourceMeetingRows & {
  contentDigest: string;
};

export type AnalyticsSourceSnapshot = {
  version: typeof VERSION;
  seriesId: string;
  meetings: readonly AnalyticsSourceMeeting[];
  digest: string;
  canStart: boolean;
  scope?: {
    activeBoardIds: readonly string[];
    excludedMeetingIds: readonly string[];
  };
};

export type AnalyticsApprovedMeetingRef = Readonly<{
  id: string;
  order: number;
}>;

type AnalyticsScopeMeeting = AnalyticsApprovedMeetingRef & {
  name: string;
  createdAt: string;
  cardCount: number;
};

// Resolve access, lineage and projected inputs from one statement snapshot.
// Physical deletions and trash leave lineage nodes, so traversal precedes the
// phase and lifecycle filters on boards. A superseded edge closes its branch.
const SOURCE_LINEAGE_SQL = (useScope: string) => `
WITH RECURSIVE requested AS MATERIALIZED (
  SELECT * FROM jsonb_to_recordset($5::jsonb) AS source(id uuid, depth int)
), active AS MATERIALIZED (
  SELECT b.id, b.name, b.created_at, b.phase, b.lifecycle_generation, b.is_guest
  FROM boards b
  WHERE b.series_id = $1 AND ${activeBoardSql()}
    AND ($5::jsonb IS NULL OR b.id IN (SELECT id FROM requested))
  LIMIT ($4::int + 1)
), owners AS MATERIALIZED (
  SELECT a.id, count(m.user_id)::int AS total,
    bool_or(m.user_id = $2) AS requester
  FROM active a LEFT JOIN board_members m ON m.board_id = a.id AND m.role = 'owner'
  GROUP BY a.id
), access AS MATERIALIZED (
  SELECT CASE
    WHEN $5::jsonb IS NOT NULL AND
      (SELECT count(*) FROM active) <> (SELECT count(*) FROM requested)
      THEN 'ANALYTICS_SOURCE_INCONSISTENT'
    WHEN NOT EXISTS (SELECT 1 FROM active) THEN 'ANALYTICS_SOURCE_NOT_FOUND'
    WHEN NOT EXISTS (SELECT 1 FROM owners WHERE requester) THEN 'ANALYTICS_SOURCE_FORBIDDEN'
    WHEN (SELECT count(*) FROM active) > $4 THEN 'ANALYTICS_SOURCE_LIMIT'
    WHEN EXISTS (SELECT 1 FROM owners WHERE total <> 1 OR requester IS NOT TRUE)
      THEN CASE WHEN ${useScope} THEN 'ANALYTICS_SOURCE_FORBIDDEN'
        ELSE 'ANALYTICS_SOURCE_INCONSISTENT' END
  END AS error
), node_budget AS MATERIALIZED (
  SELECT count(*) AS total FROM (
    SELECT 1 FROM retro_series_nodes WHERE series_id = $1 LIMIT ($3::int + 1)
  ) bounded
), lineage_walk AS (
  SELECT n.id, n.deleted_at, 1 AS depth
  FROM retro_series_nodes n
  WHERE n.series_id = $1 AND n.previous_node_id IS NULL AND NOT n.superseded
    AND $5::jsonb IS NULL
    AND (SELECT error FROM access) IS NULL
    AND (SELECT total FROM node_budget) <= $3
  UNION ALL
  SELECT n.id, n.deleted_at, p.depth + 1
  FROM lineage_walk p JOIN retro_series_nodes n ON n.previous_node_id = p.id
  WHERE n.series_id = $1 AND NOT n.superseded AND p.depth < $3
), lineage AS (
  SELECT id, deleted_at, depth FROM lineage_walk
  UNION ALL
  SELECT n.id, n.deleted_at, r.depth
  FROM requested r JOIN retro_series_nodes n ON n.id = r.id
  WHERE n.series_id = $1 AND NOT n.superseded
), scope AS MATERIALIZED (
  SELECT CASE
    WHEN access.error IS NOT NULL THEN access.error
    WHEN $5::jsonb IS NULL AND (SELECT total FROM node_budget) > $3
      THEN 'ANALYTICS_SOURCE_LIMIT'
    WHEN ($5::jsonb IS NULL AND (SELECT count(*) FROM lineage WHERE depth = 1) <> 1) OR EXISTS (
      SELECT 1 FROM active a LEFT JOIN lineage n ON n.id = a.id
      WHERE a.is_guest OR n.id IS NULL OR n.deleted_at IS NOT NULL
    ) THEN 'ANALYTICS_SOURCE_INCONSISTENT'
  END AS error
  FROM access
), eligible_meetings AS MATERIALIZED (
  SELECT a.id, a.name, a.created_at, a.lifecycle_generation, n.depth
  FROM scope CROSS JOIN active a JOIN lineage n ON n.id = a.id
  WHERE scope.error IS NULL AND a.phase = 'closed'
)`;

const SOURCE_SQL = `${SOURCE_LINEAGE_SQL('$9::uuid[] IS NOT NULL')},
meetings AS MATERIALIZED (
  SELECT * FROM eligible_meetings WHERE ($9::uuid[] IS NULL OR id=ANY($9))
), selection AS MATERIALIZED (
  SELECT CASE
    WHEN scope.error IS NOT NULL THEN scope.error
    WHEN $9::uuid[] IS NOT NULL AND (SELECT count(*) FROM meetings) <> cardinality($9)
      THEN 'ANALYTICS_SOURCE_SELECTION_INVALID'
    WHEN $9::uuid[] IS NOT NULL AND cardinality($9) < ${MIN_MEETINGS}
      THEN 'ANALYTICS_SOURCE_TOO_FEW_MEETINGS'
  END AS error FROM scope
), columns AS MATERIALIZED (
  SELECT c.board_id, c.id, c.name, c.position, c.created_at
  FROM selection CROSS JOIN meetings m JOIN board_columns c ON c.board_id = m.id
  WHERE selection.error IS NULL
  LIMIT ($6::int + 1)
), cards AS MATERIALIZED (
  SELECT c.board_id, k.id, k.column_id, k.parent_id, k.created_at, k.text
  FROM columns c JOIN column_cards k ON k.column_id = c.id
  WHERE (SELECT count(*) FROM columns) <= $6
  LIMIT ($7::int + 1)
), budget AS MATERIALIZED (
  SELECT CASE
    WHEN selection.error IS NOT NULL THEN selection.error
    WHEN (SELECT count(*) FROM columns) > $6 OR (SELECT count(*) FROM cards) > $7
      THEN 'ANALYTICS_SOURCE_LIMIT'
    WHEN (SELECT coalesce(sum(octet_length(name)::bigint), 0) FROM columns)
       + (SELECT coalesce(sum(octet_length(text)::bigint), 0) FROM cards) > $8::int
      THEN 'ANALYTICS_SOURCE_LIMIT'
    -- Check escaped bytes only after bounding raw text and row counts. The
    -- constants cover fixed keys, UUIDs, timestamps and JSON punctuation.
    WHEN (SELECT coalesce(sum(octet_length(to_json(name)::text)::bigint + 128), 0) FROM columns)
       + (SELECT coalesce(sum(octet_length(to_json(text)::text)::bigint + 256), 0) FROM cards)
       + (SELECT count(*) * 256 FROM meetings) > $8
      THEN 'ANALYTICS_SOURCE_LIMIT'
  END AS error
  FROM selection
)
SELECT error, CASE WHEN error IS NULL THEN (
  SELECT coalesce(json_agg(json_build_object(
    'id', m.id, 'order', m.depth,
    'createdAt', to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'lifecycleGeneration', m.lifecycle_generation::text,
    'columns', coalesce(c.items, '[]'::json), 'cards', coalesce(k.items, '[]'::json)
  ) ORDER BY m.depth), '[]'::json)
  FROM meetings m
  LEFT JOIN (
    SELECT board_id, json_agg(json_build_object(
      'id', id, 'name', name, 'position', position
    ) ORDER BY position, created_at, id) AS items
    FROM columns GROUP BY board_id
  ) c ON c.board_id = m.id
  LEFT JOIN (
    SELECT board_id, json_agg(json_build_object(
      'id', id, 'columnId', column_id, 'parentId', parent_id,
      'createdAt', to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'text', text
    ) ORDER BY created_at, id) AS items
    FROM cards GROUP BY board_id
  ) k ON k.board_id = m.id
) END AS meetings,
CASE WHEN error IS NULL AND $9::uuid[] IS NOT NULL THEN
  ARRAY(SELECT id FROM active ORDER BY id)
END AS "activeBoardIds",
CASE WHEN error IS NULL AND $9::uuid[] IS NOT NULL THEN
  ARRAY(SELECT id FROM eligible_meetings WHERE NOT (id=ANY($9)) ORDER BY depth)
END AS "excludedMeetingIds"
FROM budget`;

// Exact counts from at most activeMeetings indexed board/column lookups.
// The HTTP read bounds the statement time independently of these row limits.
const SCOPE_SQL = `${SOURCE_LINEAGE_SQL('TRUE')}
SELECT error, CASE WHEN error IS NULL THEN (
  SELECT coalesce(json_agg(json_build_object(
    'id', m.id, 'order', m.depth, 'name', coalesce(m.name, ''),
    'createdAt', to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'cardCount', k.total
  ) ORDER BY m.depth), '[]'::json)
  FROM eligible_meetings m CROSS JOIN LATERAL (
    SELECT count(*) AS total FROM board_columns c JOIN column_cards k ON k.column_id=c.id
    WHERE c.board_id=m.id
  ) k
) END AS meetings
FROM scope`;

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function withContentDigest(meeting: SourceMeetingRows): AnalyticsSourceMeeting {
  const cards = new Map(meeting.cards.map((card) => [card.id, card]));
  for (const card of meeting.cards) {
    if (card.parentId === null) continue;
    const parent = cards.get(card.parentId);
    if (
      !parent ||
      parent.parentId !== null ||
      parent.columnId !== card.columnId
    )
      throw new AnalyticsSourceError('ANALYTICS_SOURCE_INCONSISTENT');
  }
  return {
    ...meeting,
    // Keep source content comparable across trash and restore. The full
    // snapshot still binds the exact lifecycle generation confirmed at launch.
    contentDigest: digest([
      VERSION,
      meeting.id,
      meeting.createdAt,
      meeting.columns.map(({ id, name, position }) => [id, name, position]),
      meeting.cards.map(({ id, columnId, parentId, createdAt, text }) => [
        id,
        columnId,
        parentId,
        createdAt,
        text,
      ]),
    ]),
  };
}

export async function buildAnalyticsSourceSnapshot(
  db: PoolClient,
  seriesId: string,
  ownerId: string,
  scope?:
    | Readonly<{ meetingIds: readonly string[] }>
    // Only for rehydrating a server-persisted manifest. The graph and
    // position were validated at confirmation.
    | Readonly<{ meetings: readonly AnalyticsApprovedMeetingRef[] }>,
): Promise<AnalyticsSourceSnapshot> {
  const limits = ANALYTICS_SOURCE_LIMITS;
  const id = seriesId.toLowerCase();
  const requested =
    scope && 'meetings' in scope
      ? scope.meetings.map((meeting) => ({
          id: meeting.id.toLowerCase(),
          depth: meeting.order,
        }))
      : null;
  const meetingIds =
    scope && 'meetingIds' in scope
      ? scope.meetingIds.map((id) => id.toLowerCase())
      : null;
  if (meetingIds && meetingIds.length > limits.activeMeetings)
    throw new AnalyticsSourceError('ANALYTICS_SOURCE_LIMIT');
  if (requested) {
    if (requested.length > limits.activeMeetings)
      throw new AnalyticsSourceError('ANALYTICS_SOURCE_LIMIT');
    if (
      !requested.length ||
      new Set(requested.map((meeting) => meeting.id)).size !==
        requested.length ||
      requested.some(
        (meeting, index) =>
          !Number.isInteger(meeting.depth) ||
          meeting.depth <= (requested[index - 1]?.depth ?? 0) ||
          meeting.depth > limits.lineageNodes,
      )
    )
      throw new AnalyticsSourceError('ANALYTICS_SOURCE_INCONSISTENT');
  }
  const {
    rows: [source],
  } = await db.query<{
    error: AnalyticsSourceErrorCode | null;
    meetings: SourceMeetingRows[] | null;
    activeBoardIds: string[] | null;
    excludedMeetingIds: string[] | null;
  }>(SOURCE_SQL, [
    id,
    ownerId,
    limits.lineageNodes,
    limits.activeMeetings,
    requested ? JSON.stringify(requested) : null,
    limits.columns,
    limits.cards,
    limits.bytes,
    meetingIds,
  ]);
  if (source?.error) throw new AnalyticsSourceError(source.error);
  if (!source?.meetings)
    throw new AnalyticsSourceError('ANALYTICS_SOURCE_INCONSISTENT');
  if (requested && requested.length !== source.meetings.length)
    throw new AnalyticsSourceError('ANALYTICS_SOURCE_INCONSISTENT');
  const meetings = source.meetings.map(withContentDigest);
  return {
    version: VERSION,
    seriesId: id,
    meetings,
    digest: digest([
      VERSION,
      id,
      meetings.map(({ id, order, lifecycleGeneration, contentDigest }) => [
        id,
        order,
        lifecycleGeneration,
        contentDigest,
      ]),
    ]),
    canStart: meetings.length >= MIN_MEETINGS,
    ...(source.activeBoardIds && source.excludedMeetingIds
      ? {
          scope: {
            activeBoardIds: source.activeBoardIds,
            excludedMeetingIds: source.excludedMeetingIds,
          },
        }
      : {}),
  };
}

export async function listAnalyticsScope(
  db: PoolClient,
  seriesId: string,
  ownerId: string,
) {
  const { lineageNodes, activeMeetings, cards } = ANALYTICS_SOURCE_LIMITS;
  const {
    rows: [source],
  } = await db.query<{
    error: AnalyticsSourceErrorCode | null;
    meetings: AnalyticsScopeMeeting[] | null;
  }>(SCOPE_SQL, [seriesId, ownerId, lineageNodes, activeMeetings, null]);
  if (source?.error) throw new AnalyticsSourceError(source.error);
  if (!source?.meetings)
    throw new AnalyticsSourceError('ANALYTICS_SOURCE_INCONSISTENT');
  return {
    cardLimit: cards,
    minimumMeetings: MIN_MEETINGS,
    meetings: source.meetings,
  };
}

export async function canReadAnalyticsSeries(
  db: PoolClient,
  seriesId: string,
  userId: string,
): Promise<boolean> {
  // Qualification and current access must belong to the same active board.
  // The caller handles the authenticated session and the report's lifecycle.
  const {
    rows: [result],
  } = await db.query<{ allowed: boolean }>(
    `SELECT EXISTS (
      SELECT 1 FROM boards b JOIN board_members m ON m.board_id = b.id
      WHERE b.series_id = $1 AND m.user_id = $2 AND m.qualified_at IS NOT NULL
        AND ${activeBoardSql()} AND NOT b.is_guest
        AND (NULLIF(b.password_hash, '') IS NULL OR m.role IS NOT NULL)
    ) AS allowed`,
    [seriesId, userId],
  );
  return result.allowed;
}
