-- Apply atomically with the migration ledger, with the old application stopped.
-- Keep roles and the original 010 qualification facts; never infer participation
-- from authored content, admissions, current phase or a current readonly role.
LOCK TABLE board_members, board_participation IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM board_members m LEFT JOIN board_participation p
      ON p.board_id=m.board_id AND p.user_id=m.user_id
    WHERE m.role IN ('owner','moderator') AND p.user_id IS NULL
  ) THEN RAISE EXCEPTION 'PARTICIPATION_SOURCE_LEADER_UNQUALIFIED'; END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE confrelid='board_participation'::regclass)
    OR EXISTS (SELECT 1 FROM pg_depend WHERE refobjid='board_participation'::regclass AND classid='pg_rewrite'::regclass)
    OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='board_participation'::regclass AND NOT tgisinternal)
  THEN RAISE EXCEPTION 'PARTICIPATION_SOURCE_DEPENDENCY'; END IF;
END $$;

CREATE TEMP TABLE p1_members_before ON COMMIT DROP AS
  SELECT board_id,user_id,role,created_at FROM board_members;
CREATE TEMP TABLE p1_qualification_before ON COMMIT DROP AS
  SELECT board_id,user_id,qualified_at,basis FROM board_participation;

ALTER TABLE board_members ALTER COLUMN role DROP NOT NULL;
ALTER TABLE board_members ADD COLUMN qualified_at timestamptz;
ALTER TABLE board_members ADD COLUMN basis text;
ALTER TABLE board_members ADD CONSTRAINT member_qualification_pair
  CHECK ((qualified_at IS NULL) = (basis IS NULL));
ALTER TABLE board_members ADD CONSTRAINT member_qualification_basis
  CHECK (basis IS NULL OR basis IN ('join','owner','moderator','legacy_assignment','active_phase'));

INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
SELECT board_id,user_id,NULL,qualified_at,basis FROM board_participation
ON CONFLICT(board_id,user_id) DO UPDATE
  SET qualified_at=EXCLUDED.qualified_at,basis=EXCLUDED.basis;

DO $$
BEGIN
  IF EXISTS (
    SELECT board_id,user_id,role,created_at FROM p1_members_before
    EXCEPT SELECT board_id,user_id,role,created_at FROM board_members
  ) OR EXISTS (
    SELECT board_id,user_id,qualified_at,basis FROM p1_qualification_before
    EXCEPT SELECT board_id,user_id,qualified_at,basis FROM board_members WHERE qualified_at IS NOT NULL
  ) OR EXISTS (
    SELECT board_id,user_id,qualified_at,basis FROM board_members WHERE qualified_at IS NOT NULL
    EXCEPT SELECT board_id,user_id,qualified_at,basis FROM p1_qualification_before
  ) OR (SELECT count(*) FROM board_members) <> (
    SELECT count(*) FROM (
      SELECT board_id,user_id FROM p1_members_before UNION
      SELECT board_id,user_id FROM p1_qualification_before
    ) pairs
  ) THEN RAISE EXCEPTION 'PARTICIPATION_MERGE_MISMATCH'; END IF;
END $$;

-- Existing board_members PK, FK actions, user/role indexes are retained unchanged.
-- Do not use CASCADE: unexpected dependencies must roll back the whole migration.
DROP TABLE board_participation RESTRICT;
