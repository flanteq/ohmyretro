import { InputError, page, uuid } from '../common/runtime-validation';
import type { BoardRole, RetroPhase } from './boards.policy';
export type MyBoardsQuery = {
  view?: 'all';
  page?: number;
  sort?: 'newest' | 'oldest';
  role?: BoardRole;
  q?: string;
  createdFrom?: string;
  createdTo?: string;
  phase?: RetroPhase | 'open';
  series?: string;
  aiSummary?: 'any' | 'none';
};
export function myBoardsQuery(input: Record<string, unknown>): MyBoardsQuery {
  const result: MyBoardsQuery = {};
  if (input.page !== undefined) result.page = page(input.page, 'page');
  for (const key of [
    'view',
    'sort',
    'role',
    'q',
    'createdFrom',
    'createdTo',
    'phase',
    'series',
    'aiSummary',
  ] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.includes('\0'))
      throw new InputError('VALIDATION_ERROR', key, 'INVALID_TYPE');
    if (key === 'view') {
      if (value !== 'all')
        throw new InputError('VALIDATION_ERROR', key, 'INVALID_VALUE');
      result.view = value;
    }
    if (key === 'sort') {
      if (value !== 'newest' && value !== 'oldest')
        throw new InputError('VALIDATION_ERROR', key, 'INVALID_VALUE');
      result.sort = value;
    }
    if (key === 'role') {
      if (!['owner', 'moderator', 'participant', 'readonly'].includes(value))
        throw new InputError('VALIDATION_ERROR', key, 'INVALID_VALUE');
      result.role = value as BoardRole;
    }
    if (key === 'q') {
      if (value.trim().length > 150)
        throw new InputError('VALIDATION_ERROR', key, 'TEXT_TOO_LONG', 150);
      if (value.trim()) result.q = value.trim();
    }
    if (key === 'createdFrom' || key === 'createdTo') {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        value < '0001-01-01' ||
        !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value
      )
        throw new InputError('VALIDATION_ERROR', key, 'INVALID_DATE');
      result[key] = value;
    }
    if (key === 'phase') {
      if (
        ![
          'open',
          'created',
          'brainstorm',
          'voting',
          'discussion',
          'closed',
        ].includes(value)
      )
        throw new InputError('VALIDATION_ERROR', key, 'INVALID_VALUE');
      result.phase = value as MyBoardsQuery['phase'];
    }
    if (key === 'series') {
      if (value !== 'none') uuid(value, key);
      result.series = value.toLowerCase();
    }
    if (key === 'aiSummary') {
      if (value !== 'any' && value !== 'none')
        throw new InputError('VALIDATION_ERROR', key, 'INVALID_VALUE');
      result.aiSummary = value;
    }
  }
  if (
    result.createdFrom &&
    result.createdTo &&
    result.createdFrom > result.createdTo
  )
    throw new InputError('VALIDATION_ERROR', 'createdTo', 'INVALID_RANGE');
  return result;
}
