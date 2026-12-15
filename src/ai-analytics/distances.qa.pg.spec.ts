import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { databaseFromUrl } from '../../test/config-fixture';
import { stub } from '../../test/test-types';
import {
  buildAnalyticsSourceSnapshot,
  type AnalyticsSourceSnapshot,
} from './source';
import { rebuildAnalyticsTopics } from './topics';
import {
  loadAnalyticsDistances,
  storeAnalyticsVectorCache,
} from './vector-cache';

const describeDistances =
  process.env.RUN_ANALYTICS_DISTANCES_PG_TESTS === '1'
    ? describe
    : describe.skip;
const DB_NAME = 'retro_analytics_distances_qa';
const SCOPE = {
  spaceKey: 'a'.repeat(64),
  reuseScopeKey: 'b'.repeat(64),
  dimension: 3,
};
const RANGE = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
const VECTOR = [1, 0, 0];

function plane(angle: number) {
  return [Math.fround(Math.cos(angle)), Math.fround(Math.sin(angle)), 0];
}

function corpusVectors() {
  const vectors = Array.from({ length: 300 }, () => [-1, 0, 0]);
  vectors[0] = plane(0);
  vectors[256] = plane(0.6);
  for (let neighbor = 1; neighbor <= 33; neighbor++) {
    vectors[neighbor] = plane(-0.02 - 0.002 * neighbor);
    vectors[256 + neighbor] = plane(0.62 + 0.002 * neighbor);
  }
  return vectors;
}

function cosineDistance(a: readonly number[], b: readonly number[]) {
  const ab = a.reduce(
    (total, component, index) => total + component * b[index],
    0,
  );
  return 1 - ab / (Math.hypot(...a) * Math.hypot(...b));
}

