import { reactive } from 'vue';
import { normalizePalette } from './palettes';
import { validTimeZone, setPersonalTimeZone } from './display-time';

export const preferences = reactive({
  actorId: null,
  value: null,
  palette: 'default',
});
const cacheKey = (actorId) => `retro-preferences:${actorId}`;
export function preparePreferences(value) {
  if (
    !value ||
    typeof value.revision !== 'string' ||
    value.revision.length > 19 ||
    !/^(0|[1-9]\d*)$/.test(value.revision) ||
    BigInt(value.revision) > 9223372036854775807n ||
    !(
      value.timeZone === null ||
      value.timeZone === 'auto' ||
      validTimeZone(value.timeZone)
    ) ||
    !validTimeZone(value.effectiveTimeZone) ||
    !validTimeZone(value.applicationTimeZone)
  )
    throw new Error('PROTOCOL_MISMATCH');
  return {
    revision: value.revision,
    timeZone: value.timeZone,
    effectiveTimeZone: value.effectiveTimeZone,
    applicationTimeZone: value.applicationTimeZone,
    palette: normalizePalette(value.palette),
  };
}
export function showCachedAppearance(actorId) {
  if (preferences.actorId === actorId && preferences.value) return;
  if (preferences.actorId !== actorId) {
    preferences.actorId = actorId;
    preferences.value = null;
    preferences.palette = 'default';
  }
  try {
    const raw = localStorage.getItem(cacheKey(actorId));
    if (!raw || raw.length > 4096) return;
    const cached = preparePreferences(JSON.parse(raw));
    preferences.actorId = actorId;
    preferences.palette = cached.palette;
  } catch {
    /* Cache is optional and never supplies server authority. */
  }
}
export function commitPreferences(actorId, value) {
  const prepared = preparePreferences(value);
  if (
    preferences.actorId === actorId &&
    preferences.value &&
    BigInt(prepared.revision) < BigInt(preferences.value.revision)
  )
    return preferences.value;
  preferences.actorId = actorId;
  preferences.value = prepared;
  preferences.palette = prepared.palette;
  setPersonalTimeZone(prepared.timeZone);
  try {
    localStorage.setItem(cacheKey(actorId), JSON.stringify(prepared));
  } catch {
    /* Optional. */
  }
  return prepared;
}
export function resetPreferences() {
  preferences.actorId = null;
  preferences.value = null;
  preferences.palette = 'default';
  setPersonalTimeZone(null);
}
