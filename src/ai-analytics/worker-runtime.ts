import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { databaseConfig } from '../../scripts/pg-client.cjs';
import type { SessionService } from '../auth/session.service';
import { writeAiWorkerEvent } from '../ai-summary/logging';
import type { AiSummaryService } from '../ai-summary/service';
import type { AppConfig } from '../config/app-config';
import { AnalyticsVectorCapability } from './capability';
import { AnalyticsExecution } from './execution';
import { AnalyticsJobWorker } from './job-worker';
import { AnalyticsJobs } from './jobs';
import { AnalyticsRoutes } from './routes';

function mayResume(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    (typeof code === 'string' &&
      (code.startsWith('08') ||
        [
          '55P03',
          '57014',
          '57P01',
          '57P02',
          '57P03',
          'ECONNREFUSED',
          'ECONNRESET',
          'EHOSTUNREACH',
          'EPIPE',
          'ETIMEDOUT',
          'ANALYTICS_JOB_COMMIT_UNKNOWN',
        ].includes(code))) ||
    (error instanceof Error &&
      [
        'Connection terminated unexpectedly',
        'Connection terminated due to connection timeout',
        'timeout exceeded when trying to connect',
      ].includes(error.message))
  );
}

export async function runAnalyticsWorker(
  config: AppConfig,
  summary: AiSummaryService,
  sessions: SessionService,
  signal: AbortSignal,
) {
  if (!config.ai?.analytics?.enabled || signal.aborted) return;
  const pool = new Pool(
    databaseConfig(config.database, {
      max: 2,
      connectionTimeoutMillis: 2000,
      lock_timeout: 2000,
      statement_timeout: 5000,
    }),
  );
  pool.on('error', () => console.warn('AI_ANALYTICS_POOL_IDLE_ERROR'));
  try {
    const capability = new AnalyticsVectorCapability(config, pool);
    await capability.onApplicationBootstrap();
    if (!capability.storageReady || signal.aborted) return;
    const routes = new AnalyticsRoutes(config, summary, sessions, pool);
    const jobs = new AnalyticsJobs(pool, routes.hooks);
    const trace = (jobId: string, event: object) =>
      writeAiWorkerEvent({ event: 'ai_analytics', jobId, ...event });
    const execute = new AnalyticsExecution(
      pool,
      (job) => routes.executionRoutes(job),
      trace,
    );
    const worker = new AnalyticsJobWorker(jobs, execute, undefined, trace);
    while (!signal.aborted) {
      let pause = 500;
      try {
        if (await worker.runOne(signal)) continue;
      } catch (error) {
        if (signal.aborted) break;
        if (!mayResume(error)) throw error;
        console.warn('AI_ANALYTICS_POLL_DEFERRED');
        pause = 2000;
      }
      try {
        await delay(pause, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
  } finally {
    await pool.end();
  }
}
