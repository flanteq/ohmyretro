import { ref, watch } from 'vue';

// Presentation/calendar context only. Durations, leases and command clocks keep
// their existing server-authoritative arithmetic.
export const displayTimeZone = ref(null);
export const businessToday = ref('');
let timer, clockSample;
const monotonicNow = () => globalThis.performance?.now?.() ?? Date.now();
export const displayNow = () =>
  clockSample
    ? clockSample.serverTime + monotonicNow() - clockSample.observedAt
    : Date.now();

export function calendarDay(instant, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const part = (type) => parts.find((value) => value.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// Find the next calendar boundary, including 23/25-hour DST days, without
// converting a local date into an assumed fixed offset or adding 24 hours.
export function nextCalendarChange(instant, timeZone) {
  const today = calendarDay(instant, timeZone);
  let low = Math.floor(instant),
    high = low + 36 * 60 * 60 * 1000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (calendarDay(middle, timeZone) === today) low = middle;
    else high = middle;
  }
  return high;
}

export function refreshBusinessDay() {
  clearTimeout(timer);
  if (!displayTimeZone.value) return;
  const now = displayNow();
  businessToday.value = calendarDay(now, displayTimeZone.value);
  timer = setTimeout(
    refreshBusinessDay,
    Math.max(1, nextCalendarChange(now, displayTimeZone.value) - now),
  );
  timer?.unref?.();
}

export function prepareDisplayTime(config) {
  const timeZone = config.displayTimeZone ?? 'UTC';
  // Validate before publishing any of the session/config response. Unsupported
  // browser zones use the existing load error/retry path, never browser TZ.
  new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
  const serverTime = config.serverTime;
  if (
    serverTime !== undefined &&
    (!Number.isSafeInteger(serverTime) || serverTime <= 0)
  )
    throw new Error('PROTOCOL_MISMATCH');
  return { timeZone, serverTime };
}

export function commitDisplayTime({ timeZone, serverTime }) {
  clockSample = {
    serverTime: serverTime ?? Date.now(),
    observedAt: monotonicNow(),
  };
  displayTimeZone.value = timeZone;
  refreshBusinessDay();
}

export function onCalendarChange(callback) {
  return watch(
    () => `${displayTimeZone.value || ''}:${businessToday.value}`,
    (value, previous) => {
      if (previous !== ':' && value !== previous) callback();
    },
  );
}

export function formatInstant(value, locale, options = {}) {
  return value && displayTimeZone.value
    ? new Intl.DateTimeFormat(locale, {
        ...options,
        timeZone: displayTimeZone.value,
      }).format(new Date(value))
    : '';
}
