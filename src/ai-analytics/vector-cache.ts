import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import {
  ANALYTICS_SOURCE_LIMITS,
  type AnalyticsSourceSnapshot,
} from './source';

export const ANALYTICS_VECTOR_CACHE_LIMITS = Object.freeze({
  dimension: 16000,
  batchCards: 64,
  batchComponents: 131072,
  neighborCandidates: 256,
  neighbors: 32,
});

export type AnalyticsVectorScope = Readonly<{
  spaceKey: string;
  reuseScopeKey: string;
  dimension: number;
}>;

export class AnalyticsVectorCacheError extends Error {
  constructor(
    readonly code:
      | 'ANALYTICS_VECTOR_CACHE_INVALID'
      | 'ANALYTICS_VECTOR_CACHE_LIMIT'
      | 'ANALYTICS_VECTOR_CACHE_TRANSACTION'
      | 'ANALYTICS_VECTOR_CACHE_MISSING'
      | 'ANALYTICS_VECTOR_CACHE_ABORTED'
      | 'ANALYTICS_VECTOR_DISTANCES_INVALID',
  ) {
    super(code);
  }
}

type CacheDocument = {
  card_id: string;
  board_id: string;
  column_id: string;
  parent_id: string | null;
  lifecycle_generation: string;
  payload: string;
  input_digest: string;
  ord: number;
};

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const KEY = /^[a-f0-9]{64}$/;
const SAVEPOINT = 'analytics_vector_cache';
const limits = ANALYTICS_VECTOR_CACHE_LIMITS;

function invalid(): never {
  throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_INVALID');
}

function uuid(value: string): string {
  if (typeof value !== 'string' || value.length !== 36 || !UUID.test(value))
    invalid();
  return value.toLowerCase();
}

function validateScope(scope: AnalyticsVectorScope) {
  if (
    typeof scope.spaceKey !== 'string' ||
    scope.spaceKey.length !== 64 ||
    !KEY.test(scope.spaceKey) ||
    typeof scope.reuseScopeKey !== 'string' ||
    scope.reuseScopeKey.length !== 64 ||
    !KEY.test(scope.reuseScopeKey) ||
    !Number.isInteger(scope.dimension) ||
    scope.dimension < 1 ||
    scope.dimension > limits.dimension
  )
    invalid();
}

function vectorLiteral(values: readonly number[], dimension: number): string {
  if (!Array.isArray(values) || values.length !== dimension) invalid();
  const vector = Array.from(values, (value) => {
    if (typeof value !== 'number') invalid();
    const component = Math.fround(value);
    if (!Number.isFinite(component)) invalid();
    return component;
  });
  if (vector.every((component) => component === 0)) invalid();
  return JSON.stringify(vector);
}

function documentsFor(
  snapshot: AnalyticsSourceSnapshot,
  cardIds: readonly string[],
  maxCards: number,
): CacheDocument[] {
  if (cardIds.length > maxCards)
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_LIMIT');
  const requested = new Map(cardIds.map((id, ord) => [uuid(id), ord]));
  if (requested.size !== cardIds.length) invalid();
  if (!requested.size) return [];

  const documents: CacheDocument[] = [];
  let bytes = 0;
  for (const meeting of snapshot.meetings) {
    for (const card of meeting.cards) {
      const cardId = uuid(card.id);
      const ord = requested.get(cardId);
      if (ord === undefined) continue;
      if (
        typeof meeting.lifecycleGeneration !== 'string' ||
        !/^(?:0|[1-9][0-9]{0,18})$/.test(meeting.lifecycleGeneration) ||
        BigInt(meeting.lifecycleGeneration) > 9223372036854775807n ||
        BigInt(meeting.lifecycleGeneration).toString() !==
          meeting.lifecycleGeneration ||
        typeof card.text !== 'string' ||
        card.text.includes('\0')
      )
        invalid();
      bytes += Buffer.byteLength(card.text, 'utf8');
      if (bytes > ANALYTICS_SOURCE_LIMITS.bytes)
        throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_LIMIT');
      // The embedding adapter must send this exact card.text as its input.
      // Meeting and group metadata provide context outside that provider call.
      documents.push({
        card_id: cardId,
        board_id: uuid(meeting.id),
        column_id: uuid(card.columnId),
        parent_id: card.parentId === null ? null : uuid(card.parentId),
        lifecycle_generation: meeting.lifecycleGeneration,
        payload: card.text,
        input_digest: createHash('sha256')
          .update(card.text, 'utf8')
          .digest('hex'),
        ord,
      });
      requested.delete(cardId);
    }
  }
  if (requested.size) invalid();
  return documents;
}

