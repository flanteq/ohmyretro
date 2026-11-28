import { InputError } from '../../common/runtime-validation';
import type { BoardRow } from '../boards.types';

export type LifecycleBoard = BoardRow & {
  trashed_at: Date | string | null;
  trash_purge_at: Date | string | null;
  trashed_by: string | null;
  lifecycle_generation: string;
};
export type LifecycleInput = { expectedLifecycleGeneration?: string };

/** Only internal aliases, never request-controlled SQL. Guest expiry/ACL stay separate. */
export function activeBoardSql(alias = 'b'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('INVALID_SQL_ALIAS');
  return `${alias}.trashed_at IS NULL`;
}
export function assertActiveBoard(
  board: BoardRow | null | undefined,
): asserts board is BoardRow {
  if (!board || board.trashed_at != null) throw new Error('BOARD_NOT_FOUND');
}
export function parseLifecycleGeneration(
  value: unknown,
  required = false,
): string | undefined {
  if (value === undefined && !required) return undefined;
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,18})$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw new InputError(
      'VALIDATION_ERROR',
      'expectedLifecycleGeneration',
      'INVALID_VALUE',
    );
  return value;
}
export function lifecycleGeneration(
  board: Pick<BoardRow, 'lifecycle_generation'>,
): string {
  return String(board.lifecycle_generation ?? '0');
}
export function assertLifecycleGeneration(
  board: Pick<BoardRow, 'lifecycle_generation'>,
  expected: unknown,
): void {
  const parsed = parseLifecycleGeneration(expected);
  const current = lifecycleGeneration(board);
  if ((parsed === undefined ? '0' : parsed) !== current)
    throw new Error('BOARD_LIFECYCLE_STALE');
}
