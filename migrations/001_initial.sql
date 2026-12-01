-- Canonical initial schema. The migration runner owns the transaction.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;

COMMENT ON EXTENSION "uuid-ossp" IS 'generate universally unique identifiers (UUIDs)';

CREATE TYPE public.board_phase AS ENUM (
    'created',
    'brainstorm',
    'voting',
    'discussion',
    'closed'
);

CREATE TYPE public.board_role AS ENUM (
    'owner',
    'moderator',
    'participant',
    'readonly'
);

CREATE FUNCTION public.board_anonymity_immutable() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.anonymous IS DISTINCT FROM OLD.anonymous THEN
    RAISE EXCEPTION 'BOARD_ANONYMOUS_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION public.board_lifecycle_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF (OLD.trashed_at IS NULL) IS DISTINCT FROM (NEW.trashed_at IS NULL) THEN
    IF NEW.lifecycle_generation<>OLD.lifecycle_generation+1 OR NEW.commit_revision<=OLD.commit_revision THEN
      RAISE EXCEPTION 'BOARD_LIFECYCLE_INVALID';
    END IF;
  ELSIF NEW.lifecycle_generation<>OLD.lifecycle_generation
    OR NEW.trashed_at IS DISTINCT FROM OLD.trashed_at
    OR NEW.trash_purge_at IS DISTINCT FROM OLD.trash_purge_at THEN
    RAISE EXCEPTION 'BOARD_LIFECYCLE_INVALID';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.r1_check_card_family() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE current_board uuid;
BEGIN
  SELECT col.board_id INTO current_board FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE c.id=NEW.id;
  IF current_board IS NULL THEN RETURN NULL; END IF;
  -- Also serialize direct SQL checks. Validation is a separate statement after
  -- waiting for the lock, so READ COMMITTED sees the preceding writer's commit.
  PERFORM id FROM boards WHERE id=current_board FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM column_cards c LEFT JOIN column_cards p ON p.id=c.parent_id
    WHERE c.id=NEW.id AND (
      (c.parent_id IS NOT NULL AND (p.id IS NULL OR p.column_id<>c.column_id OR p.parent_id IS NOT NULL))
      OR EXISTS (SELECT 1 FROM column_cards child WHERE child.parent_id=c.id
        AND (child.column_id<>c.column_id OR c.parent_id IS NOT NULL))
    )
  ) THEN RAISE EXCEPTION 'CARD_FAMILY_INVALID'; END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.retro_series_board_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.series_id IS NOT NULL THEN
      -- Runtime deletes one existing series board per transaction. No other
      -- physical board row is acquired after this series serialization lock.
      PERFORM 1 FROM retro_series WHERE id=OLD.series_id FOR UPDATE;
      -- Separate SPI statements after the lock wait obtain fresh snapshots.
      UPDATE retro_series_nodes SET deleted_at=clock_timestamp() WHERE id=OLD.id AND deleted_at IS NULL;
      PERFORM retro_series_touch_ancestors(OLD.id);
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND OLD.series_id IS NOT NULL AND (NEW.series_id IS DISTINCT FROM OLD.series_id OR NEW.id<>OLD.id) THEN
    RAISE EXCEPTION 'SERIES_LINEAGE_IMMUTABLE';
  END IF;
  -- Reject tombstone UUID reuse even if MATCH SIMPLE would skip a NULL series FK.
  IF EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id AND n.deleted_at IS NOT NULL)
    OR (NEW.series_id IS NULL AND EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id))
  THEN RAISE EXCEPTION 'SERIES_INVALID_BOARD'; END IF;
  IF NEW.series_id IS NOT NULL THEN
    PERFORM 1 FROM retro_series WHERE id=NEW.series_id FOR UPDATE;
    IF NEW.is_guest OR NOT EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id AND n.series_id=NEW.series_id AND n.deleted_at IS NULL AND NOT n.superseded)
      OR (TG_OP='UPDATE' AND OLD.series_id IS NULL AND EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id AND n.previous_node_id IS NOT NULL))
    THEN RAISE EXCEPTION 'SERIES_INVALID_BOARD'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.retro_series_consistency() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE sid uuid; nid uuid;
