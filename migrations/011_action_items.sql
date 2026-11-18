-- Independent obligations; ordinary cards are never converted implicitly.
CREATE TABLE action_items (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  source_board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  source_card_id uuid REFERENCES column_cards(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 8000),
  assignee_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done','cancelled')),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX action_items_board ON action_items(source_board_id,created_at,id);
CREATE INDEX action_items_source ON action_items(source_card_id) WHERE source_card_id IS NOT NULL;
CREATE INDEX action_items_assignee ON action_items(assignee_id,created_at DESC,id DESC) WHERE assignee_id IS NOT NULL;
