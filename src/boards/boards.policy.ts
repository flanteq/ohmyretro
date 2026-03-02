export type BoardRole =
  | 'owner'
  | 'moderator'
  | 'participant'
  | 'readonly';

export type BoardAction =
  | 'board:delete'
  | 'board:close'
  | 'board:manage'
  | 'board:manage:timer'
  | 'board:manage:likes'
  | 'board:manage:role'
  | 'board:manage:icebreaker'
  | 'board:manage:phase'
  | 'board:reopen'
  | 'card:create'
  | 'card:delete'
  | 'card:delete:own'
  | 'card:like'
  | 'card:move'
  | 'comment:create'
  | 'comment:delete'
  | 'comment:delete:own'

export type RetroPhase =
  | 'created'
  | 'brainstorm'
  | 'voting'
  | 'discussion'
  | 'closed';

export const PHASE_TRANSITIONS: Record<RetroPhase, RetroPhase[]> = {
  created: ['brainstorm'],
  brainstorm: ['voting', 'discussion', 'closed'],
  voting: ['brainstorm', 'discussion', 'closed'],
  discussion: ['brainstorm', 'voting', 'closed'],
  closed: [],
};

export const PHASE_BYPASS_ROLES: BoardRole[] = ['owner', 'moderator'];
export const BOARD_POLICY: Record<BoardRole, BoardAction[]> = {
  owner: [
    'board:delete',
    'board:close',
    'board:reopen',
    'board:manage',
    'board:manage:timer',
    'board:manage:likes',
    'board:manage:role',
    'board:manage:icebreaker',
    'board:manage:phase',
    'card:create',
    'card:delete',
    'card:like',
    'card:move',
    'comment:create',
    'comment:delete',
  ],
  moderator: [
    'board:manage',
    'board:manage:timer',
    'board:manage:likes',
    'board:manage:role',
    'board:manage:icebreaker',
    'board:manage:phase',
    'card:create',
    'card:delete',
    'card:like',
    'card:move',
    'comment:create',
    'comment:delete',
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

export const PHASE_POLICY: Record<RetroPhase, BoardAction[]> = {
  created: [
    // No actions allowed
  ],

  brainstorm: [
    'card:create',
    'card:delete:own',
    'card:move',
    'comment:create',
    'comment:delete:own',
  ],

  voting: [
    'card:like',
  ],

  discussion: [
    'comment:create',
    'comment:delete:own',
  ],

  closed: [
    'board:manage:role',
    // Immutable
  ],
};

export const ACTION_ERROR_CODES: Record<BoardAction, string> = {
  'board:delete': 'BOARD_DELETE_FORBIDDEN',
  'board:close': 'BOARD_CLOSE_FORBIDDEN',
  'board:reopen': 'BOARD_REOPEN_FORBIDDEN',
  'board:manage': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:timer': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:likes': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:role': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:icebreaker': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:phase': 'BOARD_MANAGE_FORBIDDEN',
  'card:create': 'CARD_CREATE_FORBIDDEN',
  'card:delete': 'CARD_DELETE_FORBIDDEN',
  'card:delete:own': 'CARD_DELETE_FORBIDDEN',
  'card:like': 'CARD_LIKE_FORBIDDEN',
  'card:move': 'CARD_MOVE_FORBIDDEN',
  'comment:create': 'COMMENT_CREATE_FORBIDDEN',
  'comment:delete': 'COMMENT_DELETE_FORBIDDEN',
  'comment:delete:own': 'COMMENT_DELETE_FORBIDDEN'
};
