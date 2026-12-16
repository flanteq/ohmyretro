import { stub } from '../../test/test-types';
import {
  clientTimeZone,
  preferenceTimeZone,
  preferencesPatch,
} from './preferences.validation';
import { PALETTES, VISUAL_STYLES } from './preferences.types';
import {
  DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES,
  DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA,
} from '../development/flags';
import { errorStatus, isPublicErrorCode } from '../boards/board-command.types';

describe('R15 private preference validation', () => {
  it('accepts exactly the six public palette presets', () => {
    const palettes = [
      'default',
      'porcelain',
      'saffron',
      'rosewood',
      'sage',
      'lavender',
    ];
    expect(PALETTES).toEqual(palettes);
    for (const palette of palettes) {
      expect(
        preferencesPatch({ expectedRevision: '0', patch: { palette } }),
      ).toEqual({ expectedRevision: '0', patch: { palette } });
    }
  });
  it('ships with the server/client due-date lower bound enabled', () => {
    expect(DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES).toBe(false);
    expect(DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA).toBe(false);
  });
  it('accepts exactly Classic, Folio, Alloy, and Nexus as sparse style patches', () => {
    expect(VISUAL_STYLES).toEqual(['classic', 'folio', 'alloy', 'nexus']);
    for (const visualStyle of VISUAL_STYLES) {
      const request = { expectedRevision: '0', patch: { visualStyle } };
      expect(preferencesPatch(request)).toEqual(request);
    }
    for (const visualStyle of [
      null,
      1,
      [],
      {},
      '',
      'Folio',
      'folio ',
      'quiet-professional',
      'Quiet-Professional',
      'modern',
    ]) {
      expect(() =>
        preferencesPatch({ expectedRevision: '0', patch: { visualStyle } }),
      ).toThrow('VALIDATION_ERROR');
    }
  });
  it('accepts only sparse allowlisted patches and canonical revisions', () => {
    expect(
      preferencesPatch({
        expectedRevision: '0',
        patch: { palette: 'rosewood' },
      }),
    ).toEqual({
      expectedRevision: '0',
      patch: { palette: 'rosewood' },
    });
    expect(
      preferencesPatch({ expectedRevision: '12', patch: { timeZone: null } })
        .patch.timeZone,
    ).toBeNull();
    expect(
      preferencesPatch({ expectedRevision: '12', patch: { timeZone: 'auto' } })
        .patch.timeZone,
    ).toBe('auto');
    for (const value of [
      {},
      { expectedRevision: 0, patch: { palette: 'default' } },
      { expectedRevision: '00', patch: { palette: 'default' } },
      {
        expectedRevision: '9223372036854775808',
        patch: { palette: 'default' },
      },
      { expectedRevision: '0', patch: {} },
      { expectedRevision: '0', patch: { palette: null } },
      { expectedRevision: '0', patch: { palette: 'graphite' } },
      { expectedRevision: '0', patch: { css: 'url(https://foreign.invalid)' } },
      { expectedRevision: '0', patch: { timeZone: '+03:00' } },
      { expectedRevision: '0', patch: { userId: 'foreign' } },
      {
        expectedRevision: '0',
        patch: { palette: 'default' },
        visualStyle: 'classic',
      },
      {
        expectedRevision: '0',
        patch: { palette: 'default' },
        userId: 'foreign',
      },
    ])
      expect(() => preferencesPatch(value)).toThrow('VALIDATION_ERROR');
  });
  it('rejects invalid and ambiguous device headers, keeping AUTO separate from IANA', () => {
    expect(preferenceTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(
      clientTimeZone(stub({ headers: {}, rawHeaders: [] })),
    ).toBeUndefined();
    expect(
      clientTimeZone(
        stub({
          headers: { 'x-client-time-zone': 'UTC' },
          rawHeaders: ['X-Client-Time-Zone', 'UTC'],
        }),
      ),
    ).toBe('UTC');
    for (const value of [
      'auto',
      '',
      '+03:00',
      'Mars/Olympus',
      'UTC, UTC',
      'a'.repeat(101),
      ['UTC'],
    ]) {
      expect(() =>
        clientTimeZone(
          stub({ headers: { 'x-client-time-zone': value }, rawHeaders: [] }),
        ),
      ).toThrow('VALIDATION_ERROR');
    }
    expect(() =>
      clientTimeZone(
        stub({
          headers: { 'x-client-time-zone': 'UTC' },
          rawHeaders: [
            'X-Client-Time-Zone',
            'UTC',
            'x-client-time-zone',
            'UTC',
          ],
        }),
      ),
    ).toThrow('VALIDATION_ERROR');
  });
  it('preserves the existing public error envelope with a distinct conflict code', () => {
    expect(isPublicErrorCode('PREFERENCES_VERSION_CONFLICT')).toBe(true);
    expect(errorStatus('PREFERENCES_VERSION_CONFLICT')).toBe(409);
  });
});
