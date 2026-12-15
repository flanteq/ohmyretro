-- Adding an ID and default status fields to a legacy report needs up to
-- 128 bytes per topic (at most 1,000 topics in a 2,000-card report).
-- New calculations continue to enforce the original 1 MiB document limit.
ALTER TABLE retro_analytics.reports DROP CONSTRAINT reports_document_check;
ALTER TABLE retro_analytics.reports ADD CONSTRAINT reports_document_check
  CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 1310720);

ALTER TABLE retro_analytics.jobs
  ADD COLUMN base_generation_id uuid,
  ADD COLUMN base_moderation_revision uuid;

ALTER TABLE retro_analytics.topics
  ADD COLUMN title text;

CREATE TABLE retro_analytics.moderation_revisions (
  series_id uuid PRIMARY KEY REFERENCES public.retro_series(id) ON DELETE CASCADE,
  revision uuid NOT NULL
);

CREATE TABLE retro_analytics.report_topics (
  series_id uuid NOT NULL REFERENCES retro_analytics.reports(series_id) ON DELETE CASCADE,
  topic_id uuid NOT NULL,
  title text NOT NULL,
  observation text NOT NULL,
  observation_stale boolean NOT NULL DEFAULT false,
  composition_available boolean NOT NULL,
  PRIMARY KEY (series_id,topic_id),
  FOREIGN KEY (series_id,topic_id) REFERENCES retro_analytics.topics(series_id,id) ON DELETE CASCADE
);

-- Contains the verified membership of this report, including cards whose
-- owner exclusion can still be reversed in the same report.
CREATE TABLE retro_analytics.report_topic_members (
  series_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  board_id uuid NOT NULL REFERENCES public.boards(id) ON DELETE CASCADE,
  card_id uuid NOT NULL REFERENCES public.column_cards(id) ON DELETE CASCADE,
  version_digest text NOT NULL CHECK (version_digest ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (series_id,topic_id,card_id),
  FOREIGN KEY (series_id,topic_id) REFERENCES retro_analytics.report_topics(series_id,topic_id) ON DELETE CASCADE
);
CREATE INDEX analytics_report_topic_members_card ON retro_analytics.report_topic_members (card_id);
CREATE INDEX analytics_report_topic_members_board ON retro_analytics.report_topic_members (board_id);

CREATE TABLE retro_analytics.topic_card_exclusions (
  series_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  card_id uuid NOT NULL REFERENCES public.column_cards(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (series_id,topic_id,card_id),
  FOREIGN KEY (series_id,topic_id) REFERENCES retro_analytics.topics(series_id,id) ON DELETE CASCADE
);
CREATE INDEX analytics_topic_card_exclusions_card ON retro_analytics.topic_card_exclusions (card_id);

CREATE TABLE retro_analytics.moderation_proposals (
  series_id uuid NOT NULL REFERENCES retro_analytics.reports(series_id) ON DELETE CASCADE,
  id uuid NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object' AND octet_length(payload::text)<=2097152),
  PRIMARY KEY (series_id,id)
);

CREATE TABLE retro_analytics.topic_match_decisions (
  series_id uuid NOT NULL REFERENCES public.retro_series(id) ON DELETE CASCADE,
  signature text NOT NULL CHECK (signature ~ '^[0-9a-f]{64}$'),
  choice_key text CHECK (choice_key ~ '^[0-9a-f]{64}$'),
  topic_id uuid,
  PRIMARY KEY (series_id,signature),
  CHECK ((choice_key IS NULL) = (topic_id IS NULL))
);

CREATE TABLE retro_analytics.topic_status_history (
  series_id uuid NOT NULL,
  topic_id uuid NOT NULL,
  revision uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('open','resolved')),
  resolution_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (series_id,topic_id,revision),
  FOREIGN KEY (series_id,topic_id) REFERENCES retro_analytics.topics(series_id,id) ON DELETE CASCADE
);

-- Pre-003 reports have no topic IDs. Give them stable IDs and retain all
-- visible content. Sample links and historical membership cannot establish
-- the exact full composition of a legacy report.
WITH upgraded AS MATERIALIZED (
  SELECT r.series_id,jsonb_agg(
    CASE WHEN entry.value->>'id' IS NULL
      THEN entry.value || jsonb_build_object('id',gen_random_uuid(),'status','open',
        'resolvedAt',NULL,'reopenedAt',NULL)
      ELSE entry.value END ORDER BY entry.ordinality
  ) AS topics
  FROM retro_analytics.reports r
  CROSS JOIN LATERAL jsonb_array_elements(r.document->'topics') WITH ORDINALITY AS entry(value,ordinality)
  GROUP BY r.series_id
)
UPDATE retro_analytics.reports r
SET document=jsonb_set(r.document,'{topics}',upgraded.topics)
FROM upgraded WHERE upgraded.series_id=r.series_id AND r.document->'topics' IS DISTINCT FROM upgraded.topics;

INSERT INTO retro_analytics.topics(series_id,id,title)
SELECT r.series_id,(entry.value->>'id')::uuid,entry.value->>'title'
FROM retro_analytics.reports r CROSS JOIN LATERAL jsonb_array_elements(r.document->'topics') AS entry(value)
ON CONFLICT(series_id,id) DO UPDATE SET title=EXCLUDED.title;

INSERT INTO retro_analytics.report_topics(series_id,topic_id,title,observation,composition_available)
SELECT r.series_id,(entry.value->>'id')::uuid,entry.value->>'title',entry.value->>'observation',false
FROM retro_analytics.reports r CROSS JOIN LATERAL jsonb_array_elements(r.document->'topics') AS entry(value);

-- Existing in-flight jobs keep compatibility only with the publication
-- that was current when this migration ran.
UPDATE retro_analytics.jobs j
SET base_generation_id=(SELECT generation_id FROM retro_analytics.reports WHERE series_id=j.series_id),
    base_moderation_revision=j.series_id
WHERE j.state IN ('queued','running');
