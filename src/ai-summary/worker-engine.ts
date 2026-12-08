import { logAiDiagnostic, elapsed } from './logging';
import { normalizeSummaryResult } from './document';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { AiSummaryService } from './service';
import { captureContext } from './context';
import { jobAad } from './route';
import { safeOutcomeCode } from './errors';
import { SUMMARY_SHARING } from './profile-sharing';
import {
  AI_LIMITS,
  type ExecutionOutcome,
  type JobRow,
  type SendPermit,
  type SummaryExecutor,
  type ExecutorPreparation,
} from './types';

export type PreparedJob = {
  job: JobRow;
  workerId: string;
  fence: string;
  deadlineMonotonic?: number;
};
export class AiSummaryWorker {
  readonly workerId: string;
  constructor(
    readonly service: AiSummaryService,
    private readonly executor: SummaryExecutor,
    workerId = randomUUID(),
  ) {
    this.workerId = workerId;
  }
  private get repo() {
    return this.service.repo;
  }
  async prepare(): Promise<PreparedJob | null> {
    const candidates = await this.repo.transaction(async (db) => {
      const now = await this.repo.clock.now(db);
      return (
        await db.query<{ id: string; board_id: string }>(
          `WITH heads AS (
        SELECT DISTINCT ON (route_snapshot->>'budgetScope') id,board_id,route_snapshot->>'budgetScope' AS scope,next_attempt_at,created_at
        FROM ai_summary_jobs candidate WHERE terminal_at IS NULL AND state IN ('waiting','retry_wait') AND next_attempt_at<=$1
        AND EXISTS(SELECT 1 FROM boards b WHERE b.id=candidate.board_id AND NOT b.is_guest)
        AND (lease_until IS NULL OR lease_until<=$1)
        AND NOT EXISTS(SELECT 1 FROM ai_summary_jobs occupied WHERE occupied.state='running' AND occupied.terminal_at IS NULL
          AND occupied.lease_until>$1 AND occupied.route_snapshot->>'budgetScope'=candidate.route_snapshot->>'budgetScope')
        ORDER BY route_snapshot->>'budgetScope',next_attempt_at,created_at,id)
        SELECT h.id,h.board_id FROM heads h ORDER BY
        COALESCE((SELECT max(j.attempt_started_at) FROM ai_summary_jobs j WHERE j.route_snapshot->>'budgetScope'=h.scope),'-infinity'::timestamptz),h.next_attempt_at,h.created_at,h.id LIMIT 100`,
          [now],
        )
      ).rows;
    });
    for (const c of candidates) {
      const prepared = await this.repo.transaction(async (db) => {
        const board = await this.repo.board(db, c.board_id, true);
        if (!board || board.is_guest) return null;
        const job = await this.service.reconcile(db, board);
        if (
          !job ||
          job.id !== c.id ||
          !['waiting', 'retry_wait'].includes(job.state)
        )
          return null;
        const clockStarted = performance.now();
        const now = await this.repo.clock.now(db);
        const deadlineMonotonic =
          clockStarted +
          Math.max(0, job.deadline_at.getTime() - new Date(now).getTime());
        const ready = (
          await db.query<{ ready: boolean }>(
            `SELECT next_attempt_at<=$2::timestamptz AND (lease_until IS NULL OR lease_until<=$2::timestamptz) AND deadline_at>$2::timestamptz AS ready FROM ai_summary_jobs WHERE id=$1`,
            [job.id, now],
          )
        ).rows[0].ready;
        if (!ready) return null;
        // A retry already has a durable definite outcome. Multiple bounded local
        // preflights may race; only the first fenced intent can authorize I/O.
        if (job.state === 'retry_wait')
          return {
            job,
            workerId: this.workerId,
            fence: job.fence,
            deadlineMonotonic,
          };
        const claimed = (
          await db.query<JobRow>(
            `UPDATE ai_summary_jobs SET lease_owner=$2,lease_until=$3::timestamptz+interval '60 seconds',fence=fence+1 WHERE id=$1 RETURNING *`,
            [job.id, this.workerId, now],
          )
        ).rows[0];
        return {
          job: claimed,
          workerId: this.workerId,
          fence: claimed.fence,
          deadlineMonotonic,
        };
      });
      if (prepared) return prepared;
    }
    return null;
  }
  async intent(
    prepared: PreparedJob,
    signal?: AbortSignal,
  ): Promise<SendPermit | null> {
    return this.repo.transaction(async (db) => {
      const board = await this.repo.board(db, prepared.job.board_id);
      if (!board || board.is_guest) return null;
      const job = await this.service.reconcile(db, board);
      if (!job || job.id !== prepared.job.id || job.fence !== prepared.fence)
        return null;
      if (job.state !== 'waiting' && job.state !== 'retry_wait') return null;
      if (job.state === 'waiting' && job.lease_owner !== this.workerId)
        return null;
      if (job.attempt_count >= 3) {
        await this.repo.terminal(
          db,
          board,
          job,
          'failed',
          'AI_ATTEMPT_LIMIT_REACHED',
        );
        return null;
      }
      const sharingFailure = await this.service.sharedSendFailure(db, job);
      if (sharingFailure) {
        await this.repo.terminal(db, board, job, 'failed', sharingFailure);
        return null;
      }
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('ai-summary-capacity:v1',0))",
      );
      await this.repo.quotaLock(db, job.owner_id);
      if (job.quota_policy === 'system_daily')
        await db.query(
          'SELECT user_id FROM ai_summary_daily_quota WHERE job_id=$1 FOR UPDATE',
          [job.id],
        );
      const now = await this.repo.clock.now(db);
      const times = (
        await db.query<{ expired: boolean; lease_expired: boolean }>(
          `SELECT deadline_at<=$2::timestamptz AS expired,
        state='waiting' AND lease_until<=$2::timestamptz AS lease_expired FROM ai_summary_jobs WHERE id=$1`,
          [job.id, now],
        )
      ).rows[0];
      if (times.expired) {
        await this.repo.terminal(db, board, job, 'expired', 'AI_JOB_EXPIRED');
        return null;
      }
      if (signal?.aborted) {
        await this.repo.terminal(
          db,
          board,
          job,
          'failed',
          'AI_GENERATION_FAILED',
        );
        return null;
      }
      if (times.lease_expired) return null;
      const cap = (
        await db.query<{ global: number; lane: number }>(
          `SELECT count(*)::int AS global,
        count(*) FILTER(WHERE route_snapshot->>'budgetScope'=$2)::int AS lane FROM ai_summary_jobs
        WHERE state='running' AND terminal_at IS NULL AND lease_until>$1`,
          [now, job.route_snapshot.budgetScope],
        )
      ).rows[0];
      if (cap.global >= 2 || cap.lane >= 1) {
        if (job.state === 'waiting')
          await db.query(
            `UPDATE ai_summary_jobs SET lease_owner=NULL,lease_until=NULL,fence=fence+1
          WHERE id=$1 AND lease_owner=$2`,
            [job.id, this.workerId],
          );
        return null;
      }
      let credentials: SendPermit['credentials'];
      try {
        credentials = this.service.crypto.open<SendPermit['credentials']>(
          job.credential_envelope,
          jobAad(job.id, job.owner_id, job.route_source),
        );
      } catch {
        await this.repo.terminal(
          db,
          board,
          job,
          'failed',
          'AI_CREDENTIAL_UNAVAILABLE',
        );
        return null;
      }
      if (
        job.quota_policy === 'system_daily' &&
        job.first_attempt_intent_at === null
      ) {
        const consumed = await db.query(
          `UPDATE ai_summary_daily_quota SET state='consumed',consumed_at=$2 WHERE job_id=$1 AND state='reserved'`,
          [job.id, now],
        );
        if (!consumed.rowCount) throw new Error('AI_UNAVAILABLE');
      }
      const selection = job.route_snapshot.selection;
      if (
        selection?.source === 'shared' &&
        job.first_attempt_intent_at === null
      )
        await this.service.sharing.consume(
          db,
          SUMMARY_SHARING,
          selection.grantId,
          job.id,
        );
      const changed = (
        await db.query<JobRow>(
          `UPDATE ai_summary_jobs SET state='running',first_attempt_intent_at=COALESCE(first_attempt_intent_at,$3),
        attempt_started_at=$3,attempt_count=attempt_count+1,lease_owner=$2,lease_until=$3::timestamptz+interval '60 seconds',fence=fence+1
        WHERE id=$1 RETURNING *`,
          [job.id, this.workerId, now],
        )
      ).rows[0];
      if (job.first_attempt_intent_at === null) await this.repo.bump(db, board);
      return {
        jobId: job.id,
        workerId: this.workerId,
        fence: changed.fence,
        input: job.input_snapshot!,
        route: job.route_snapshot,
        credentials,
        deadlineAt: job.deadline_at.toISOString(),
      };
    });
  }
  async heartbeat(permit: SendPermit | PreparedJob): Promise<boolean> {
    const id = 'jobId' in permit ? permit.jobId : permit.job.id;
    return this.repo.transaction(async (db) => {
      const boardId =
        'jobId' in permit
          ? (
              await db.query<{ board_id: string }>(
                'SELECT board_id FROM ai_summary_jobs WHERE id=$1',
                [id],
              )
            ).rows[0]?.board_id
          : permit.job.board_id;
      if (!boardId) return false;
      const board = await this.repo.board(db, boardId);
      if (!board || board.is_guest) return false;
      const job = await this.service.reconcile(db, board);
      if (
        !job ||
        job.id !== id ||
        job.lease_owner !== this.workerId ||
        job.fence !== permit.fence
      )
        return false;
      const now = await this.repo.clock.now(db);
      return !!(
        await db.query(
          `UPDATE ai_summary_jobs SET lease_until=LEAST(deadline_at,$4::timestamptz+interval '60 seconds')
        WHERE id=$1 AND lease_owner=$2 AND fence=$3 AND deadline_at>$4 AND lease_until>$4`,
          [id, this.workerId, permit.fence, now],
        )
      ).rowCount;
    });
  }
  private async finishTransaction(
    db: PoolClient,
    permit: SendPermit,
    outcome: ExecutionOutcome,
  ) {
    const ref = (
      await db.query<{ board_id: string }>(
        'SELECT board_id FROM ai_summary_jobs WHERE id=$1',
        [permit.jobId],
      )
    ).rows[0];
    if (!ref) return false;
    const board = await this.repo.board(db, ref.board_id);
    if (!board || board.is_guest) return false;
    const job = await this.service.reconcile(db, board);
    if (
      !job ||
      job.id !== permit.jobId ||
      job.state !== 'running' ||
      job.lease_owner !== this.workerId ||
      job.fence !== permit.fence
    )
      return false;
    if (outcome.kind === 'success') {
      if (
        !outcome.text.trim() ||
        outcome.text.includes('\0') ||
        [...outcome.text].length > AI_LIMITS.maxResultChars ||
        Buffer.byteLength(outcome.text) > AI_LIMITS.maxResponseBytes
      ) {
        await this.repo.terminal(
          db,
          board,
          job,
          'failed',
          'AI_GENERATION_FAILED',
        );
        return true;
      }
      if ((await captureContext(db, board.id)).digest !== job.input_digest) {
        await this.repo.terminal(db, board, job, 'failed', 'AI_SOURCE_CHANGED');
        return true;
      }
      // Recheck after context SQL and any quota-lock wait, before replacement.
      await this.repo.quotaLock(db, job.owner_id);
      const now = await this.repo.clock.now(db);
      const valid = (
        await db.query<{ valid: boolean }>(
          'SELECT deadline_at>$2::timestamptz AND lease_until>$2::timestamptz AS valid FROM ai_summary_jobs WHERE id=$1',
          [job.id, now],
        )
      ).rows[0].valid;
      if (!valid) {
        await this.repo.terminal(
          db,
          board,
          job,
          'failed',
          'AI_DELIVERY_UNKNOWN',
        );
        return false;
      }
      const result = normalizeSummaryResult(outcome.text, job.prompt_version);
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
        VALUES($1,$2,$3,$4,$5,$10,$6,$7,$8,$9) ON CONFLICT(board_id) DO UPDATE SET generation_id=EXCLUDED.generation_id,source_digest=EXCLUDED.source_digest,
        digest_version=EXCLUDED.digest_version,prompt_version=EXCLUDED.prompt_version,result_schema_version=EXCLUDED.result_schema_version,text=EXCLUDED.text,
        generated_at=EXCLUDED.generated_at,provider=EXCLUDED.provider,model=EXCLUDED.model,
        edited_text=NULL,edited_result_schema_version=NULL,edited_at=NULL,edited_by=NULL,confirmed_source_digest=NULL,content_revision=1`,
        [
          board.id,
          job.id,
          job.input_digest,
          job.digest_version,
          job.prompt_version,
          result.text,
          now,
          job.route_snapshot.provider,
          job.route_snapshot.model,
          result.resultSchemaVersion,
        ],
      );
      await this.repo.terminal(db, board, job, 'succeeded', null);
      return true;
    }
    if (outcome.kind === 'definiteRetry' && job.attempt_count < 3) {
      const sharingFailure = await this.service.sharedSendFailure(db, job);
      if (sharingFailure) {
        await this.repo.terminal(db, board, job, 'failed', sharingFailure);
        return true;
      }
      await this.repo.quotaLock(db, job.owner_id);
      const now = await this.repo.clock.now(db);
      const requested = new Date(outcome.notBefore);
      const delay = outcome.retryAfterMs ?? 0;
      if (
        !Number.isFinite(requested.getTime()) ||
        !Number.isSafeInteger(delay) ||
        delay < 0 ||
        delay > 315360000000
      ) {
        await this.repo.terminal(
          db,
          board,
          job,
          'failed',
          'AI_GENERATION_FAILED',
        );
        return true;
      }
      const scheduled = (
        await db.query<{ due: boolean; next: string }>(
          `WITH target AS (SELECT GREATEST($2::timestamptz,$3::timestamptz+GREATEST(10000,$4::bigint)*interval '1 millisecond') AS t)
          SELECT t>=deadline_at OR deadline_at<=$3::timestamptz AS due,
          to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS next FROM ai_summary_jobs,target WHERE id=$1`,
          [job.id, outcome.notBefore, now, delay],
        )
      ).rows[0];
      if (scheduled.due) {
        await this.repo.terminal(db, board, job, 'expired', 'AI_JOB_EXPIRED');
        return true;
      }
      await db.query(
        `UPDATE ai_summary_jobs SET state='retry_wait',next_attempt_at=$2::timestamptz,lease_owner=NULL,lease_until=NULL WHERE id=$1`,
        [job.id, scheduled.next],
      );
      return true;
    }
    const code =
      outcome.kind === 'unknown'
        ? 'AI_DELIVERY_UNKNOWN'
        : outcome.kind === 'definiteRetry'
          ? 'AI_ATTEMPT_LIMIT_REACHED'
          : safeOutcomeCode(outcome.code);
    await this.repo.terminal(db, board, job, 'failed', code);
    return true;
  }
  async finish(permit: SendPermit, outcome: ExecutionOutcome) {
    try {
      return await this.repo.transaction((db) =>
        this.finishTransaction(db, permit, outcome),
      );
    } catch (error) {
      if (!error || typeof error !== 'object' || !('commitUnknown' in error))
        throw error;
      // Never turn a committed success into an unknown or resend the provider call.
      const truth = (
        await this.repo.pool.query<{ state: string }>(
          'SELECT state FROM ai_summary_jobs WHERE id=$1',
          [permit.jobId],
        )
      ).rows[0];
      if (truth?.state === 'succeeded') return true;
      if (
        truth &&
        ['failed', 'cancelled', 'expired', 'stopped'].includes(truth.state)
      )
        return false;
      return this.repo.transaction((db) =>
        this.finishTransaction(db, permit, {
          kind: 'unknown',
          code: 'AI_DELIVERY_UNKNOWN',
        }),
      );
    }
  }
  private async logFinished(
    jobId: string,
    provider: SendPermit['route']['provider'],
    started: number,
    recorded: boolean,
    stage: 'preflight' | 'finish' = 'finish',
  ) {
    let code = 'AI_FINISH_NOT_RECORDED';
    if (recorded) {
      try {
        const row = (
          await this.repo.pool.query<{
            state: string;
            outcome_code: string | null;
          }>('SELECT state,outcome_code FROM ai_summary_jobs WHERE id=$1', [
            jobId,
          ])
        ).rows[0];
        if (row?.state === 'succeeded') code = 'AI_JOB_SUCCEEDED_OBSERVED';
        else if (row?.state === 'retry_wait') code = 'AI_RETRY_SCHEDULED';
        else if (
          row &&
          ['failed', 'cancelled', 'expired', 'stopped'].includes(row.state)
        )
          code = safeOutcomeCode(row.outcome_code ?? 'AI_GENERATION_FAILED');
      } catch {
        /* No diagnostic query failure changes a committed result. */
      }
    }
    logAiDiagnostic({
      event: 'ai_attempt_finished',
      jobId,
      provider,
      stage,
      durationMs: elapsed(started),
      code,
    });
  }

  async runOne(signal?: AbortSignal) {
    if (signal?.aborted) return false;
    const prepared = await this.prepare();
    if (!prepared) return false;
    const started = performance.now();
    const abort = new AbortController();
    const stop = () => abort.abort();
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) abort.abort();
    const budget = Math.min(
      prepared.job.route_snapshot.limits.attemptTimeoutSeconds * 1000,
      (prepared.deadlineMonotonic ?? Infinity) - performance.now(),
    );
    const timer = setTimeout(stop, Math.max(0, budget));
    let preparation: ExecutorPreparation | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let preflightTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      let onPreparationAbort: (() => void) | undefined;
      try {
        if (abort.signal.aborted || budget <= 0)
          throw new Error('AI_UNAVAILABLE');
        preflightTimer = setTimeout(stop, Math.min(10000, Math.max(0, budget)));
        const pending = this.executor
          .preflight(
            prepared.job.route_snapshot,
            prepared.job.input_snapshot!,
            abort.signal,
          )
          .then((resource) => {
            if (abort.signal.aborted) resource?.dispose();
            else preparation = resource || undefined;
          });
        await Promise.race([
          pending,
          new Promise<never>((_, reject) => {
            onPreparationAbort = () => reject(new Error('AI_UNAVAILABLE'));
            abort.signal.addEventListener('abort', onPreparationAbort, {
              once: true,
            });
            if (abort.signal.aborted) onPreparationAbort();
          }),
        ]);
      } catch (error) {
        const recorded = await this.repo.transaction(async (db) => {
          const board = await this.repo.board(db, prepared.job.board_id);
          if (!board || board.is_guest) return false;
          const job = await this.service.reconcile(db, board);
          if (job?.id === prepared.job.id && job.fence === prepared.fence)
            return this.repo.terminal(
              db,
              board,
              job,
              'failed',
              safeOutcomeCode(
                error instanceof Error ? error.message : 'AI_GENERATION_FAILED',
              ),
            );
          return false;
        });
        await this.logFinished(
          prepared.job.id,
          prepared.job.route_snapshot.provider,
          started,
          recorded,
          'preflight',
        );
        return true;
      } finally {
        clearTimeout(preflightTimer);
        if (onPreparationAbort)
          abort.signal.removeEventListener('abort', onPreparationAbort);
      }
      let permit: SendPermit | null;
      try {
        permit = await this.intent(prepared, abort.signal);
      } catch (error) {
        if (error && typeof error === 'object' && 'commitUnknown' in error) {
          // A possibly committed intent is reconciled, never blindly dispatched.
          await this.repo.transaction(async (db) => {
            const board = await this.repo.board(db, prepared.job.board_id);
            if (!board || board.is_guest) return;
            const job = await this.service.reconcile(db, board);
            if (!job || job.id !== prepared.job.id) return;
            if (job.state === 'running' && job.lease_owner === this.workerId)
              await this.repo.terminal(
                db,
                board,
                job,
                'failed',
                'AI_DELIVERY_UNKNOWN',
              );
            else if (
              job.state === 'waiting' &&
              job.lease_owner === this.workerId
            )
              await db.query(
                'UPDATE ai_summary_jobs SET lease_owner=NULL,lease_until=NULL,fence=fence+1 WHERE id=$1',
                [job.id],
              );
          });
          return true;
        }
        throw error;
      }
      if (!permit) return false;
      logAiDiagnostic({
        event: 'ai_attempt_started',
        jobId: permit.jobId,
        provider: permit.route.provider,
        stage: 'intent',
        durationMs: elapsed(started),
        code: 'AI_SEND_INTENT_COMMITTED',
      });
      heartbeat = setInterval(() => {
        void this.heartbeat(permit).then((ok) => {
          if (!ok) abort.abort();
        }, stop);
      }, 15000);
      let outcome: ExecutionOutcome;
      let onExecutionAbort: (() => void) | undefined;
      try {
        if (abort.signal.aborted)
          outcome = { kind: 'unknown', code: 'AI_DELIVERY_UNKNOWN' };
        else
          outcome = await Promise.race([
            this.executor.execute(permit, abort.signal, preparation),
            new Promise<ExecutionOutcome>((resolve) => {
              onExecutionAbort = () =>
                resolve({ kind: 'unknown', code: 'AI_DELIVERY_UNKNOWN' });
              abort.signal.addEventListener('abort', onExecutionAbort, {
                once: true,
              });
              if (abort.signal.aborted) onExecutionAbort();
            }),
          ]);
      } catch {
        outcome = { kind: 'unknown', code: 'AI_DELIVERY_UNKNOWN' };
      } finally {
        if (onExecutionAbort)
          abort.signal.removeEventListener('abort', onExecutionAbort);
      }
      clearInterval(heartbeat);
      clearTimeout(timer);
      const recorded = await this.finish(permit, outcome);
      await this.logFinished(
        permit.jobId,
        permit.route.provider,
        started,
        recorded,
      );
      return true;
    } finally {
      clearInterval(heartbeat);
      clearTimeout(timer);
      clearTimeout(preflightTimer);
      signal?.removeEventListener('abort', stop);
      preparation?.dispose();
      abort.abort();
    }
  }
}
