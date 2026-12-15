import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AnalyticsSourceSnapshot } from './source';
import {
  ANALYTICS_VECTOR_CACHE_LIMITS,
  findAnalyticsVectorNeighbors,
  lookupAnalyticsVectorCache,
  storeAnalyticsVectorCache,
} from './vector-cache';

const seriesId = '00000000-0000-4000-8000-000000000001';
const boardId = '00000000-0000-4000-8000-000000000002';
const cardId = '00000000-0000-4000-8000-000000000003';
const columnId = '00000000-0000-4000-8000-000000000004';
const text = 'Идея e\u0301\n\t ';
const scope = {
  spaceKey: 'a'.repeat(64),
  reuseScopeKey: 'b'.repeat(64),
  dimension: 2,
};
const createdAt = '2026-12-01T10:00:00.123456Z';
const snapshot: AnalyticsSourceSnapshot = {
  version: 'analytics-source-v1',
  seriesId,
  canStart: true,
  digest: 'c'.repeat(64),
  meetings: [
    {
      id: boardId,
      order: 1,
      createdAt,
      lifecycleGeneration: '9007199254740993',
      contentDigest: 'd'.repeat(64),
      columns: [{ id: columnId, name: 'Ideas', position: 0 }],
      cards: [{ id: cardId, columnId, parentId: null, createdAt, text }],
    },
  ],
};

function client() {
  const query = jest.fn<Promise<unknown>, [string, unknown[]?]>();
  return { db: { query } as unknown as PoolClient, query };
}

function parseJsonParameter(value: unknown): unknown {
  if (typeof value !== 'string') throw new Error('Expected a JSON parameter');
  return JSON.parse(value) as unknown;
}

