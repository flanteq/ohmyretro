import { INPUT_LIMITS } from './input-validation';

export const TIMER_EXPIRY_VISIBLE_MS = 60_000;
const placeholder = (state, marker = null) => ({
  state,
  text: '--:--',
  marker,
  warning: false,
});

// Natural expiry retains started_at. Manual stops and phase/reset paths clear
// it. Derive the brief zero display from that deadline, never from mount time.
export function timerDisplay(timer, now) {
  if (
    timer == null ||
    (Array.isArray(timer) && timer.length === 0) ||
    (timer.duration_minutes === null &&
      timer.started_at === null &&
      timer.is_running === null)
  )
    return placeholder('idle');
  const minutes = timer.duration_minutes;
  if (
    !Number.isFinite(now) ||
    !Number.isSafeInteger(minutes) ||
    minutes < 1 ||
    minutes > INPUT_LIMITS.timerMinutes ||
    typeof timer.is_running !== 'boolean'
  )
    return placeholder('unavailable');
  if (!timer.is_running && timer.started_at === null)
    return placeholder('stopped', 'stop');
  const startedAt =
    typeof timer.started_at === 'string' && timer.started_at.trim()
      ? Date.parse(timer.started_at)
      : NaN;
  if (!Number.isFinite(startedAt)) return placeholder('unavailable');
  const expiresAt = startedAt + minutes * 60_000;
  if (now >= expiresAt) {
    if (now >= expiresAt + TIMER_EXPIRY_VISIBLE_MS)
      return placeholder('stopped', 'stop');
    return { state: 'expired', text: '0:00', marker: 'stop', warning: false };
  }
  if (!timer.is_running) return placeholder('unavailable');
  const seconds = Math.min(minutes * 60, Math.ceil((expiresAt - now) / 1000));
  return {
    state: 'running',
    text: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
    marker: 'play',
    warning: seconds <= 60,
  };
}