describeDistances(
  'Independent exact distance matrix on PostgreSQL + pgvector',
  () => {
    let pool: Pool;
    let firstSource: AnalyticsSourceSnapshot;
    const vectors = corpusVectors();

    beforeAll(async () => {
      const raw = process.env.ANALYTICS_DISTANCES_QA_DSN;
      if (!raw)
        throw new Error('Explicit Analytics distance QA database is required');
      const target = databaseFromUrl(raw);
      if (
        target.host !== 'db' ||
        target.port !== 5432 ||
        target.name !== DB_NAME
      )
        throw new Error(
          'Analytics distance tests require the isolated QA database',
        );
      pool = new Pool({
        connectionString: raw,
        max: 4,
        connectionTimeoutMillis: 10000,
        statement_timeout: 15000,
      });
      const { rows } = await pool.query<{ database: string; vector: string }>(
        `SELECT current_database() AS database, (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector`,
      );
      expect(rows[0].database).toBe(DB_NAME);
      expect(rows[0].vector).toMatch(/^0\./);
      ({ source: firstSource } = await createSeries([150, 150]));
      await fill(firstSource, vectors);
    }, 30000);

    afterAll(async () => {
      await pool?.end();
    });

    async function transaction<T>(
      work: (db: PoolClient) => Promise<T>,
      begin = 'BEGIN',
    ) {
      const db = await pool.connect();
      try {
        await db.query(begin);
        const result = await work(db);
        await db.query('COMMIT');
        return result;
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally {
        db.release();
      }
    }

    async function createSeries(sizes: readonly number[]) {
      const series = randomUUID();
      const owner = randomUUID();
      const source = await transaction(async (db) => {
        await db.query(
          "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,'Synthetic distances QA','google',$1::text)",
          [owner],
        );
        await db.query(
          "INSERT INTO retro_series(id,name) VALUES($1,'Distances QA')",
          [series],
        );
        let previous: string | null = null;
        for (const size of sizes) {
          const board = randomUUID();
          const column = randomUUID();
          await db.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [board, series, previous],
          );
          await db.query(
            "INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,'Distances QA','closed',false,$2)",
            [board, series],
          );
          await db.query(
            "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',statement_timestamp(),'owner')",
            [board, owner],
          );
          await db.query(
            "INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,'Improve')",
            [column, board],
          );
          await db.query(
            `INSERT INTO column_cards(column_id,author_id,text,created_at)
           SELECT $1,$2,'Synthetic distance source ' || n,
              '2026-01-01T00:00:00Z'::timestamptz + n * interval '1 millisecond'
           FROM generate_series(1,$3::int) AS n`,
            [column, owner, size],
          );
          previous = board;
        }
        return buildAnalyticsSourceSnapshot(db, series, owner);
      });
      return { owner, source };
    }

    function ids(source: AnalyticsSourceSnapshot) {
      return source.meetings.flatMap(({ cards }) => cards.map(({ id }) => id));
    }

    async function fill(
      source: AnalyticsSourceSnapshot,
      embeddings: readonly (readonly number[])[],
    ) {
      const cards = ids(source);
      const entries = embeddings.map((embedding, index) => ({
        cardId: cards[index],
        embedding,
      }));
      for (let start = 0; start < entries.length; start += 64) {
        const batch = entries.slice(start, start + 64);
        const stored = await transaction((db) =>
          storeAnalyticsVectorCache(db, source, SCOPE, batch),
        );
        expect(stored).toEqual(batch.map(({ cardId }) => cardId));
      }
    }

    function load(
      source: AnalyticsSourceSnapshot,
      scope = SCOPE,
      signal?: AbortSignal,
      pauseMs = 0,
    ) {
      return transaction(
        (db) => loadAnalyticsDistances(db, source, scope, signal, pauseMs),
        RANGE,
      );
    }

    it('matches the independent full matrix across 300 cards, including a cross-block pair beyond both top-32 lists', async () => {
      const matrix = await load(firstSource);
      const n = vectors.length;
      expect(matrix.cardIds).toEqual(ids(firstSource));
      expect(matrix.distances).toBeInstanceOf(Float64Array);
      expect(matrix.distances.length).toBe(n * n);
      let maxError = 0;
      let maxSymmetryDifference = 0;
      for (let left = 0; left < n; left++) {
        expect(matrix.distances[left * n + left]).toBe(0);
        for (let right = left + 1; right < n; right++) {
          const measured = matrix.distances[left * n + right];
          const expected = cosineDistance(vectors[left], vectors[right]);
          maxError = Math.max(maxError, Math.abs(measured - expected));
          maxSymmetryDifference = Math.max(
            maxSymmetryDifference,
            Math.abs(measured - matrix.distances[right * n + left]),
          );
        }
      }
      expect(maxError).toBeLessThan(1e-6);
      expect(maxSymmetryDifference).toBe(0);
      const link = matrix.distances[256];
      expect(link).toBeCloseTo(1 - Math.cos(0.6), 6);
      expect(1 - link).toBeGreaterThan(0.8);
      for (const endpoint of [0, 256]) {
        const row = matrix.distances.subarray(endpoint * n, (endpoint + 1) * n);
        const nearer = row.filter(
          (distance, index) => index !== endpoint && distance < link,
        );
        expect(nearer.length).toBe(33);
      }
    });

    it('keeps every pair and its exact value at the 2000-card boundary with inter-block pacing', async () => {
      const { source } = await createSeries(
        Array.from({ length: 20 }, () => 100),
      );
      const ensemble = Array.from({ length: 2000 }, (_, index) =>
        plane(index * 0.013 + Math.sin(index * 0.1)),
      );
      await fill(source, ensemble);
      const unpaced = await load(source);
      const paced = await load(source, SCOPE, undefined, 5);
      expect(unpaced.cardIds).toEqual(ids(source));
      expect(paced.cardIds).toEqual(unpaced.cardIds);
      expect(unpaced.distances.length).toBe(4_000_000);
      expect(paced.distances.length).toBe(unpaced.distances.length);
      const unpacedBytes = Buffer.from(
        unpaced.distances.buffer,
        unpaced.distances.byteOffset,
        unpaced.distances.byteLength,
      );
      const pacedBytes = Buffer.from(
        paced.distances.buffer,
        paced.distances.byteOffset,
        paced.distances.byteLength,
      );
      expect(pacedBytes.equals(unpacedBytes)).toBe(true);

      const norms = ensemble.map(([x, y]) => Math.hypot(x, y));
      let maxError = 0;
      let maxSymmetryDifference = 0;
      for (let left = 0; left < ensemble.length; left++) {
        const [ax, ay] = ensemble[left];
        const row = left * ensemble.length;
        expect(paced.distances[row + left]).toBe(0);
        for (let right = left + 1; right < ensemble.length; right++) {
          const [bx, by] = ensemble[right];
          const independent =
            1 - (ax * bx + ay * by) / (norms[left] * norms[right]);
          const measured = paced.distances[row + right];
          maxError = Math.max(maxError, Math.abs(measured - independent));
          maxSymmetryDifference = Math.max(
            maxSymmetryDifference,
            Math.abs(
              measured - paced.distances[right * ensemble.length + left],
            ),
          );
        }
      }
      expect(maxError).toBeLessThan(1e-6);
      expect(maxSymmetryDifference).toBe(0);
    }, 60000);

    it('requires a read-only repeatable read and handles both empty and approved singleton windows', async () => {
      const empty = await createSeries([0, 0]);
      const single = await createSeries([0, 1]);
      await expect(load(empty.source)).resolves.toEqual({
        cardIds: [],
        distances: new Float64Array(),
      });
      await expect(
        transaction((db) => loadAnalyticsDistances(db, empty.source, SCOPE)),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_TRANSACTION' });
      await expect(
        transaction(
          (db) => loadAnalyticsDistances(db, empty.source, SCOPE),
          'BEGIN ISOLATION LEVEL REPEATABLE READ',
        ),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_TRANSACTION' });
      await expect(load(single.source)).rejects.toMatchObject({
        code: 'ANALYTICS_VECTOR_CACHE_MISSING',
      });
      await fill(single.source, [VECTOR]);
      await expect(load(single.source)).resolves.toEqual({
        cardIds: ids(single.source),
        distances: Float64Array.from([0]),
      });
    });

    it('fails closed with incomplete cache, incompatible dimension/route, or a foreign series', async () => {
      const fixture = await createSeries([1, 1]);
      await fill(fixture.source, [VECTOR]);
      await expect(load(fixture.source)).rejects.toMatchObject({
        code: 'ANALYTICS_VECTOR_CACHE_MISSING',
      });
      await fill(fixture.source, [VECTOR, [0, 1, 0]]);
      for (const scope of [
        { ...SCOPE, dimension: 2 },
        { ...SCOPE, reuseScopeKey: 'c'.repeat(64) },
        { ...SCOPE, spaceKey: 'd'.repeat(64) },
      ]) {
        await expect(load(fixture.source, scope)).rejects.toMatchObject({
          code: 'ANALYTICS_VECTOR_CACHE_MISSING',
        });
      }
      await expect(
        load({ ...fixture.source, seriesId: firstSource.seriesId }),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_MISSING' });
      expect((await load(fixture.source)).distances[1]).toBeCloseTo(1, 6);
    });

    it('does not return a matrix from a stale source but honors one already pinned SQL snapshot', async () => {
      const fixture = await createSeries([1, 1]);
      const [changed] = ids(fixture.source);
      await fill(fixture.source, [VECTOR, [0, 1, 0]]);
      await transaction(async (db) => {
        // Pin the transaction before a separately committed edit to the source.
        await db.query('SELECT id FROM column_cards WHERE id=$1', [changed]);
        await pool.query(
          "UPDATE column_cards SET text='Changed after snapshot' WHERE id=$1",
          [changed],
        );
        expect(
          (await loadAnalyticsDistances(db, fixture.source, SCOPE))
            .distances[1],
        ).toBeCloseTo(1, 6);
      }, RANGE);
      await expect(load(fixture.source)).rejects.toMatchObject({
        code: 'ANALYTICS_VECTOR_CACHE_MISSING',
      });
      const current = await transaction((db) =>
        buildAnalyticsSourceSnapshot(
          db,
          fixture.source.seriesId,
          fixture.owner,
        ),
      );
      await expect(load(current)).rejects.toMatchObject({
        code: 'ANALYTICS_VECTOR_CACHE_MISSING',
      });
      await fill(current, [
        [0, 1, 0],
        [0, 1, 0],
      ]);
      expect((await load(current)).distances[1]).toBeCloseTo(0, 6);
    });

    it('rejects a pre-aborted job and stops after the active SQL block when cancellation fires', async () => {
      const alreadyAborted = new AbortController();
      alreadyAborted.abort();
      await expect(
        load(firstSource, SCOPE, alreadyAborted.signal),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_ABORTED' });
      const controller = new AbortController();
      let realBlocks = 0;
      await transaction(async (db) => {
        const instrumented = stub<PoolClient>({
          query: async (sql: string, values?: unknown[]) => {
            const result = await db.query(sql, values);
            if (sql.includes('WITH points AS MATERIALIZED')) {
              realBlocks++;
              controller.abort();
            }
            return result;
          },
        });
        await expect(
          loadAnalyticsDistances(
            instrumented,
            firstSource,
            SCOPE,
            controller.signal,
          ),
        ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_ABORTED' });
        expect(realBlocks).toBe(1);
        await expect(db.query('SELECT 1 AS alive')).resolves.toMatchObject({
          rows: [{ alive: 1 }],
        });
      }, RANGE);
    });

    it('cancels a paced matrix between nonempty blocks and leaves the SQL client usable', async () => {
      const controller = new AbortController();
      let completedBlocks = 0;
      await transaction(async (db) => {
        const instrumented = stub<PoolClient>({
          query: async (sql: string, values?: unknown[]) => {
            const result = await db.query(sql, values);
            if (sql.includes('WITH points AS MATERIALIZED')) {
              completedBlocks++;
              // The completed-query continuation reaches the pause before
              // this macrotask runs and interrupts the pending delay.
              if (completedBlocks === 1) setImmediate(() => controller.abort());
            }
            return result;
          },
        });
        await expect(
          loadAnalyticsDistances(
            instrumented,
            firstSource,
            SCOPE,
            controller.signal,
            50,
          ),
        ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_ABORTED' });
        expect(completedBlocks).toBe(1);
        await expect(db.query('SELECT 1 AS alive')).resolves.toMatchObject({
          rows: [{ alive: 1 }],
        });
      }, RANGE);
    });

    it('keeps later paced blocks pinned while the board writer replaces a cache entry', async () => {
      const { source, owner } = await createSeries([75, 75]);
      const lastMeeting = source.meetings.at(-1)!;
      const changed = lastMeeting.cards.at(-1)!.id;
      await fill(
        source,
        ids(source).map(() => VECTOR),
      );
      const current = await transaction(async (db) => {
        const writer: { committed?: Promise<AnalyticsSourceSnapshot> } = {};
        let blocks = 0;
        const instrumented = stub<PoolClient>({
          query: async (sql: string, values?: unknown[]) => {
            if (!sql.includes('WITH points AS MATERIALIZED'))
              return db.query(sql, values);
            if (writer.committed) await writer.committed;
            const result = await db.query(sql, values);
            if (++blocks === 1) {
              writer.committed = transaction(async (edit) => {
                await edit.query("SET LOCAL lock_timeout = '2s'");
                await edit.query(
                  'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
                  [lastMeeting.id],
                );
                await edit.query(
                  "UPDATE column_cards SET text='Changed and re-embedded mid-matrix' WHERE id=$1",
                  [changed],
                );
                const current = await buildAnalyticsSourceSnapshot(
                  edit,
                  source.seriesId,
                  owner,
                );
                expect(
                  await storeAnalyticsVectorCache(edit, current, SCOPE, [
                    { cardId: changed, embedding: [0, 1, 0] },
                  ]),
                ).toEqual([changed]);
                return current;
              });
              // The next block awaits the writer, including COMMIT.
              void writer.committed.catch(() => undefined);
            }
            return result;
          },
        });
        const matrix = await loadAnalyticsDistances(
          instrumented,
          source,
          SCOPE,
          undefined,
          15,
        );
        expect(blocks).toBe(3);
        expect(matrix.cardIds.at(-1)).toBe(changed);
        expect(matrix.distances[149]).toBe(0);
        if (!writer.committed)
          throw new Error('Expected the concurrent writer');
        return writer.committed;
      }, RANGE);
      expect(current.digest).not.toBe(source.digest);
      await expect(load(source)).rejects.toMatchObject({
        code: 'ANALYTICS_VECTOR_CACHE_MISSING',
      });
      expect((await load(current)).distances[149]).toBeCloseTo(1, 6);
    });

    it('rebuilds topics from the approved window and links an old singleton after another meeting closes', async () => {
      const fixture = await createSeries([1, 1, 2]);
      const [old, unrelated, next] = fixture.source.meetings;
      const refresh = () =>
        transaction((db) =>
          buildAnalyticsSourceSnapshot(
            db,
            fixture.source.seriesId,
            fixture.owner,
          ),
        );
      await pool.query("UPDATE boards SET phase='discussion' WHERE id=$1", [
        next.id,
      ]);
      const earlier = await refresh();
      await fill(earlier, [VECTOR, [0, 1, 0]]);
      const model = 'text-embedding-3-small';
      expect(await rebuildAnalyticsTopics(pool, earlier, SCOPE, model)).toEqual(
        [
          {
            cardIds: [old.cards[0].id],
            meetings: [{ id: old.id, order: 1, cardCount: 1 }],
          },
          {
            cardIds: [unrelated.cards[0].id],
            meetings: [{ id: unrelated.id, order: 2, cardCount: 1 }],
          },
        ],
      );

      await pool.query("UPDATE boards SET phase='closed' WHERE id=$1", [
        next.id,
      ]);
      const later = await refresh();
      await transaction((db) =>
        storeAnalyticsVectorCache(
          db,
          later,
          SCOPE,
          next.cards.map(({ id }) => ({ cardId: id, embedding: VECTOR })),
        ),
      );
      expect(await rebuildAnalyticsTopics(pool, later, SCOPE, model)).toEqual([
        {
          cardIds: [old.cards[0].id, ...next.cards.map(({ id }) => id)],
          meetings: [
            { id: old.id, order: 1, cardCount: 1 },
            { id: next.id, order: 3, cardCount: 2 },
          ],
        },
        {
          cardIds: [unrelated.cards[0].id],
          meetings: [{ id: unrelated.id, order: 2, cardCount: 1 }],
        },
      ]);
    });
  },
);
