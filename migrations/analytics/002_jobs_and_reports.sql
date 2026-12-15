CREATE TABLE retro_analytics.jobs (
  id uuid PRIMARY KEY,
  series_id uuid NOT NULL REFERENCES public.retro_series(id) ON DELETE CASCADE,
  anchor_id uuid NOT NULL,
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  command_id text NOT NULL CHECK (char_length(command_id) BETWEEN 1 AND 64),
  command_digest text NOT NULL CHECK (command_digest ~ '^[0-9a-f]{64}$'),
  snapshot_digest text NOT NULL CHECK (snapshot_digest ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'array' AND octet_length(manifest::text) <= 65536),
  routes jsonb NOT NULL CHECK (jsonb_typeof(routes) = 'object' AND octet_length(routes::text) <= 8192),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed','cancelled','expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline_at timestamptz NOT NULL,
  lease_owner uuid,
  lease_until timestamptz,
  fence bigint NOT NULL DEFAULT 0 CHECK (fence >= 0),
  cancel_requested_at timestamptz,
  embedding_sends int NOT NULL DEFAULT 0 CHECK (embedding_sends BETWEEN 0 AND 2000),
  generative_sends int NOT NULL DEFAULT 0 CHECK (generative_sends BETWEEN 0 AND 64),
  first_send_at timestamptz,
  terminal_at timestamptz,
  outcome_code text CHECK (outcome_code ~ '^[A-Z0-9_]{1,64}$'),
  UNIQUE (series_id, owner_id, command_id),
  CHECK (deadline_at > created_at),
  CHECK ((state = 'running') = (lease_owner IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((lease_owner IS NULL) = (lease_until IS NULL)),
  CHECK ((terminal_at IS NULL) = (state IN ('queued','running'))),
  CHECK ((first_send_at IS NULL) = (embedding_sends = 0 AND generative_sends = 0)),
  CHECK (state <> 'queued' OR first_send_at IS NULL)
);

CREATE UNIQUE INDEX analytics_one_pending_per_series ON retro_analytics.jobs (series_id)
  WHERE state IN ('queued','running');
CREATE UNIQUE INDEX analytics_one_running_job ON retro_analytics.jobs ((true))
  WHERE state = 'running';
CREATE INDEX analytics_queued_jobs ON retro_analytics.jobs (created_at,id)
  WHERE state = 'queued';
CREATE INDEX analytics_job_owner_history ON retro_analytics.jobs (series_id,owner_id,created_at DESC,id DESC);

CREATE TABLE retro_analytics.embedding_quota (
  proof_job_id uuid PRIMARY KEY,
  job_id uuid REFERENCES retro_analytics.jobs(id) ON DELETE SET NULL,
  owner_id uuid NOT NULL,
  local_date date NOT NULL,
  day_end timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('reserved','consumed','released')),
  CHECK (job_id IS NULL OR job_id = proof_job_id)
);

CREATE INDEX analytics_embedding_quota_owner_day ON retro_analytics.embedding_quota (owner_id,local_date);

CREATE FUNCTION retro_analytics.release_deleted_job_reservations() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE retro_analytics.embedding_quota SET state='released'
    WHERE proof_job_id=OLD.id AND state='reserved';
  UPDATE public.ai_summary_daily_quota SET state='released'
    WHERE operation='analytics' AND proof_job_id=OLD.id AND state='reserved';
  UPDATE public.ai_profile_usage SET state='released'
    WHERE operation IN ('analytics_embedding','analytics_generative')
      AND launch_id=OLD.id AND state='reserved';
  RETURN NULL;
END $$;

CREATE TRIGGER analytics_release_deleted_job_reservations
  AFTER DELETE ON retro_analytics.jobs
  FOR EACH ROW EXECUTE FUNCTION retro_analytics.release_deleted_job_reservations();

CREATE TABLE retro_analytics.reports (
  series_id uuid PRIMARY KEY REFERENCES public.retro_series(id) ON DELETE CASCADE,
  generation_id uuid NOT NULL,
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  snapshot_digest text NOT NULL CHECK (snapshot_digest ~ '^[0-9a-f]{64}$'),
  card_count int NOT NULL CHECK (card_count BETWEEN 0 AND 2000),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'array' AND octet_length(manifest::text) <= 65536),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object' AND octet_length(document::text) <= 1048576),
  generated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE retro_analytics.report_sources (
  series_id uuid NOT NULL REFERENCES retro_analytics.reports(series_id) ON DELETE CASCADE,
  board_id uuid NOT NULL REFERENCES public.boards(id) ON DELETE CASCADE,
  source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  available_generation bigint NOT NULL CHECK (available_generation >= 0),
  PRIMARY KEY (series_id,board_id)
);

CREATE INDEX analytics_report_sources_board ON retro_analytics.report_sources (board_id);

-- Independent of phase and lifecycle generation. Keep the fields aligned
-- with analytics-source-v1 when its projection changes.
CREATE FUNCTION retro_analytics.report_board_digest(p_board_id uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  WITH cols AS MATERIALIZED (
    SELECT id,name,position,created_at FROM public.board_columns
      WHERE board_id=p_board_id LIMIT 2049
  ), cards AS MATERIALIZED (
    SELECT k.id,k.column_id,k.parent_id,k.created_at,k.text
      FROM cols c JOIN public.column_cards k ON k.column_id=c.id
      WHERE (SELECT count(*) FROM cols)<=2048 LIMIT 2001
  )
  SELECT CASE WHEN (SELECT count(*) FROM cols)<=2048 AND (SELECT count(*) FROM cards)<=2000
    AND (SELECT coalesce(sum(octet_length(name)::bigint),0) FROM cols)
      + (SELECT coalesce(sum(octet_length(text)::bigint),0) FROM cards)<=4194304
    THEN encode(sha256(convert_to(jsonb_build_array(
      'analytics-source-v1', b.id,
      to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      (SELECT coalesce(jsonb_agg(jsonb_build_array(id,name,position) ORDER BY position,created_at,id),'[]') FROM cols),
      (SELECT coalesce(jsonb_agg(jsonb_build_array(id,column_id,parent_id,
        to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),text) ORDER BY created_at,id),'[]') FROM cards)
    )::text,'UTF8')),'hex') END
  FROM public.boards b WHERE b.id=p_board_id
$$;

CREATE FUNCTION retro_analytics.verify_restored_report_source() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- The verified generation lets a later ordinary edit make the report stale
  -- while an incompatible restore keeps the report hidden.
  IF EXISTS (SELECT 1 FROM retro_analytics.report_sources WHERE board_id=NEW.id) THEN
    UPDATE retro_analytics.report_sources SET available_generation=NEW.lifecycle_generation
      WHERE board_id=NEW.id AND source_digest=retro_analytics.report_board_digest(NEW.id);
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER analytics_verify_restored_report_source
  AFTER UPDATE OF trashed_at ON public.boards
  FOR EACH ROW WHEN (OLD.trashed_at IS NOT NULL AND NEW.trashed_at IS NULL)
  EXECUTE FUNCTION retro_analytics.verify_restored_report_source();

CREATE FUNCTION retro_analytics.delete_report_after_source_removal() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  -- The parent report is already absent when its replacement deletes links.
  DELETE FROM retro_analytics.reports WHERE series_id = OLD.series_id;
  RETURN NULL;
END $$;

CREATE TRIGGER analytics_delete_report_after_source_removal
  AFTER DELETE ON retro_analytics.report_sources
  FOR EACH ROW EXECUTE FUNCTION retro_analytics.delete_report_after_source_removal();
