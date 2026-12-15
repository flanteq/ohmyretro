import type { Pool } from 'pg';
import {
  analyticsMinimumSimilarity,
  AnalyticsClusteringError,
  clusterAnalyticsTopicScopes,
  type AnalyticsTopicScope,
} from './clustering';
import type { AnalyticsSourceSnapshot } from './source';
import {
  AnalyticsVectorCacheError,
  loadAnalyticsDistances,
  type AnalyticsVectorScope,
} from './vector-cache';

export type AnalyticsTopic = Readonly<{
  cardIds: readonly string[];
  meetings: readonly {
    id: string;
    order: number;
    cardCount: number;
  }[];
}>;

/**
 * Build thematic membership and its chronology. Sentiment, improvement and
 * resolution are separate interpretations of the underlying card evidence.
 */
export async function rebuildAnalyticsTopics(
  pool: Pool,
  snapshot: AnalyticsSourceSnapshot,
  scope: AnalyticsVectorScope,
  embeddingModel: string,
  signal?: AbortSignal,
  trace?: (stage: 'exact_sql' | 'grouping', edge: 'start' | 'end') => void,
): Promise<AnalyticsTopic[]> {
  const { groups } = await rebuildAnalyticsTopicGroups(
    pool,
    snapshot,
    scope,
    embeddingModel,
    [],
    signal,
    trace,
  );
  return analyticsTopicMembership(snapshot, groups);
}

export async function rebuildAnalyticsTopicGroups(
  pool: Pool,
  snapshot: AnalyticsSourceSnapshot,
  scope: AnalyticsVectorScope,
  embeddingModel: string,
  known: readonly AnalyticsTopicScope[],
  signal?: AbortSignal,
  trace?: (stage: 'exact_sql' | 'grouping', edge: 'start' | 'end') => void,
) {
  if (!snapshot.canStart) throw new AnalyticsClusteringError();
  if (signal?.aborted)
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_ABORTED');
  const db = await pool.connect();
  let matrix: Awaited<ReturnType<typeof loadAnalyticsDistances>>;
  let retire = false;
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query(
      "SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '2s'",
    );
    trace?.('exact_sql', 'start');
    try {
      matrix = await loadAnalyticsDistances(db, snapshot, scope, signal);
    } finally {
      trace?.('exact_sql', 'end');
    }
    await db.query('COMMIT');
  } catch (error) {
    try {
      await db.query('ROLLBACK');
    } catch {
      retire = true;
    }
    throw error;
  } finally {
    db.release(retire);
  }
  if (signal?.aborted)
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_ABORTED');
  trace?.('grouping', 'start');
  try {
    return await clusterAnalyticsTopicScopes(
      matrix,
      analyticsMinimumSimilarity(embeddingModel),
      known,
      signal,
    );
  } finally {
    trace?.('grouping', 'end');
  }
}

export function analyticsTopicMembership(
  snapshot: AnalyticsSourceSnapshot,
  groups: readonly (readonly string[])[],
): AnalyticsTopic[] {
  const cardMeeting = new Map(
    snapshot.meetings.flatMap((meeting) =>
      meeting.cards.map((card) => [card.id.toLowerCase(), meeting] as const),
    ),
  );

  return groups.map((cardIds) => {
    const meetings = new Map<string, AnalyticsTopic['meetings'][number]>();
    for (const cardId of cardIds) {
      const source = cardMeeting.get(cardId);
      if (!source) throw new AnalyticsClusteringError();
      meetings.set(source.id, {
        id: source.id,
        order: source.order,
        cardCount: (meetings.get(source.id)?.cardCount ?? 0) + 1,
      });
    }
    return { cardIds, meetings: [...meetings.values()] };
  });
}
