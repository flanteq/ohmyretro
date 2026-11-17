-- Existing users need an explicit filesystem import before serving this schema.
ALTER TABLE users ADD COLUMN avatar_version text;
ALTER TABLE users ADD COLUMN avatar_initialized boolean NOT NULL DEFAULT false;
ALTER TABLE users ALTER COLUMN avatar_initialized SET DEFAULT true;
ALTER TABLE users ADD CONSTRAINT users_avatar_version CHECK (
  avatar_version IS NULL OR avatar_version ~ '^[0-9a-f]{64}$'
);
ALTER TABLE users ADD CONSTRAINT users_avatar_initialized CHECK (
  avatar_initialized OR avatar_version IS NULL
);
