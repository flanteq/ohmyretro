import { EventEmitter } from 'node:events';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { DbService } from './db.service';
import { DbHealthController } from './db-health.controller';
import { stub } from '../../test/test-types';

const poolMock = (db: DbService) =>
  db.pool as unknown as { query: jest.Mock; drain: jest.Mock };

jest.mock('./owned-pool', () => ({
  OwnedPool: class extends EventEmitter {
    query = jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] });
    drain = jest.fn().mockResolvedValue(undefined);
  },
}));

describe('owned database lifecycle', () => {
  it('coalesces probes and recovers without caching an earlier failure', async () => {
    const db = new DbService({});
    let finish!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      finish = resolve;
    });
    const query = poolMock(db).query;
    query.mockReturnValueOnce(pending);
    const first = db.ready(),
      second = db.ready();
    expect(query).toHaveBeenCalledTimes(1);
    finish({ rows: [] });
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    query.mockRejectedValueOnce(new Error('synthetic outage'));
    expect(await db.ready()).toBe(false);
    expect(await db.ready()).toBe(true);
  });

  it('caps the response while retaining the actual pending probe', async () => {
    jest.useFakeTimers();
    const db = new DbService({});
    let finish!: (value: unknown) => void;
    poolMock(db).query.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    try {
      const first = db.ready();
      await jest.advanceTimersByTimeAsync(1500);
      expect(await first).toBe(false);
      const second = db.ready();
      expect(poolMock(db).query).toHaveBeenCalledTimes(1);
      finish({ rows: [] });
      expect(await second).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('starts one drain before HTTP close and awaits that same work afterwards', async () => {
    const db = new DbService({});
    let finish!: () => void;
    const drain = new Promise<void>((resolve) => {
      finish = resolve;
    });
    poolMock(db).drain.mockReturnValue(drain);
    expect(db.beforeApplicationShutdown()).toBeUndefined();
    db.beforeApplicationShutdown();
    expect(poolMock(db).drain).toHaveBeenCalledTimes(1);
    expect(poolMock(db).drain).toHaveBeenCalledWith(7000);
    expect(await db.ready()).toBe(false);
    let closed = false;
    const close = db.onApplicationShutdown().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    finish();
    await close;
    expect(closed).toBe(true);
    expect(poolMock(db).drain).toHaveBeenCalledTimes(1);
  });

  it('handles idle pool errors without exposing the driver message', () => {
    const db = new DbService({});
    const error = jest
      .spyOn(stub<{ logger: Logger }>(db).logger, 'error')
      .mockImplementation(() => {});
    (db.pool as EventEmitter).emit(
      'error',
      Object.assign(new Error('secret URL'), { code: '57P01' }),
    );
    expect(error).toHaveBeenCalledWith('DB_POOL_IDLE_ERROR 57P01');
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret');
  });

  it('keeps the public health contract minimal', async () => {
    const ready = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const controller = new DbHealthController(stub({ ready }));
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(await controller.ready()).toEqual({ status: 'ready' });
    await expect(controller.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    try {
      await controller.ready();
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      expect(error.getResponse()).toEqual({ status: 'not_ready' });
      expect(error.getStatus()).toBe(503);
    }
  });
});
