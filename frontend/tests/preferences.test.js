import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  commitPreferences,
  preferences,
  preparePreferences,
  resetPreferences,
  showCachedPalette,
} from '../src/lib/preferences';
import { normalizePalette, PALETTE_PRESETS } from '../src/lib/palettes';
const state = (patch = {}) => ({
  revision: '0',
  palette: 'default',
  timeZone: 'auto',
  effectiveTimeZone: 'UTC',
  applicationTimeZone: 'UTC',
  ...patch,
});
beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn() });
  resetPreferences();
});
afterEach(() => vi.unstubAllGlobals());
describe('personal preference isolation', () => {
  it('allows six presets and rejects unknown palettes safely', () => {
    expect(PALETTE_PRESETS.map((preset) => preset.value)).toEqual([
      'default',
      'rosewood',
      'saffron',
      'sage',
      'porcelain',
      'lavender',
    ]);
    expect(normalizePalette('sage')).toBe('sage');
    expect(normalizePalette('lavender')).toBe('lavender');
    expect(normalizePalette('graphite')).toBe('default');
  });
  it('keys optional cache by actual actor and resets on logout', () => {
    commitPreferences('actor-a', state({ palette: 'porcelain' }));
    expect(localStorage.setItem.mock.calls[0][0]).toBe(
      'retro-preferences:actor-a',
    );
    showCachedPalette('unknown-actor');
    expect(preferences.palette).toBe('default');
    resetPreferences();
    showCachedPalette('new-guest');
    expect(preferences.palette).toBe('default');
    expect(preferences.value).toBeNull();
  });
  it('survives malformed cache and unavailable storage', () => {
    localStorage.getItem.mockReturnValue('{broken');
    showCachedPalette('actor');
    localStorage.setItem.mockImplementation(() => {
      throw new Error('Storage disabled');
    });
    expect(() =>
      commitPreferences('actor', state({ palette: 'rosewood' })),
    ).not.toThrow();
    expect(preferences.palette).toBe('rosewood');
    localStorage.getItem.mockReturnValue(
      JSON.stringify(state({ palette: 'porcelain' })),
    );
    showCachedPalette('actor');
    expect(preferences.palette).toBe('rosewood');
  });
  it('rejects malformed authoritative revisions and zones before publication', () => {
    for (const patch of [
      { revision: 1 },
      { revision: '-1' },
      { revision: '9'.repeat(100000) },
      { revision: '9223372036854775808' },
      { timeZone: '+03:00' },
      { effectiveTimeZone: 'Invalid/Zone' },
    ])
      expect(() => preparePreferences(state(patch))).toThrow(
        'PROTOCOL_MISMATCH',
      );
    expect(preferences.value).toBeNull();
  });
});
