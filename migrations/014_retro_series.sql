-- Technical lineage survives physical deletion without retaining board content.
CREATE TABLE retro_series (
  id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 150 AND name=btrim(name)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE retro_series_nodes (
  id uuid PRIMARY KEY,
  series_id uuid NOT NULL REFERENCES retro_series(id) ON DELETE RESTRICT,
  previous_node_id uuid,
  superseded boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  continuation_version bigint NOT NULL DEFAULT 0 CHECK (continuation_version>=0),
  UNIQUE(series_id,id),
  FOREIGN KEY(series_id,previous_node_id) REFERENCES retro_series_nodes(series_id,id) ON DELETE RESTRICT,
  CHECK(previous_node_id IS DISTINCT FROM id),
  CHECK(previous_node_id IS NOT NULL OR NOT superseded)
);
CREATE UNIQUE INDEX retro_series_one_root ON retro_series_nodes(series_id) WHERE previous_node_id IS NULL;
CREATE UNIQUE INDEX retro_series_one_successor ON retro_series_nodes(previous_node_id) WHERE previous_node_id IS NOT NULL AND NOT superseded;
CREATE INDEX retro_series_node_previous ON retro_series_nodes(previous_node_id);
ALTER TABLE boards ADD COLUMN series_id uuid REFERENCES retro_series(id) ON DELETE RESTRICT;
ALTER TABLE boards ADD CONSTRAINT boards_series_node FOREIGN KEY(series_id,id) REFERENCES retro_series_nodes(series_id,id) ON DELETE RESTRICT;
ALTER TABLE boards ADD CONSTRAINT boards_series_nonguest CHECK(series_id IS NULL OR NOT is_guest);
CREATE INDEX boards_series_created ON boards(series_id,created_at DESC,id DESC) WHERE series_id IS NOT NULL;

CREATE FUNCTION retro_series_touch_ancestors(start_node uuid) RETURNS void LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  WITH RECURSIVE ancestors AS (
    SELECT id,previous_node_id FROM retro_series_nodes WHERE id=start_node
    UNION ALL SELECT n.id,n.previous_node_id FROM retro_series_nodes n JOIN ancestors a ON n.id=a.previous_node_id
  ) UPDATE retro_series_nodes SET continuation_version=continuation_version+1 WHERE id IN(SELECT id FROM ancestors);
END $$;

CREATE FUNCTION retro_series_node_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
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
      SELECT 1 FROM retro_series_nodes p JOIN boards b ON b.id=p.id AND b.series_id=p.series_id
      WHERE p.id=NEW.previous_node_id AND p.series_id=NEW.series_id AND NOT p.superseded AND p.deleted_at IS NULL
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
CREATE TRIGGER retro_series_node_guard BEFORE INSERT OR UPDATE OR DELETE ON retro_series_nodes FOR EACH ROW EXECUTE FUNCTION retro_series_node_guard();

CREATE FUNCTION retro_series_node_changed() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  IF TG_OP='INSERT' OR NEW.superseded IS DISTINCT FROM OLD.superseded THEN
    PERFORM retro_series_touch_ancestors(NEW.previous_node_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retro_series_node_changed AFTER INSERT OR UPDATE OF superseded ON retro_series_nodes FOR EACH ROW EXECUTE FUNCTION retro_series_node_changed();

CREATE FUNCTION retro_series_board_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.series_id IS NOT NULL THEN
      -- Runtime deletes one existing series board per transaction. No other
      -- physical board row is acquired after this series serialization lock.
      PERFORM 1 FROM retro_series WHERE id=OLD.series_id FOR UPDATE;
      -- Separate SPI statements after the lock wait obtain fresh snapshots.
      UPDATE retro_series_nodes SET deleted_at=clock_timestamp() WHERE id=OLD.id AND deleted_at IS NULL;
      PERFORM retro_series_touch_ancestors(OLD.id);
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' AND OLD.series_id IS NOT NULL AND (NEW.series_id IS DISTINCT FROM OLD.series_id OR NEW.id<>OLD.id) THEN
    RAISE EXCEPTION 'SERIES_LINEAGE_IMMUTABLE';
  END IF;
  -- Reject tombstone UUID reuse even if MATCH SIMPLE would skip a NULL series FK.
  IF EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id AND n.deleted_at IS NOT NULL)
    OR (NEW.series_id IS NULL AND EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id))
  THEN RAISE EXCEPTION 'SERIES_INVALID_BOARD'; END IF;
  IF NEW.series_id IS NOT NULL THEN
    PERFORM 1 FROM retro_series WHERE id=NEW.series_id FOR UPDATE;
    IF NEW.is_guest OR NOT EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id AND n.series_id=NEW.series_id AND n.deleted_at IS NULL AND NOT n.superseded)
      OR (TG_OP='UPDATE' AND OLD.series_id IS NULL AND EXISTS(SELECT 1 FROM retro_series_nodes n WHERE n.id=NEW.id AND n.previous_node_id IS NOT NULL))
    THEN RAISE EXCEPTION 'SERIES_INVALID_BOARD'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retro_series_board_delete BEFORE DELETE ON boards FOR EACH ROW EXECUTE FUNCTION retro_series_board_guard();
