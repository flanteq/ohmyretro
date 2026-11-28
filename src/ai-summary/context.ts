import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AI_LIMITS } from './types';

type Column = { id: string; name: string; position: number };
type Card = {
  id: string;
  created: string;
  text: string;
  column_id: string;
  parent_id: string | null;
};
type Engagement = { id: string; votes: number; comments: number };

export type ContextRows = {
  columns: Column[];
  cards: Card[];
  engagement: Engagement[];
};

// The expression is server-owned SQL, never caller input. CASE gates JSON
// materialization with counts AND escaped text/metadata bytes first. The coarse
// 4MiB bound accommodates the existing exact 2MiB format without rejecting inputs
// merely for the conservative estimate; canonicalizeContext applies the exact cap.
export function contextSql(board: string): string {
  return `(WITH cols AS NOT MATERIALIZED (
    SELECT id,name,position,created_at FROM board_columns WHERE board_id=${board}
  ), cards AS NOT MATERIALIZED (
    SELECT c.id,c.column_id,c.parent_id,c.created_at,c.text FROM column_cards c
    JOIN cols ON cols.id=c.column_id
  ), budget AS (
    SELECT (SELECT count(*) FROM cols) AS columns,
      (SELECT count(*) FROM cards) AS cards,
      COALESCE((SELECT sum(CASE WHEN octet_length(name)>${AI_LIMITS.maxInputBytes} THEN ${AI_LIMITS.maxInputBytes * 2 + 1}::bigint ELSE octet_length(to_json(name)::text)::bigint+80 END) FROM cols),0)
      +COALESCE((SELECT sum(CASE WHEN octet_length(text)>${AI_LIMITS.maxInputBytes} THEN ${AI_LIMITS.maxInputBytes * 2 + 1}::bigint ELSE octet_length(to_json(text)::text)::bigint+256 END) FROM cards),0) AS bytes
  ) SELECT CASE WHEN columns<=${AI_LIMITS.maxInputBytes / 32}
    AND cards<=${AI_LIMITS.maxInputBytes / 32}
    AND bytes<=${AI_LIMITS.maxInputBytes * 2} THEN json_build_object(
    'columns',(SELECT COALESCE(json_agg(json_build_object('id',id,'name',name,'position',position) ORDER BY position,created_at,id),'[]'::json) FROM cols),
    'cards',(SELECT COALESCE(json_agg(json_build_object('id',id,'created',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'text',text,'column_id',column_id,'parent_id',parent_id) ORDER BY created_at,id),'[]'::json) FROM cards),
    'engagement',(WITH families AS (SELECT id,COALESCE(parent_id,id) AS root,created_at FROM cards),
      votes AS (SELECT c.root,count(DISTINCT l.author_id)::int AS n FROM families c JOIN card_likes l ON l.card_id=c.id GROUP BY c.root),
      comments AS (SELECT c.root,count(*)::int AS n FROM families c JOIN card_comments com ON com.card_id=c.id GROUP BY c.root)
      SELECT COALESCE(json_agg(json_build_object('id',c.id,'votes',COALESCE(v.n,0),'comments',COALESCE(com.n,0)) ORDER BY c.created_at,c.id),'[]'::json)
      FROM families c LEFT JOIN votes v ON v.root=c.id LEFT JOIN comments com ON com.root=c.id WHERE c.id=c.root)
    ) ELSE NULL END FROM budget)`;
}

// Never reuse UI CARD_DETAILS_SQL: it includes people and comment text.
export async function captureContext(db: PoolClient, boardId: string) {
  const rows = (
    await db.query<{ context: ContextRows | null }>(
      `SELECT ${contextSql('$1')} AS context`,
      [boardId],
    )
  ).rows[0].context;
  if (!rows) throw new Error('AI_CONTEXT_TOO_LARGE');
  return canonicalizeContext(rows);
}

export function canonicalizeContext({
  columns,
  cards,
  engagement,
}: ContextRows) {
  const ids = new Set(cards.map((c) => c.id));
  const roots = new Map(cards.map((c) => [c.id, c]));
  for (const c of cards)
    if (
      c.parent_id &&
      (!ids.has(c.parent_id) ||
        roots.get(c.parent_id)!.parent_id !== null ||
        roots.get(c.parent_id)!.column_id !== c.column_id)
    )
      throw new Error('AI_CONTEXT_INVALID');
  const input = JSON.stringify([
    'cards-counts-v2',
    columns.map((c) => [c.id, c.name, c.position]),
    cards.map((c) => [c.id, c.created, c.text, c.column_id, c.parent_id]),
    engagement.map((e) => [e.id, e.votes, e.comments]),
  ]);
  if (Buffer.byteLength(input, 'utf8') > AI_LIMITS.maxInputBytes)
    throw new Error('AI_CONTEXT_TOO_LARGE');
  return {
    input,
    digest: createHash('sha256').update(input).digest('hex'),
    bytes: Buffer.byteLength(input, 'utf8'),
  };
}
