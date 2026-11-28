import { stub } from '../../test/test-types';
import { PermissionService } from './permissions.service';
import {
  GLOBAL_POLICY,
  type BoardAction,
  type BoardRole,
  type RetroPhase,
} from '../boards/boards.policy';

describe('Manual board close and reopen policy', () => {
  const service = new PermissionService(stub({}));
  const phases: RetroPhase[] = [
    'created',
    'brainstorm',
    'voting',
    'discussion',
    'closed',
  ];

  it.each<BoardRole>(['owner', 'moderator', 'participant', 'readonly'])(
    'checks close and owner-only reopen for %s in every phase',
    (role) => {
      for (const phase of phases) {
        const close = () =>
          service.assertContext(
            { sub: 'actor' },
            { phase },
            role,
            'board:state:close',
          );
        const reopen = () =>
          service.assertContext(
            { sub: 'actor' },
            { phase },
            role,
            'board:state:reopen',
          );
        if (role === 'owner' || role === 'moderator')
          expect(close).not.toThrow();
        else expect(close).toThrow('BOARD_CLOSE_FORBIDDEN');
        if (role === 'owner') expect(reopen).not.toThrow();
        else expect(reopen).toThrow('BOARD_REOPEN_FORBIDDEN');
      }
    },
  );
});

describe('Comment permissions across retro phases', () => {
  let phase: string;
  let role: string;
  let service: PermissionService;
  const user = {
    sub: 'participant',
    name: 'Participant',
    type: 'guest',
  } as const;

  beforeEach(() => {
    phase = 'voting';
    role = 'participant';
    service = new PermissionService(
      stub({
        getBoardById: () => Promise.resolve({ phase }),
        roleGet: () => Promise.resolve(role),
      }),
    );
  });

  it.each(['brainstorm', 'voting', 'discussion'])(
    'allows comments and own deletion during %s, while protecting other authors',
    async (activePhase) => {
      phase = activePhase;
      await expect(
        service.assertCan(user, 'board', 'comment:create'),
      ).resolves.toBeUndefined();
      await expect(
        service.assertCan(user, 'board', 'comment:delete', {
          author: user.sub,
        }),
      ).resolves.toBeUndefined();
      await expect(
        service.assertCan(user, 'board', 'comment:delete', { author: 'other' }),
      ).rejects.toThrow('COMMENT_DELETE_FORBIDDEN');
      role = 'readonly';
      await expect(
        service.assertCan(user, 'board', 'comment:create'),
      ).rejects.toThrow('COMMENT_CREATE_FORBIDDEN');
    },
  );

  it.each(['created', 'closed'])(
    'does not allow comment writes during %s',
    async (inactivePhase) => {
      phase = inactivePhase;
      for (const actorRole of ['owner', 'moderator', 'participant']) {
        role = actorRole;
        await expect(
          service.assertCan(user, 'board', 'comment:create'),
        ).rejects.toThrow('ACTION_NOT_ALLOWED_IN_PHASE');
        await expect(
          service.assertCan(user, 'board', 'comment:delete', {
            author: user.sub,
          }),
        ).rejects.toThrow('ACTION_NOT_ALLOWED_IN_PHASE');
      }
    },
  );
});

describe('Closed board content policy', () => {
  const service = new PermissionService(stub({}));
  const user = { sub: 'owner' };
  const contentActions: BoardAction[] = [
    'card:create',
    'card:edit',
    'card:edit:own',
    'card:delete',
    'card:delete:own',
    'card:like',
    'card:move',
    'card:move:own',
    'card:group',
    'card:group:own',
    'card:ungroup',
    'card:ungroup:own',
    'comment:create',
    'comment:delete',
    'comment:delete:own',
  ];

  it.each<BoardRole>(['owner', 'moderator', 'participant', 'readonly'])(
    'rejects all content actions for %s before the global/own-author policy',
    (role) => {
      for (const action of contentActions)
        for (const author of [user.sub, 'another'])
          expect(() =>
            service.assertContext(user, { phase: 'closed' }, role, action, {
              author,
            }),
          ).toThrow('ACTION_NOT_ALLOWED_IN_PHASE');
    },
  );

  it('keeps board existence and access checks ahead of the closed guard', () => {
    expect(() =>
      service.assertContext(user, null, 'owner', 'card:move'),
    ).toThrow('BOARD_NOT_FOUND');
    expect(() =>
      service.assertContext(user, { phase: 'closed' }, null, 'card:move'),
    ).toThrow('ACCESS_DENIED');
  });

  it('preserves globally permitted board management, reopen and deletion in closed', () => {
    for (const action of Object.keys(GLOBAL_POLICY) as BoardAction[]) {
      if (action.startsWith('card:')) continue;
      for (const role of GLOBAL_POLICY[action]!)
        expect(() =>
          service.assertContext(user, { phase: 'closed' }, role, action),
        ).not.toThrow();
    }
  });

  it.each(['created', 'brainstorm', 'voting', 'discussion'] as const)(
    'preserves global move/group/ungroup permission in %s',
    (phase) => {
      for (const role of ['owner', 'moderator'] as const)
        for (const action of [
          'card:move',
          'card:group',
          'card:ungroup',
        ] as const)
          expect(() =>
            service.assertContext(user, { phase }, role, action),
          ).not.toThrow();
    },
  );
});
