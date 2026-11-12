import { Logger } from '@nestjs/common';
import { TimerScheduler } from './timer.scheduler';

describe('TimerScheduler', () => {
  it('broadcasts committed phase changes and never overlaps database checks', async () => {
    let resolve: (boards: any[]) => void;
    const boards = {
      advanceExpiredTimers: jest.fn(
        () =>
          new Promise<any[]>((done) => {
            resolve = done;
          }),
      ),
    };
    const gateway = { notifyBoardPhase: jest.fn() };
    const scheduler = new TimerScheduler(boards as any, gateway as any);
    const first = scheduler.advanceExpiredTimers();
    await scheduler.advanceExpiredTimers();
    expect(boards.advanceExpiredTimers).toHaveBeenCalledTimes(1);
    expect(gateway.notifyBoardPhase).not.toHaveBeenCalled();
    const changed = [
      { id: 'one', phase: 'voting' },
      { id: 'two', phase: 'closed' },
    ];
    resolve!(changed);
    await first;
    expect(gateway.notifyBoardPhase.mock.calls).toEqual(
      changed.map((board) => [board]),
    );
    boards.advanceExpiredTimers.mockResolvedValue([]);
    await scheduler.advanceExpiredTimers();
    expect(boards.advanceExpiredTimers).toHaveBeenCalledTimes(2);
    expect(gateway.notifyBoardPhase).toHaveBeenCalledTimes(2);
  });

  it('retries after a failed database check without emitting a phase change', async () => {
    const log = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    try {
      const boards = {
        advanceExpiredTimers: jest
          .fn()
          .mockRejectedValueOnce(new Error('database unavailable'))
          .mockResolvedValue([]),
      };
      const gateway = { notifyBoardPhase: jest.fn() };
      const scheduler = new TimerScheduler(boards as any, gateway as any);
      await scheduler.advanceExpiredTimers();
      await scheduler.advanceExpiredTimers();
      expect(boards.advanceExpiredTimers).toHaveBeenCalledTimes(2);
      expect(gateway.notifyBoardPhase).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledTimes(1);
    } finally {
      log.mockRestore();
    }
  });
});
