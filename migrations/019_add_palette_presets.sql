-- Extend the display preset allowlist without rewriting preferences or revisions.
ALTER TABLE user_preferences DROP CONSTRAINT user_preferences_palette_check;
ALTER TABLE user_preferences ADD CONSTRAINT user_preferences_palette_check
  CHECK (palette IN ('default','porcelain','saffron','rosewood','sage','lavender'));
