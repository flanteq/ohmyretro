export type BoardRole = 'owner' | 'moderator' | 'participant' | 'readonly';

export type BoardAction =
  | 'board:delete'
  | 'board:manage'
  | 'board:manage:icebreaker'
  | 'board:manage:likes'
  | 'board:manage:phase'
  | 'board:manage:role'
  | 'board:manage:timer'
  | 'board:state:close'
  | 'board:state:reopen'
  | 'card:create'
  | 'card:edit'
  | 'card:edit:own'
  | 'card:delete:own'
  | 'card:delete'
  | 'card:like'
  | 'card:move'
  | 'card:group'
  | 'card:ungroup'
  | 'card:move:own'
  | 'card:group:own'
  | 'card:ungroup:own'
  | 'comment:create'
  | 'comment:delete:own'
  | 'comment:delete';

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

export const GLOBAL_POLICY: Partial<Record<BoardAction, BoardRole[]>> = {
  'card:move': ['owner', 'moderator'],
  'card:group': ['owner', 'moderator'],
  'card:ungroup': ['owner', 'moderator'],
  'board:delete': ['owner'],
  'board:manage': ['owner', 'moderator'],
  'board:manage:icebreaker': ['owner', 'moderator'],
  'board:manage:likes': ['owner', 'moderator'],
  'board:manage:phase': ['owner', 'moderator'],
  'board:manage:role': ['owner', 'moderator'],
  'board:state:close': ['owner'],
  'board:state:reopen': ['owner'],
};

export const BOARD_POLICY: Partial<Record<BoardRole, BoardAction[]>> = {
  owner: [
    'card:edit',
    'board:manage:timer',
    'card:create',
    'card:delete',
    'card:like',
    'card:move',
    'card:group',
    'card:ungroup',
    'comment:create',
    'comment:delete',
  ],
  moderator: [
    'card:edit',
    'board:manage:timer',
    'card:create',
    'card:delete',
    'card:like',
    'card:move',
    'card:group',
    'card:ungroup',
    'comment:create',
    'comment:delete',
  ],
  participant: [
    'card:edit:own',
    'card:create',
    'card:delete:own',
    'card:like',
    'card:move:own',
    'card:group:own',
    'card:ungroup:own',
    'comment:create',
    'comment:delete:own',
  ],
  readonly: ['card:like'],
};

export const PHASE_POLICY: Record<
  RetroPhase,
  Partial<Record<BoardAction, BoardRole[]>>
> = {
  created: {},
  brainstorm: {
    'card:edit': ['owner', 'moderator'],
    'card:edit:own': ['participant'],
    'board:manage:timer': ['owner', 'moderator'],
    'card:create': ['owner', 'moderator', 'participant'],
    'card:delete': ['owner', 'moderator'],
    'card:delete:own': ['participant'],
    'card:move': ['owner', 'moderator'],
    'card:move:own': ['participant'],
    'card:group': ['owner', 'moderator'],
    'card:group:own': ['participant'],
    'card:ungroup': ['owner', 'moderator'],
    'card:ungroup:own': ['participant'],
    'comment:create': ['owner', 'moderator', 'participant'],
    'comment:delete': ['owner', 'moderator'],
    'comment:delete:own': ['participant'],
  },
  voting: {
    'board:manage:timer': ['owner', 'moderator'],
    'card:delete': ['owner', 'moderator'],
    'card:like': ['owner', 'moderator', 'participant', 'readonly'],
    'comment:create': ['owner', 'moderator', 'participant'],
    'comment:delete': ['owner', 'moderator'],
    'comment:delete:own': ['participant'],
  },
  discussion: {
    'card:group': ['owner', 'moderator'],
    'card:ungroup': ['owner', 'moderator'],
    'card:edit': ['owner', 'moderator'],
    'card:edit:own': ['participant'],
    'board:manage:timer': ['owner', 'moderator'],
    'card:delete': ['owner', 'moderator'],
    'comment:create': ['owner', 'moderator', 'participant'],
    'comment:delete': ['owner', 'moderator'],
    'comment:delete:own': ['participant'],
  },
  closed: {},
};

export const ACTION_ERROR_CODES: Record<BoardAction, string> = {
  'board:delete': 'BOARD_DELETE_FORBIDDEN',
  'board:manage:icebreaker': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:likes': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:phase': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:role': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage:timer': 'BOARD_MANAGE_FORBIDDEN',
  'board:manage': 'BOARD_MANAGE_FORBIDDEN',
  'board:state:close': 'BOARD_CLOSE_FORBIDDEN',
  'board:state:reopen': 'BOARD_REOPEN_FORBIDDEN',
  'card:create': 'CARD_CREATE_FORBIDDEN',
  'card:edit': 'CARD_EDIT_FORBIDDEN',
  'card:edit:own': 'CARD_EDIT_FORBIDDEN',
  'card:delete': 'CARD_DELETE_FORBIDDEN',
  'card:delete:own': 'CARD_DELETE_FORBIDDEN',
  'card:like': 'CARD_LIKE_FORBIDDEN',
  'card:move': 'CARD_MOVE_FORBIDDEN',
  'card:move:own': 'CARD_MOVE_FORBIDDEN',
  'card:group': 'CARD_MOVE_FORBIDDEN',
  'card:group:own': 'CARD_MOVE_FORBIDDEN',
  'card:ungroup': 'CARD_MOVE_FORBIDDEN',
  'card:ungroup:own': 'CARD_MOVE_FORBIDDEN',
  'comment:create': 'COMMENT_CREATE_FORBIDDEN',
  'comment:delete': 'COMMENT_DELETE_FORBIDDEN',
  'comment:delete:own': 'COMMENT_DELETE_FORBIDDEN',
};

export function validatePolicies() {
  for (const phase of Object.keys(PHASE_POLICY) as RetroPhase[]) {
    const phaseConfig = PHASE_POLICY[phase];
    for (const actionKey of Object.keys(phaseConfig) as BoardAction[]) {
      const roles = phaseConfig[actionKey] || [];
      for (const role of roles) {
        const boardActions = BOARD_POLICY[role] || [];
        const hasAction = boardActions.includes(actionKey);
        if (!hasAction) {
          throw new Error(
            `[POLICY ERROR] Role "${role}" has action "${actionKey}" in phase "${phase}" but not in BOARD_POLICY`,
          );
        }
      }
    }
  }
  console.log('[POLICY] Validation successful');
}
