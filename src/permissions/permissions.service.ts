import { Injectable } from '@nestjs/common';
import { BoardsService } from '../boards/boards.service';
import { BoardAction, BOARD_POLICY, ACTION_ERROR_CODES, PHASE_BYPASS_ROLES, PHASE_POLICY } from '../boards/boards.policy';
import { AuthUser } from 'src/auth/auth.context';

@Injectable()
export class PermissionService {
  constructor(private boardsService: BoardsService) {}

  async assertCan(
    user: AuthUser,
    boardId: string,
    action: BoardAction,
    subject?: any
  ) {
    const board = await this.boardsService.getBoardById( boardId );
    const role = await this.boardsService.roleGet( boardId, user.sub );

    if( board.phase === 'closed' && !['board:manage:role', 'board:close', 'board:reopen'].includes(action) ) throw new Error('BOARD_CLOSED');

    const roleAllowed = BOARD_POLICY[role] || [];
    let rolePermitted = false;
    if (roleAllowed.includes(action)) {
      rolePermitted = true;
    }
    if ( !rolePermitted && action.endsWith(':delete') ) {
      const ownAction = `${action}:own` as BoardAction;
      if (
        roleAllowed.includes(ownAction) &&
        subject?.author === user.sub
      ) {
        rolePermitted = true;
      }
    }
    if (!rolePermitted) {
      throw new Error( ACTION_ERROR_CODES[action] || 'ACCESS_DENIED' );
    }

    // Phase bypass
    if (PHASE_BYPASS_ROLES.includes(role)) {
      return;
    }

    const phaseAllowed = PHASE_POLICY[board.phase] || [];
    let phasePermitted = false;
    if (phaseAllowed.includes(action)) {
      phasePermitted = true;
    }

    if ( !phasePermitted && action.endsWith(':delete') ) {
      const ownAction = `${action}:own` as BoardAction;
      if ( phaseAllowed.includes(ownAction) && subject?.author === user.sub ) {
        phasePermitted = true;
      }
    }

    if (!phasePermitted) {
      throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');
    }
  }
}
