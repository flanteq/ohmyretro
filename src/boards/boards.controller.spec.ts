import { unitSessions, testRates } from '../../test/auth-fixture';
import { stub } from '../../test/test-types';
import { commandIntent } from '../../test/r3-fixture';
import { BoardsController } from './boards.controller';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';

describe('BoardsController', () => {
  const body = {
    ...commandIntent(),
    board_name: 'Retro',
    columns: ['0', '2'],
    column_names: ['Good', '', 'Next'],
  };
  const request = {
    auth: { isAuthenticated: true, user: { sub: 'owner' } },
  };
  function setup() {
    const service = {
      createBoard: jest.fn().mockResolvedValue({ boardId: 'new' }),
    };
    return {
      service,
      controller: new BoardsController(
        stub(service),
        stub({}),
        stub({}),
        stub({}),
        stub({}),

        unitSessions(),
        testRates(),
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
        controller.createBoard(
          stub(request),
          stub({
            ...body,
            column_colors: colors,
          }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(service.createBoard).not.toHaveBeenCalled();
    },
  );
  it('keeps requests without colors compatible and passes selected presets by column slot', async () => {
    const { service, controller } = setup();
    await controller.createBoard(stub(request), body);
    expect(service.createBoard).toHaveBeenLastCalledWith(
      request.auth.user,
      expect.objectContaining({ column_colors: undefined }),
      expect.objectContaining({ commandId: body.commandId }),
    );
    await controller.createBoard(stub(request), {
      ...body,
      column_colors: ['amber', 'coral', 'mint'],
    });
    expect(service.createBoard).toHaveBeenLastCalledWith(
      request.auth.user,
      expect.objectContaining({ column_colors: ['amber', 'coral', 'mint'] }),
      expect.objectContaining({ commandId: body.commandId }),
    );
  });
  it('rejects anonymous board creation before touching services', async () => {
    const service = { createBoard: jest.fn() };
    const controller = new BoardsController(
      stub(service),
      stub({}),
      stub({}),
      stub({}),
      stub({}),

      unitSessions(),
      testRates(),
    );
    await expect(
      controller.createBoard(stub({}), stub({})),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.createBoard).not.toHaveBeenCalled();
  });
});
