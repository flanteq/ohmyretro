-- Latest successful page claim survives process restart; this is not presence.
CREATE TABLE board_admissions (
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admission_id uuid NOT NULL,
  PRIMARY KEY (board_id, user_id)
);
