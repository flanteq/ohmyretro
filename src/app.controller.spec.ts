import { FrontendController } from './frontend/frontend.controller';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';

describe('SPA board metadata API', () => {
  const user = {
    auth: { isAuthenticated: true, user: { sub: 'user' } },
  } as any;
  it('requires authentication', async () => {
    const controller = new FrontendController({} as any);
    await expect(controller.board('board', {} as any)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
  it('returns access requirements without the private board state', async () => {
    const controller = new FrontendController({
      getBoardById: jest
        .fn()
        .mockResolvedValue({ id: 'board', name: 'Private', phase: 'voting' }),
      roleGet: jest.fn().mockResolvedValue(null),
    } as any);
    expect(await controller.board('board', user)).toEqual({
      board: { id: 'board', name: 'Private' },
      needsAccess: true,
    });
  });
  it('handles a missing board', async () => {
    const controller = new FrontendController({
      getBoardById: jest.fn().mockResolvedValue(null),
    } as any);
    await expect(controller.board('missing', user)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
