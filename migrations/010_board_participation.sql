-- Export eligibility is independent of current ACL and admission replacement.
CREATE TABLE board_participation (
  board_id uuid NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  qualified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  basis text NOT NULL CHECK (basis IN ('join','owner','moderator','legacy_assignment')),
  PRIMARY KEY (board_id,user_id)
);

-- Historical joins cannot be reconstructed from admissions or authored content.
INSERT INTO board_participation(board_id,user_id,basis)
SELECT board_id,user_id,'legacy_assignment' FROM board_members
WHERE role IN ('owner','moderator');
