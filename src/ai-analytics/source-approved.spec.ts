import type { PoolClient } from 'pg';
import { buildAnalyticsSourceSnapshot } from './source';

const seriesId = '00000000-0000-4000-8000-000000000001';
const ownerId = '00000000-0000-4000-8000-000000000002';
const approved = [
  { id: '00000000-0000-4000-8000-000000000003', order: 2 },
  { id: '00000000-0000-4000-8000-000000000004', order: 4 },
];
const sourceMeetings = approved.map((meeting) => ({
  ...meeting,
  lifecycleGeneration: '2',
  createdAt: '2026-12-01T10:00:00.123456Z',
  columns: [],
  cards: [],
}));

describe('approved analytics source references', () => {
  it('retains the original snapshot digest when rehydrating the same nonconsecutive sources', async () => {
    const query = jest
      .fn<Promise<unknown>, [string, unknown[]]>()
      .mockResolvedValue({ rows: [{ error: null, meetings: sourceMeetings }] });
    const db = { query } as unknown as PoolClient;
    const original = await buildAnalyticsSourceSnapshot(db, seriesId, ownerId);
    const rebuilt = await buildAnalyticsSourceSnapshot(db, seriesId, ownerId, {
      meetings: approved,
    });
    expect(rebuilt).toEqual(original);
    expect(query.mock.calls[0][1][4]).toBeNull();
    expect(query.mock.calls[1][1][4]).toBe(
      JSON.stringify(approved.map(({ id, order }) => ({ id, depth: order }))),
    );
  });

  it('does not rehydrate a partial approved history', async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [{ error: null, meetings: sourceMeetings.slice(0, 1) }],
    });
    const db = { query } as unknown as PoolClient;
    await expect(
      buildAnalyticsSourceSnapshot(db, seriesId, ownerId, {
        meetings: approved,
      }),
    ).rejects.toMatchObject({ code: 'ANALYTICS_SOURCE_INCONSISTENT' });
  });

  it('rejects duplicate or reordered references before SQL', async () => {
    const query = jest.fn();
    const db = { query } as unknown as PoolClient;
    for (const meetings of [
      [approved[0], { ...approved[0], order: 4 }],
      [...approved].reverse(),
    ]) {
      await expect(
        buildAnalyticsSourceSnapshot(db, seriesId, ownerId, { meetings }),
      ).rejects.toMatchObject({ code: 'ANALYTICS_SOURCE_INCONSISTENT' });
    }
    expect(query).not.toHaveBeenCalled();
  });
});
