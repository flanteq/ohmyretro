import { Injectable } from '@nestjs/common';
import { BoardsService } from '../boards/boards.service';
import {
  BoardAction,
  BoardRole,
  BOARD_POLICY,
  ACTION_ERROR_CODES,
  PHASE_POLICY,
  GLOBAL_POLICY,
} from '../boards/boards.policy';
import { AuthUser } from 'src/auth/auth.context';
import { BoardTransaction } from '../boards/board-transaction';

@Injectable()
export class PermissionService {
  constructor(private boardsService: BoardsService) {}

  async assertCan(
    user: AuthUser,
    boardId: string,
    action: BoardAction,
    subject?: { author?: string } | null,
    context?: BoardTransaction,
  ) {
    const board =
      context?.board ?? (await this.boardsService.getBoardById(boardId));
    const role = await this.boardsService.roleGet(
      boardId,
      user.sub,
      context?.client,
      context?.board,
    );
    return this.assertContext(user, board, role, action, subject);
  }

  assertContext(
    user: Pick<AuthUser, 'sub'>,
    board: { phase: keyof typeof PHASE_POLICY } | null,
    role: BoardRole | null,
    action: BoardAction,
    subject?: { author?: string } | null,
  ) {
    if (!board) throw new Error('BOARD_NOT_FOUND');
    if (!role) throw new Error('ACCESS_DENIED');

    // Closing freezes content even for globally privileged owners/moderators.
    // Gateway writers pass the board read under their SQL row lock.
    if (
      board.phase === 'closed' &&
      (action.startsWith('card:') || action.startsWith('comment:'))
    )
      throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');

    const globalRoles = GLOBAL_POLICY[action];
    if (globalRoles?.includes(role)) return;

    const boardPolicy = BOARD_POLICY[role] || [];
    const ownAction = `${action}:own` as BoardAction;
    let rolePermitted = false;
    if (boardPolicy.includes(action)) rolePermitted = true;
    if (boardPolicy.includes(ownAction) && subject?.author === user.sub)
      rolePermitted = true;
    if (!rolePermitted)
      throw new Error(ACTION_ERROR_CODES[action] || 'ACCESS_DENIED');

    const phasePolicy = PHASE_POLICY[board.phase];
    let phasePermitted = false;
    if (phasePolicy[action]?.includes(role)) phasePermitted = true;
    if (phasePolicy[ownAction]?.includes(role) && subject?.author === user.sub)
      phasePermitted = true;
    if (!phasePermitted) throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');

    return;
  }
}
