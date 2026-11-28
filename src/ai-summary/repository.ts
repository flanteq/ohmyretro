import { Inject, Injectable } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import type { BoardRow } from '../boards/boards.types';
import type { JobRow, ProfileRow } from './types';
import { SqlClock } from './clock';

@Injectable()
export class AiSummaryRepository {
  constructor(
    @Inject('PG_POOL') readonly pool: Pool,
    readonly clock: SqlClock,
  ) {}
  async transaction<T>(operation: (db: PoolClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    let committing = false;
    try {
      await db.query('BEGIN');
      const result = await operation(db);
      committing = true;
      await db.query('COMMIT');
      return result;
    } catch (error) {
      if (committing && error && typeof error === 'object')
        Object.assign(error, { commitUnknown: true });
      try {
        await db.query('ROLLBACK');
      } catch {
        /* Preserve original uncertainty. */
      }
      throw error;
    } finally {
      db.release();
    }
  }
  async board(
    db: PoolClient,
    id: string,
    skip = false,
  ): Promise<BoardRow | null> {
    return (
      (
        await db.query<BoardRow>(
          `SELECT * FROM boards WHERE id=$1 FOR UPDATE ${skip ? 'SKIP LOCKED' : ''}`,
          [id],
        )
      ).rows[0] ?? null
    );
  }
  async profile(
    db: PoolClient,
    owner: string,
    lock = true,
  ): Promise<ProfileRow | null> {
    if (lock)
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `ai-profile:${owner}`,
      ]);
    return (
      (
        await db.query<ProfileRow>(
          `SELECT * FROM user_ai_profiles WHERE user_id=$1 ${lock ? 'FOR UPDATE' : ''}`,
          [owner],
        )
      ).rows[0] ?? null
    );
  }
  async job(db: PoolClient, boardId: string): Promise<JobRow | null> {
    return (
      (
        await db.query<JobRow>(
          'SELECT * FROM ai_summary_jobs WHERE board_id=$1 AND terminal_at IS NULL FOR UPDATE',
          [boardId],
        )
      ).rows[0] ?? null
    );
  }
  async owner(db: PoolClient, boardId: string): Promise<string | null> {
    return (
      (
        await db.query<{ user_id: string }>(
          "SELECT user_id FROM board_members WHERE board_id=$1 AND role='owner'",
          [boardId],
        )
      ).rows[0]?.user_id ?? null
    );
  }
  async role(
    db: PoolClient,
    board: BoardRow,
    userId: string,
  ): Promise<string | null> {
    const row = (
      await db.query<{ role: string | null }>(
        'SELECT role FROM board_members WHERE board_id=$1 AND user_id=$2',
        [board.id, userId],
      )
    ).rows[0];
    return row?.role ?? (board.password_hash ? null : 'participant');
  }
  async bump(db: PoolClient, board: BoardRow, human = false) {
    const row = (
      await db.query<{ commit_revision: string }>(
        `UPDATE boards SET commit_revision=commit_revision+1,
      last_activity_at=CASE WHEN $2 THEN clock_timestamp() ELSE last_activity_at END WHERE id=$1 RETURNING commit_revision`,
        [board.id, human],
      )
    ).rows[0];
    board.commit_revision = row.commit_revision;
    return row.commit_revision;
  }
  async quotaLock(db: PoolClient, owner: string) {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `ai-quota:${owner}`,
    ]);
  }
  async terminal(
    db: PoolClient,
    board: BoardRow,
    job: JobRow,
    state: 'failed' | 'cancelled' | 'expired' | 'stopped' | 'succeeded',
    code: string | null,
  ) {
    await this.quotaLock(db, job.owner_id);
    const now = await this.clock.now(db);
    if (
      job.quota_policy === 'system_daily' &&
      job.first_attempt_intent_at === null
    ) {
      await db.query(
        `UPDATE ai_summary_daily_quota SET state='released'
        WHERE job_id=$1 AND state='reserved'`,
        [job.id],
      );
    }
    const result = await db.query(
      `UPDATE ai_summary_jobs SET state=$2,outcome_code=$3,terminal_at=$4,
      fence=fence+1,input_snapshot=NULL,input_digest=NULL,credential_envelope=NULL,lease_owner=NULL,lease_until=NULL
      WHERE id=$1 AND terminal_at IS NULL`,
      [job.id, state, code, now],
    );
    if (result.rowCount) await this.bump(db, board);
    return !!result.rowCount;
  }
}
