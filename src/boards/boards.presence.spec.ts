import {
  unitSessions,
  testSettings,
  testRates,
  unitHandle,
} from '../../test/auth-fixture';
import type { FixtureSocket } from '../../test/test-types';
import { gatewayInternals, socketSpies } from '../../test/test-types';
import { stub } from '../../test/test-types';
import { unitBoardRepository } from '../../test/r3-fixture';
import { randomUUID } from 'node:crypto';
import { BoardsGateway } from './boards.gateway';
import * as jwt from 'jsonwebtoken';

describe('Board presence during logout and connection loss', () => {
  let gateway: BoardsGateway;
  let sockets: Map<string, FixtureSocket>;
  let events: { boardId: string; event: string; payload: unknown }[];
  function makeIcebreakers1() {
    return {
      getOrCreate: jest.fn<Promise<unknown>, unknown[]>().mockResolvedValue([]),
      clear: jest.fn<Promise<unknown>, unknown[]>(),
    };
  }
  let icebreakers: ReturnType<typeof makeIcebreakers1>;
  let token: string;
  let secret: string | undefined;
  let nextId: number;
  const left = () =>
    events.filter((event) => event.event === 'event:client:left');

  beforeEach(() => {
    jest.useFakeTimers();
    secret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'presence-test-only';
    token = jwt.sign(
      { sub: 'user', name: 'User', type: 'guest' },
      process.env.JWT_SECRET,
      { jwtid: 'session-a' },
    );
    sockets = new Map();
    events = [];
    nextId = 0;
    icebreakers = makeIcebreakers1();
    gateway = new BoardsGateway(
      stub({
        getBoardById: () => Promise.resolve({ id: 'board' }),
        roleGet: () => Promise.resolve('participant'),
        getBoardState: () => Promise.resolve({ board: { phase: 'created' } }),
        getUsersByBoard: () => Promise.resolve([]),
        getUserLikesCount: () => Promise.resolve(0),
      }),
      stub({}),
      stub({}),
      stub({}),
      stub(unitBoardRepository(() => ({ phase: 'created' }))),
      stub({}),
      stub(icebreakers),

      unitSessions(),
      testSettings(),
      testRates(),
    );
    gatewayInternals(gateway).assertRequest = () => {};
    const coordinator = gatewayInternals(gateway).coordinator;
    const emit = coordinator.emit.bind(coordinator) as typeof coordinator.emit;
    jest
      .spyOn(coordinator, 'emit')
      .mockImplementation(
        (boardId: string, event: string, payload: unknown) => {
          events.push({ boardId, event, payload });
          emit(boardId, event, payload);
        },
      );
    gateway.server = stub({
      sockets: { sockets },
      to: (boardId: string) => ({
        emit: (event: string, payload: unknown) =>
          events.push({ boardId, event, payload }),
      }),
    });
  });
  afterEach(() => {
    gateway.onModuleDestroy();
    jest.clearAllTimers();
    jest.restoreAllMocks();
    jest.useRealTimers();
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
  });
  function socket(authToken = token) {
    const client = stub<FixtureSocket>({
      id: `socket-${++nextId}`,
      connected: true,
      data: {
        user: {
          ...(jwt.decode(authToken) as {
            sub: string;
            name: string;
            type: 'guest';
          }),
          avatarUrl: null,
          session: {
            ...unitHandle('user'),
            id: (jwt.decode(authToken) as { jti: string }).jti,
          },
        },
        authSession: (jwt.decode(authToken) as { jti: string }).jti,
      },
      handshake: { headers: { cookie: `token=${authToken}` } },
      join: jest.fn(),
      leave: jest.fn(),
      emit: jest.fn(),
      to: (boardId: string) => gateway.server.to(boardId),
    });
    client.disconnect = jest.fn(() => {
      client.connected = false;
      sockets.delete(client.id);
      gateway.handleDisconnect(client);
      return client;
    });
    sockets.set(client.id, client);
    gateway.handleConnection(client);
    return client;
  }
  async function join(boardId = 'one', authToken = token) {
    const client = socket(authToken);
    expect(
      (
        await gateway.handleJoinBoard(
          { boardId, joinRequestId: randomUUID(), requestId: randomUUID() },
          client,
        )
      ).ok,
    ).toBe(true);
    return client;
  }

  it('keeps the 8-second grace period for an ordinary disconnect', async () => {
    const client = await join();
    client.disconnect();
    await jest.advanceTimersByTimeAsync(7999);
    expect(left()).toEqual([]);
    await jest.advanceTimersByTimeAsync(1);
    expect(left()).toEqual([
      { boardId: 'one', event: 'event:client:left', payload: { id: 'user' } },
    ]);
  });
  it('keeps presence while another tab is connected or a connection recovers', async () => {
    const first = await join();
    const second = await join();
    first.disconnect();
    await jest.advanceTimersByTimeAsync(9000);
    expect(left()).toEqual([]);
    second.disconnect();
    await jest.advanceTimersByTimeAsync(4000);
    await join();
    await jest.advanceTimersByTimeAsync(9000);
    expect(left()).toEqual([]);
    expect(gateway.getOnlineBoardsForUser('user')).toEqual(['one']);
  });
  it('disconnects every board and tab of the logged-out session immediately and only once', async () => {
    const clients = [await join(), await join(), await join('two'), socket()];
    gateway.disconnectSession('user', 'session-a');
    for (const client of clients) {
      expect(socketSpies(client).disconnect).toHaveBeenCalledWith(true);
      expect(socketSpies(client).emit).toHaveBeenCalledWith('auth:logout', {
        sessionId: 'session-a',
        reason: 'logout',
      });
      expect(client.data.user).toBeUndefined();
    }
    expect(
      left()
        .map((event) => event.boardId)
        .sort(),
    ).toEqual(['one', 'two']);
    expect(gateway.getOnlineBoardsForUser('user')).toEqual([]);
    gateway.disconnectSession('user', 'session-a');
    await jest.advanceTimersByTimeAsync(9000);
    expect(left()).toHaveLength(2);
  });
  it('preserves presence and connections of another session of the same account', async () => {
    const otherToken = jwt.sign(
      { sub: 'user', name: 'User', type: 'guest' },
      process.env.JWT_SECRET!,
      { jwtid: 'session-b' },
    );
    const first = await join();
    const other = await join('one', otherToken);
    await join('two');
    gateway.disconnectSession('user', 'session-a');
    expect(socketSpies(first).disconnect).toHaveBeenCalledWith(true);
    expect(socketSpies(other).disconnect).not.toHaveBeenCalled();
    expect(left().map((event) => event.boardId)).toEqual(['two']);
    await jest.advanceTimersByTimeAsync(9000);
    expect(gateway.getOnlineBoardsForUser('user')).toEqual(['one']);
    gateway.disconnectSession('user', 'session-b');
    expect(left().map((event) => event.boardId)).toEqual(['two', 'one']);
  });
  it('ends an already pending grace period when the session explicitly logs out', async () => {
    (await join()).disconnect();
    await jest.advanceTimersByTimeAsync(1000);
    gateway.disconnectSession('user', 'session-a');
    expect(left()).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(9000);
    expect(left()).toHaveLength(1);
  });
  it('does not re-add a logged-out socket whose board join was awaiting data', async () => {
    const client = socket();
    const joining = gateway.handleJoinBoard(
      { boardId: 'one', joinRequestId: randomUUID(), requestId: randomUUID() },
      client,
    );
    gateway.disconnectSession('user', 'session-a');
    await joining;
    expect(socketSpies(client).join).not.toHaveBeenCalled();
    expect(gateway.getOnlineBoardsForUser('user')).toEqual([]);
    expect(events).toEqual([]);
  });
});
