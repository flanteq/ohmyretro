import { unitSessions } from '../test/auth-fixture';
import { stub } from '../test/test-types';
import { FrontendController } from './frontend/frontend.controller';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';

describe('SPA board metadata API', () => {
  const user = {
    auth: { isAuthenticated: true, user: { sub: 'user' } },
  };
  it('requires authentication', async () => {
    const controller = new FrontendController(stub({}), unitSessions());
    await expect(controller.board('board', stub({}))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
  it('returns access requirements without the private board state', async () => {
    const controller = new FrontendController(
      stub({
        getBoardById: jest
          .fn()
          .mockResolvedValue({ id: 'board', name: 'Private', phase: 'voting' }),
        roleGet: jest.fn().mockResolvedValue(null),
      }),

      unitSessions(),
    );
    expect(await controller.board('board', stub(user))).toEqual({
      board: { id: 'board', name: 'Private' },
      needsAccess: true,
    });
  });
  it('handles a missing board', async () => {
    const controller = new FrontendController(
      stub({
        getBoardById: jest.fn().mockResolvedValue(null),
      }),

      unitSessions(),
    );
    await expect(
      controller.board('missing', stub(user)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
