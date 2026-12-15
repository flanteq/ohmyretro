export type AnalyticsReportManifest = {
  readonly seriesId: string;
  readonly meetings: readonly {
    readonly id: string;
    readonly contentDigest: string;
  }[];
};

type CurrentSourceBoard =
  | {
      readonly id: string;
      readonly status: 'active';
      readonly contentDigest: string;
    }
  | { readonly id: string; readonly status: 'unavailable' };

export type AnalyticsFreshnessProjection =
  | { readonly status: 'incomplete' }
  | {
      readonly status: 'complete';
      readonly seriesId: string;
      // Exactly one row for each approved board, including reopened sources.
      readonly sourceBoards: readonly CurrentSourceBoard[];
      // All active, closed boards of this series in the same SQL snapshot.
      readonly closedBoardIds: readonly string[];
    };

type StaleReason = 'new_meetings' | 'source_content_changed';

export type AnalyticsReportFreshness =
  | { readonly status: 'current'; readonly reasons: readonly [] }
  | { readonly status: 'stale'; readonly reasons: readonly StaleReason[] }
  | {
      readonly status: 'unavailable';
      readonly reasons: readonly ['source_board_unavailable'];
    };

const CONTENT_DIGEST = /^[a-f0-9]{64}$/;

// The caller obtains the report, read access and complete projection in the
// same database snapshot. Phase only decides which new meetings to announce.
export function evaluateAnalyticsReportFreshness(
  manifest: AnalyticsReportManifest,
  projection: AnalyticsFreshnessProjection,
): AnalyticsReportFreshness {
  const unavailable = {
    status: 'unavailable',
    reasons: ['source_board_unavailable'],
  } as const;
  if (
    projection.status !== 'complete' ||
    !manifest.seriesId ||
    manifest.seriesId !== projection.seriesId
  )
    return unavailable;

  const approvedIds = new Set(manifest.meetings.map(({ id }) => id));
  const currentSources = new Map(
    projection.sourceBoards.map((board) => [board.id, board]),
  );
  const closedIds = new Set(projection.closedBoardIds);
  if (
    approvedIds.size === 0 ||
    approvedIds.size !== manifest.meetings.length ||
    currentSources.size !== approvedIds.size ||
    currentSources.size !== projection.sourceBoards.length ||
    closedIds.size !== projection.closedBoardIds.length ||
    closedIds.has('')
  )
    return unavailable;

  let contentChanged = false;
  for (const { id, contentDigest } of manifest.meetings) {
    const source = currentSources.get(id);
    if (
      !id ||
      !CONTENT_DIGEST.test(contentDigest) ||
      source?.status !== 'active' ||
      !CONTENT_DIGEST.test(source.contentDigest)
    )
      return unavailable;
    contentChanged ||= source.contentDigest !== contentDigest;
  }

  const reasons: StaleReason[] = [];
  if (projection.closedBoardIds.some((id) => !approvedIds.has(id)))
    reasons.push('new_meetings');
  if (contentChanged) reasons.push('source_content_changed');
  return reasons.length
    ? { status: 'stale', reasons }
    : { status: 'current', reasons: [] };
}
