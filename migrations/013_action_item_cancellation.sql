-- Cancellation age is independent of metadata/source updates. Legacy cancelled
-- rows receive a full grace period from this migration, never inferred history.
ALTER TABLE action_items ADD COLUMN cancelled_at timestamptz;
WITH stamp AS MATERIALIZED (SELECT clock_timestamp() AS at)
UPDATE action_items SET cancelled_at=(SELECT at FROM stamp) WHERE status='cancelled';
ALTER TABLE action_items ADD CONSTRAINT action_items_cancellation_clock
  CHECK ((status='cancelled') = (cancelled_at IS NOT NULL));
CREATE INDEX action_items_cancelled_expiry
  ON action_items(cancelled_at,source_board_id,id) WHERE status='cancelled';
