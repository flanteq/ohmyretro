import { setTimeout as delay } from 'node:timers/promises';
import type { PoolClient } from 'pg';
import type { AnalyticsSourceSnapshot } from './source';
import { loadAnalyticsDistances } from './vector-cache';

jest.mock('node:timers/promises', () => ({ setTimeout: jest.fn() }));

const mockedDelay = jest.mocked(delay);

const seriesId = '00000000-0000-4000-8000-000000000001';
const boardId = '00000000-0000-4000-8000-000000000002';
const columnId = '00000000-0000-4000-8000-000000000003';
const scope = {
  spaceKey: 'a'.repeat(64),
  reuseScopeKey: 'b'.repeat(64),
  dimension: 2,
};

function fixture(size: number): AnalyticsSourceSnapshot {
  const createdAt = '2026-12-01T10:00:00.123456Z';
  return {
    version: 'analytics-source-v1',
    seriesId,
    canStart: true,
    digest: 'c'.repeat(64),
    meetings: [
      {
        id: boardId,
        order: 1,
        createdAt,
        lifecycleGeneration: '0',
        contentDigest: 'd'.repeat(64),
        columns: [{ id: columnId, name: 'Ideas', position: 0 }],
        cards: Array.from({ length: size }, (_, i) => ({
          id: `00000000-0000-4000-8000-${(size - i + 99).toString(16).padStart(12, '0')}`,
          columnId,
          parentId: null,
          createdAt,
          text: `Idea ${i}`,
        })),
      },
    ],
  };
}

type PairRow = { i: number; js: number[]; distances: number[] };
type MatchRow = { cardId: string; ord: number };
type Mode = { isolation: string; readOnly: boolean };

function client(overrides?: {
  matches?: (rows: MatchRow[]) => MatchRow[];
  pairs?: (rows: PairRow[]) => PairRow[];
  mode?: Mode;
  outsideTransaction?: boolean;
}) {
  const query = jest.fn((sql: string, values: unknown[] = []) => {
    if (sql.startsWith('SAVEPOINT') && overrides?.outsideTransaction)
      return Promise.reject(
        Object.assign(new Error('SAVEPOINT requires a transaction'), {
          code: '25P01',
        }),
      );
    if (sql.includes("current_setting('transaction_isolation')"))
      return Promise.resolve({
        rows: [
          overrides?.mode ?? { isolation: 'repeatable read', readOnly: true },
        ],
      });
    if (sql.includes('ORDER BY d.ord')) {
      const inputs = JSON.parse(values[1] as string) as {
        card_id: string;
        ord: number;
      }[];
      const rows = inputs.map(({ card_id, ord }) => ({ cardId: card_id, ord }));
      return Promise.resolve({
        rows: overrides?.matches ? overrides.matches(rows) : rows,
      });
    }
    if (sql.includes('WITH points AS MATERIALIZED')) {
      const indices = values[2] as number[];
      const left = indices.filter((i) => i < (values[3] as number));
      const right = indices.filter((i) => i >= (values[4] as number));
      const rows = left.flatMap((i) => {
        const js = right.filter((j) => j > i);
        return js.length
          ? [{ i, js, distances: js.map((j) => (i + j) % 3) }]
          : [];
      });
      return Promise.resolve({
        rows: overrides?.pairs ? overrides.pairs(rows) : rows,
      });
    }
    return Promise.resolve({ rows: [] });
  });
  return { db: { query } as unknown as PoolClient, query };
}

