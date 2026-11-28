import { describe, expect, it } from 'vitest';
import { can, assignableRoles } from '../src/lib/policy';
import {
  BOARD_POLICY,
  PHASE_POLICY,
  GLOBAL_POLICY,
} from '../../src/boards/boards.policy';
const policies = {
  global: { 'board:manage:role': ['owner', 'moderator'] },
  board: { participant: ['card:create', 'comment:delete:own'], readonly: [] },
  phase: {
    brainstorm: {
      'card:create': ['participant'],
      'comment:delete:own': ['participant'],
    },
    closed: {},
  },
};
describe('permissions', () => {
  it('does not allow comments on a physical child projected without its hidden parent', () => {
    expect(
      can(
        { global: { 'comment:create': ['owner'] } },
        'owner',
        'brainstorm',
        'u',
        'comment:create',
        { parent: null, groupedChild: true, author: 'u' },
      ),
    ).toBe(false);
  });
  it('denies a missing role and unknown actions', () => {
    expect(can(policies, null, 'brainstorm', 'u', 'card:create')).toBe(false);
    expect(can(policies, 'participant', 'brainstorm', 'u', 'unknown')).toBe(
      false,
    );
  });
  it('requires both role and phase permissions', () => {
    expect(can(policies, 'participant', 'brainstorm', 'u', 'card:create')).toBe(
      true,
    );
    expect(can(policies, 'participant', 'closed', 'u', 'card:create')).toBe(
      false,
    );
    expect(can(policies, 'readonly', 'brainstorm', 'u', 'card:create')).toBe(
      false,
    );
  });
  it('distinguishes own and foreign comments', () => {
    expect(
      can(policies, 'participant', 'brainstorm', 'u', 'comment:delete', {
        author: 'u',
      }),
    ).toBe(true);
    expect(
      can(policies, 'participant', 'brainstorm', 'u', 'comment:delete', {
        author: 'other',
      }),
    ).toBe(false);
  });
  it('does not offer self-promotion, ownership or management of peers', () => {
    expect(
      assignableRoles('moderator', 'participant', 'actor', 'target'),
    ).toEqual(['participant', 'readonly']);
    expect(assignableRoles('owner', 'participant', 'actor', 'target')).toEqual([
      'moderator',
      'participant',
      'readonly',
    ]);
    expect(
      assignableRoles('moderator', 'moderator', 'actor', 'target'),
    ).toEqual([]);
    expect(assignableRoles('owner', 'owner', 'actor', 'actor')).toEqual([]);
    expect(
      assignableRoles('participant', 'readonly', 'actor', 'target'),
    ).toEqual([]);
  });
});

it('uses G2 source-author placement independently of the discussion edit ban and readonly voting rights', () => {
  const current = {
    board: BOARD_POLICY,
    phase: PHASE_POLICY,
    global: GLOBAL_POLICY,
  };
  for (const role of ['owner', 'moderator', 'participant', 'readonly'])
    for (const phase of [
      'created',
      'brainstorm',
      'voting',
      'discussion',
      'closed',
    ])
      for (const author of ['u', 'foreign']) {
        const permitted =
          phase !== 'closed' &&
          (['owner', 'moderator'].includes(role) ||
            (role === 'participant' &&
              phase === 'brainstorm' &&
              author === 'u'));
        for (const action of ['card:group', 'card:ungroup', 'card:move'])
          expect(
            can(current, role, phase, 'u', action, { id: 'source', author }),
            `${role}/${phase}/${author}/${action}`,
          ).toBe(permitted);
      }
  expect(can(current, 'participant', 'brainstorm', 'u', 'card:group')).toBe(
    false,
  );
  expect(
    can(current, 'participant', 'brainstorm', 'u', 'card:edit', {
      author: 'u',
    }),
  ).toBe(true);
  expect(
    can(current, 'participant', 'brainstorm', 'u', 'card:edit', {
      author: 'other',
    }),
  ).toBe(false);
  expect(
    can(current, 'participant', 'discussion', 'u', 'card:edit', {
      author: 'u',
    }),
  ).toBe(false);
  expect(
    can(current, 'participant', 'discussion', 'u', 'card:edit', {
      author: 'other',
    }),
  ).toBe(false);
  expect(can(current, 'readonly', 'voting', 'u', 'card:like')).toBe(true);
});

describe('closed board content', () => {
  const roles = ['owner', 'moderator', 'participant', 'readonly'];
  const actions = [
    'card:create',
    'card:edit',
    'card:delete',
    'card:like',
    'card:move',
    'card:group',
    'card:ungroup',
    'comment:create',
    'comment:delete',
  ];
  const current = {
    global: GLOBAL_POLICY,
    board: BOARD_POLICY,
    phase: PHASE_POLICY,
  };

  it('denies content writes for every role and author, including legacy global grants', () => {
    const permissive = {
      ...current,
      global: {
        ...current.global,
        ...Object.fromEntries(actions.map((action) => [action, roles])),
      },
    };
    for (const policies of [current, permissive])
      for (const role of roles)
        for (const author of ['u', 'foreign'])
          for (const action of actions)
            expect(
              can(policies, role, 'closed', 'u', action, { author }),
              `${role}/${author}/${action}`,
            ).toBe(false);
  });

  it('preserves phase-independent board management and owner reopen/delete rights', () => {
    for (const role of roles)
      for (const action of [
        'board:manage',
        'board:manage:role',
        'board:state:reopen',
        'board:delete',
      ])
        expect(can(current, role, 'closed', 'u', action)).toBe(
          GLOBAL_POLICY[action]?.includes(role) || false,
        );
  });

  it('allows the same existing placement permissions again after reopening', () => {
    for (const role of ['owner', 'moderator', 'participant'])
      for (const action of ['card:move', 'card:group', 'card:ungroup']) {
        const ownCard = { author: 'u' };
        expect(can(current, role, 'closed', 'u', action, ownCard)).toBe(false);
        expect(can(current, role, 'brainstorm', 'u', action, ownCard)).toBe(
          true,
        );
      }
  });
});
