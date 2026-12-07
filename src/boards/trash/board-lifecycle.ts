import { InputError } from '../../common/runtime-validation';
import type { BoardRow } from '../boards.types';
import type { Pool, PoolClient } from 'pg';

export type LifecycleBoard = BoardRow & {
  trashed_at: Date | string | null;
  trash_purge_at: Date | string | null;
  trashed_by: string | null;
  lifecycle_generation: string;
};
export type LifecycleInput = { expectedLifecycleGeneration?: string };

/** Only internal aliases, never request-controlled SQL. */
export function expiredGuestBoardSql(alias = 'b'): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('INVALID_SQL_ALIAS');
  return `(${alias}.is_guest AND ${alias}.expires_at IS NOT NULL AND ${alias}.expires_at <= clock_timestamp())`;
}
export function activeBoardSql(alias = 'b'): string {
  return `(${alias}.trashed_at IS NULL AND NOT ${expiredGuestBoardSql(alias)})`;
}

export class BoardExpiredError extends Error {
  constructor() {
    super('BOARD_NOT_FOUND');
  }
}

export function hasGuestBoardExpiry(
  board: Pick<BoardRow, 'is_guest' | 'expires_at'>,
): boolean {
  return board.is_guest && board.expires_at != null;
}

export async function guestBoardRemainingMs(db: Pool | PoolClient, id: string) {
  const { rows } = await db.query<{ remaining: number | null }>(
    `SELECT CASE WHEN isfinite(expires_at)
       THEN extract(epoch FROM (expires_at-clock_timestamp()))*1000
       ELSE extract(epoch FROM expires_at)
     END::float8 AS remaining
     FROM boards WHERE id=$1 AND is_guest`,
    [id],
  );
  return rows[0]?.remaining ?? null;
}

export async function assertGuestBoardUnexpired(
  db: PoolClient,
  board: Pick<BoardRow, 'id' | 'is_guest' | 'expires_at'>,
) {
  if (!hasGuestBoardExpiry(board)) return;
  const remaining = await guestBoardRemainingMs(db, board.id);
  if (remaining === null || remaining <= 0) throw new BoardExpiredError();
  return remaining;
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
