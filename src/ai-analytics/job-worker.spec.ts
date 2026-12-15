import type { PoolClient } from 'pg';
import { AnalyticsJobWorker, type AnalyticsJobExecutor } from './job-worker';
import {
  AnalyticsJobError,
  type AnalyticsJobClaim,
  type AnalyticsJobs,
} from './jobs';
import type { AnalyticsSourceSnapshot } from './source';

const claim = {
  workerId: 'worker',
  fence: '1',
  job: { id: 'job' },
} as AnalyticsJobClaim;
const snapshot = { meetings: [] } as unknown as AnalyticsSourceSnapshot;

function fixture() {
  const methods = {
    claim: jest.fn().mockResolvedValue(claim),
    sourceForClaim: jest.fn().mockResolvedValue(snapshot),
    heartbeat: jest.fn().mockResolvedValue(true),
    authorizeSend: jest.fn().mockResolvedValue(undefined),
    withCacheWrite: jest.fn<
      Promise<unknown>,
      [AnalyticsJobClaim, (db: PoolClient) => Promise<unknown>]
    >(),
    complete: jest.fn().mockResolvedValue(undefined),
    fail: jest.fn().mockResolvedValue(undefined),
  };
  const jobs = methods as unknown as AnalyticsJobs;
  return { jobs, methods };
}

describe('analytics job executor control', () => {
  it('passes the approved source and supports a cache-hit stage without a send', async () => {
    const { jobs, methods } = fixture();
    const worker = new AnalyticsJobWorker(jobs, {
      execute: async (job, input, control) => {
        expect(job).toBe(claim.job);
        expect(input).toBe(snapshot);
        await control.sendIntent('generative', 0);
        return { topics: [] };
      },
    });
    await expect(worker.runOne()).resolves.toBe(true);
    expect(methods.authorizeSend.mock.calls).toEqual([
      [claim, 'generative', 0],
    ]);
    expect(methods.complete).toHaveBeenCalledWith(claim, { topics: [] });
  });

  it('propagates an ambiguous failure after an intent with no retry or result replacement', async () => {
    const { jobs, methods } = fixture();
    const execute = jest.fn<
      ReturnType<AnalyticsJobExecutor['execute']>,
      Parameters<AnalyticsJobExecutor['execute']>
    >(async (_job, _snapshot, control) => {
      await control.sendIntent('embedding', 0);
      throw new Error('test transport read closed before response');
    });
    const worker = new AnalyticsJobWorker(jobs, { execute });
    await expect(worker.runOne()).resolves.toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(methods.fail).toHaveBeenCalledWith(
      claim,
      'ANALYTICS_JOB_DELIVERY_UNKNOWN',
    );
    expect(methods.complete).not.toHaveBeenCalled();
  });

  it('cannot start a second send when the fence or grant was revoked', async () => {
    const { jobs, methods } = fixture();
    methods.authorizeSend.mockRejectedValue(
      new AnalyticsJobError('ANALYTICS_JOB_ROUTE_UNAVAILABLE'),
    );
    const afterIntent = jest.fn();
    const worker = new AnalyticsJobWorker(jobs, {
      execute: async (_job, _snapshot, control) => {
        await control.sendIntent('embedding', 0);
        afterIntent();
        return { topics: [] };
      },
    });
    await expect(worker.runOne()).resolves.toBe(true);
    expect(afterIntent).not.toHaveBeenCalled();
    expect(methods.fail).toHaveBeenCalledWith(
      claim,
      'ANALYTICS_JOB_ROUTE_UNAVAILABLE',
    );
  });

  it('rejects a shutdown during a guarded cache write before commit', async () => {
    const { jobs, methods } = fixture();
    const abort = new AbortController();
    const committed = jest.fn();
    methods.withCacheWrite.mockImplementation(async (_claim, operation) => {
      const result = await operation({} as PoolClient);
      committed();
      return result;
    });
    const worker = new AnalyticsJobWorker(jobs, {
      execute: async (_job, _snapshot, control) => {
        await control.sendIntent('embedding', 0);
        await control.withCacheWrite(() => {
          abort.abort();
          return Promise.resolve();
        });
        return { topics: [] };
      },
    });
    await expect(worker.runOne(abort.signal)).resolves.toBe(true);
    expect(committed).not.toHaveBeenCalled();
    expect(methods.complete).not.toHaveBeenCalled();
    expect(methods.fail).toHaveBeenCalledWith(claim, 'ANALYTICS_JOB_ABORTED');
  });
});