function liveDocumentSql(write: boolean): string {
  return `
WITH requested AS (
  SELECT * FROM jsonb_to_recordset($2::jsonb) AS d (
    card_id uuid, board_id uuid, column_id uuid, parent_id uuid,
    lifecycle_generation bigint, payload text, input_digest text, ord integer
  )
), live AS MATERIALIZED (
  SELECT d.* FROM requested d
  JOIN public.boards b ON b.id = d.board_id AND b.series_id = $1
  JOIN public.board_columns c ON c.id = d.column_id AND c.board_id = b.id
  JOIN public.column_cards k ON k.id = d.card_id AND k.column_id = c.id
  WHERE b.trashed_at IS NULL AND NOT b.is_guest AND b.phase = 'closed'
    AND b.lifecycle_generation = d.lifecycle_generation
    AND k.parent_id IS NOT DISTINCT FROM d.parent_id
    AND k.text COLLATE "C" = d.payload
  ${write ? 'ORDER BY d.board_id, d.card_id FOR SHARE OF c, k' : ''}
)`;
}

const MATCHING_SCOPE = `
FROM live d JOIN retro_analytics.card_embeddings e
  ON e.series_id = $1 AND e.card_id = d.card_id AND e.board_id = d.board_id
  AND e.lifecycle_generation = d.lifecycle_generation
  AND e.space_key = $3 AND e.reuse_scope_key = $4 AND e.input_digest = d.input_digest`;
const MATCHING_CACHE = `${MATCHING_SCOPE} AND public.vector_dims(e.embedding) = $5`;

/** Load the cache coverage without transferring or decoding stored vectors. */
export async function inspectAnalyticsVectorCache(
  db: PoolClient,
  snapshot: AnalyticsSourceSnapshot,
  scope: Omit<AnalyticsVectorScope, 'dimension'>,
): Promise<{ cardIds: Set<string>; dimension: number | undefined }> {
  validateScope({ ...scope, dimension: 1 });
  const seriesId = uuid(snapshot.seriesId);
  const documents = documentsFor(
    snapshot,
    snapshot.meetings.flatMap(({ cards }) => cards.map(({ id }) => id)),
    ANALYTICS_SOURCE_LIMITS.cards,
  );
  if (!documents.length) return { cardIds: new Set(), dimension: undefined };
  const { rows } = await db.query<{ cardId: string; dimension: number }>(
    `${liveDocumentSql(false)}
      SELECT e.card_id AS "cardId", public.vector_dims(e.embedding) AS dimension
      ${MATCHING_SCOPE}`,
    [seriesId, JSON.stringify(documents), scope.spaceKey, scope.reuseScopeKey],
  );
  const dimension = rows[0]?.dimension;
  if (dimension !== undefined) validateScope({ ...scope, dimension });
  if (rows.some((row) => row.dimension !== dimension)) invalid();
  return { cardIds: new Set(rows.map(({ cardId }) => cardId)), dimension };
}

function checkBatch(scope: AnalyticsVectorScope, count: number) {
  validateScope(scope);
  if (
    count > limits.batchCards ||
    count * scope.dimension > limits.batchComponents
  )
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_LIMIT');
}

