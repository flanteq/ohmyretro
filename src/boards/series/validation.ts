import {
  object,
  optionalBoolean,
  InputError,
  text,
  password,
} from '../../common/runtime-validation';
import { COLUMN_COLORS } from '../../columns/column-colors';
import { validateCommand } from '../board-command.types';
import type { ContinueInput } from './types';
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).some((k) => !allowed.includes(k)))
    throw new InputError('VALIDATION_ERROR', 'body', 'UNKNOWN_FIELD');
}
export function continueInput(value: unknown): ContinueInput {
  object(value);
  keys(value, [
    'commandId',
    'issuedAt',
    'expectedLifecycleGeneration',
    'expectedContinuationVersion',
    'board',
    'seriesName',
  ]);
  validateCommand(value as ContinueInput);
  if (
    typeof value.expectedContinuationVersion !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(value.expectedContinuationVersion) ||
    BigInt(value.expectedContinuationVersion) > 9223372036854775807n
  )
    throw new InputError(
      'VALIDATION_ERROR',
      'expectedContinuationVersion',
      'INVALID_VALUE',
    );
  object(value.board);
  keys(value.board, [
    'name',
    'columns',
    'access',
    'hide_ideas',
    'hide_votes',
    'anonymous',
  ]);
  optionalBoolean(value.board.anonymous, 'board.anonymous');
  optionalBoolean(value.board.hide_ideas, 'board.hide_ideas');
  optionalBoolean(value.board.hide_votes, 'board.hide_votes');
  text(
    value.board.name,
    'board.name',
    150,
    'BOARD_EMPTY_NAME',
    'VALIDATION_ERROR',
    true,
  );
  const cols = value.board.columns;
  if (!Array.isArray(cols) || cols.length < 2 || cols.length > 5)
    throw new InputError('VALIDATION_ERROR', 'board.columns', 'OUT_OF_RANGE');
  for (const col of cols) {
    object(col);
    keys(col, ['name', 'color']);
    text(
      col.name,
      'columns.name',
      100,
      'VALIDATION_ERROR',
      'VALIDATION_ERROR',
      true,
    );
    if (!COLUMN_COLORS.includes(col.color as (typeof COLUMN_COLORS)[number]))
      throw new InputError(
        'VALIDATION_ERROR',
        'columns.color',
        'INVALID_VALUE',
      );
  }
  object(value.board.access);
  if (value.board.access.mode === 'public') keys(value.board.access, ['mode']);
  else if (value.board.access.mode === 'protected') {
    keys(value.board.access, ['mode', 'password']);
    password(value.board.access.password, false);
    password(value.board.access.password, true);
    if (!(value.board.access.password as string).trim())
      throw new InputError('VALIDATION_ERROR', 'password', 'REQUIRED');
  } else
    throw new InputError('VALIDATION_ERROR', 'access.mode', 'INVALID_VALUE');
  // seriesName content and presence are conditional business validation AFTER receipt/CAS/occupancy.
  if (value.seriesName !== undefined && typeof value.seriesName !== 'string')
    throw new InputError('VALIDATION_ERROR', 'seriesName', 'INVALID_TYPE');
  return value as ContinueInput;
}
