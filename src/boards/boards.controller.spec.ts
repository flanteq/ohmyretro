import { BoardsController } from './boards.controller';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';

describe('BoardsController', () => {
  const body = {
    board_name: 'Retro',
    columns: ['0', '2'],
    column_names: ['Good', '', 'Next'],
  };
  const request = {
    auth: { isAuthenticated: true, user: { sub: 'owner' } },
  } as any;
  function setup() {
    const service = {
      createBoard: jest.fn().mockResolvedValue({ boardId: 'new' }),
    };
    return {
      service,
      controller: new BoardsController(
        service as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      ),
    };
  }
  it.each([
    { colors: ['blue'] },
    { colors: ['blue', 'coral', 'custom'] },
    { colors: 'blue' },
    { colors: null },
  ])(
    'rejects incomplete or unknown color presets: $colors',
    async ({ colors }) => {
      const { service, controller } = setup();
      await expect(
        controller.createBoard(request, {
          ...body,
          column_colors: colors,
        } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(service.createBoard).not.toHaveBeenCalled();
    },
  );
  it('keeps requests without colors compatible and passes selected presets by column slot', async () => {
    const { service, controller } = setup();
    await controller.createBoard(request, body);
    expect(service.createBoard).toHaveBeenLastCalledWith(
      request.auth.user,
      expect.objectContaining({ column_colors: undefined }),
    );
    await controller.createBoard(request, {
      ...body,
      column_colors: ['amber', 'coral', 'mint'],
    });
    expect(service.createBoard).toHaveBeenLastCalledWith(
      request.auth.user,
      expect.objectContaining({ column_colors: ['amber', 'coral', 'mint'] }),
    );
  });
  it('rejects anonymous board creation before touching services', async () => {
    const service = { createBoard: jest.fn() };
    const controller = new BoardsController(
      service as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    await expect(
      controller.createBoard({} as any, {} as any),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.createBoard).not.toHaveBeenCalled();
  });
});
