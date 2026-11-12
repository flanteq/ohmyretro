import { Injectable } from '@nestjs/common';
import { BoardsService } from '../boards/boards.service';
import { BoardAction, BOARD_POLICY, ACTION_ERROR_CODES, PHASE_POLICY, GLOBAL_POLICY } from '../boards/boards.policy';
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

    const globalRoles = GLOBAL_POLICY[action];
    if( globalRoles?.includes(role) ) return;

    if (!role) throw new Error('ACCESS_DENIED');
    const boardPolicy = BOARD_POLICY[role] || [];
    let rolePermitted = false;
    if( boardPolicy.includes(action) )
      rolePermitted = true;
    if( boardPolicy.includes(`${action}:own`) && subject?.author === user.sub )
      rolePermitted = true;
    if( !rolePermitted ) throw new Error( ACTION_ERROR_CODES[action] || 'ACCESS_DENIED' );

    const phasePolicy = PHASE_POLICY[board.phase];
    let phasePermitted = false;
    if( phasePolicy[action]?.includes(role) )
      phasePermitted = true;
    if( phasePolicy[`${action}:own`]?.includes(role) && subject?.author === user.sub )
      phasePermitted = true;
    if( !phasePermitted ) throw new Error('ACTION_NOT_ALLOWED_IN_PHASE');

    return;
  }
}
