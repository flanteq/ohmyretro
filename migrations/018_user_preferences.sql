-- Private account display settings; no backfill or change to board data.
CREATE TABLE user_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  palette text NOT NULL DEFAULT 'default'
    CHECK (palette IN ('default','porcelain','saffron','rosewood')),
  display_time_zone text DEFAULT 'auto'
    CHECK (display_time_zone IS NULL OR char_length(display_time_zone) BETWEEN 1 AND 100),
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
);
