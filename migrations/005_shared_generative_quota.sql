ALTER TABLE public.ai_summary_daily_quota
  ADD COLUMN operation text NOT NULL DEFAULT 'summary',
  ADD CONSTRAINT ai_daily_quota_operation CHECK (operation IN ('summary', 'analytics')),
  ADD CONSTRAINT ai_daily_quota_analytics_reference CHECK (operation = 'summary' OR job_id IS NULL);

CREATE UNIQUE INDEX ai_daily_quota_analytics_proof
  ON public.ai_summary_daily_quota (proof_job_id)
  WHERE operation = 'analytics' AND state <> 'released';