BEGIN
  -- Constraint triggers fire on all UPDATE statements; hot-path board revisions
  -- and ancestor generation-only increments must not scan historical lineage.
  IF TG_OP='UPDATE' THEN
    IF TG_TABLE_NAME='boards' THEN
      IF NEW.id=OLD.id AND NEW.series_id IS NOT DISTINCT FROM OLD.series_id AND NEW.is_guest=OLD.is_guest THEN RETURN NULL; END IF;
    ELSIF TG_TABLE_NAME='retro_series_nodes' THEN
      IF NEW.id=OLD.id AND NEW.series_id=OLD.series_id AND NEW.previous_node_id IS NOT DISTINCT FROM OLD.previous_node_id AND NEW.superseded=OLD.superseded AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF TG_TABLE_NAME='boards' THEN
    -- BEFORE INSERT can run before a PK uniqueness wait on an uncommitted
    -- create/delete. Recheck the actual current row with a fresh commit-time
    -- snapshot even for NULL series_id (MATCH SIMPLE skips that FK).
    IF EXISTS(SELECT 1 FROM boards b JOIN retro_series_nodes n ON n.id=b.id
      WHERE b.id=NEW.id AND (n.deleted_at IS NOT NULL OR b.series_id IS DISTINCT FROM n.series_id))
    THEN RAISE EXCEPTION 'SERIES_INVALID_BOARD'; END IF;
  END IF;
  IF TG_TABLE_NAME='retro_series' THEN
    sid=NEW.id;
    IF (SELECT count(*) FROM retro_series_nodes WHERE series_id=sid AND previous_node_id IS NULL)<>1 THEN RAISE EXCEPTION 'SERIES_INCONSISTENT'; END IF;
  ELSE
    sid=NEW.series_id; nid=NEW.id;
    IF sid IS NULL THEN RETURN NULL; END IF;
    IF EXISTS(SELECT 1 FROM retro_series_nodes n LEFT JOIN boards b ON b.id=n.id
      WHERE n.id=nid AND ((n.deleted_at IS NULL AND (b.id IS NULL OR b.series_id IS DISTINCT FROM sid)) OR (n.deleted_at IS NOT NULL AND b.id IS NOT NULL)))
    THEN RAISE EXCEPTION 'SERIES_INCONSISTENT'; END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.retro_series_node_changed() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP='INSERT' OR NEW.superseded IS DISTINCT FROM OLD.superseded THEN
    PERFORM retro_series_touch_ancestors(NEW.previous_node_id);
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.retro_series_node_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SERIES_LINEAGE_IMMUTABLE'; END IF;
  PERFORM 1 FROM retro_series WHERE id=NEW.series_id FOR UPDATE;
  IF TG_OP='UPDATE' THEN
    IF NEW.id<>OLD.id OR NEW.series_id<>OLD.series_id OR NEW.previous_node_id IS DISTINCT FROM OLD.previous_node_id
       OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at)
       OR (OLD.superseded AND NOT NEW.superseded) OR NEW.continuation_version<OLD.continuation_version THEN
      RAISE EXCEPTION 'SERIES_LINEAGE_IMMUTABLE';
    END IF;
    IF NEW.superseded AND NOT OLD.superseded THEN
      IF NEW.previous_node_id IS NULL OR EXISTS(
        WITH RECURSIVE descendants AS (
          SELECT id FROM retro_series_nodes WHERE id=NEW.id
          UNION ALL SELECT n.id FROM retro_series_nodes n JOIN descendants d ON n.previous_node_id=d.id
        ) SELECT 1 FROM descendants d JOIN boards b ON b.id=d.id
      ) THEN RAISE EXCEPTION 'SERIES_BRANCH_LIVE'; END IF;
    END IF;
  ELSE
    IF NEW.deleted_at IS NOT NULL OR NEW.superseded OR NEW.continuation_version<>0 THEN RAISE EXCEPTION 'SERIES_INVALID_NODE'; END IF;
    IF NEW.previous_node_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM retro_series_nodes p
      WHERE p.id=NEW.previous_node_id AND p.series_id=NEW.series_id AND NOT p.superseded
    ) THEN RAISE EXCEPTION 'SERIES_INVALID_PREDECESSOR'; END IF;
    IF EXISTS(
      WITH RECURSIVE ancestors AS (
        SELECT id,previous_node_id,superseded FROM retro_series_nodes WHERE id=NEW.previous_node_id
        UNION ALL SELECT n.id,n.previous_node_id,n.superseded FROM retro_series_nodes n JOIN ancestors a ON n.id=a.previous_node_id
      ) SELECT 1 FROM ancestors WHERE id=NEW.id OR superseded
    ) THEN RAISE EXCEPTION 'SERIES_INVALID_PREDECESSOR'; END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.retro_series_touch_ancestors(start_node uuid) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  WITH RECURSIVE ancestors AS (
    SELECT id,previous_node_id FROM retro_series_nodes WHERE id=start_node
    UNION ALL SELECT n.id,n.previous_node_id FROM retro_series_nodes n JOIN ancestors a ON n.id=a.previous_node_id
  ) UPDATE retro_series_nodes SET continuation_version=continuation_version+1 WHERE id IN(SELECT id FROM ancestors);
END $$;

CREATE TABLE public.action_items (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    source_board_id uuid NOT NULL,
    source_card_id uuid,
    title text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    assignee_id uuid,
    due_date date,
    status text DEFAULT 'open'::text NOT NULL,
    version bigint DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    cancelled_at timestamp with time zone,
    CONSTRAINT action_items_cancellation_clock CHECK (((status = 'cancelled'::text) = (cancelled_at IS NOT NULL))),
    CONSTRAINT action_items_description_check CHECK ((char_length(description) <= 8000)),
    CONSTRAINT action_items_status_check CHECK ((status = ANY (ARRAY['open'::text, 'in_progress'::text, 'done'::text, 'cancelled'::text]))),
    CONSTRAINT action_items_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 200))),
    CONSTRAINT action_items_version_check CHECK ((version > 0))
);

