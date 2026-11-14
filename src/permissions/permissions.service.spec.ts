import { stub } from '../../test/test-types';
import { PermissionService } from './permissions.service';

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
