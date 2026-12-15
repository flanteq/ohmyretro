import type { PoolClient } from 'pg';
import { localDay } from './clock';
import { AiSummaryRepository } from './repository';
import { AiSummaryError } from './errors';
import type { DayBounds, QuotaPolicy } from './types';

export class Quota {
  constructor(
    private readonly repo: AiSummaryRepository,
    private readonly zone: string,
    private readonly limit = 1,
  ) {}
  async inspect(db: PoolClient, owner: string, policy: QuotaPolicy) {
    if (policy !== 'system_daily') return { kind: policy, available: true };
    await this.repo.quotaLock(db, owner);
    await db.query(
      `UPDATE ai_summary_daily_quota SET state='released'
       WHERE user_id=$1 AND state='reserved' AND job_id IS NULL AND operation='summary'`,
      [owner],
    );
    // The owner mutex serializes missing-day inserts too. A direct SQL test blocker
    // may still delay this row read; compute calendar boundaries only after it.
    const rows = (
      await db.query<{
        local_date: string;
        day_end: Date;
        state: string;
        job_id: string | null;
      }>(
        `SELECT local_date::text,day_end,state,job_id FROM ai_summary_daily_quota WHERE user_id=$1 FOR UPDATE`,
        [owner],
      )
    ).rows;
    const now = await this.repo.clock.now(db);
    const bounds = await localDay(db, now, this.zone);
    const blocking = rows.filter(
      (r) =>
        r.state !== 'released' &&
        (r.local_date === bounds.localDate ||
          r.day_end.getTime() > new Date(now).getTime()),
    );
    const expiries = blocking
      .map((r) =>
        r.local_date === bounds.localDate
          ? Math.max(r.day_end.getTime(), new Date(bounds.end).getTime())
          : r.day_end.getTime(),
      )
      .sort((a, b) => a - b);
    const used = blocking.length;
    return {
      kind: policy,
      available: used < this.limit,
      limit: this.limit,
      used,
      remaining: Math.max(0, this.limit - used),
      timeZone: this.zone,
      localDate: bounds.localDate,
      nextAvailableAt:
        used >= this.limit
          ? new Date(expiries[used - this.limit]).toISOString()
          : bounds.end,
      bounds,
    };
  }
  async reserve(
    db: PoolClient,
    owner: string,
    job: string,
    policy: QuotaPolicy,
  ): Promise<DayBounds | null> {
    return this.reserveSlot(db, owner, job, policy, 'summary');
  }

  async reserveAnalytics(db: PoolClient, owner: string, job: string) {
    return this.reserveSlot(db, owner, job, 'system_daily', 'analytics');
  }

  async consumeAnalytics(db: PoolClient, owner: string, job: string) {
    await this.repo.quotaLock(db, owner);
    const result = await db.query(
      `UPDATE ai_summary_daily_quota SET state='consumed',consumed_at=clock_timestamp()
       WHERE user_id=$1 AND proof_job_id=$2 AND operation='analytics'
         AND state='reserved'`,
      [owner, job],
    );
    if (result.rowCount !== 1)
      throw new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED');
  }

  async releaseAnalytics(db: PoolClient, owner: string, job: string) {
    await this.repo.quotaLock(db, owner);
    await db.query(
      `UPDATE ai_summary_daily_quota SET state='released'
       WHERE user_id=$1 AND proof_job_id=$2 AND operation='analytics'
         AND state='reserved'`,
      [owner, job],
    );
  }

  private async reserveSlot(
    db: PoolClient,
    owner: string,
    job: string,
    policy: QuotaPolicy,
    operation: 'summary' | 'analytics',
  ): Promise<DayBounds | null> {
    const q = await this.inspect(db, owner, policy);
    if (!q.available)
      throw new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED', {
        nextAvailableAt: q.nextAvailableAt,
        timeZone: this.zone,
      });
    if (!q.bounds) return null;
    const b = q.bounds;
    const result = await db.query(
      `INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,job_id,proof_job_id,quota_slot,operation)
      SELECT $1,$2,$3,$4,$5,'reserved',CASE WHEN $8='summary' THEN $6::uuid END,$6::uuid,slot,$8
      FROM generate_series(1,$7::integer) AS slots(slot)
      WHERE NOT EXISTS (
        SELECT 1 FROM ai_summary_daily_quota q
        WHERE q.user_id=$1 AND q.local_date=$2 AND q.quota_slot=slot AND q.state<>'released'
      ) ORDER BY slot LIMIT 1
      ON CONFLICT(user_id,local_date,quota_slot) DO UPDATE SET
      zone=EXCLUDED.zone,day_start=EXCLUDED.day_start,day_end=EXCLUDED.day_end,state='reserved',job_id=EXCLUDED.job_id,proof_job_id=EXCLUDED.proof_job_id,operation=EXCLUDED.operation,consumed_at=NULL
      WHERE ai_summary_daily_quota.state='released' RETURNING user_id`,
      [
        owner,
        b.localDate,
        this.zone,
        b.start,
        b.end,
        job,
        this.limit,
        operation,
      ],
    );
    if (!result.rowCount)
      throw new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED', {
        nextAvailableAt: b.end,
        timeZone: this.zone,
      });
    return b;
  }
}
