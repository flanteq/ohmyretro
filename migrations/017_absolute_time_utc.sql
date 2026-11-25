-- Absolute times are instants. Legacy naive values are interpreted as UTC;
-- installation-specific historical normalization must precede this migration.
-- Apply with the old application stopped: ALTER TYPE acquires exclusive locks.
ALTER TABLE users ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE boards
  ALTER COLUMN created_at TYPE timestamptz USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN created_at SET DEFAULT now(),
  ALTER COLUMN expires_at TYPE timestamptz USING expires_at AT TIME ZONE 'UTC';
ALTER TABLE board_members ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE board_columns ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE column_cards ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE card_likes ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE card_comments ALTER COLUMN created_at TYPE timestamptz
  USING created_at AT TIME ZONE 'UTC',
  ALTER COLUMN created_at SET DEFAULT now();
