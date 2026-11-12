import { BoardsGateway } from './boards.gateway';
import * as jwt from 'jsonwebtoken';

describe('Board presence during logout and connection loss', () => {
  let gateway: BoardsGateway;
  let sockets: Map<string, any>;
  let events: { boardId: string; event: string; payload: any }[];
  let icebreakers: any;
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
    icebreakers = {
      getOrCreate: jest.fn().mockResolvedValue([]),
      clear: jest.fn(),
    };
    gateway = new BoardsGateway(
      {
        getBoardById: async () => ({ id: 'board' }),
        roleGet: async () => 'participant',
        getBoardState: async () => ({}),
        getUsersByBoard: async () => [],
        getUserLikesCount: async () => 0,
      } as any,
      {} as any,
      {} as any,
      {} as any,
      { getBoardRoles: async () => [] } as any,
      {} as any,
      icebreakers,
    );
    gateway.server = {
      sockets: { sockets },
      to: (boardId: string) => ({
        emit: (event: string, payload: any) =>
          events.push({ boardId, event, payload }),
      }),
    } as any;
  });
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    if (secret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = secret;
  });
  function socket(authToken = token) {
    const client: any = {
      id: `socket-${++nextId}`,
      connected: true,
      data: {},
      handshake: { headers: { cookie: `token=${authToken}` } },
      join: jest.fn(),
      emit: jest.fn(),
      to: (boardId: string) => gateway.server.to(boardId),
    };
    client.disconnect = jest.fn(() => {
      client.connected = false;
      sockets.delete(client.id);
      gateway.handleDisconnect(client);
    });
    sockets.set(client.id, client);
    gateway.handleConnection(client);
    return client;
  }
  async function join(boardId = 'one', authToken = token) {
    const client = socket(authToken);
    await gateway.handleJoinBoard(boardId, client);
    return client;
  }

  it('keeps the 8-second grace period for an ordinary disconnect', async () => {
    const client = await join();
    client.disconnect();
    jest.advanceTimersByTime(7999);
    expect(left()).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(left()).toEqual([
      { boardId: 'one', event: 'event:client:left', payload: { id: 'user' } },
    ]);
  });
  it('keeps presence while another tab is connected or a connection recovers', async () => {
    const first = await join();
    const second = await join();
    first.disconnect();
    jest.advanceTimersByTime(9000);
    expect(left()).toEqual([]);
    second.disconnect();
    jest.advanceTimersByTime(4000);
    await join();
    jest.advanceTimersByTime(9000);
    expect(left()).toEqual([]);
    expect(gateway.getOnlineBoardsForUser('user')).toEqual(['one']);
  });
  it('disconnects every board and tab of the logged-out session immediately and only once', async () => {
    const clients = [await join(), await join(), await join('two'), socket()];
    gateway.disconnectSession('user', token);
    for (const client of clients) {
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.emit).toHaveBeenCalledWith('auth:logout');
      expect(client.data.user).toBeUndefined();
    }
    expect(
      left()
        .map((event) => event.boardId)
        .sort(),
    ).toEqual(['one', 'two']);
    expect(gateway.getOnlineBoardsForUser('user')).toEqual([]);
    gateway.disconnectSession('user', token);
    jest.advanceTimersByTime(9000);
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
    gateway.disconnectSession('user', token);
    expect(first.disconnect).toHaveBeenCalledWith(true);
    expect(other.disconnect).not.toHaveBeenCalled();
    expect(left().map((event) => event.boardId)).toEqual(['two']);
    jest.advanceTimersByTime(9000);
    expect(gateway.getOnlineBoardsForUser('user')).toEqual(['one']);
    gateway.disconnectSession('user', otherToken);
    expect(left().map((event) => event.boardId)).toEqual(['two', 'one']);
  });
  it('ends an already pending grace period when the session explicitly logs out', async () => {
    (await join()).disconnect();
    jest.advanceTimersByTime(1000);
    gateway.disconnectSession('user', token);
    expect(left()).toHaveLength(1);
    jest.advanceTimersByTime(9000);
    expect(left()).toHaveLength(1);
  });
  it('does not re-add a logged-out socket whose board join was awaiting data', async () => {
    const client = socket();
    const joining = gateway.handleJoinBoard('one', client);
    gateway.disconnectSession('user', token);
    await joining;
    expect(client.join).not.toHaveBeenCalled();
    expect(gateway.getOnlineBoardsForUser('user')).toEqual([]);
    expect(events).toEqual([]);
  });
});
