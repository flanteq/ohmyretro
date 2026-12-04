import type { Request } from 'express';
import { InputError, object } from '../common/runtime-validation';
import {
  isPalette,
  isVisualStyle,
  type PreferencesPatch,
} from './preferences.types';

export function preferenceTimeZone(value: unknown, field = 'timeZone'): string {
  if (
    typeof value !== 'string' ||
    value.length > 100 ||
    (value !== 'UTC' && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(value))
  )
    throw new InputError('VALIDATION_ERROR', field, 'INVALID_VALUE');
  try {
    return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions()
      .timeZone;
  } catch {
    throw new InputError('VALIDATION_ERROR', field, 'INVALID_VALUE');
  }
}

export function clientTimeZone(req: Pick<Request, 'headers' | 'rawHeaders'>) {
  const header = 'x-client-time-zone';
  const value = req.headers?.[header];
  const count = (req.rawHeaders ?? []).reduce(
    (total, name, index) =>
      total + (index % 2 === 0 && name.toLowerCase() === header ? 1 : 0),
    0,
  );
  if (count > 1)
    throw new InputError('VALIDATION_ERROR', 'clientTimeZone', 'INVALID_VALUE');
  return value === undefined
    ? undefined
    : preferenceTimeZone(value, 'clientTimeZone');
}

export function noPreferenceQuery(query: Record<string, unknown>) {
  if (Object.keys(query).length)
    throw new InputError('VALIDATION_ERROR', 'query', 'UNKNOWN_FIELD');
}

export function preferencesPatch(value: unknown): PreferencesPatch {
  object(value);
  if (
    Object.keys(value).some(
      (key) => !['expectedRevision', 'patch'].includes(key),
    )
  )
    throw new InputError('VALIDATION_ERROR', 'body', 'UNKNOWN_FIELD');
  if (
    typeof value.expectedRevision !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(value.expectedRevision) ||
    BigInt(value.expectedRevision) > 9223372036854775807n
  )
    throw new InputError(
      'VALIDATION_ERROR',
      'expectedRevision',
      'INVALID_VALUE',
    );
  object(value.patch);
  const keys = Object.keys(value.patch);
  if (
    !keys.length ||
    keys.some((key) => !['palette', 'timeZone', 'visualStyle'].includes(key))
  )
    throw new InputError('VALIDATION_ERROR', 'patch', 'UNKNOWN_FIELD');
  const patch: PreferencesPatch['patch'] = {};
  if ('palette' in value.patch) {
    const palette = value.patch.palette;
    if (!isPalette(palette))
      throw new InputError('VALIDATION_ERROR', 'palette', 'INVALID_VALUE');
    patch.palette = palette;
  }
  if ('timeZone' in value.patch) {
    const zone = value.patch.timeZone;
    patch.timeZone =
      zone === null || zone === 'auto' ? zone : preferenceTimeZone(zone);
  }
  if ('visualStyle' in value.patch) {
    const visualStyle = value.patch.visualStyle;
    if (!isVisualStyle(visualStyle))
      throw new InputError('VALIDATION_ERROR', 'visualStyle', 'INVALID_VALUE');
    patch.visualStyle = visualStyle;
  }
  return { expectedRevision: value.expectedRevision, patch };
}
