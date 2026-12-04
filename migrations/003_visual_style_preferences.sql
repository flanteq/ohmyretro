ALTER TABLE public.user_preferences
  ADD COLUMN visual_style text NOT NULL DEFAULT 'classic',
  DROP CONSTRAINT user_preferences_palette_check;
