export type BoardRole = 'owner' | 'moderator' | 'participant' | 'readonly';
export type BoardAction =
  | 'board:delete'
  | 'board:manage'
  | 'card:create'
  | 'card:delete'
  | 'card:delete:own'
  | 'card:like'
  | 'card:move'
  | 'comment:create'
  | 'comment:delete'
  | 'comment:delete:own'
  | 'role:set'
  | 'timer:control'
  | 'icebreaker:renew'

export const BOARD_POLICY: Record<BoardRole, BoardAction[]> = {
  owner: [
    'board:delete',
    'board:manage',
    'card:create',
    'card:delete',
    'card:like',
    'card:move',
    'comment:create',
    'comment:delete',
    'role:set',
    'timer:control',
    'icebreaker:renew'
  ],
  moderator: [
    'board:manage',
    'card:create',
    'card:delete',
    'card:like',
    'card:move',
    'comment:create',
    'comment:delete',
    'role:set',
    'timer:control',
    'icebreaker:renew'
  ],
  participant: [
    'card:create',
    'card:delete:own',
    'card:like',
    'card:move',
    'comment:create',
    'comment:delete:own',
  ],
  readonly: [
    'card:like'
  ],
};

export const ACTION_ERROR_CODES: Record<BoardAction, string> = {
  'board:delete': 'BOARD_DELETE_FORBIDDEN',
  'board:manage': 'BOARD_MANAGE_FORBIDDEN',
  'card:create': 'CARD_CREATE_FORBIDDEN',
  'card:delete': 'CARD_DELETE_FORBIDDEN',
  'card:delete:own': 'CARD_DELETE_FORBIDDEN',
  'card:like': 'CARD_LIKE_FORBIDDEN',
  'card:move': 'CARD_MOVE_FORBIDDEN',
  'comment:create': 'COMMENT_CREATE_FORBIDDEN',
  'comment:delete': 'COMMENT_DELETE_FORBIDDEN',
  'comment:delete:own': 'COMMENT_DELETE_FORBIDDEN',
  'role:set': 'ROLE_SET_FORBIDDEN',
  'timer:control': 'TIMER_CONTROL_FORBIDDEN',
  'icebreaker:renew': 'ICEBREAKER_RENEW_FORBIDDEN'
};