CREATE TABLE public.ai_summary_daily_quota (
    user_id uuid NOT NULL,
    local_date date NOT NULL,
    zone text NOT NULL,
    day_start timestamp with time zone NOT NULL,
    day_end timestamp with time zone NOT NULL,
    state text NOT NULL,
    job_id uuid,
    proof_job_id uuid NOT NULL,
    consumed_at timestamp with time zone,
    quota_slot integer DEFAULT 1 NOT NULL,
    CONSTRAINT ai_summary_daily_quota_check CHECK ((day_end > day_start)),
    CONSTRAINT ai_summary_daily_quota_check1 CHECK (((state = 'consumed'::text) = (consumed_at IS NOT NULL))),
    CONSTRAINT ai_summary_daily_quota_check2 CHECK (((job_id IS NULL) OR (job_id = proof_job_id))),
    CONSTRAINT ai_summary_daily_quota_quota_slot_check CHECK ((quota_slot > 0)),
    CONSTRAINT ai_summary_daily_quota_state_check CHECK ((state = ANY (ARRAY['reserved'::text, 'consumed'::text, 'released'::text])))
);

CREATE TABLE public.ai_summary_jobs (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    board_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    command_id text NOT NULL,
    enqueue_revision bigint NOT NULL,
    route_source text NOT NULL,
    quota_policy text NOT NULL,
    quota_date date,
    quota_zone text,
    quota_day_start timestamp with time zone,
    quota_day_end timestamp with time zone,
    route_fingerprint text NOT NULL,
    profile_revision bigint NOT NULL,
    route_snapshot jsonb NOT NULL,
    input_snapshot text,
    input_digest text,
    credential_envelope jsonb,
    digest_version text DEFAULT 'cards-counts-v2'::text NOT NULL,
    prompt_version text NOT NULL,
    state text DEFAULT 'waiting'::text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    deadline_at timestamp with time zone NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    attempt_count smallint DEFAULT 0 NOT NULL,
    first_attempt_intent_at timestamp with time zone,
    attempt_started_at timestamp with time zone,
    lease_owner uuid,
    lease_until timestamp with time zone,
    fence bigint DEFAULT 0 NOT NULL,
    terminal_at timestamp with time zone,
    outcome_code text,
    board_lifecycle_generation bigint DEFAULT 0 NOT NULL,
    CONSTRAINT ai_summary_jobs_attempt_count_check CHECK (((attempt_count >= 0) AND (attempt_count <= 3))),
    CONSTRAINT ai_summary_jobs_board_lifecycle_generation_check CHECK ((board_lifecycle_generation >= 0)),
    CONSTRAINT ai_summary_jobs_check CHECK ((deadline_at = (created_at + '24:00:00'::interval))),
    CONSTRAINT ai_summary_jobs_check1 CHECK (((lease_owner IS NULL) = (lease_until IS NULL))),
    CONSTRAINT ai_summary_jobs_check10 CHECK (((quota_policy <> 'system_daily'::text) OR ((quota_date IS NOT NULL) AND (quota_zone IS NOT NULL) AND (quota_day_start IS NOT NULL) AND (quota_day_end IS NOT NULL) AND (quota_day_end > quota_day_start)))),
    CONSTRAINT ai_summary_jobs_check2 CHECK (((state = ANY (ARRAY['waiting'::text, 'running'::text, 'retry_wait'::text])) = (terminal_at IS NULL))),
    CONSTRAINT ai_summary_jobs_check3 CHECK ((((state = 'waiting'::text) = (first_attempt_intent_at IS NULL)) OR (terminal_at IS NOT NULL))),
    CONSTRAINT ai_summary_jobs_check4 CHECK (((first_attempt_intent_at IS NULL) = (attempt_count = 0))),
    CONSTRAINT ai_summary_jobs_check5 CHECK (((state <> 'running'::text) OR ((lease_owner IS NOT NULL) AND (attempt_started_at IS NOT NULL)))),
    CONSTRAINT ai_summary_jobs_check6 CHECK (((state <> 'retry_wait'::text) OR (lease_owner IS NULL))),
    CONSTRAINT ai_summary_jobs_check7 CHECK (((terminal_at IS NULL) OR ((input_snapshot IS NULL) AND (input_digest IS NULL) AND (credential_envelope IS NULL) AND (lease_owner IS NULL)))),
    CONSTRAINT ai_summary_jobs_check8 CHECK (((terminal_at IS NOT NULL) OR ((input_snapshot IS NOT NULL) AND (input_digest IS NOT NULL) AND (input_digest ~ '^[0-9a-f]{64}$'::text)))),
    CONSTRAINT ai_summary_jobs_check9 CHECK (((route_source = 'user_override'::text) = (quota_policy = 'personal_exempt'::text))),
    CONSTRAINT ai_summary_jobs_command_id_check CHECK ((length(command_id) <= 64)),
    CONSTRAINT ai_summary_jobs_credential_envelope_check CHECK (((credential_envelope IS NULL) OR ((jsonb_typeof(credential_envelope) = 'object'::text) AND (octet_length((credential_envelope)::text) <= 65536)))),
    CONSTRAINT ai_summary_jobs_enqueue_revision_check CHECK ((enqueue_revision > 0)),
    CONSTRAINT ai_summary_jobs_fence_check CHECK ((fence >= 0)),
    CONSTRAINT ai_summary_jobs_input_snapshot_check CHECK (((input_snapshot IS NULL) OR (octet_length(input_snapshot) <= 2097152))),
    CONSTRAINT ai_summary_jobs_profile_revision_check CHECK ((profile_revision >= 0)),
    CONSTRAINT ai_summary_jobs_quota_policy_check CHECK ((quota_policy = ANY (ARRAY['system_daily'::text, 'personal_exempt'::text, 'dev_bypass'::text]))),
    CONSTRAINT ai_summary_jobs_route_fingerprint_check CHECK ((length(route_fingerprint) = 64)),
    CONSTRAINT ai_summary_jobs_route_snapshot_check CHECK (((jsonb_typeof(route_snapshot) = 'object'::text) AND (octet_length((route_snapshot)::text) <= 32768))),
    CONSTRAINT ai_summary_jobs_route_source_check CHECK ((route_source = ANY (ARRAY['server_default'::text, 'user_override'::text]))),
    CONSTRAINT ai_summary_jobs_state_check CHECK ((state = ANY (ARRAY['waiting'::text, 'running'::text, 'retry_wait'::text, 'succeeded'::text, 'failed'::text, 'cancelled'::text, 'expired'::text, 'stopped'::text])))
);

