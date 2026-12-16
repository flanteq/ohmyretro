import { reactive } from 'vue';
import { normalizePalette, PALETTE_PRESETS } from './palettes';
import { validTimeZone, setPersonalTimeZone } from './display-time';

export const DEFAULT_VISUAL_STYLE = 'classic';
const palettesByStyle = new Map([
  [DEFAULT_VISUAL_STYLE, PALETTE_PRESETS.map(({ value }) => value)],
  ['folio', []],
  ['alloy', []],
  ['nexus', []],
]);
export const VISUAL_STYLES = Object.freeze([...palettesByStyle.keys()]);

export function supportedPalettes(style) {
  return (
    palettesByStyle.get(style) ?? palettesByStyle.get(DEFAULT_VISUAL_STYLE)
  );
}

export function paletteForStyle(style, palette) {
  const supported = supportedPalettes(style);
  return supported.includes(palette) ? palette : (supported[0] ?? null);
}

export const preferences = reactive({
  actorId: null,
  value: null,
  palette: 'default',
  visualStyle: DEFAULT_VISUAL_STYLE,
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
    visualStyle: VISUAL_STYLES.includes(value.visualStyle)
      ? value.visualStyle
      : DEFAULT_VISUAL_STYLE,
  };
}
export function showCachedAppearance(actorId) {
  if (preferences.actorId === actorId && preferences.value) return;
  if (preferences.actorId !== actorId) {
    preferences.actorId = actorId;
    preferences.value = null;
    preferences.palette = 'default';
    preferences.visualStyle = DEFAULT_VISUAL_STYLE;
  }
  try {
    const raw = localStorage.getItem(cacheKey(actorId));
    if (!raw || raw.length > 4096) return;
    const cached = preparePreferences(JSON.parse(raw));
    preferences.actorId = actorId;
    preferences.palette = cached.palette;
    preferences.visualStyle = cached.visualStyle;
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
  preferences.visualStyle = prepared.visualStyle;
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
  preferences.visualStyle = DEFAULT_VISUAL_STYLE;
  setPersonalTimeZone(null);
}
