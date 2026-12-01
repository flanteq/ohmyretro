import type { PoolClient } from 'pg';
import { canonicalizeContext, contextSql, type ContextRows } from './context';
import { AI_PROTOCOL } from './types';

type SavedRead = {
  digestVersion: string;
  sourceDigest: string;
  confirmedSourceDigest?: string | null;
  generatedAt: string;
  context: ContextRows | null;
};
export type SummaryListRead = {
  saved: SavedRead | null;
  active: 'queued' | 'pending' | null;
  notice: boolean;
  outcome?: OwnerOutcome | null;
};
export type OwnerOutcome = 'failed' | 'cancelled' | 'expired' | 'stopped';

// SQL expressions below are internal constants, never request values. Keeping
// this a scalar SELECT lets the list page and its AI data share ONE SQL snapshot.
export function savedReadSql(board: string): string {
  return `(SELECT json_build_object(
    'digestVersion',s.digest_version,'sourceDigest',s.source_digest,
    'confirmedSourceDigest',s.confirmed_source_digest,
    'generatedAt',to_char(s.generated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'context',CASE WHEN s.confirmed_source_digest IS NOT NULL OR s.digest_version='cards-counts-v2' THEN ${contextSql(board)} ELSE NULL END)
    FROM board_ai_summaries s WHERE s.board_id=${board})`;
}

export function summaryListSql(board: string, role: string): string {
  return `(SELECT json_build_object('saved',${savedReadSql(board)},
    'active',(SELECT CASE WHEN j.state='waiting' THEN 'queued' ELSE 'pending' END
      FROM ai_summary_jobs j WHERE j.board_id=${board} AND j.terminal_at IS NULL AND j.deadline_at>statement_timestamp()),
    'notice',COALESCE(latest.terminal_at IS NOT NULL AND latest.state<>'succeeded',false),
    'outcome',CASE WHEN latest.terminal_at IS NOT NULL AND latest.state IN ('failed','cancelled','expired','stopped')
      THEN latest.state ELSE NULL END)
    FROM (VALUES(1)) AS anchor(n)
    LEFT JOIN LATERAL (SELECT j.state,j.terminal_at FROM ai_summary_jobs j
      WHERE j.board_id=${board} AND ${role}='owner' ORDER BY j.enqueue_revision DESC LIMIT 1) AS latest ON true)`;
}

export function savedState(
  saved: SavedRead | null,
): 'complete' | 'stale' | null {
  if (!saved) return null;
  if (
    (!saved.confirmedSourceDigest &&
      saved.digestVersion !== 'cards-counts-v2') ||
    !saved.context
  )
    return 'stale';
  try {
    return canonicalizeContext(saved.context).digest ===
      (saved.confirmedSourceDigest ?? saved.sourceDigest)
      ? 'complete'
      : 'stale';
  } catch {
    return 'stale';
  }
}

export function projectSummaryList(
  revision: string,
  role: string,
  data: SummaryListRead,
) {
  const state = savedState(data.saved);
  return {
    protocol: AI_PROTOCOL,
    revision: String(revision),
    status: data.active ?? state,
    savedResultState: state,
    generatedAt: data.saved?.generatedAt ?? null,
    ...(role === 'owner'
      ? { ownerNotice: data.notice, ownerOutcome: data.outcome ?? null }
      : {}),
  };
}

// Caller owns ACL, session and board SHARE/UPDATE lock. No service transaction,
// reconcile, crypto, quota or outbound operation is entered through this seam.
export async function readSavedSummary(db: PoolClient, boardId: string) {
  const saved = (
    await db.query<{ saved: SavedRead | null }>(
      `SELECT ${savedReadSql('$1')} AS saved`,
      [boardId],
    )
  ).rows[0].saved;
  return { state: savedState(saved) };
}
