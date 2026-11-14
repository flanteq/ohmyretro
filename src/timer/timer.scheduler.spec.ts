import { stub } from '../../test/test-types';
import { Logger } from '@nestjs/common';
import { TimerScheduler } from './timer.scheduler';

describe('TimerScheduler', () => {
  it('does not overlap coordinated deadline checks', async () => {
    let finish!: () => void;
    const gateway = {
      advanceTimers: jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    const scheduler = new TimerScheduler(stub({}), stub(gateway));
    const pending = scheduler.advanceExpiredTimers();
    await scheduler.advanceExpiredTimers();
    expect(gateway.advanceTimers).toHaveBeenCalledTimes(1);
    finish();
    await pending;
    gateway.advanceTimers.mockResolvedValue(undefined);
    await scheduler.advanceExpiredTimers();
    expect(gateway.advanceTimers).toHaveBeenCalledTimes(2);
  });
  it('retries a failed coordinated check', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    try {
      const gateway = {
        advanceTimers: jest
          .fn()
          .mockRejectedValueOnce(new Error('unavailable'))
          .mockResolvedValue(undefined),
      };
      const scheduler = new TimerScheduler(stub({}), stub(gateway));
      await scheduler.advanceExpiredTimers();
      await scheduler.advanceExpiredTimers();
      expect(gateway.advanceTimers).toHaveBeenCalledTimes(2);
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });
});
