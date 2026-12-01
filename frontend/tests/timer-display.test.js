import { afterEach, describe, expect, it, vi } from 'vitest';
import { timerDisplay } from '../src/lib/timer-display';
import { boardTime, observeBoardServerTime } from '../src/lib/board-command';

const start = Date.parse('2026-11-29T12:00:00.000Z');
const running = {
  duration_minutes: 2,
  started_at: new Date(start).toISOString(),
  is_running: true,
};
afterEach(() => {
  observeBoardServerTime(Date.now());
  vi.useRealTimers();
});
describe('server-deadline timer display', () => {
  it('the fresh SQL LEFT JOIN all-null projection is idle; a partial-null row is unavailable', () => {
    expect(
      timerDisplay(
        { duration_minutes: null, started_at: null, is_running: null },
        start,
      ),
    ).toEqual({ text: '--:--', marker: null, state: 'idle', warning: false });
    expect(
      timerDisplay(
        { duration_minutes: null, started_at: null, is_running: false },
        start,
      ).state,
    ).toBe('unavailable');
  });
  it('fresh-board empty-array projection means never started; populated arrays are invalid', () => {
    expect(timerDisplay([], start)).toEqual({
      text: '--:--',
      marker: null,
      state: 'idle',
      warning: false,
    });
    expect(timerDisplay([running], start).state).toBe('unavailable');
  });
  it.each([
    [0, '2:00', 'running', 'play', false],
    [59_999, '1:01', 'running', 'play', false],
    [60_000, '1:00', 'running', 'play', true],
    [119_999, '0:01', 'running', 'play', true],
    [120_000, '0:00', 'expired', 'stop', false],
    [179_999, '0:00', 'expired', 'stop', false],
    [180_000, '--:--', 'stopped', 'stop', false],
  ])(
    'running payload at elapsed %dms',
    (elapsed, text, state, marker, warning) => {
      expect(timerDisplay(running, start + elapsed)).toEqual({
        text,
        state,
        marker,
        warning,
      });
    },
  );
  it.each([0, 59_999, 60_000, 86_400_000])(
    'retained natural expiry marker after %dms, including reload',
    (elapsed) => {
      const timer = { ...running, is_running: false };
      const first = timerDisplay(timer, start + 120_000 + elapsed);
      const afterReload = timerDisplay(
        JSON.parse(JSON.stringify(timer)),
        start + 120_000 + elapsed,
      );
      expect(first).toEqual(afterReload);
      expect(first.text).toBe(elapsed < 60_000 ? '0:00' : '--:--');
      expect(first.marker).toBe('stop');
      expect(first.warning).toBe(false);
    },
  );
  it('manual stop and phase reset clear the countdown immediately, retaining only a stop badge', () => {
    const stopped = { ...running, is_running: false, started_at: null };
    expect(timerDisplay(stopped, start + 5_000)).toEqual({
      text: '--:--',
      marker: 'stop',
      state: 'stopped',
      warning: false,
    });
    expect(timerDisplay(stopped, start + 130_000).text).toBe('--:--');
    expect(timerDisplay(null, start + 130_000).marker).toBe(null);
  });
  it('a fresh start replaces an expired timer immediately with its full configured countdown', () => {
    const now = start + 121_000;
    expect(timerDisplay(running, now).text).toBe('0:00');
    expect(
      timerDisplay(
        {
          ...running,
          duration_minutes: 5,
          started_at: new Date(now).toISOString(),
        },
        now,
      ),
    ).toEqual({
      text: '5:00',
      marker: 'play',
      state: 'running',
      warning: false,
    });
  });
  it.each([null, undefined])(
    'missing timer is a neutral clock placeholder (%s)',
    (timer) => {
      expect(timerDisplay(timer, start)).toEqual({
        text: '--:--',
        marker: null,
        state: 'idle',
        warning: false,
      });
    },
  );
  it.each([
    {},
    { ...running, duration_minutes: 0 },
    { ...running, duration_minutes: 241 },
    { ...running, duration_minutes: 1.5 },
    { ...running, duration_minutes: '2' },
    { ...running, started_at: null },
    { ...running, started_at: 'invalid' },
    { ...running, is_running: 'true' },
    { ...running, is_running: false },
  ])(
    'malformed/contradictory timer never invents a countdown or marker: %j',
    (timer) => {
      expect(timerDisplay(timer, start)).toEqual({
        text: '--:--',
        marker: null,
        state: 'unavailable',
        warning: false,
      });
    },
  );
  it('invalid display time cannot produce NaN text', () => {
    expect(timerDisplay(running, NaN).text).toBe('--:--');
  });
  it.each([-300_000, 300_000])(
    'server offset %dms controls the same absolute expiry window across reconnect',
    (offset) => {
      vi.useFakeTimers();
      vi.setSystemTime(start - offset);
      observeBoardServerTime(start);
      expect(timerDisplay(running, boardTime()).text).toBe('2:00');
      vi.advanceTimersByTime(150_000);
      expect(timerDisplay(running, boardTime()).text).toBe('0:00');
      // Re-observing the same real server time on reconnect must not reset grace.
      observeBoardServerTime(start + 150_000);
      vi.advanceTimersByTime(30_000);
      expect(
        timerDisplay({ ...running, is_running: false }, boardTime()).text,
      ).toBe('--:--');
    },
  );
});
