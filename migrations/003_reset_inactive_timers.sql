-- Repair timers left running by older versions after closing or reopening a retro.
UPDATE board_timer t
SET is_running = false, started_at = NULL
FROM boards b
WHERE t.board_id = b.id
  AND b.phase IN ('created', 'closed')
  AND (t.is_running OR t.started_at IS NOT NULL);
