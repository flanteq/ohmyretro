import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import {
  actionItemOverdue,
  actionItemToday,
  formatActionDate,
} from '../src/lib/action-items';
import {
  displayTimeZone,
  businessToday,
  calendarDay,
  nextCalendarChange,
  prepareDisplayTime,
  commitDisplayTime,
  onCalendarChange,
  formatInstant,
  setPersonalTimeZone,
  refreshDeviceTimeZone,
  applicationTimeZone,
  displayContextEpoch,
} from '../src/lib/display-time';

const configure = (timeZone, instant) =>
  commitDisplayTime(
    prepareDisplayTime({
      displayTimeZone: timeZone,
      serverTime: Date.parse(instant),
    }),
  );

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('global display calendar', () => {
  it('keeps common business dates when the personal display zone differs', () => {
    configure('America/Los_Angeles', '2026-11-19T00:30:00Z');
    setPersonalTimeZone('Pacific/Kiritimati');
    expect(
      formatInstant('2026-11-19T00:30:00Z', 'en', { dateStyle: 'medium' }),
    ).toBe('Nov 19, 2026');
    expect(businessToday.value).toBe('2026-11-18');
    expect(actionItemToday('', Date.parse('2026-11-19T00:30:00Z'))).toBe(
      '2026-11-18',
    );
    expect(applicationTimeZone.value).toBe('America/Los_Angeles');
    expect(formatActionDate('2026-11-19', 'en')).toBe('Nov 19, 2026');
  });
  it('detects an AUTO device change without advancing the common day', () => {
    let device = 'Europe/Moscow';
    const NativeFormat = Intl.DateTimeFormat;
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args) {
      return args.length
        ? new NativeFormat(...args)
        : { resolvedOptions: () => ({ timeZone: device }) };
    });
    configure('America/Los_Angeles', '2026-11-19T00:30:00Z');
    setPersonalTimeZone('auto');
    const epoch = displayContextEpoch.value;
    expect(displayTimeZone.value).toBe('Europe/Moscow');
    device = 'Pacific/Kiritimati';
    refreshDeviceTimeZone();
    expect(displayTimeZone.value).toBe(device);
    expect(displayContextEpoch.value).toBe(epoch + 1);
    expect(businessToday.value).toBe('2026-11-18');
    setPersonalTimeZone('UTC');
    device = 'Asia/Tokyo';
    refreshDeviceTimeZone();
    expect(displayTimeZone.value).toBe('UTC');
  });
  it('uses the server instant and global zone despite a different browser clock', () => {
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    configure('America/Los_Angeles', '2026-11-19T00:30:00Z');
    expect(businessToday.value).toBe('2026-11-18');
    expect(
      formatInstant('2026-11-19T00:30:00Z', 'en', { dateStyle: 'medium' }),
    ).toBe('Nov 18, 2026');
    expect(actionItemToday('2026-11-19')).toBe('2026-11-18');
    expect(actionItemOverdue({ status: 'open', dueDate: '2026-11-18' })).toBe(
      false,
    );
    expect(formatActionDate('2026-11-19', 'en')).toBe('Nov 19, 2026');
    configure('Pacific/Kiritimati', '2026-11-19T00:30:00Z');
    expect(businessToday.value).toBe('2026-11-19');
  });

  it.each([
    ['2026-03-08T08:00:00Z', '2026-03-09T07:00:00Z', 23],
    ['2026-11-01T07:00:00Z', '2026-11-02T08:00:00Z', 25],
  ])('schedules the next global day across DST: %s', (start, end, hours) => {
    const boundary = nextCalendarChange(
      Date.parse(start),
      'America/Los_Angeles',
    );
    expect(boundary).toBe(Date.parse(end));
    expect(boundary - Date.parse(start)).toBe(hours * 60 * 60 * 1000);
    expect(calendarDay(boundary - 1, 'America/Los_Angeles')).not.toBe(
      calendarDay(boundary, 'America/Los_Angeles'),
    );
  });

  it('reactively changes the day once at global midnight without polling', async () => {
    configure('America/Los_Angeles', '2026-11-19T07:59:59Z');
    const changed = vi.fn(),
      stop = onCalendarChange(changed);
    await vi.advanceTimersByTimeAsync(999);
    expect(businessToday.value).toBe('2026-11-18');
    await vi.advanceTimersByTimeAsync(1);
    await nextTick();
    expect(businessToday.value).toBe('2026-11-19');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    stop();
  });

  it('validates a replacement before changing the last successful context', () => {
    configure('Europe/Moscow', '2026-11-18T23:00:00Z');
    expect(() =>
      prepareDisplayTime({ displayTimeZone: 'Invalid/Zone' }),
    ).toThrow();
    expect(() =>
      prepareDisplayTime({ displayTimeZone: 'UTC', serverTime: NaN }),
    ).toThrow();
    expect(displayTimeZone.value).toBe('Europe/Moscow');
    expect(businessToday.value).toBe('2026-11-19');
  });
});
