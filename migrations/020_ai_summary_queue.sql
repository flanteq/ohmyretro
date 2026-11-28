-- Optional AI summary storage. Additive; existing boards/preferences unchanged.
CREATE TABLE user_ai_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
  provider_override jsonb,
  transport_mode text NOT NULL CHECK (transport_mode IN ('direct','global_proxy')),
  credential_generation bigint NOT NULL DEFAULT 0 CHECK (credential_generation >= 0),
  secret_envelope jsonb,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (provider_override IS NULL OR
    (jsonb_typeof(provider_override)='object' AND octet_length(provider_override::text)<=16384)),
  CHECK (secret_envelope IS NULL OR
    (jsonb_typeof(secret_envelope)='object' AND octet_length(secret_envelope::text)<=24576)),
  CHECK (provider_override IS NOT NULL OR secret_envelope IS NULL)
);
CREATE TABLE ai_summary_jobs (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  command_id text NOT NULL CHECK (length(command_id)<=64),
  enqueue_revision bigint NOT NULL CHECK (enqueue_revision>0),
  route_source text NOT NULL CHECK (route_source IN ('server_default','user_override')),
  quota_policy text NOT NULL CHECK (quota_policy IN ('system_daily','personal_exempt','dev_bypass')),
  quota_date date,
  quota_zone text,
  quota_day_start timestamptz,
  quota_day_end timestamptz,
  route_fingerprint text NOT NULL CHECK (length(route_fingerprint)=64),
  profile_revision bigint NOT NULL CHECK (profile_revision>=0),
  route_snapshot jsonb NOT NULL CHECK
    (jsonb_typeof(route_snapshot)='object' AND octet_length(route_snapshot::text)<=32768),
  input_snapshot text,
  input_digest text,
  credential_envelope jsonb CHECK (credential_envelope IS NULL OR
    (jsonb_typeof(credential_envelope)='object' AND octet_length(credential_envelope::text)<=65536)),
  digest_version text NOT NULL DEFAULT 'cards-counts-v2',
  prompt_version text NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CHECK
    (state IN ('waiting','running','retry_wait','succeeded','failed','cancelled','expired','stopped')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline_at timestamptz NOT NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  first_attempt_intent_at timestamptz,
  attempt_started_at timestamptz,
  lease_owner uuid,
  lease_until timestamptz,
  fence bigint NOT NULL DEFAULT 0 CHECK (fence>=0),
  terminal_at timestamptz,
  outcome_code text,
  UNIQUE(owner_id,command_id), UNIQUE(board_id,enqueue_revision),
  CHECK (deadline_at=created_at+interval '24 hours'),
  CHECK ((lease_owner IS NULL)=(lease_until IS NULL)),
  CHECK ((state IN ('waiting','running','retry_wait'))=(terminal_at IS NULL)),
  CHECK ((state='waiting')=(first_attempt_intent_at IS NULL) OR terminal_at IS NOT NULL),
  CHECK ((first_attempt_intent_at IS NULL)=(attempt_count=0)),
  CHECK (state<>'running' OR (lease_owner IS NOT NULL AND attempt_started_at IS NOT NULL)),
  CHECK (state<>'retry_wait' OR lease_owner IS NULL),
  CHECK (terminal_at IS NULL OR
    (input_snapshot IS NULL AND input_digest IS NULL AND credential_envelope IS NULL AND lease_owner IS NULL)),
  CHECK (terminal_at IS NOT NULL OR
    (input_snapshot IS NOT NULL AND input_digest IS NOT NULL AND input_digest ~ '^[0-9a-f]{64}$')),
  CHECK (input_snapshot IS NULL OR octet_length(input_snapshot)<=2097152),
  CHECK ((route_source='user_override')=(quota_policy='personal_exempt')),
  CHECK (quota_policy<>'system_daily' OR
    (quota_date IS NOT NULL AND quota_zone IS NOT NULL AND quota_day_start IS NOT NULL AND quota_day_end IS NOT NULL AND quota_day_end>quota_day_start))
);
CREATE UNIQUE INDEX ai_summary_one_active ON ai_summary_jobs(board_id) WHERE terminal_at IS NULL;
CREATE INDEX ai_summary_ready ON ai_summary_jobs(next_attempt_at,created_at,id) WHERE terminal_at IS NULL;
CREATE INDEX ai_summary_deadline ON ai_summary_jobs(deadline_at) WHERE terminal_at IS NULL;
CREATE INDEX ai_summary_owner_active ON ai_summary_jobs(owner_id,board_id) WHERE terminal_at IS NULL;
CREATE TABLE board_ai_summaries (
  board_id uuid PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
  generation_id uuid NOT NULL,
  source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
  digest_version text NOT NULL,
  prompt_version text NOT NULL,
  result_schema_version text NOT NULL,
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 131072),
  generated_at timestamptz NOT NULL,
  provider text NOT NULL,
  model text NOT NULL
);
CREATE TABLE ai_summary_daily_quota (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  local_date date NOT NULL,
  zone text NOT NULL,
  day_start timestamptz NOT NULL,
  day_end timestamptz NOT NULL CHECK (day_end>day_start),
  state text NOT NULL CHECK (state IN ('reserved','consumed','released')),
  job_id uuid UNIQUE REFERENCES ai_summary_jobs(id) ON DELETE SET NULL,
  proof_job_id uuid NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY(user_id,local_date),
  CHECK ((state='consumed')=(consumed_at IS NOT NULL)),
  CHECK (job_id IS NULL OR job_id=proof_job_id)
);