CREATE TRIGGER retro_series_board_write BEFORE INSERT OR UPDATE OF id,series_id,is_guest ON boards FOR EACH ROW EXECUTE FUNCTION retro_series_board_guard();

-- Deferred checks permit root attach/new private child insertion within the
-- transaction, but forbid ghost live nodes, empty roots and tombstone reuse.
CREATE FUNCTION retro_series_consistency() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
DECLARE sid uuid; nid uuid;
BEGIN
  -- Constraint triggers fire on all UPDATE statements; hot-path board revisions
  -- and ancestor generation-only increments must not scan historical lineage.
  IF TG_OP='UPDATE' THEN
    IF TG_TABLE_NAME='boards' THEN
      IF NEW.id=OLD.id AND NEW.series_id IS NOT DISTINCT FROM OLD.series_id AND NEW.is_guest=OLD.is_guest THEN RETURN NULL; END IF;
    ELSIF TG_TABLE_NAME='retro_series_nodes' THEN
      IF NEW.id=OLD.id AND NEW.series_id=OLD.series_id AND NEW.previous_node_id IS NOT DISTINCT FROM OLD.previous_node_id AND NEW.superseded=OLD.superseded AND NEW.deleted_at IS NOT DISTINCT FROM OLD.deleted_at THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF TG_TABLE_NAME='boards' THEN
    -- BEFORE INSERT can run before a PK uniqueness wait on an uncommitted
    -- create/delete. Recheck the actual current row with a fresh commit-time
    -- snapshot even for NULL series_id (MATCH SIMPLE skips that FK).
    IF EXISTS(SELECT 1 FROM boards b JOIN retro_series_nodes n ON n.id=b.id
      WHERE b.id=NEW.id AND (n.deleted_at IS NOT NULL OR b.series_id IS DISTINCT FROM n.series_id))
    THEN RAISE EXCEPTION 'SERIES_INVALID_BOARD'; END IF;
  END IF;
  IF TG_TABLE_NAME='retro_series' THEN
    sid=NEW.id;
    IF (SELECT count(*) FROM retro_series_nodes WHERE series_id=sid AND previous_node_id IS NULL)<>1 THEN RAISE EXCEPTION 'SERIES_INCONSISTENT'; END IF;
  ELSE
    sid=NEW.series_id; nid=NEW.id;
    IF sid IS NULL THEN RETURN NULL; END IF;
    IF EXISTS(SELECT 1 FROM retro_series_nodes n LEFT JOIN boards b ON b.id=n.id
      WHERE n.id=nid AND ((n.deleted_at IS NULL AND (b.id IS NULL OR b.series_id IS DISTINCT FROM sid)) OR (n.deleted_at IS NOT NULL AND b.id IS NOT NULL)))
    THEN RAISE EXCEPTION 'SERIES_INCONSISTENT'; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER retro_series_consistency AFTER INSERT OR UPDATE ON retro_series DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION retro_series_consistency();
CREATE CONSTRAINT TRIGGER retro_series_nodes_consistency AFTER INSERT OR UPDATE ON retro_series_nodes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION retro_series_consistency();
CREATE CONSTRAINT TRIGGER retro_series_boards_consistency AFTER INSERT OR UPDATE ON boards DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION retro_series_consistency();
