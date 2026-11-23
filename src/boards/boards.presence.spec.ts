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
import { EventEmitter } from 'node:events';

const FIXTURE_IDS = {
  board: '00000000-0000-4000-8000-000000000001',
  one: '00000000-0000-4000-8000-000000000002',
  two: '00000000-0000-4000-8000-000000000003',
  user: '00000000-0000-4000-8000-000000000004',
} as const;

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
  let nativeBySocket: Map<string, EventEmitter>;
  const left = () =>
    events.filter((event) => event.event === 'event:client:left');

  beforeEach(() => {
    jest.useFakeTimers();
    secret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'presence-test-only';
    token = jwt.sign(
      { sub: FIXTURE_IDS.user, name: 'User', type: 'guest' },
      process.env.JWT_SECRET,
      { jwtid: 'session-a' },
    );
    sockets = new Map();
    events = [];
    nextId = 0;
    nativeBySocket = new Map();
    icebreakers = makeIcebreakers1();
    gateway = new BoardsGateway(
      stub({
        getBoardById: () => Promise.resolve({ id: FIXTURE_IDS.board }),
        roleGet: () => Promise.resolve('participant'),
        getBoardState: () =>
          Promise.resolve({
            board: { phase: 'created' },
            columns: [],
            cards: [],
            comments: [],
          }),
        getUsersByBoard: () => Promise.resolve([]),
        getUserLikesCount: () => Promise.resolve(0),
      }),
      stub({}),
      stub({}),
      stub({ get: () => Promise.resolve(null) }),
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
    const nativeEvents = new EventEmitter();
    const client = stub<FixtureSocket>({
      id: `socket-${++nextId}`,
      once: (event: string, listener: (...args: unknown[]) => void) =>
        nativeEvents.once(event, listener),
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
            ...unitHandle(FIXTURE_IDS.user),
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
      nativeEvents.emit('disconnecting', 'transport close');
      client.connected = false;
      sockets.delete(client.id);
      gateway.handleDisconnect(client);
      return client;
    });
    sockets.set(client.id, client);
    nativeBySocket.set(client.id, nativeEvents);
    gateway.handleConnection(client);
    return client;
  }
  async function join(boardId: string = FIXTURE_IDS.one, authToken = token) {
    const client = socket(authToken);
    expect(
      (
        await gateway.handleJoinBoard(
          {
            boardId,
            joinRequestId: randomUUID(),
            requestId: randomUUID(),
            admissionId: randomUUID(),
            boardProtocol: 'presentation-v2' as const,
            admissionMode: 'enter',
          },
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
      {
        boardId: FIXTURE_IDS.one,
        event: 'event:client:left',
        payload: { id: FIXTURE_IDS.user },
      },
    ]);
  });
  it('recognizes native client namespace leave and releases capacity immediately', async () => {
    const client = await join();
    expect(gateway.capacitySnapshot().used).toBe(1);
    nativeBySocket
      .get(client.id)!
      .emit('disconnecting', 'client namespace disconnect');
    client.disconnect();
    expect(gateway.capacitySnapshot().used).toBe(0);
    expect(left()).toHaveLength(1);
  });
  it('clears presence grace timers and never schedules new ones during shutdown', async () => {
    const client = await join();
    client.disconnect();
    expect(jest.getTimerCount()).toBe(1);
    gateway.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
    gateway.handleDisconnect(client);
    await jest.advanceTimersByTimeAsync(9000);
    expect(jest.getTimerCount()).toBe(0);
    expect(left()).toEqual([]);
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
    expect(gateway.getOnlineBoardsForUser(FIXTURE_IDS.user)).toEqual([
      FIXTURE_IDS.one,
    ]);
  });
  it('disconnects every board and tab of the logged-out session immediately and only once', async () => {
    const clients = [
      await join(),
      await join(),
      await join(FIXTURE_IDS.two),
      socket(),
    ];
    gateway.disconnectSession(FIXTURE_IDS.user, 'session-a');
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
    ).toEqual([FIXTURE_IDS.one, FIXTURE_IDS.two]);
    expect(gateway.getOnlineBoardsForUser(FIXTURE_IDS.user)).toEqual([]);
    gateway.disconnectSession(FIXTURE_IDS.user, 'session-a');
    await jest.advanceTimersByTimeAsync(9000);
    expect(left()).toHaveLength(2);
  });
  it('preserves presence and connections of another session of the same account', async () => {
    const otherToken = jwt.sign(
      { sub: FIXTURE_IDS.user, name: 'User', type: 'guest' },
      process.env.JWT_SECRET!,
      { jwtid: 'session-b' },
    );
    const first = await join();
    const other = await join(FIXTURE_IDS.one, otherToken);
    await join(FIXTURE_IDS.two);
    gateway.disconnectSession(FIXTURE_IDS.user, 'session-a');
    expect(socketSpies(first).disconnect).toHaveBeenCalledWith(true);
    expect(socketSpies(other).disconnect).not.toHaveBeenCalled();
    expect(left().map((event) => event.boardId)).toEqual([FIXTURE_IDS.two]);
    await jest.advanceTimersByTimeAsync(9000);
    expect(gateway.getOnlineBoardsForUser(FIXTURE_IDS.user)).toEqual([
      FIXTURE_IDS.one,
    ]);
    gateway.disconnectSession(FIXTURE_IDS.user, 'session-b');
    expect(left().map((event) => event.boardId)).toEqual([
      FIXTURE_IDS.two,
      FIXTURE_IDS.one,
    ]);
  });
  it('ends an already pending grace period when the session explicitly logs out', async () => {
    (await join()).disconnect();
    await jest.advanceTimersByTimeAsync(1000);
    gateway.disconnectSession(FIXTURE_IDS.user, 'session-a');
    expect(left()).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(9000);
    expect(left()).toHaveLength(1);
  });
  it('does not re-add a logged-out socket whose board join was awaiting data', async () => {
    const client = socket();
    const joining = gateway.handleJoinBoard(
      {
        boardId: FIXTURE_IDS.one,
        admissionId: randomUUID(),
        boardProtocol: 'presentation-v2' as const,
        admissionMode: 'enter',
        joinRequestId: randomUUID(),
        requestId: randomUUID(),
      },
      client,
    );
    gateway.disconnectSession(FIXTURE_IDS.user, 'session-a');
    await joining;
    expect(socketSpies(client).join).not.toHaveBeenCalled();
    expect(gateway.getOnlineBoardsForUser(FIXTURE_IDS.user)).toEqual([]);
    expect(events).toEqual([]);
  });
});