// The caller passes the approved snapshot and derives the current reuse scope
// from its authorized route. The SQL verifies eligibility at read time.
export async function lookupAnalyticsVectorCache(
  db: PoolClient,
  snapshot: AnalyticsSourceSnapshot,
  scope: AnalyticsVectorScope,
  cardIds: readonly string[],
): Promise<{ cardId: string; embedding: number[] }[]> {
  checkBatch(scope, cardIds.length);
  const seriesId = uuid(snapshot.seriesId);
  const documents = documentsFor(snapshot, cardIds, limits.batchCards);
  if (!documents.length) return [];
  const { rows } = await db.query<{ cardId: string; embedding: string }>(
    `${liveDocumentSql(false)}
      SELECT e.card_id AS "cardId", e.embedding::text AS embedding
      ${MATCHING_CACHE} ORDER BY d.ord`,
    [
      seriesId,
      JSON.stringify(documents),
      scope.spaceKey,
      scope.reuseScopeKey,
      scope.dimension,
    ],
  );
  return rows.map(({ cardId, embedding }) => ({
    cardId,
    embedding: (JSON.parse(embedding) as number[]).map(Math.fround),
  }));
}

// The caller owns a short READ COMMITTED transaction and rolls it back on SQL
// errors. The board locks precede the statement that compares live card data.
// In particular, READ COMMITTED gives that statement a new snapshot after a
// concurrent board writer releases its lock. Keep provider I/O outside it.
export async function storeAnalyticsVectorCache(
  db: PoolClient,
  snapshot: AnalyticsSourceSnapshot,
  scope: AnalyticsVectorScope,
  entries: readonly { cardId: string; embedding: readonly number[] }[],
): Promise<string[]> {
  checkBatch(scope, entries.length);
  const seriesId = uuid(snapshot.seriesId);
  const documents = documentsFor(
    snapshot,
    entries.map(({ cardId }) => cardId),
    limits.batchCards,
  );
  if (!documents.length) return [];
  // Keep the vector literals out of the row locking sort and live CTE.
  const embeddings = entries.map(({ embedding }) =>
    vectorLiteral(embedding, scope.dimension),
  );

  try {
    await db.query(`SAVEPOINT ${SAVEPOINT}`);
  } catch (error) {
    if ((error as { code?: string }).code === '25P01')
      throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_TRANSACTION');
    throw error;
  }
  const {
    rows: [{ isolation }],
  } = await db.query<{ isolation: string }>(
    `SELECT current_setting('transaction_isolation') AS isolation`,
  );
  if (isolation !== 'read committed') {
    await db.query(`RELEASE SAVEPOINT ${SAVEPOINT}`);
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_TRANSACTION');
  }

  await db.query(
    `SELECT id FROM public.boards
     WHERE series_id = $1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE`,
    [seriesId, [...new Set(documents.map(({ board_id }) => board_id))]],
  );
  const { rows } = await db.query<{ cardId: string }>(
    `${liveDocumentSql(true)}, stored AS (
      INSERT INTO retro_analytics.card_embeddings AS e (
        series_id, board_id, card_id, lifecycle_generation, space_key,
        reuse_scope_key, input_digest, embedding
      )
      SELECT $1, board_id, card_id, lifecycle_generation, $3, $4,
        input_digest, (($6::text[])[ord + 1])::public.vector
      FROM live ORDER BY board_id, card_id
      ON CONFLICT (series_id, card_id) DO UPDATE SET
        board_id = excluded.board_id,
        lifecycle_generation = excluded.lifecycle_generation,
        space_key = excluded.space_key,
        reuse_scope_key = excluded.reuse_scope_key,
        input_digest = excluded.input_digest,
        embedding = excluded.embedding
      WHERE (e.board_id, e.lifecycle_generation, e.space_key, e.reuse_scope_key, e.input_digest)
        IS DISTINCT FROM (excluded.board_id, excluded.lifecycle_generation, excluded.space_key,
          excluded.reuse_scope_key, excluded.input_digest)
        OR public.vector_dims(e.embedding) <> $5
    )
    SELECT card_id AS "cardId" FROM live ORDER BY ord`,
    [
      seriesId,
      JSON.stringify(documents),
      scope.spaceKey,
      scope.reuseScopeKey,
      scope.dimension,
      embeddings,
    ],
  );
  await db.query(`RELEASE SAVEPOINT ${SAVEPOINT}`);
  // Eligible cards include unchanged cache hits. Stale documents were skipped.
  return rows.map(({ cardId }) => cardId);
}