describe('analytics full vector distances', () => {
  beforeEach(() => mockedDelay.mockReset());

  it('fills one symmetric row-major matrix across several pair blocks in snapshot order', async () => {
    const snapshot = fixture(260);
    const { db, query } = client();
    const result = await loadAnalyticsDistances(db, snapshot, scope);
    expect(result.cardIds).toEqual(
      snapshot.meetings[0].cards.map((card) => card.id),
    );
    expect(result.distances).toBeInstanceOf(Float64Array);
    expect(result.distances).toEqual(
      Float64Array.from({ length: 260 * 260 }, (_, index) => {
        const i = Math.floor(index / 260);
        const j = index % 260;
        return i === j ? 0 : (i + j) % 3;
      }),
    );
    const blocks = query.mock.calls.filter(([sql]) =>
      sql.includes('WITH points AS MATERIALIZED'),
    );
    expect(blocks).toHaveLength(6);
    expect(mockedDelay).toHaveBeenCalledTimes(5);
    expect(mockedDelay).toHaveBeenLastCalledWith(200, undefined, {
      signal: undefined,
    });
    expect(
      blocks.every(
        ([, parameters]) => (parameters?.[1] as string[]).length <= 256,
      ),
    ).toBe(true);
  });

  it('pauses only between nonempty blocks and returns the same complete matrix', async () => {
    const snapshot = fixture(257);
    const unpaced = await loadAnalyticsDistances(
      client().db,
      snapshot,
      scope,
      undefined,
      0,
    );
    expect(mockedDelay).not.toHaveBeenCalled();
    const steps: string[] = [];
    const { db } = client({
      pairs: (rows) => {
        steps.push('block');
        return rows;
      },
    });
    mockedDelay.mockImplementation(() => {
      steps.push('pause');
      return Promise.resolve();
    });
    const signal = new AbortController().signal;
    const paced = await loadAnalyticsDistances(db, snapshot, scope, signal, 25);
    expect(paced).toEqual(unpaced);
    expect(steps).toEqual([
      'block',
      'pause',
      'block',
      'pause',
      'block',
      'pause',
      'block',
      'pause',
      'block',
    ]);
    expect(mockedDelay).toHaveBeenCalledTimes(4);
    expect(mockedDelay).toHaveBeenLastCalledWith(25, undefined, { signal });
  });

  it('stops during a pause without starting the next query', async () => {
    const controller = new AbortController();
    const { db, query } = client();
    mockedDelay.mockImplementationOnce(() => {
      controller.abort();
      const reason: unknown = controller.signal.reason;
      if (!(reason instanceof Error))
        throw new Error('Expected an abort error');
      return Promise.reject(reason);
    });
    await expect(
      loadAnalyticsDistances(db, fixture(130), scope, controller.signal, 200),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_ABORTED' });
    expect(mockedDelay).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(5);
  });

  it.each([-1, 201, 0.5, NaN, null])(
    'rejects invalid pause %s before SQL',
    async (pause) => {
      const { db, query } = client();
      await expect(
        loadAnalyticsDistances(
          db,
          fixture(130),
          scope,
          undefined,
          pause as number,
        ),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_INVALID' });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it.each([0, 1])('does not compute a pair for %i card(s)', async (size) => {
    const { db, query } = client();
    const result = await loadAnalyticsDistances(db, fixture(size), scope);
    expect(result.cardIds).toHaveLength(size);
    expect([...result.distances]).toEqual(Array<number>(size).fill(0));
    expect(query).toHaveBeenCalledTimes(3 + size);
  });

  it('refuses a missing vector before calculating any block', async () => {
    const { db, query } = client({ matches: (rows) => rows.slice(0, -1) });
    await expect(
      loadAnalyticsDistances(db, fixture(3), scope),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_VECTOR_CACHE_MISSING',
    });
    expect(query).toHaveBeenCalledTimes(4);
  });

  it('rejects duplicate preflight identities', async () => {
    const { db } = client({ matches: (rows) => [rows[0], rows[0], rows[2]] });
    await expect(
      loadAnalyticsDistances(db, fixture(3), scope),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_VECTOR_DISTANCES_INVALID',
    });
  });

  it.each<{ name: string; corrupt: (rows: PairRow[]) => PairRow[] }>([
    {
      name: 'duplicate coordinates',
      corrupt: (rows) => [rows[0], rows[0], rows[1]],
    },
    { name: 'missing coordinates', corrupt: (rows) => rows.slice(1) },
    {
      name: 'out-of-range coordinates',
      corrupt: (rows) => [{ ...rows[0], js: [1, 3] }, rows[1]],
    },
    {
      name: 'invalid distance',
      corrupt: (rows) => [{ ...rows[0], distances: [0, 2.1] }, rows[1]],
    },
    {
      name: 'non-finite distance',
      corrupt: (rows) => [{ ...rows[0], distances: [0, NaN] }, rows[1]],
    },
  ])('does not return a matrix with $name', async ({ corrupt }) => {
    const { db } = client({ pairs: corrupt });
    await expect(
      loadAnalyticsDistances(db, fixture(3), scope),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_VECTOR_DISTANCES_INVALID',
    });
  });

  it.each([
    { isolation: 'read committed', readOnly: true },
    { isolation: 'repeatable read', readOnly: false },
  ])('requires REPEATABLE READ READ ONLY', async (mode) => {
    const { db, query } = client({ mode });
    await expect(
      loadAnalyticsDistances(db, fixture(3), scope),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_VECTOR_CACHE_TRANSACTION',
    });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('rejects autocommit and limits sources before querying', async () => {
    const { db, query } = client({ outsideTransaction: true });
    await expect(
      loadAnalyticsDistances(db, fixture(2001), scope),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_VECTOR_CACHE_LIMIT',
    });
    expect(query).not.toHaveBeenCalled();
    await expect(
      loadAnalyticsDistances(db, fixture(3), scope),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_VECTOR_CACHE_TRANSACTION',
    });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('stops on an abort after a block and discards buffered data', async () => {
    const controller = new AbortController();
    const { db, query } = client({
      pairs: (rows) => {
        controller.abort();
        return rows;
      },
    });
    await expect(
      loadAnalyticsDistances(db, fixture(130), scope, controller.signal),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_ABORTED' });
    expect(query).toHaveBeenCalledTimes(5);
    await expect(
      loadAnalyticsDistances(db, fixture(130), scope, controller.signal),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_ABORTED' });
    expect(query).toHaveBeenCalledTimes(5);
  });
});
