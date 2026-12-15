import {
  evaluateAnalyticsReportFreshness,
  type AnalyticsFreshnessProjection,
  type AnalyticsReportManifest,
} from './freshness';

const seriesId = 'series-1';
const first = { id: 'first', contentDigest: 'a'.repeat(64) };
const second = { id: 'second', contentDigest: 'b'.repeat(64) };
const third = { id: 'third', contentDigest: 'c'.repeat(64) };
const manifest: AnalyticsReportManifest = {
  seriesId,
  meetings: [first, second],
};
const activeFirst = { ...first, status: 'active' } as const;
const activeSecond = { ...second, status: 'active' } as const;
const activeThird = { ...third, status: 'active' } as const;
const original = {
  status: 'complete',
  seriesId,
  sourceBoards: [activeFirst, activeSecond],
  closedBoardIds: [first.id, second.id],
} satisfies AnalyticsFreshnessProjection;
const current = { status: 'current', reasons: [] };
const unavailable = {
  status: 'unavailable',
  reasons: ['source_board_unavailable'],
};

describe('analytics report freshness', () => {
  it('keeps the original report current when a source was reopened with its content unchanged', () => {
    expect(evaluateAnalyticsReportFreshness(manifest, original)).toEqual(
      current,
    );
    expect(
      evaluateAnalyticsReportFreshness(manifest, {
        ...original,
        closedBoardIds: [first.id],
      }),
    ).toEqual(current);
  });

  it('includes a newly closed meeting as a reason while the saved report stays readable', () => {
    expect(
      evaluateAnalyticsReportFreshness(manifest, {
        ...original,
        closedBoardIds: [...original.closedBoardIds, third.id],
      }),
    ).toEqual({ status: 'stale', reasons: ['new_meetings'] });
  });

  it('keeps an edited source visible as stale even when it is open', () => {
    expect(
      evaluateAnalyticsReportFreshness(manifest, {
        ...original,
        sourceBoards: [
          activeFirst,
          { ...activeSecond, contentDigest: 'd'.repeat(64) },
        ],
        closedBoardIds: [first.id],
      }),
    ).toEqual({ status: 'stale', reasons: ['source_content_changed'] });
  });

  it('reports both reasons when a source changed and another meeting closed', () => {
    expect(
      evaluateAnalyticsReportFreshness(manifest, {
        ...original,
        sourceBoards: [
          { ...activeFirst, contentDigest: 'd'.repeat(64) },
          activeSecond,
        ],
        closedBoardIds: [third.id, second.id, first.id],
      }),
    ).toEqual({
      status: 'stale',
      reasons: ['new_meetings', 'source_content_changed'],
    });
  });

  it('hides the report when a referenced board is in the trash or deleted, even with other changes', () => {
    expect(
      evaluateAnalyticsReportFreshness(manifest, {
        ...original,
        sourceBoards: [
          { ...activeFirst, contentDigest: 'd'.repeat(64) },
          { id: second.id, status: 'unavailable' },
        ],
        closedBoardIds: [first.id, third.id],
      }),
    ).toEqual(unavailable);
  });

  it('restores the original report when its restored source has the approved content', () => {
    expect(
      evaluateAnalyticsReportFreshness(manifest, {
        ...original,
        sourceBoards: [activeFirst, { id: second.id, status: 'unavailable' }],
        closedBoardIds: [first.id],
      }),
    ).toEqual(unavailable);
    expect(evaluateAnalyticsReportFreshness(manifest, original)).toEqual(
      current,
    );
  });

  it('marks a restored closed meeting as new for a report built without it', () => {
    const replacement = { seriesId, meetings: [first, third] };
    const projection = {
      status: 'complete',
      seriesId,
      sourceBoards: [activeFirst, activeThird],
      closedBoardIds: [first.id, third.id],
    } satisfies AnalyticsFreshnessProjection;
    expect(evaluateAnalyticsReportFreshness(replacement, projection)).toEqual(
      current,
    );
    expect(
      evaluateAnalyticsReportFreshness(replacement, {
        ...projection,
        closedBoardIds: [first.id, second.id, third.id],
      }),
    ).toEqual({ status: 'stale', reasons: ['new_meetings'] });
  });

  it.each<AnalyticsFreshnessProjection>([
    { status: 'incomplete' },
    { ...original, seriesId: 'other-series' },
    { ...original, sourceBoards: [activeFirst] },
    { ...original, sourceBoards: [activeFirst, activeThird] },
    { ...original, sourceBoards: [activeFirst, activeFirst] },
    { ...original, closedBoardIds: [first.id, first.id] },
    {
      ...original,
      sourceBoards: [activeFirst, { ...activeSecond, contentDigest: '' }],
    },
  ])(
    'fails closed on an incomplete or inconsistent projection %#',
    (projection) => {
      expect(evaluateAnalyticsReportFreshness(manifest, projection)).toEqual(
        unavailable,
      );
    },
  );

  it('fails closed on an empty or duplicate saved source list', () => {
    for (const meetings of [[], [first, first]]) {
      expect(
        evaluateAnalyticsReportFreshness({ seriesId, meetings }, original),
      ).toEqual(unavailable);
    }
  });
});
