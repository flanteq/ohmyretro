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
      {},
      undefined,
    );
    expect(gateway.capacitySnapshot).toHaveBeenCalledTimes(1);
    await expect(controller.getMyBoards(stub({}))).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(gateway.capacitySnapshot).toHaveBeenCalledTimes(1);
  });
  it('passes the validated unified view to the authorized list read', async () => {
    const columns = [
      { id: 'all', boards: [], pagination: { total: 0, pages: 1, page: 1 } },
    ];
    const service = {
      getBoardsByUser: jest.fn().mockResolvedValue({ columns }),
    };
    const gateway = { capacitySnapshot: jest.fn(() => ({ free: 30 })) };
    const controller = new BoardsController(
      stub(service),
      stub(gateway),
      stub({}),
      stub({}),
      stub({}),
      unitSessions(),
      testRates(),
    );
    expect(
      await controller.getMyBoards(
        stub(request),
        undefined,
        undefined,
        'open',
        {
          view: 'all',
          page: '2',
          role: 'readonly',
          phase: 'open',
          sort: 'oldest',
        },
      ),
    ).toEqual({ columns, capacity: { free: 30 } });
    expect(service.getBoardsByUser).toHaveBeenCalledWith(
      request.auth.user,
      undefined,
      undefined,
      expect.anything(),
      'open',
      { view: 'all', page: 2, role: 'readonly', phase: 'open', sort: 'oldest' },
      undefined,
    );
    service.getBoardsByUser.mockClear();
    for (const query of [
      { view: 'owner' },
      { view: 'all', role: 'admin' },
      { view: 'all', page: ['1', '2'] },
      { view: 'all', sort: 'asc' },
      { sort: ['oldest', 'newest'] },
      { phase: 'OPEN' },
    ])
      await expect(
        controller.getMyBoards(
          stub(request),
          undefined,
          undefined,
          undefined,
          query,
        ),
      ).rejects.toThrow('VALIDATION_ERROR');
    expect(service.getBoardsByUser).not.toHaveBeenCalled();
    expect(gateway.capacitySnapshot).toHaveBeenCalledTimes(1);
  });
  it('forwards one validated device zone only after authentication and rejects invalid headers before a list read', async () => {
    const service = {
      getBoardsByUser: jest.fn().mockResolvedValue({
        columns: [],
        effectiveTimeZone: 'Europe/Berlin',
        preferencesRevision: '2',
      }),
    };
    const gateway = { capacitySnapshot: jest.fn(() => ({ free: 30 })) };
    const sessions = unitSessions();
    const read = jest.spyOn(sessions, 'read');
    const controller = new BoardsController(
      stub(service),
      stub(gateway),
      stub({}),
      stub({}),
      stub({}),
      sessions,
      testRates(),
    );
    const header = {
      headers: { 'x-client-time-zone': 'Europe/Berlin' },
      rawHeaders: ['X-Client-Time-Zone', 'Europe/Berlin'],
    };
    expect(
      await controller.getMyBoards(stub({ ...request, ...header })),
    ).toEqual({
      columns: [],
      effectiveTimeZone: 'Europe/Berlin',
      preferencesRevision: '2',
      capacity: { free: 30 },
    });
    expect(service.getBoardsByUser).toHaveBeenCalledWith(
      request.auth.user,
      undefined,
      undefined,
      expect.anything(),
      undefined,
      {},
      'Europe/Berlin',
    );
    for (const invalid of [
      {
        headers: { 'x-client-time-zone': '+03:00' },
        rawHeaders: ['X-Client-Time-Zone', '+03:00'],
      },
      {
        headers: { 'x-client-time-zone': ['UTC', 'UTC'] },
        rawHeaders: ['X-Client-Time-Zone', 'UTC'],
      },
      {
        headers: { 'x-client-time-zone': 'UTC' },
        rawHeaders: ['X-Client-Time-Zone', 'UTC', 'x-client-time-zone', 'UTC'],
      },
    ]) {
      await expect(
        controller.getMyBoards(stub({ ...request, ...invalid })),
      ).rejects.toThrow('VALIDATION_ERROR');
    }
    await expect(
      controller.getMyBoards(
        stub({ ...header, auth: { isAuthenticated: false, user: null } }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(read).toHaveBeenCalledTimes(1);
    expect(service.getBoardsByUser).toHaveBeenCalledTimes(1);
    expect(gateway.capacitySnapshot).toHaveBeenCalledTimes(1);
  });
});
