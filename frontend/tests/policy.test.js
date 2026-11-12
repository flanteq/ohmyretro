import { describe, expect, it } from 'vitest';
import { can, assignableRoles } from '../src/lib/policy';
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
