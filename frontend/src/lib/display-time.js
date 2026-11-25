import { ref, watch } from 'vue';

// Presentation/calendar context only. Durations, leases and command clocks keep
// their existing server-authoritative arithmetic.
export const displayTimeZone = ref(null);
export const applicationTimeZone = ref(null);
export const displayContextEpoch = ref(0);
let personalTimeZone = null;
let deviceTimeZone = '';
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
  if (!applicationTimeZone.value) return;
  const now = displayNow();
  businessToday.value = calendarDay(now, applicationTimeZone.value);
  timer = setTimeout(
    refreshBusinessDay,
    Math.max(1, nextCalendarChange(now, applicationTimeZone.value) - now),
  );
  timer?.unref?.();
}

export function validTimeZone(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 100 ||
    /[,\s]/.test(value)
  )
    return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return !/^[+-]/.test(value);
  } catch {
    return false;
  }
}
export function readDeviceTimeZone() {
  try {
    const value = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return validTimeZone(value) ? value : '';
  } catch {
    return '';
  }
}
function updatePersonalZone() {
  const value =
    personalTimeZone === 'auto'
      ? deviceTimeZone || applicationTimeZone.value
      : personalTimeZone || applicationTimeZone.value;
  if (displayTimeZone.value !== value) {
    displayTimeZone.value = value;
    displayContextEpoch.value++;
  }
}
export function refreshDeviceTimeZone() {
  deviceTimeZone = readDeviceTimeZone();
  if (applicationTimeZone.value) updatePersonalZone();
  return deviceTimeZone;
}
export function clientTimeZoneHeaders() {
  const value = refreshDeviceTimeZone();
  return value ? { 'X-Client-Time-Zone': value } : {};
}
export function setPersonalTimeZone(value) {
  personalTimeZone = value;
  refreshDeviceTimeZone();
}
export function onDisplayContextChange(callback) {
  return watch(displayContextEpoch, callback, { flush: 'sync' });
}
export function prepareDisplayTime(config, timeZonePreference = null) {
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
  return { timeZone, serverTime, timeZonePreference };
}

export function commitDisplayTime({
  timeZone,
  serverTime,
  timeZonePreference = null,
}) {
  clockSample = {
    serverTime: serverTime ?? Date.now(),
    observedAt: monotonicNow(),
  };
  applicationTimeZone.value = timeZone;
  personalTimeZone = timeZonePreference;
  refreshDeviceTimeZone();
  refreshBusinessDay();
}

export function onCalendarChange(callback) {
  return watch(
    () => `${applicationTimeZone.value || ''}:${businessToday.value}`,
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