export async function findAnalyticsVectorNeighbors(
  db: PoolClient,
  snapshot: AnalyticsSourceSnapshot,
  scope: AnalyticsVectorScope,
  cardIds: readonly string[],
  queryEmbedding: readonly number[],
  limit: number,
): Promise<{ cardId: string; distance: number }[]> {
  validateScope(scope);
  if (!Number.isInteger(limit) || limit < 1 || limit > limits.neighbors)
    invalid();
  const seriesId = uuid(snapshot.seriesId);
  const documents = documentsFor(snapshot, cardIds, limits.neighborCandidates);
  const query = vectorLiteral(queryEmbedding, scope.dimension);
  if (!documents.length) return [];
  const { rows } = await db.query<{ cardId: string; distance: number }>(
    `${liveDocumentSql(false)}, candidates AS MATERIALIZED (
      SELECT e.card_id, e.embedding ${MATCHING_CACHE}
    )
    SELECT card_id AS "cardId", public.l2_normalize(embedding)
      OPERATOR(public.<=>) public.l2_normalize($6::public.vector) AS distance
    FROM candidates ORDER BY distance, card_id LIMIT $7::int`,
    [
      seriesId,
      JSON.stringify(documents),
      scope.spaceKey,
      scope.reuseScopeKey,
      scope.dimension,
      query,
      limit,
    ],
  );
  return rows;
}

const DISTANCE_BLOCK_SIZE = 128;
const ANALYTICS_DISTANCE_BLOCK_PAUSE_MS = 200;
const MAX_DISTANCE_BLOCK_PAUSE_MS = 200;
const DISTANCE_SAVEPOINT = 'analytics_vector_distances';

// Compute distance before grouping so a sort carries scalar pairs instead of
// two normalized vectors for every comparison in the block.
const DISTANCE_BLOCK_SQL = `
WITH points AS MATERIALIZED (
  SELECT p.idx, public.l2_normalize(e.embedding) AS embedding
  FROM unnest($2::uuid[], $3::int[]) AS p(card_id, idx)
  JOIN retro_analytics.card_embeddings e ON e.series_id = $1 AND e.card_id = p.card_id
), pairs AS MATERIALIZED (
  SELECT a.idx AS i, b.idx AS j, a.embedding OPERATOR(public.<=>) b.embedding AS distance
  FROM points a JOIN points b ON a.idx < b.idx
  WHERE a.idx < $4::int AND b.idx >= $5::int
)
SELECT i, array_agg(j ORDER BY j) AS js, array_agg(distance ORDER BY j) AS distances
FROM pairs GROUP BY i`;

async function assertDistanceReadTransaction(db: PoolClient) {
  try {
    await db.query(`SAVEPOINT ${DISTANCE_SAVEPOINT}`);
  } catch (error) {
    if ((error as { code?: string }).code === '25P01')
      throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_TRANSACTION');
    throw error;
  }
  const {
    rows: [mode],
  } = await db.query<{ isolation: string; readOnly: boolean }>(
    `SELECT current_setting('transaction_isolation') AS isolation,
      current_setting('transaction_read_only') = 'on' AS "readOnly"`,
  );
  await db.query(`RELEASE SAVEPOINT ${DISTANCE_SAVEPOINT}`);
  if (mode?.isolation !== 'repeatable read' || mode.readOnly !== true)
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_TRANSACTION');
}

function assertDistanceActive(signal: AbortSignal | undefined) {
  if (signal?.aborted)
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_ABORTED');
}

function invalidDistances(): never {
  throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_DISTANCES_INVALID');
}

