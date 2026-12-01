import type { BoardsService } from './boards.service';
import {
  pick,
  prepareSnapshotCommon,
  PREPARED_COMMON_OVERHEAD_BYTES,
} from './board-projections';

type State = Awaited<ReturnType<BoardsService['getBoardState']>>;
type ImmutableJson<T> = T extends Date
  ? string
  : T extends (infer V)[]
    ? readonly ImmutableJson<V>[]
    : T extends object
      ? { readonly [K in keyof T]: ImmutableJson<T[K]> }
      : T;

// Only server-owned SQL data, including authorship used by viewer projections.
// No roles, profiles, permissions, leases,
// requester fields or subscription cursor may enter this retained core.
function allowlisted(state: State) {
  const board = pick(state.board, [
    'lifecycleGeneration',
    'anonymous',
    'id',
    'hide_ideas',
    'hide_votes',
    'timer_auto_transition',
    'name',
    'created_at',
    'phase',
    'max_likes',
    'is_guest',
    'isGuest',
    'series',
    'expires_at',
    'board_type',
    'timers',
  ]);
  const timers = Array.isArray(state.board.timers)
    ? []
    : pick(state.board.timers, [
        'duration_minutes',
        'started_at',
        'is_running',
      ]);
  return {
    board: { ...board, timers },
    columns: state.columns.map((column) =>
      pick(column, [
        'id',
        'board_id',
        'name',
        'style',
        'position',
        'created_at',
      ]),
    ),
    cards: state.cards.map((card) =>
      pick(card, [
        'id',
        'text',
        'column',
        'author',
        'created',
        'likes',
        'comments',
        'children',
        'parent',
      ]),
    ),
    comments: state.comments.map((comment) =>
      pick(comment, ['id', 'text', 'card', 'author', 'created']),
    ),
    actionItems: (state.actionItems ?? []).map((item) =>
      pick(item, [
        'id',
        'boardId',
        'sourceCardId',
        'title',
        'description',
        'assigneeId',
        'dueDate',
        'status',
        'version',
        'createdAt',
        'updatedAt',
      ]),
    ),
  };
}

export type BoardSnapshotCore = ImmutableJson<ReturnType<typeof allowlisted>>;

// Conservative JS-retention estimate, bounded before an additional deep clone.
// This is an accounting budget, not a claim about process RSS.
export function snapshotCoreBytes(state: State, limit: number): number {
  let bytes = PREPARED_COMMON_OVERHEAD_BYTES;
  const visit = (value: unknown): boolean => {
    bytes += 32;
    if (typeof value === 'string') bytes += value.length * 2;
    else if (value instanceof Date) bytes += 64;
    else if (Array.isArray(value)) {
      for (const item of value) if (!visit(item)) return false;
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        bytes += key.length * 2 + 16;
        if (!visit(item)) return false;
      }
    }
    return bytes <= limit;
  };
  // The input already passed existing service DTO mapping. Unknown fields are
  // conservatively charged but never copied by the strict allowlist below.
  return visit(state) ? bytes : limit + 1;
}

export function prepareSnapshotCore(state: State): BoardSnapshotCore {
  const clone = (value: unknown): unknown => {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return Object.freeze(value.map(clone));
    if (value && typeof value === 'object')
      return Object.freeze(
        Object.fromEntries(
          Object.entries(value).map(([key, item]) => [key, clone(item)]),
        ),
      );
    return value;
  };
  const allowed = allowlisted(state);
  return Object.freeze({
    board: clone(allowed.board),
    ...prepareSnapshotCommon(allowed),
  }) as BoardSnapshotCore;
}
