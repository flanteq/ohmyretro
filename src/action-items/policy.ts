import type { BoardRole } from '../boards/boards.policy';
import type { BoardRow } from '../boards/boards.types';
import {
  ACTION_ITEM_STATUSES,
  ActionItemCore,
  ActionItemCapabilities,
} from './types';

export function actionItemBoardCapabilities(
  board: Pick<BoardRow, 'phase' | 'is_guest'>,
  role: BoardRole | null,
) {
  const reason = board.is_guest
    ? 'guest'
    : !['owner', 'moderator'].includes(role ?? '')
      ? 'role'
      : !['discussion', 'closed'].includes(board.phase)
        ? 'phase'
        : null;
  return { canCreate: reason === null, createUnavailableReason: reason };
}
export function actionItemCapabilities(
  board: Pick<BoardRow, 'phase' | 'is_guest'>,
  role: BoardRole | null,
  sub: string,
  item: ActionItemCore,
): ActionItemCapabilities {
  const leader = role === 'owner' || role === 'moderator';
  return {
    canEditMetadata:
      !!role && actionItemBoardCapabilities(board, role).canCreate,
    canDelete: !!role && actionItemBoardCapabilities(board, role).canCreate,
    allowedStatuses: !role
      ? []
      : leader
        ? [...ACTION_ITEM_STATUSES]
        : item.assigneeId === sub && item.status !== 'cancelled'
          ? ['open', 'in_progress', 'done']
          : [],
  };
}
