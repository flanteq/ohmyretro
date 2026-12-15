// Both report reads and the series catalog use r for the published report.
export const ANALYTICS_REPORT_SOURCES_AVAILABLE_SQL = `(
  (SELECT count(*) FROM retro_analytics.report_sources s WHERE s.series_id=r.series_id) = jsonb_array_length(r.manifest)
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_to_recordset(r.manifest) AS source(id uuid)
    LEFT JOIN retro_analytics.report_sources s ON s.series_id=r.series_id AND s.board_id=source.id
    LEFT JOIN public.boards b ON b.id=s.board_id AND b.series_id=r.series_id
    WHERE b.id IS NULL OR b.trashed_at IS NOT NULL OR b.is_guest
      OR s.available_generation <> b.lifecycle_generation
  )
)`;

// Source mutations and moderation both hold the corresponding board locks.
export const ANALYTICS_REPORT_SOURCES_CURRENT_SQL = `NOT EXISTS (
  SELECT 1 FROM retro_analytics.report_sources s JOIN public.boards b ON b.id=s.board_id
  WHERE s.series_id=$1 AND (
    b.phase<>'closed' OR retro_analytics.report_board_digest(b.id) IS DISTINCT FROM s.source_digest
  )
)`;
