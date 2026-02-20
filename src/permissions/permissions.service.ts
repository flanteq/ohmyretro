import { Injectable } from '@nestjs/common';
import { BoardsService } from '../boards/boards.service';
import { BoardAction, BOARD_POLICY, ACTION_ERROR_CODES } from '../boards/boards.policy';
import { AuthUser } from 'src/auth/auth.context';
import { WsException } from '@nestjs/websockets';

@Injectable()
export class PermissionService {
  constructor(private boardsService: BoardsService) {}

  async assertCan(user: AuthUser, boardId: string, action: BoardAction, subject?: any) {
    const role = await this.boardsService.roleGet(boardId, user.sub);
    const allowed = BOARD_POLICY[role] || [];
    if (allowed.includes(action)) return;
    if (action.endsWith(':delete')) {
      const ownAction = `${action}:own` as BoardAction;
      if (allowed.includes(ownAction) && subject?.author === user.sub) return;
    }

    const code = ACTION_ERROR_CODES[action] || 'ACCESS_DENIED';
    throw new Error(code);
  }
}
