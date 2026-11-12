CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'board_role') THEN
    CREATE TYPE board_role AS ENUM ('owner', 'moderator', 'participant', 'readonly');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'board_phase') THEN
    CREATE TYPE board_phase AS ENUM ('created', 'brainstorm', 'voting', 'discussion', 'closed');
  END IF;
END$$;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  type TEXT NOT NULL CHECK (type IN ('guest', 'local', 'ldap', 'google', 'github')),
  name TEXT NOT NULL,
  external_id TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS boards (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name TEXT DEFAULT 'Retro Board',
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  phase board_phase NOT NULL DEFAULT 'created',
  max_likes INTEGER DEFAULT 10 CHECK (max_likes IS NULL OR max_likes > 0),
  password_hash VARCHAR NULL,
  is_guest BOOLEAN NOT NULL DEFAULT false,
  expires_at TIMESTAMP NULL
);

CREATE TABLE IF NOT EXISTS board_members (
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role board_role NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (board_id, user_id)
);

CREATE TABLE IF NOT EXISTS board_columns (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  board_id UUID NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  style TEXT NOT NULL DEFAULT 'custom',
  position INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS column_cards (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  column_id UUID NOT NULL REFERENCES board_columns(id) ON DELETE CASCADE,
  author_id UUID NOT NULL,
  parent_id UUID DEFAULT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS card_likes (
  card_id UUID NOT NULL REFERENCES column_cards(id) ON DELETE CASCADE,
  author_id UUID NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, author_id)
);

CREATE TABLE IF NOT EXISTS card_comments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  card_id UUID NOT NULL REFERENCES column_cards(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  author_id UUID NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS board_timer (
  board_id UUID PRIMARY KEY REFERENCES boards(id) ON DELETE CASCADE,
  duration_minutes INTEGER NOT NULL,
  started_at TIMESTAMPTZ,
  is_running BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_columns_board_id ON board_columns(board_id);
CREATE INDEX IF NOT EXISTS idx_cards_column_id ON column_cards(column_id);
CREATE INDEX IF NOT EXISTS idx_card_likes_card_id ON card_likes(card_id);
CREATE INDEX IF NOT EXISTS idx_card_comments_card_id ON card_comments(card_id);
CREATE INDEX IF NOT EXISTS idx_users_external_id ON users(external_id);
CREATE INDEX IF NOT EXISTS idx_boards_guest_expiry ON boards (expires_at) WHERE is_guest = true;
CREATE INDEX IF NOT EXISTS idx_board_members_user ON board_members(user_id);
CREATE INDEX IF NOT EXISTS idx_board_members_role ON board_members(role);
CREATE INDEX IF NOT EXISTS idx_card_likes_author ON card_likes(author_id);
