-- Conservative grace: older edits/moves did not record activity timestamps.
ALTER TABLE boards ADD COLUMN last_activity_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE boards ADD COLUMN commit_revision bigint NOT NULL DEFAULT 0 CHECK (commit_revision >= 0);
CREATE TABLE board_command_receipts (
  actor_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  scope text NOT NULL,
  operation text NOT NULL,
  command_id text NOT NULL CHECK (length(command_id) <= 64),
  issued_at bigint NOT NULL,
  fingerprint text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '24 hours',
  board_id uuid,
  commit_revision bigint,
  changed boolean NOT NULL,
  refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  cleanup jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (actor_id, scope, operation, command_id)
);
-- Resource references deliberately survive deletion, including global create receipts.
CREATE INDEX board_command_receipts_expiry ON board_command_receipts(expires_at);
CREATE INDEX board_command_receipts_cleanup ON board_command_receipts(board_id, commit_revision);
