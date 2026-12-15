import { Logger } from '@nestjs/common';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { loadManifest } from '../../scripts/migrate.cjs';
import { stub } from '../../test/test-types';
import type { AppConfig } from '../config/app-config';
import { AnalyticsVectorCapability } from './capability';

describe('AnalyticsVectorCapability', () => {
  const instance = (enabled: boolean, query: jest.Mock) =>
    new AnalyticsVectorCapability(
      stub<AppConfig>({ ai: { analytics: { enabled } } }),
      stub<Pool>({ query }),
    );

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('skips the database probe when analytics is off', async () => {
    const query = jest.fn();
    const capability = instance(false, query);
    await capability.onApplicationBootstrap();
    expect(capability.status).toBe('disabled');
    expect(query).not.toHaveBeenCalled();
  });

  it('checks the installed extension without creating it', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ installed: true }] });
    const capability = instance(true, query);
    expect(capability.status).toBe('unchecked');
    await capability.onApplicationBootstrap();
    expect(capability.status).toBe('installed');
    expect(capability.storageReady).toBe(false);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('pg_catalog.pg_extension'),
    );
  });

  it('only considers storage ready with the complete optional ledger', async () => {
    const files = await loadManifest(
      resolve(__dirname, '../../migrations/analytics'),
    );
    const ledger = files.map(({ version, name, checksum }) => ({
      version,
      name,
      checksum,
      kind: 'applied',
      applied_at: new Date(),
    }));
    const catalog = { rows: [{ installed: true, cacheCandidate: true }] };
    const current = instance(
      true,
      jest
        .fn()
        .mockResolvedValueOnce(catalog)
        .mockResolvedValueOnce({ rows: ledger }),
    );
    const incomplete = instance(
      true,
      jest
        .fn()
        .mockResolvedValueOnce(catalog)
        .mockResolvedValueOnce({ rows: [] }),
    );
    const changed = instance(
      true,
      jest
        .fn()
        .mockResolvedValueOnce(catalog)
        .mockResolvedValueOnce({
          rows: [{ ...ledger[0], checksum: 'a'.repeat(64) }],
        }),
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    await current.onApplicationBootstrap();
    await incomplete.onApplicationBootstrap();
    await changed.onApplicationBootstrap();
    expect(current.storageReady).toBe(true);
    expect(incomplete.storageReady).toBe(false);
    expect(changed.storageReady).toBe(false);
    expect(warn.mock.calls).toEqual([
      [expect.stringContaining('AI_ANALYTICS_STORAGE_UNAVAILABLE')],
      [expect.stringContaining('AI_ANALYTICS_STORAGE_UNAVAILABLE')],
    ]);
  });

  it('keeps startup working when vector is missing or the probe fails', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const missing = instance(
      true,
      jest.fn().mockResolvedValue({ rows: [{ installed: false }] }),
    );
    const failed = instance(
      true,
      jest.fn().mockRejectedValue(new Error('synthetic-secret-canary')),
    );
    await missing.onApplicationBootstrap();
    await failed.onApplicationBootstrap();
    expect(missing.status).toBe('missing');
    expect(failed.status).toBe('unavailable');
    expect(warn.mock.calls).toEqual([
      [expect.stringContaining('AI_ANALYTICS_VECTOR_MISSING')],
      [expect.stringContaining('AI_ANALYTICS_VECTOR_CHECK_FAILED')],
    ]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(
      'synthetic-secret-canary',
    );
  });
});
