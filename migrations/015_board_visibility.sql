-- Phase-local view preferences; existing and new boards default to ordinary view.
ALTER TABLE boards ADD COLUMN hide_ideas boolean NOT NULL DEFAULT false;
ALTER TABLE boards ADD COLUMN hide_votes boolean NOT NULL DEFAULT false;