describe('analytics vector cache', () => {
  it('binds the hash to the unmodified provider input and reads canonical float32', async () => {
    const { db, query } = client();
    query.mockResolvedValue({ rows: [{ cardId, embedding: '[0.1,1]' }] });
    await expect(
      lookupAnalyticsVectorCache(db, snapshot, scope, [cardId]),
    ).resolves.toEqual([{ cardId, embedding: [Math.fround(0.1), 1] }]);
    const [sql, params] = query.mock.calls[0];
    expect(sql).not.toContain(text);
    expect(params?.slice(2)).toEqual([
      scope.spaceKey,
      scope.reuseScopeKey,
      scope.dimension,
    ]);
    expect(parseJsonParameter(params?.[1])).toEqual([
      {
        card_id: cardId,
        board_id: boardId,
        column_id: columnId,
        parent_id: null,
        lifecycle_generation: '9007199254740993',
        payload: text,
        input_digest: createHash('sha256').update(text, 'utf8').digest('hex'),
        ord: 0,
      },
    ]);
  });

  it.each(
    [
      [],
      [0, -0],
      [1e-60, -0],
      [Infinity, 1],
      [NaN, 1],
      [1e40, 1],
      Array<number>(2),
    ].map((embedding) => ({ embedding })),
  )(
    'rejects malformed or nonrepresentable vectors before SQL: $embedding',
    async ({ embedding }) => {
      const { db, query } = client();
      await expect(
        storeAnalyticsVectorCache(db, snapshot, scope, [{ cardId, embedding }]),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_INVALID' });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...scope, spaceKey: 'a'.repeat(64) + '\n' },
    { ...scope, reuseScopeKey: 'A'.repeat(64) },
    { ...scope, dimension: 0 },
    { ...scope, dimension: 16001 },
  ])('rejects invalid scope before SQL', async (invalidScope) => {
    const { db, query } = client();
    await expect(
      lookupAnalyticsVectorCache(db, snapshot, invalidScope, [cardId]),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_INVALID' });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([[columnId], [cardId, cardId], ['invalid']])(
    'rejects identifiers that are missing, malformed or duplicate',
    async (...ids) => {
      const { db, query } = client();
      await expect(
        lookupAnalyticsVectorCache(db, snapshot, scope, ids),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_INVALID' });
      expect(query).not.toHaveBeenCalled();
    },
  );

  it('limits both document count and batch component count before SQL', async () => {
    const { db, query } = client();
    await expect(
      lookupAnalyticsVectorCache(
        db,
        snapshot,
        scope,
        Array<string>(ANALYTICS_VECTOR_CACHE_LIMITS.batchCards + 1).fill(
          cardId,
        ),
      ),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_LIMIT' });
    await expect(
      storeAnalyticsVectorCache(
        db,
        snapshot,
        { ...scope, dimension: 16000 },
        Array(9).fill({ cardId, embedding: [] }),
      ),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_LIMIT' });
    expect(query).not.toHaveBeenCalled();
  });

  it('limits neighbors and requires a valid search vector even when there are no candidates', async () => {
    const { db, query } = client();
    await expect(
      findAnalyticsVectorNeighbors(db, snapshot, scope, [], [1, 0], 33),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_INVALID' });
    await expect(
      findAnalyticsVectorNeighbors(db, snapshot, scope, [], [0, 0], 1),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_INVALID' });
    await expect(
      findAnalyticsVectorNeighbors(db, snapshot, scope, [], [1, 0], 1),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('requires an explicit transaction and rejects a fixed snapshot before acquiring board locks', async () => {
    const absent = client();
    absent.query.mockRejectedValue({ code: '25P01' });
    const entries = [{ cardId, embedding: [1, 0] }];
    await expect(
      storeAnalyticsVectorCache(absent.db, snapshot, scope, entries),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_TRANSACTION' });
    expect(absent.query).toHaveBeenCalledTimes(1);

    const fixed = client();
    fixed.query
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ isolation: 'repeatable read' }] })
      .mockResolvedValueOnce({});
    await expect(
      storeAnalyticsVectorCache(fixed.db, snapshot, scope, entries),
    ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_TRANSACTION' });
    expect(fixed.query).toHaveBeenCalledTimes(3);
    expect(fixed.query.mock.calls[2][0]).toMatch(/^RELEASE SAVEPOINT /);
  });

  it('locks boards and rechecks narrow metadata before writing vectors in input order', async () => {
    const { db, query } = client();
    const secondCardId = '00000000-0000-4000-8000-000000000005';
    const meeting = snapshot.meetings[0];
    const source = {
      ...snapshot,
      meetings: [
        {
          ...meeting,
          cards: [...meeting.cards, { ...meeting.cards[0], id: secondCardId }],
        },
      ],
    };
    query
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ isolation: 'read committed' }] })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ cardId: secondCardId }, { cardId }] })
      .mockResolvedValueOnce({});
    await expect(
      storeAnalyticsVectorCache(db, source, scope, [
        { cardId: secondCardId, embedding: [0.2, 1] },
        { cardId, embedding: [0.1, -0] },
      ]),
    ).resolves.toEqual([secondCardId, cardId]);
    const [lock, write] = query.mock.calls.slice(2, 4);
    expect(lock[0]).toContain('ORDER BY id FOR UPDATE');
    expect(lock[1]).toEqual([seriesId, [boardId]]);
    expect(write[0]).toContain('FOR SHARE OF c, k');
    expect(write[0]).toContain('(($6::text[])[ord + 1])::public.vector');
    const metadata = parseJsonParameter(write[1]?.[1]);
    expect(metadata).toMatchObject([
      { card_id: cardId, ord: 1 },
      { card_id: secondCardId, ord: 0 },
    ]);
    if (!Array.isArray(metadata)) throw new Error('Expected metadata rows');
    expect(
      metadata.every(
        (entry: unknown) =>
          typeof entry === 'object' &&
          entry !== null &&
          !Object.hasOwn(entry, 'embedding'),
      ),
    ).toBe(true);
    const vectors = write[1]?.[5];
    if (!Array.isArray(vectors)) throw new Error('Expected a vector batch');
    expect(vectors.map(parseJsonParameter)).toEqual([
      [Math.fround(0.2), 1],
      [Math.fround(0.1), 0],
    ]);
  });
});
