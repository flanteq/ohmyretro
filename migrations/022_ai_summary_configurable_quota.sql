-- Preserve existing daily proof as slot 1; permit several reservations per day.
-- All application/worker writers must be upgraded together after this migration.
ALTER TABLE ai_summary_daily_quota
  ADD COLUMN quota_slot integer NOT NULL DEFAULT 1 CHECK (quota_slot > 0),
  DROP CONSTRAINT ai_summary_daily_quota_pkey,
  ADD PRIMARY KEY (user_id, local_date, quota_slot);
