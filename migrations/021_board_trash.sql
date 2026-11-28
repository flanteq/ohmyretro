-- Reversible ordinary-board trash; physical purge keeps the existing lineage.
ALTER TABLE boards
  ADD COLUMN trashed_at timestamptz,
  ADD COLUMN trash_purge_at timestamptz,
  ADD COLUMN trashed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN lifecycle_generation bigint NOT NULL DEFAULT 0 CHECK(lifecycle_generation>=0),
  ADD CONSTRAINT board_trash_dates CHECK(
    (trashed_at IS NULL)=(trash_purge_at IS NULL)
    AND (trash_purge_at IS NULL OR trash_purge_at>trashed_at)),
  ADD CONSTRAINT board_trash_actor CHECK(trashed_at IS NOT NULL OR trashed_by IS NULL),
  ADD CONSTRAINT board_trash_ordinary CHECK(trashed_at IS NULL OR NOT is_guest),
  ADD CONSTRAINT board_trash_generation CHECK(trashed_at IS NULL OR lifecycle_generation>0);
CREATE INDEX boards_trash_expiry ON boards(trash_purge_at,id) WHERE trashed_at IS NOT NULL;

CREATE FUNCTION board_lifecycle_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.trashed_at IS NULL) IS DISTINCT FROM (NEW.trashed_at IS NULL) THEN
    IF NEW.lifecycle_generation<>OLD.lifecycle_generation+1 OR NEW.commit_revision<=OLD.commit_revision THEN
      RAISE EXCEPTION 'BOARD_LIFECYCLE_INVALID';
    END IF;
  ELSIF NEW.lifecycle_generation<>OLD.lifecycle_generation
    OR NEW.trashed_at IS DISTINCT FROM OLD.trashed_at
    OR NEW.trash_purge_at IS DISTINCT FROM OLD.trash_purge_at THEN
    RAISE EXCEPTION 'BOARD_LIFECYCLE_INVALID';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER board_lifecycle_guard BEFORE UPDATE ON boards
  FOR EACH ROW EXECUTE FUNCTION board_lifecycle_guard();

ALTER TABLE board_command_receipts
  ADD COLUMN lifecycle_generation bigint CHECK(lifecycle_generation>=0),
  ADD COLUMN result_lifecycle_generation bigint CHECK(result_lifecycle_generation>=0);
ALTER TABLE ai_summary_jobs
  ADD COLUMN board_lifecycle_generation bigint NOT NULL DEFAULT 0 CHECK(board_lifecycle_generation>=0);

-- Technical predecessors may be trashed or physically purged. Authorization
-- remains on the visible anchor under its board lock and the series lock.
-- Parent IDs and historical superseded branches remain immutable.
CREATE OR REPLACE FUNCTION retro_series_node_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SERIES_LINEAGE_IMMUTABLE'; END IF;
  PERFORM 1 FROM retro_series WHERE id=NEW.series_id FOR UPDATE;
  IF TG_OP='UPDATE' THEN
    IF NEW.id<>OLD.id OR NEW.series_id<>OLD.series_id OR NEW.previous_node_id IS DISTINCT FROM OLD.previous_node_id
       OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at)
       OR (OLD.superseded AND NOT NEW.superseded) OR NEW.continuation_version<OLD.continuation_version THEN
      RAISE EXCEPTION 'SERIES_LINEAGE_IMMUTABLE';
    END IF;
    IF NEW.superseded AND NOT OLD.superseded THEN
      IF NEW.previous_node_id IS NULL OR EXISTS(
        WITH RECURSIVE descendants AS (
          SELECT id FROM retro_series_nodes WHERE id=NEW.id
          UNION ALL SELECT n.id FROM retro_series_nodes n JOIN descendants d ON n.previous_node_id=d.id
        ) SELECT 1 FROM descendants d JOIN boards b ON b.id=d.id
      ) THEN RAISE EXCEPTION 'SERIES_BRANCH_LIVE'; END IF;
    END IF;
  ELSE
    IF NEW.deleted_at IS NOT NULL OR NEW.superseded OR NEW.continuation_version<>0 THEN RAISE EXCEPTION 'SERIES_INVALID_NODE'; END IF;
    IF NEW.previous_node_id IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM retro_series_nodes p
      WHERE p.id=NEW.previous_node_id AND p.series_id=NEW.series_id AND NOT p.superseded
    ) THEN RAISE EXCEPTION 'SERIES_INVALID_PREDECESSOR'; END IF;
    IF EXISTS(
      WITH RECURSIVE ancestors AS (
        SELECT id,previous_node_id,superseded FROM retro_series_nodes WHERE id=NEW.previous_node_id
        UNION ALL SELECT n.id,n.previous_node_id,n.superseded FROM retro_series_nodes n JOIN ancestors a ON n.id=a.previous_node_id
      ) SELECT 1 FROM ancestors WHERE id=NEW.id OR superseded
    ) THEN RAISE EXCEPTION 'SERIES_INVALID_PREDECESSOR'; END IF;
  END IF;
  RETURN NEW;
END $$;