CREATE TABLE public.auth_session_transition (
    singleton boolean DEFAULT true NOT NULL,
    cutover_at timestamp with time zone NOT NULL,
    adopt_until timestamp with time zone NOT NULL,
    CONSTRAINT auth_session_transition_singleton_check CHECK (singleton)
);

CREATE TABLE public.auth_sessions (
    id text NOT NULL,
    user_id uuid NOT NULL,
    issued_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    revoked_at timestamp with time zone,
    CONSTRAINT auth_sessions_check CHECK ((expires_at > issued_at)),
    CONSTRAINT auth_sessions_id_check CHECK ((length(id) <= 128))
);

CREATE TABLE public.board_admissions (
    board_id uuid NOT NULL,
    user_id uuid NOT NULL,
    admission_id uuid NOT NULL
);

CREATE TABLE public.board_ai_summaries (
    board_id uuid NOT NULL,
    generation_id uuid NOT NULL,
    source_digest text NOT NULL,
    digest_version text NOT NULL,
    prompt_version text NOT NULL,
    result_schema_version text NOT NULL,
    text text NOT NULL,
    generated_at timestamp with time zone NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    edited_text text,
    edited_result_schema_version text,
    content_revision bigint DEFAULT 1 NOT NULL,
    edited_at timestamp with time zone,
    edited_by uuid,
    confirmed_source_digest text,
    CONSTRAINT board_ai_summaries_confirmed_source_digest_check CHECK ((confirmed_source_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT board_ai_summaries_content_revision_check CHECK ((content_revision > 0)),
    CONSTRAINT board_ai_summaries_edited_result_schema_version_check CHECK ((edited_result_schema_version = ANY (ARRAY['text-sections-v1'::text, 'limited-markdown-v1'::text, 'limited-markdown-edit-v2'::text]))),
    CONSTRAINT board_ai_summaries_edited_text_check CHECK ((((char_length(edited_text) >= 1) AND (char_length(edited_text) <= 131072)) AND (octet_length(edited_text) <= 1048576))),
    CONSTRAINT board_ai_summaries_source_digest_check CHECK ((source_digest ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT board_ai_summaries_text_check CHECK (((char_length(text) >= 1) AND (char_length(text) <= 131072))),
    CONSTRAINT board_ai_summary_overlay CHECK ((((edited_text IS NULL) AND (edited_result_schema_version IS NULL) AND (edited_at IS NULL) AND (edited_by IS NULL)) OR ((edited_text IS NOT NULL) AND (edited_result_schema_version IS NOT NULL) AND (edited_at IS NOT NULL))))
);

CREATE TABLE public.board_columns (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    board_id uuid NOT NULL,
    name text NOT NULL,
    style text DEFAULT 'custom'::text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.board_command_receipts (
    actor_id uuid NOT NULL,
    scope text NOT NULL,
    operation text NOT NULL,
    command_id text NOT NULL,
    issued_at bigint NOT NULL,
    fingerprint text NOT NULL,
    accepted_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    expires_at timestamp with time zone DEFAULT (clock_timestamp() + '24:00:00'::interval) NOT NULL,
    board_id uuid,
    commit_revision bigint,
    changed boolean NOT NULL,
    refs jsonb DEFAULT '{}'::jsonb NOT NULL,
    cleanup jsonb DEFAULT '[]'::jsonb NOT NULL,
    lifecycle_generation bigint,
    result_lifecycle_generation bigint,
    CONSTRAINT board_command_receipts_command_id_check CHECK ((length(command_id) <= 64)),
    CONSTRAINT board_command_receipts_lifecycle_generation_check CHECK ((lifecycle_generation >= 0)),
    CONSTRAINT board_command_receipts_result_lifecycle_generation_check CHECK ((result_lifecycle_generation >= 0))
);

CREATE TABLE public.board_members (
    board_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role public.board_role,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    qualified_at timestamp with time zone,
    basis text,
    CONSTRAINT member_qualification_basis CHECK (((basis IS NULL) OR (basis = ANY (ARRAY['join'::text, 'owner'::text, 'moderator'::text, 'legacy_assignment'::text, 'active_phase'::text])))),
    CONSTRAINT member_qualification_pair CHECK (((qualified_at IS NULL) = (basis IS NULL)))
);

CREATE TABLE public.board_timer (
    board_id uuid NOT NULL,
    duration_minutes integer NOT NULL,
    started_at timestamp with time zone,
    is_running boolean DEFAULT false NOT NULL,
    CONSTRAINT r1_timer_duration_positive CHECK ((duration_minutes > 0))
);

CREATE TABLE public.boards (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    name text DEFAULT 'Retro Board'::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    phase public.board_phase DEFAULT 'created'::public.board_phase NOT NULL,
    max_likes integer DEFAULT 10,
    password_hash character varying,
    is_guest boolean DEFAULT false NOT NULL,
    expires_at timestamp with time zone,
    last_activity_at timestamp with time zone DEFAULT now() NOT NULL,
    commit_revision bigint DEFAULT 0 NOT NULL,
    series_id uuid,
    hide_ideas boolean DEFAULT false NOT NULL,
    hide_votes boolean DEFAULT false NOT NULL,
    anonymous boolean DEFAULT false NOT NULL,
    trashed_at timestamp with time zone,
    trash_purge_at timestamp with time zone,
    trashed_by uuid,
    lifecycle_generation bigint DEFAULT 0 NOT NULL,
    timer_auto_transition boolean DEFAULT true NOT NULL,
    CONSTRAINT board_trash_actor CHECK (((trashed_at IS NOT NULL) OR (trashed_by IS NULL))),
    CONSTRAINT board_trash_dates CHECK ((((trashed_at IS NULL) = (trash_purge_at IS NULL)) AND ((trash_purge_at IS NULL) OR (trash_purge_at > trashed_at)))),
    CONSTRAINT board_trash_generation CHECK (((trashed_at IS NULL) OR (lifecycle_generation > 0))),
    CONSTRAINT board_trash_ordinary CHECK (((trashed_at IS NULL) OR (NOT is_guest))),
    CONSTRAINT boards_commit_revision_check CHECK ((commit_revision >= 0)),
    CONSTRAINT boards_lifecycle_generation_check CHECK ((lifecycle_generation >= 0)),
    CONSTRAINT boards_max_likes_check CHECK (((max_likes IS NULL) OR (max_likes > 0))),
    CONSTRAINT boards_series_nonguest CHECK (((series_id IS NULL) OR (NOT is_guest)))
);

CREATE TABLE public.card_comments (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    card_id uuid NOT NULL,
    text text NOT NULL,
    author_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.card_likes (
    card_id uuid NOT NULL,
    author_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.column_cards (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    column_id uuid NOT NULL,
    author_id uuid NOT NULL,
    parent_id uuid,
    text text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT r1_cards_not_self CHECK (((parent_id IS NULL) OR (parent_id <> id)))
);

CREATE TABLE public.oauth_login_attempts (
    state_hash text NOT NULL,
    browser_hash text NOT NULL,
    provider text NOT NULL,
    redirect_path text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    CONSTRAINT oauth_login_attempts_provider_check CHECK ((provider = ANY (ARRAY['google'::text, 'github'::text])))
);

CREATE TABLE public.retro_series (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT retro_series_name_check CHECK ((((char_length(name) >= 1) AND (char_length(name) <= 150)) AND (name = btrim(name))))
);

CREATE TABLE public.retro_series_nodes (
    id uuid NOT NULL,
    series_id uuid NOT NULL,
    previous_node_id uuid,
    superseded boolean DEFAULT false NOT NULL,
    deleted_at timestamp with time zone,
    continuation_version bigint DEFAULT 0 NOT NULL,
    CONSTRAINT retro_series_nodes_check CHECK ((previous_node_id IS DISTINCT FROM id)),
    CONSTRAINT retro_series_nodes_check1 CHECK (((previous_node_id IS NOT NULL) OR (NOT superseded))),
    CONSTRAINT retro_series_nodes_continuation_version_check CHECK ((continuation_version >= 0))
);

CREATE TABLE public.user_ai_profiles (
    user_id uuid NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    provider_override jsonb,
    transport_mode text NOT NULL,
    credential_generation bigint DEFAULT 0 NOT NULL,
    secret_envelope jsonb,
    updated_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT user_ai_profiles_check CHECK (((provider_override IS NOT NULL) OR (secret_envelope IS NULL))),
    CONSTRAINT user_ai_profiles_credential_generation_check CHECK ((credential_generation >= 0)),
    CONSTRAINT user_ai_profiles_provider_override_check CHECK (((provider_override IS NULL) OR ((jsonb_typeof(provider_override) = 'object'::text) AND (octet_length((provider_override)::text) <= 16384)))),
    CONSTRAINT user_ai_profiles_revision_check CHECK ((revision > 0)),
    CONSTRAINT user_ai_profiles_secret_envelope_check CHECK (((secret_envelope IS NULL) OR ((jsonb_typeof(secret_envelope) = 'object'::text) AND (octet_length((secret_envelope)::text) <= 24576)))),
    CONSTRAINT user_ai_profiles_transport_mode_check CHECK ((transport_mode = ANY (ARRAY['direct'::text, 'global_proxy'::text])))
);

CREATE TABLE public.user_preferences (
    user_id uuid NOT NULL,
    palette text DEFAULT 'default'::text NOT NULL,
    display_time_zone text DEFAULT 'auto'::text,
    revision bigint DEFAULT 0 NOT NULL,
    CONSTRAINT user_preferences_display_time_zone_check CHECK (((display_time_zone IS NULL) OR ((char_length(display_time_zone) >= 1) AND (char_length(display_time_zone) <= 100)))),
    CONSTRAINT user_preferences_palette_check CHECK ((palette = ANY (ARRAY['default'::text, 'porcelain'::text, 'saffron'::text, 'rosewood'::text, 'sage'::text, 'lavender'::text]))),
    CONSTRAINT user_preferences_revision_check CHECK ((revision >= 0))
);

CREATE TABLE public.users (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    type text NOT NULL,
    name text NOT NULL,
    external_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    avatar_version text,
    avatar_initialized boolean DEFAULT true NOT NULL,
    CONSTRAINT users_avatar_initialized CHECK ((avatar_initialized OR (avatar_version IS NULL))),
    CONSTRAINT users_avatar_version CHECK (((avatar_version IS NULL) OR (avatar_version ~ '^[0-9a-f]{64}$'::text))),
    CONSTRAINT users_external_identity_required CHECK (((type <> ALL (ARRAY['google'::text, 'github'::text, 'ldap'::text])) OR ((external_id IS NOT NULL) AND (btrim(external_id) <> ''::text)))),
    CONSTRAINT users_type_check CHECK ((type = ANY (ARRAY['guest'::text, 'local'::text, 'ldap'::text, 'google'::text, 'github'::text])))
);

ALTER TABLE ONLY public.action_items
    ADD CONSTRAINT action_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.ai_summary_daily_quota
    ADD CONSTRAINT ai_summary_daily_quota_job_id_key UNIQUE (job_id);

ALTER TABLE ONLY public.ai_summary_daily_quota
    ADD CONSTRAINT ai_summary_daily_quota_pkey PRIMARY KEY (user_id, local_date, quota_slot);

ALTER TABLE ONLY public.ai_summary_jobs
    ADD CONSTRAINT ai_summary_jobs_board_id_enqueue_revision_key UNIQUE (board_id, enqueue_revision);

ALTER TABLE ONLY public.ai_summary_jobs
    ADD CONSTRAINT ai_summary_jobs_owner_id_command_id_key UNIQUE (owner_id, command_id);

ALTER TABLE ONLY public.ai_summary_jobs
    ADD CONSTRAINT ai_summary_jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.auth_session_transition
    ADD CONSTRAINT auth_session_transition_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.board_admissions
    ADD CONSTRAINT board_admissions_pkey PRIMARY KEY (board_id, user_id);

ALTER TABLE ONLY public.board_ai_summaries
    ADD CONSTRAINT board_ai_summaries_pkey PRIMARY KEY (board_id);

ALTER TABLE ONLY public.board_columns
    ADD CONSTRAINT board_columns_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.board_command_receipts
    ADD CONSTRAINT board_command_receipts_pkey PRIMARY KEY (actor_id, scope, operation, command_id);

ALTER TABLE ONLY public.board_members
    ADD CONSTRAINT board_members_pkey PRIMARY KEY (board_id, user_id);

ALTER TABLE ONLY public.board_timer
    ADD CONSTRAINT board_timer_pkey PRIMARY KEY (board_id);

ALTER TABLE ONLY public.boards
    ADD CONSTRAINT boards_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.card_comments
    ADD CONSTRAINT card_comments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.card_likes
    ADD CONSTRAINT card_likes_pkey PRIMARY KEY (card_id, author_id);

ALTER TABLE ONLY public.column_cards
    ADD CONSTRAINT column_cards_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.oauth_login_attempts
    ADD CONSTRAINT oauth_login_attempts_pkey PRIMARY KEY (state_hash);

ALTER TABLE ONLY public.retro_series_nodes
    ADD CONSTRAINT retro_series_nodes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.retro_series_nodes
    ADD CONSTRAINT retro_series_nodes_series_id_id_key UNIQUE (series_id, id);

ALTER TABLE ONLY public.retro_series
    ADD CONSTRAINT retro_series_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_ai_profiles
    ADD CONSTRAINT user_ai_profiles_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

CREATE INDEX action_items_assignee ON public.action_items USING btree (assignee_id, created_at DESC, id DESC) WHERE (assignee_id IS NOT NULL);

CREATE INDEX action_items_board ON public.action_items USING btree (source_board_id, created_at, id);

CREATE INDEX action_items_cancelled_expiry ON public.action_items USING btree (cancelled_at, source_board_id, id) WHERE (status = 'cancelled'::text);

CREATE INDEX action_items_source ON public.action_items USING btree (source_card_id) WHERE (source_card_id IS NOT NULL);

CREATE INDEX ai_summary_deadline ON public.ai_summary_jobs USING btree (deadline_at) WHERE (terminal_at IS NULL);

CREATE UNIQUE INDEX ai_summary_one_active ON public.ai_summary_jobs USING btree (board_id) WHERE (terminal_at IS NULL);

CREATE INDEX ai_summary_owner_active ON public.ai_summary_jobs USING btree (owner_id, board_id) WHERE (terminal_at IS NULL);

CREATE INDEX ai_summary_ready ON public.ai_summary_jobs USING btree (next_attempt_at, created_at, id) WHERE (terminal_at IS NULL);

CREATE INDEX auth_sessions_expiry ON public.auth_sessions USING btree (expires_at);

CREATE INDEX board_command_receipts_cleanup ON public.board_command_receipts USING btree (board_id, commit_revision);

CREATE INDEX board_command_receipts_expiry ON public.board_command_receipts USING btree (expires_at);

CREATE INDEX boards_series_created ON public.boards USING btree (series_id, created_at DESC, id DESC) WHERE (series_id IS NOT NULL);

CREATE INDEX boards_trash_expiry ON public.boards USING btree (trash_purge_at, id) WHERE (trashed_at IS NOT NULL);

CREATE INDEX idx_board_members_role ON public.board_members USING btree (role);

CREATE INDEX idx_board_members_user ON public.board_members USING btree (user_id);

CREATE INDEX idx_boards_guest_expiry ON public.boards USING btree (expires_at) WHERE (is_guest = true);

CREATE INDEX idx_card_comments_card_id ON public.card_comments USING btree (card_id);

CREATE INDEX idx_card_likes_author ON public.card_likes USING btree (author_id);

CREATE INDEX idx_card_likes_card_id ON public.card_likes USING btree (card_id);

CREATE INDEX idx_cards_column_id ON public.column_cards USING btree (column_id);

CREATE INDEX idx_columns_board_id ON public.board_columns USING btree (board_id);

CREATE INDEX idx_users_external_id ON public.users USING btree (external_id);

CREATE INDEX oauth_login_attempts_expiry ON public.oauth_login_attempts USING btree (expires_at);

CREATE INDEX r1_cards_parent_idx ON public.column_cards USING btree (parent_id) WHERE (parent_id IS NOT NULL);

CREATE INDEX retro_series_node_previous ON public.retro_series_nodes USING btree (previous_node_id);

CREATE UNIQUE INDEX retro_series_one_root ON public.retro_series_nodes USING btree (series_id) WHERE (previous_node_id IS NULL);

CREATE UNIQUE INDEX retro_series_one_successor ON public.retro_series_nodes USING btree (previous_node_id) WHERE ((previous_node_id IS NOT NULL) AND (NOT superseded));

CREATE UNIQUE INDEX users_external_identity_unique ON public.users USING btree (type, external_id) WHERE (type = ANY (ARRAY['google'::text, 'github'::text, 'ldap'::text]));

CREATE TRIGGER board_anonymity_immutable BEFORE UPDATE OF anonymous ON public.boards FOR EACH ROW EXECUTE FUNCTION public.board_anonymity_immutable();

CREATE TRIGGER board_lifecycle_guard BEFORE UPDATE ON public.boards FOR EACH ROW EXECUTE FUNCTION public.board_lifecycle_guard();

CREATE CONSTRAINT TRIGGER r1_card_family_integrity AFTER INSERT OR UPDATE ON public.column_cards DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.r1_check_card_family();

CREATE TRIGGER retro_series_board_delete BEFORE DELETE ON public.boards FOR EACH ROW EXECUTE FUNCTION public.retro_series_board_guard();

CREATE TRIGGER retro_series_board_write BEFORE INSERT OR UPDATE OF id, series_id, is_guest ON public.boards FOR EACH ROW EXECUTE FUNCTION public.retro_series_board_guard();

CREATE CONSTRAINT TRIGGER retro_series_boards_consistency AFTER INSERT OR UPDATE ON public.boards DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.retro_series_consistency();

CREATE CONSTRAINT TRIGGER retro_series_consistency AFTER INSERT OR UPDATE ON public.retro_series DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.retro_series_consistency();

CREATE TRIGGER retro_series_node_changed AFTER INSERT OR UPDATE OF superseded ON public.retro_series_nodes FOR EACH ROW EXECUTE FUNCTION public.retro_series_node_changed();

CREATE TRIGGER retro_series_node_guard BEFORE INSERT OR DELETE OR UPDATE ON public.retro_series_nodes FOR EACH ROW EXECUTE FUNCTION public.retro_series_node_guard();

CREATE CONSTRAINT TRIGGER retro_series_nodes_consistency AFTER INSERT OR UPDATE ON public.retro_series_nodes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.retro_series_consistency();

ALTER TABLE ONLY public.action_items
    ADD CONSTRAINT action_items_assignee_id_fkey FOREIGN KEY (assignee_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.action_items
    ADD CONSTRAINT action_items_source_board_id_fkey FOREIGN KEY (source_board_id) REFERENCES public.boards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.action_items
    ADD CONSTRAINT action_items_source_card_id_fkey FOREIGN KEY (source_card_id) REFERENCES public.column_cards(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.ai_summary_daily_quota
    ADD CONSTRAINT ai_summary_daily_quota_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.ai_summary_jobs(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.ai_summary_daily_quota
    ADD CONSTRAINT ai_summary_daily_quota_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.ai_summary_jobs
    ADD CONSTRAINT ai_summary_jobs_board_id_fkey FOREIGN KEY (board_id) REFERENCES public.boards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.ai_summary_jobs
    ADD CONSTRAINT ai_summary_jobs_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.auth_sessions
    ADD CONSTRAINT auth_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.board_admissions
    ADD CONSTRAINT board_admissions_board_id_fkey FOREIGN KEY (board_id) REFERENCES public.boards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.board_admissions
    ADD CONSTRAINT board_admissions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.board_ai_summaries
    ADD CONSTRAINT board_ai_summaries_board_id_fkey FOREIGN KEY (board_id) REFERENCES public.boards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.board_ai_summaries
    ADD CONSTRAINT board_ai_summaries_edited_by_fkey FOREIGN KEY (edited_by) REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.board_columns
    ADD CONSTRAINT board_columns_board_id_fkey FOREIGN KEY (board_id) REFERENCES public.boards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.board_command_receipts
    ADD CONSTRAINT board_command_receipts_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.board_members
    ADD CONSTRAINT board_members_board_id_fkey FOREIGN KEY (board_id) REFERENCES public.boards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.board_members
    ADD CONSTRAINT board_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.board_timer
    ADD CONSTRAINT board_timer_board_id_fkey FOREIGN KEY (board_id) REFERENCES public.boards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.boards
    ADD CONSTRAINT boards_series_id_fkey FOREIGN KEY (series_id) REFERENCES public.retro_series(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.boards
    ADD CONSTRAINT boards_series_node FOREIGN KEY (series_id, id) REFERENCES public.retro_series_nodes(series_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.boards
    ADD CONSTRAINT boards_trashed_by_fkey FOREIGN KEY (trashed_by) REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.card_comments
    ADD CONSTRAINT card_comments_card_id_fkey FOREIGN KEY (card_id) REFERENCES public.column_cards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.card_likes
    ADD CONSTRAINT card_likes_card_id_fkey FOREIGN KEY (card_id) REFERENCES public.column_cards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.column_cards
    ADD CONSTRAINT column_cards_column_id_fkey FOREIGN KEY (column_id) REFERENCES public.board_columns(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.column_cards
    ADD CONSTRAINT r1_cards_author_fk FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.column_cards
    ADD CONSTRAINT r1_cards_parent_fk FOREIGN KEY (parent_id) REFERENCES public.column_cards(id) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE ONLY public.card_comments
    ADD CONSTRAINT r1_comments_author_fk FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.card_likes
    ADD CONSTRAINT r1_likes_author_fk FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.retro_series_nodes
    ADD CONSTRAINT retro_series_nodes_series_id_fkey FOREIGN KEY (series_id) REFERENCES public.retro_series(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.retro_series_nodes
    ADD CONSTRAINT retro_series_nodes_series_id_previous_node_id_fkey FOREIGN KEY (series_id, previous_node_id) REFERENCES public.retro_series_nodes(series_id, id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.user_ai_profiles
    ADD CONSTRAINT user_ai_profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

-- Initialize the bounded adoption window for a fresh installation.
INSERT INTO public.auth_session_transition(singleton,cutover_at,adopt_until)
VALUES(true,statement_timestamp(),statement_timestamp()+interval '30 days');
