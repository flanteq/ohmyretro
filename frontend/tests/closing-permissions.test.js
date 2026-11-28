import { describe, expect, it } from 'vitest';
import { can } from '../src/lib/policy';
import {
  BOARD_POLICY,
  GLOBAL_POLICY,
  PHASE_POLICY,
} from '../../src/boards/boards.policy';

const policies = {
  board: BOARD_POLICY,
  global: GLOBAL_POLICY,
  phase: PHASE_POLICY,
};

describe('manual close and reopen permissions', () => {
  it('offers moderators the same close permission as owners in every phase', () => {
    for (const phase of [
      'created',
      'brainstorm',
      'voting',
      'discussion',
      'closed',
    ])
      for (const role of ['owner', 'moderator', 'participant', 'readonly']) {
        expect(
          can(policies, role, phase, 'actor', 'board:state:close'),
          `${role}/${phase}/close`,
        ).toBe(['owner', 'moderator'].includes(role));
        expect(
          can(policies, role, phase, 'actor', 'board:state:reopen'),
          `${role}/${phase}/reopen`,
        ).toBe(role === 'owner');
      }
  });

  it('obeys received close and reopen policies instead of granting by role', () => {
    const restricted = {
      ...policies,
      global: {
        ...GLOBAL_POLICY,
        'board:state:close': ['owner'],
        'board:state:reopen': [],
      },
    };
    expect(
      can(restricted, 'moderator', 'discussion', 'actor', 'board:state:close'),
    ).toBe(false);
    expect(
      can(restricted, 'owner', 'closed', 'actor', 'board:state:reopen'),
    ).toBe(false);
  });
});