// Row-major symmetric matrix ordered as snapshot.meetings and each meeting's
// cards (series lineage order, then card creation time and UUID). The caller
// owns the short REPEATABLE READ READ ONLY transaction and query deadlines.
// The preflight proves every key in the same SQL snapshot the blocks will use.
// A configured pause leaves that read snapshot open between executed blocks.
export async function loadAnalyticsDistances(
  db: PoolClient,
  snapshot: AnalyticsSourceSnapshot,
  scope: AnalyticsVectorScope,
  signal?: AbortSignal,
  interBlockPauseMs: number = ANALYTICS_DISTANCE_BLOCK_PAUSE_MS,
): Promise<{ cardIds: string[]; distances: Float64Array }> {
  assertDistanceActive(signal);
  validateScope(scope);
  if (
    !Number.isInteger(interBlockPauseMs) ||
    interBlockPauseMs < 0 ||
    interBlockPauseMs > MAX_DISTANCE_BLOCK_PAUSE_MS
  )
    invalid();
  const seriesId = uuid(snapshot.seriesId);
  const size = snapshot.meetings.reduce(
    (sum, meeting) => sum + meeting.cards.length,
    0,
  );
  if (size > ANALYTICS_SOURCE_LIMITS.cards)
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_LIMIT');
  const cardIds = snapshot.meetings.flatMap(({ cards }) =>
    cards.map(({ id }) => uuid(id)),
  );
  const documents = documentsFor(
    snapshot,
    cardIds,
    ANALYTICS_SOURCE_LIMITS.cards,
  );
  await assertDistanceReadTransaction(db);
  assertDistanceActive(signal);
  if (!size) return { cardIds, distances: new Float64Array() };

  const { rows: matched } = await db.query<{ cardId: string; ord: number }>(
    `${liveDocumentSql(false)}
      SELECT e.card_id AS "cardId", d.ord ${MATCHING_CACHE} ORDER BY d.ord`,
    [
      seriesId,
      JSON.stringify(documents),
      scope.spaceKey,
      scope.reuseScopeKey,
      scope.dimension,
    ],
  );
  assertDistanceActive(signal);
  if (matched.length < size)
    throw new AnalyticsVectorCacheError('ANALYTICS_VECTOR_CACHE_MISSING');
  if (
    matched.length !== size ||
    matched.some(({ cardId, ord }, i) => ord !== i || cardId !== cardIds[i])
  )
    invalidDistances();

  const distances = new Float64Array(size * size);
  distances.fill(-1);
  for (let index = 0; index < size; index++)
    distances[index * size + index] = 0;
  let total = 0;
  for (let left = 0; left < size; left += DISTANCE_BLOCK_SIZE) {
    const leftEnd = Math.min(left + DISTANCE_BLOCK_SIZE, size);
    const leftCards = cardIds.slice(left, leftEnd);
    const leftIndices = leftCards.map((_, index) => left + index);
    for (let right = left; right < size; right += DISTANCE_BLOCK_SIZE) {
      const rightEnd = Math.min(right + DISTANCE_BLOCK_SIZE, size);
      const diagonal = left === right;
      const expected = diagonal
        ? (leftCards.length * (leftCards.length - 1)) / 2
        : leftCards.length * (rightEnd - right);
      if (!expected) continue;
      assertDistanceActive(signal);
      if (total > 0 && interBlockPauseMs > 0) {
        try {
          await delay(interBlockPauseMs, undefined, { signal });
        } catch (error) {
          assertDistanceActive(signal);
          throw error;
        }
        assertDistanceActive(signal);
      }
      const rightCards = diagonal ? [] : cardIds.slice(right, rightEnd);
      const { rows } = await db.query<{
        i: number;
        js: number[];
        distances: number[];
      }>(DISTANCE_BLOCK_SQL, [
        seriesId,
        leftCards.concat(rightCards),
        leftIndices.concat(rightCards.map((_, index) => right + index)),
        leftEnd,
        right,
      ]);
      assertDistanceActive(signal);
      let actual = 0;
      for (const { i, js, distances: values } of rows) {
        if (
          !Number.isInteger(i) ||
          i < left ||
          i >= leftEnd ||
          !Array.isArray(js) ||
          !Array.isArray(values) ||
          js.length !== values.length
        )
          invalidDistances();
        for (const [index, j] of js.entries()) {
          const value = values[index];
          if (
            !Number.isInteger(j) ||
            j < right ||
            j >= rightEnd ||
            j <= i ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > 2 ||
            distances[i * size + j] !== -1
          )
            invalidDistances();
          distances[i * size + j] = value;
          distances[j * size + i] = value;
          actual++;
        }
      }
      if (actual !== expected) invalidDistances();
      total += actual;
    }
  }
  if (total !== (size * (size - 1)) / 2) invalidDistances();
  return { cardIds, distances };
}
