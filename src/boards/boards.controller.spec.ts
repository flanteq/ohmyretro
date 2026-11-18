import { unitSessions, testRates } from '../../test/auth-fixture';
import { stub } from '../../test/test-types';
import { commandIntent } from '../../test/r3-fixture';
import { BoardsController } from './boards.controller';
import { UnauthorizedException } from '@nestjs/common';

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
  it('adds a capacity snapshot only after the authorized paginated list read', async () => {
    const columns = [{ role: 'owner', boards: [] }];
    const service = {
      getBoardsByUser: jest.fn().mockResolvedValue({ columns }),
    };
    const capacity = {
      used: 1,
      max: 30,
      free: 29,
      perBoardMax: 50,
      asOf: 1000,
    };
    const gateway = { capacitySnapshot: jest.fn(() => capacity) };
    const controller = new BoardsController(
      stub(service),
      stub(gateway),
      stub({}),
      stub({}),
      stub({}),
      unitSessions(),
      testRates(),
    );
    expect(await controller.getMyBoards(stub(request), '2', '3')).toEqual({
      columns,
      capacity,
    });
    expect(service.getBoardsByUser).toHaveBeenCalledWith(
      request.auth.user,
      '2',
      '3',
      expect.anything(),
      undefined,
    );
    expect(gateway.capacitySnapshot).toHaveBeenCalledTimes(1);
    await expect(controller.getMyBoards(stub({}))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(gateway.capacitySnapshot).toHaveBeenCalledTimes(1);
  });
});
