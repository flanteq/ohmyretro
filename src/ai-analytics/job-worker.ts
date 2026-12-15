import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  AnalyticsJobError,
  type AnalyticsJob,
  type AnalyticsJobReport,
  type AnalyticsJobs,
  type AnalyticsStage,
} from './jobs';
import { AnalyticsProviderError } from './provider';
import { AnalyticsReportError } from './report';
import { AnalyticsReviewError } from './review';
import type { PreparedAnalyticsReport } from './review-store';
import type { AnalyticsSourceSnapshot } from './source';

export type AnalyticsJobControl = Readonly<{
  signal: AbortSignal;
  sendIntent(stage: AnalyticsStage, ordinal: number): Promise<void>;
  // Only short database operations belong here. Provider I/O is outside this
  // transaction and must follow an already committed send intent.
  withCacheWrite<T>(operation: (db: PoolClient) => Promise<T>): Promise<T>;
  prepareReport(report: AnalyticsJobReport): Promise<PreparedAnalyticsReport>;
}>;

export interface AnalyticsJobExecutor {
  execute(
    job: AnalyticsJob,
    snapshot: AnalyticsSourceSnapshot,
    control: AnalyticsJobControl,
  ): Promise<AnalyticsJobReport | PreparedAnalyticsReport>;
}

type LifecycleTrace =
  | { kind: 'queue'; at: number; enqueuedAt: number }
  | {
      kind: 'stage';
      stage: 'publishing';
      edge: 'start' | 'end';
      at: number;
      monotonicMs: number;
    }
  | { kind: 'failure'; code: string };

export class AnalyticsJobWorker {
  constructor(
    private readonly jobs: AnalyticsJobs,
    private readonly executor: AnalyticsJobExecutor,
    readonly workerId = randomUUID(),
    private readonly trace?: (jobId: string, event: LifecycleTrace) => void,
  ) {}

  async runOne(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    const claim = await this.jobs.claim(this.workerId);
    if (!claim) return false;
    this.trace?.(claim.job.id, {
      kind: 'queue',
      at: Date.now(),
      enqueuedAt: claim.job.createdAt.getTime(),
    });
    const controller = new AbortController();
    const abort = () =>
      controller.abort(new AnalyticsJobError('ANALYTICS_JOB_ABORTED'));
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();

    let heartbeat: Promise<void> | undefined;
    let sent = false;
    const timer = setInterval(() => {
      if (heartbeat || controller.signal.aborted) return;
      heartbeat = this.jobs
        .heartbeat(claim)
        .then((active) => {
          if (!active)
            controller.abort(new AnalyticsJobError('ANALYTICS_JOB_LEASE_LOST'));
        })
        .catch((error: unknown) => {
          controller.abort(
            error instanceof AnalyticsJobError
              ? error
              : new AnalyticsJobError('ANALYTICS_JOB_FAILED'),
          );
        })
        .finally(() => {
          heartbeat = undefined;
        });
    }, 15_000);

    try {
      controller.signal.throwIfAborted();
      const snapshot = await this.jobs.sourceForClaim(claim);
      controller.signal.throwIfAborted();
      const report = await this.executor.execute(claim.job, snapshot, {
        signal: controller.signal,
        prepareReport: (report) => {
          controller.signal.throwIfAborted();
          return this.jobs.prepareReport(claim, report);
        },
        sendIntent: async (stage, ordinal) => {
          controller.signal.throwIfAborted();
          await this.jobs.authorizeSend(claim, stage, ordinal);
          sent = true;
          controller.signal.throwIfAborted();
        },
        withCacheWrite: async (operation) => {
          controller.signal.throwIfAborted();
          return this.jobs.withCacheWrite(claim, async (db) => {
            controller.signal.throwIfAborted();
            const result = await operation(db);
            controller.signal.throwIfAborted();
            return result;
          });
        },
      });
      controller.signal.throwIfAborted();
      const publish = (edge: 'start' | 'end') =>
        this.trace?.(claim.job.id, {
          kind: 'stage',
          stage: 'publishing',
          edge,
          at: Date.now(),
          monotonicMs: performance.now(),
        });
      publish('start');
      try {
        await this.jobs.complete(claim, report);
      } finally {
        publish('end');
      }
    } catch (error) {
      const failure: unknown = controller.signal.aborted
        ? controller.signal.reason
        : error;
      const code =
        failure instanceof AnalyticsJobError
          ? failure.code
          : failure instanceof AnalyticsReportError ||
              failure instanceof AnalyticsReviewError ||
              (failure instanceof AnalyticsProviderError &&
                failure.code !== 'ANALYTICS_PROVIDER_DELIVERY_UNKNOWN')
            ? failure.code
            : sent
              ? 'ANALYTICS_JOB_DELIVERY_UNKNOWN'
              : 'ANALYTICS_JOB_FAILED';
      this.trace?.(claim.job.id, { kind: 'failure', code });
      try {
        await this.jobs.fail(claim, code);
      } catch (finishingError) {
        if (
          !(finishingError instanceof AnalyticsJobError) ||
          finishingError.code !== 'ANALYTICS_JOB_LEASE_LOST'
        )
          throw finishingError;
      }
    } finally {
      clearInterval(timer);
      signal?.removeEventListener('abort', abort);
      await heartbeat;
    }
    return true;
  }
}
