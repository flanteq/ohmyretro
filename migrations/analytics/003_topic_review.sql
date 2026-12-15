CREATE TABLE retro_analytics.report_publications (
  series_id uuid PRIMARY KEY REFERENCES public.retro_series(id) ON DELETE CASCADE,
  generation_id uuid NOT NULL,
  review_revision int CHECK (review_revision >= 1),
  deleted boolean NOT NULL DEFAULT false
);

INSERT INTO retro_analytics.report_publications(series_id,generation_id)
SELECT series_id,generation_id FROM retro_analytics.reports;

CREATE TABLE retro_analytics.review_drafts (
  series_id uuid PRIMARY KEY REFERENCES public.retro_series(id) ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE,
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('generated','manual')),
  revision int NOT NULL DEFAULT 1 CHECK (revision >= 1),
  last_action jsonb CHECK (jsonb_typeof(last_action) = 'object'),
  base_generation_id uuid,
  snapshot_digest text NOT NULL CHECK (snapshot_digest ~ '^[0-9a-f]{64}$'),
  card_count int NOT NULL CHECK (card_count BETWEEN 0 AND 2000),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'array' AND octet_length(manifest::text) <= 65536),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 2097152),
  invalidated boolean NOT NULL DEFAULT false,
  generated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE retro_analytics.review_sources (
  draft_id uuid NOT NULL REFERENCES retro_analytics.review_drafts(id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES public.boards(id) ON DELETE CASCADE,
  source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  lifecycle_generation bigint NOT NULL CHECK (lifecycle_generation >= 0),
  source_revision bigint NOT NULL CHECK (source_revision >= 0),
  PRIMARY KEY (draft_id,board_id)
);
CREATE INDEX analytics_review_sources_board ON retro_analytics.review_sources (board_id);

CREATE FUNCTION retro_analytics.invalidate_review_after_source_removal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  UPDATE retro_analytics.review_drafts SET invalidated=true, document='{}'
    WHERE id=OLD.draft_id AND NOT invalidated;
  RETURN NULL;
END $$;

CREATE TRIGGER analytics_invalidate_review_after_source_removal
  AFTER DELETE ON retro_analytics.review_sources
  FOR EACH ROW EXECUTE FUNCTION retro_analytics.invalidate_review_after_source_removal();

CREATE TABLE retro_analytics.topics (
  series_id uuid NOT NULL REFERENCES public.retro_series(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolution_id uuid,
  resolved_at timestamptz,
  reopened_at timestamptz,
  PRIMARY KEY (series_id,id),
  CHECK ((resolution_id IS NULL) = (resolved_at IS NULL)),
  CHECK (status <> 'resolved' OR resolved_at IS NOT NULL)
);

CREATE TABLE retro_analytics.topic_members (
  series_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  board_id uuid NOT NULL REFERENCES public.boards(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.column_cards(id) ON DELETE CASCADE,
  version_digest text NOT NULL CHECK (version_digest ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (series_id,topic_id,card_id),
  FOREIGN KEY (series_id,topic_id) REFERENCES retro_analytics.topics(series_id,id) ON DELETE CASCADE
);
CREATE INDEX analytics_topic_members_card ON retro_analytics.topic_members (card_id);
CREATE INDEX analytics_topic_members_board ON retro_analytics.topic_members (board_id);

CREATE TABLE retro_analytics.topic_recurrence_dismissals (
  series_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  resolution_id uuid NOT NULL,
  board_id uuid NOT NULL REFERENCES public.boards(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.column_cards(id) ON DELETE CASCADE,
  version_digest text NOT NULL CHECK (version_digest ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (series_id,topic_id,resolution_id,card_id,version_digest),
  FOREIGN KEY (series_id,topic_id) REFERENCES retro_analytics.topics(series_id,id) ON DELETE CASCADE
);
CREATE INDEX analytics_topic_dismissals_card ON retro_analytics.topic_recurrence_dismissals (card_id);
CREATE INDEX analytics_topic_dismissals_board ON retro_analytics.topic_recurrence_dismissals (board_id);
