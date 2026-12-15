import type { Pool } from 'pg';
import { AnalyticsJobs } from './jobs';

const workerId = '00000000-0000-4000-8000-000000000001';

function client(commitError: Error) {
  const query = jest.fn((sql: string) =>
    sql === 'COMMIT'
      ? Promise.reject(commitError)
      : Promise.resolve({ rows: [] }),
  );
  const release = jest.fn();
  const pool = {
    connect: jest.fn().mockResolvedValue({ query, release }),
  } as unknown as Pool;
  return { jobs: new AnalyticsJobs(pool), release };
}

describe('analytics job transaction completion', () => {
  it('distinguishes an uncertain commit from a known rollback and retires the client', async () => {
    const disconnected = client(new Error('database connection dropped'));
    await expect(disconnected.jobs.claim(workerId)).rejects.toMatchObject({
      code: 'ANALYTICS_JOB_COMMIT_UNKNOWN',
    });
    expect(disconnected.release).toHaveBeenCalledWith(true);

    const conflict = Object.assign(new Error('serialization conflict'), {
      code: '40001',
    });
    const rolledBack = client(conflict);
    await expect(rolledBack.jobs.claim(workerId)).rejects.toBe(conflict);
    expect(rolledBack.release).toHaveBeenCalledWith(false);
  });
});
