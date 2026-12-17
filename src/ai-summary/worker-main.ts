import { resolve } from 'node:path';
import {
  loadManifest,
  verifyLedger,
  type MigrationLedgerRow,
} from '../../scripts/migrate.cjs';
import { Pool } from 'pg';
import { loadConfig, parseConfigArgs } from '../../scripts/app-config.cjs';
import { databaseConfig } from '../../scripts/pg-client.cjs';
import { acquireRuntimeLease } from '../../scripts/backup-runtime.cjs';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import type { SummaryExecutor } from './types';
import { NativeSummaryExecutor } from './executor';
import { runAnalyticsWorker } from '../ai-analytics/worker-runtime';

// This entry never migrates the database. AI OFF exits before any PG/network I/O.
export async function workerMain(
  argv = process.argv.slice(2),
  executor?: SummaryExecutor,
  signal?: AbortSignal,
) {
  const config = loadConfig(parseConfigArgs(argv).configPath);
  const summaryConfig = config.ai?.summary;
  if (!summaryConfig?.enabled && !config.ai?.analytics?.enabled) return;
  const selectedExecutor = summaryConfig?.enabled
    ? (executor ?? new NativeSummaryExecutor(summaryConfig))
    : undefined;
  const pool = new Pool(
    databaseConfig(config.database, {
      max: 5,
      connectionTimeoutMillis: 2000,
      lock_timeout: 2000,
      statement_timeout: 5000,
    }),
  );
  // pg removes the failed idle client before emitting this event.
  pool.on('error', () => console.error('AI_WORKER_DB_POOL_IDLE_ERROR'));
  const settings = new SecuritySettings(config),
    sessions = new SessionService(pool, settings);
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  signal?.addEventListener('abort', stop, { once: true });
  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireRuntimeLease(config);
    try {
      const files = await loadManifest(resolve(__dirname, '../../migrations'));
      const { rows } = await pool.query<MigrationLedgerRow>(
        'SELECT version,name,checksum,kind,applied_at FROM public.schema_migrations ORDER BY version',
      );
      verifyLedger(rows, files);
      if (rows.length !== files.length) throw new Error('incomplete schema');
    } catch {
      throw new Error('AI_WORKER_SCHEMA_MISMATCH');
    }
    const service = new AiSummaryService(
      new AiSummaryRepository(pool, new SqlClock()),
      sessions,
      config,
    );
    if (selectedExecutor) await service.onApplicationBootstrap();
    const loop = async () => {
      if (!selectedExecutor) return;
      const worker = new AiSummaryWorker(service, selectedExecutor);
      while (!abort.signal.aborted && !signal?.aborted) {
        if (!(await worker.runOne(abort.signal)))
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              abort.signal.removeEventListener('abort', done);
              resolve();
            };
            const timer = setTimeout(done, 500);
            abort.signal.addEventListener('abort', done, { once: true });
          });
      }
    };
    const loops = selectedExecutor ? [loop(), loop()] : [];
    if (config.ai?.analytics?.enabled) {
      loops.push(
        runAnalyticsWorker(config, service, sessions, abort.signal).catch(
          () => {
            if (!abort.signal.aborted)
              console.warn('AI_ANALYTICS_WORKER_UNAVAILABLE');
          },
        ),
      );
    }
    try {
      await Promise.all(loops);
    } catch (error) {
      abort.abort();
      await Promise.allSettled(loops);
      throw error;
    }
  } finally {
    abort.abort();
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    signal?.removeEventListener('abort', stop);
    sessions.onModuleDestroy();
    try {
      await pool.end();
    } finally {
      await release?.();
    }
  }
}
if (require.main === module)
  void workerMain().catch((error: unknown) => {
    console.error(
      error instanceof Error && error.message === 'RUNTIME_RESTORE_IN_PROGRESS'
        ? error.message
        : 'AI_WORKER_UNAVAILABLE',
    );
    process.exitCode = 1;
  });
