-- Upgrade boards created before retrospective phases were introduced.
-- A constant default keeps existing boards and their contents intact.
ALTER TABLE boards
  ADD COLUMN IF NOT EXISTS phase board_phase NOT NULL DEFAULT 'created';
