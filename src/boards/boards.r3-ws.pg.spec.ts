import { registeredToken } from '../../test/auth-fixture';
import { AuthContextMiddleware } from '../auth/auth.middleware';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { RateLimiter } from '../auth/rate-limiter';
import cookieParser from 'cookie-parser';
import { BoardsService } from './boards.service';
import type { INestApplication } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.context';
import { gatewayInternals, FixtureBoard } from '../../test/test-types';
import type {
  TestCommandAck,
  TestEvents,
  TestFrame,
} from '../../test/wire-types';
import { Global, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { io, Socket } from 'socket.io-client';
import { BoardsModule } from './boards.module';
import { BoardsGateway } from './boards.gateway';
import { BoardCoordinator } from './board-coordinator';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';

r3Describe('R3 real subscription lifecycle and HTTP/WS', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    app: INestApplication,
    base: string,
    gateway: BoardsGateway;
  let owner: AuthUser,
    board: FixtureBoard,
    clients: Socket[] = [];
  const bindings = new Map<Socket, string>();
  const secret = 'r3-network-test-only';
  let oldSecret: string | undefined;
  const token = registeredToken;
  const command = (
    socket: Socket,
    name: string,
    data: Record<string, unknown> = {},
  ) =>
    new Promise<TestCommandAck>((resolve, reject) => {
      socket.timeout(5000).emit(
        name,
        {
          boardId: board.id,
          ...(name === 'board:join'
            ? {
                boardProtocol: 'presentation-v2',
                admissionId: randomUUID(),
                admissionMode: 'enter',
              }
            : {}),
          joinRequestId: bindings.get(socket),
          ...commandIntent(),
          ...data,
        },
        (err: Error | null, result: TestCommandAck) =>
          err ? reject(err) : resolve(result),
      );
    });
  const request = (socket: Socket) => ({
    boardId: board.id,
    joinRequestId: bindings.get(socket),
    requestId: randomUUID(),
  });
  function once<K extends keyof TestEvents>(socket: Socket, event: K) {
    return new Promise<TestEvents[K]>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Missing ${event}`)),
        5000,
      );
      socket.once(String(event), (value: TestEvents[K]) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  }
  async function connect(actor = owner, id = board.id) {
    const socket = io(base, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
      auth: { sessionId: actor.session!.id },
      extraHeaders: {
        Cookie: `token=${token(actor)}`,
        'X-Session-Id': actor.session!.id,
        Origin: 'http://localhost:3000',
      },
    });
    clients.push(socket);
    bindings.set(socket, randomUUID());
    const online = once(socket, 'connect');
    socket.connect();
    await online;
    const state = once(socket, 'board:state');
    const ack = command(socket, 'board:join', {
      boardId: id,
      requestId: randomUUID(),
    });
    const snapshot = await state;
    expect((await ack).ok).toBe(true);
    return { socket, snapshot };
  }
  beforeAll(async () => {
    oldSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    f = await r3Fixture();
    @Global()
    @Module({
      providers: [{ provide: 'PG_POOL', useValue: f.pool }],
      exports: ['PG_POOL'],
    })
    class TestDb {}
    const module = await Test.createTestingModule({
      imports: [TestDb, BoardsModule],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(cookieParser());
    const middleware = new AuthContextMiddleware(
      app.get(SessionService),
      app.get(SecuritySettings),
      app.get(RateLimiter),
    );
    app.use(middleware.use.bind(middleware));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    gateway = app.get(BoardsGateway);
  }, 30000);
  beforeEach(async () => {
    await f.pool.query<Record<string, unknown>>(
      'DELETE FROM board_command_receipts',
    );
    await f.pool.query<Record<string, unknown>>('DELETE FROM boards');
    await f.pool.query<Record<string, unknown>>(
      'DELETE FROM auth_sessions; DELETE FROM users',
    );
    owner = await f.user();
    board = await f.board(owner);
  });
  afterEach(async () => {
    clients.forEach((socket) => socket.disconnect());
    clients = [];
    bindings.clear();
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const present of gatewayInternals(gateway).boardClients.values())
      if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
    gatewayInternals(gateway).boardClients.clear();
    app.get<BoardCoordinator>(BoardCoordinator).edits.destroy();
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await app?.close();
    await f?.close();
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  });
  it('joins snapshot and detects stale progress before quiet same-binding sync', async () => {
    const { socket, snapshot } = await connect();
    const frames: TestFrame[] = [];
    socket.on('board:event', (frame: TestFrame) => frames.push(frame));
    const result = await command(socket, 'card:create', {
      columnId: board.columns[0],
      text: 'recover',
    });
    expect(result).toMatchObject({ ok: true, status: 'applied' });
    const progress = await command(socket, 'board:progress', {
      ...request(socket),
      subscriptionId: snapshot.subscriptionId,
      known: { epoch: snapshot.epoch, revision: 0 },
    });
    expect(progress).toMatchObject({ ok: true, needsSync: false });
    if (!('revision' in progress) || typeof progress.revision !== 'number')
      throw new Error('Progress ACK must contain its authoritative cursor');
    expect(progress.revision).toBeGreaterThan(0);
    const lastFrame = frames.at(-1);
    if (!lastFrame || !('revision' in lastFrame))
      throw new Error('Expected a delivered delta cursor');
    expect(lastFrame.revision).toBe(progress.revision);
    const state = once(socket, 'board:state');
    const sync = await command(socket, 'board:sync', request(socket));
    const next = await state;
    expect(sync.ok).toBe(true);
    expect(next.subscriptionId).not.toBe(snapshot.subscriptionId);
    expect(next.cards).toHaveLength(1);
    expect(next.joinRequestId).toBe(snapshot.joinRequestId);
    const quiet = await command(socket, 'board:progress', {
      ...request(socket),
      subscriptionId: next.subscriptionId,
      known: { epoch: next.epoch, revision: next.revision },
    });
    expect(quiet).toMatchObject({ ok: true, needsSync: false });
    expect(frames[0].changes[0]).toMatchObject({ event: 'event:card:create' });
  });
  it('preserves exact own START through sync and same-ID retry without renewing TTL', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'draft');
    const { socket } = await connect();
    const intent = { ...commandIntent(), cardId: card.id };
    const start = await command(socket, 'card:edit:start', intent);
    const serverSocket = [...gateway.server.sockets.sockets.values()][0];
    const edits = app.get<BoardCoordinator>(BoardCoordinator).edits;
    const before = edits.assertOwner(
      board.id,
      card.id,
      start.edit!.editId,
      serverSocket.id,
    ).expiresAt;
    const pending = once(socket, 'board:state');
    await command(socket, 'board:sync', request(socket));
    const state = await pending;
    expect(state.ownEdit).toEqual({
      cardId: card.id,
      editId: start.edit!.editId,
    });
    const again = await command(socket, 'card:edit:start', intent);
    expect(again.edit!.editId).toBe(start.edit!.editId);
    expect(
      edits.assertOwner(board.id, card.id, start.edit!.editId, serverSocket.id)
        .expiresAt,
    ).toBe(before);
  });
  it('detaches A before failed B; another participant on A survives', async () => {
    const first = await connect();
    const secondActor = await f.user();
    const second = await connect(secondActor);
    const missing = randomUUID();
    const binding = randomUUID();
    bindings.set(first.socket, binding);
    const denied = await command(first.socket, 'board:join', {
      boardId: missing,
      joinRequestId: binding,
      requestId: randomUUID(),
    });
    expect(denied).toMatchObject({
      ok: false,
      code: 'BOARD_NOT_FOUND',
      boardId: missing,
      joinRequestId: binding,
    });
    expect(gateway.getOnlineBoardsForUser(owner.sub)).toEqual([]);
    expect(gateway.getOnlineBoardsForUser(secondActor.sub)).toEqual([board.id]);
    const created = await command(second.socket, 'card:create', {
      columnId: board.columns[0],
      text: 'other tab',
    });
    expect(created.ok).toBe(true);
    expect(
      (
        await command(first.socket, 'card:create', {
          columnId: board.columns[0],
          text: 'wrong binding',
        })
      ).ok,
    ).toBe(false);
  });
  it('HTTP DELETE retry is contentless and removed binding has terminal progress', async () => {
    const { socket, snapshot } = await connect();
    const input = commandIntent();
    const remove = () =>
      fetch(`${base}/api/boards/${board.id}`, {
        method: 'DELETE',
        headers: {
          Cookie: `token=${token(owner)}`,
          'X-Session-Id': owner.session!.id,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(input),
      });
    expect(await (await remove()).json()).toMatchObject({ ok: true });
    expect(gateway.getOnlineBoardsForUser(owner.sub)).toEqual([]);
    const replay: unknown = await (await remove()).json();
    expect(replay).toMatchObject({
      ok: true,
      replayed: true,
      result: { resourceGone: true },
    });
    expect(replay).not.toHaveProperty('board');
    expect(
      await command(socket, 'board:progress', {
        ...request(socket),
        subscriptionId: snapshot.subscriptionId,
        known: { epoch: snapshot.epoch, revision: 0 },
      }),
    ).toMatchObject({ ok: false, code: 'BOARD_NOT_FOUND' });
  });
  it('serializes snapshot SQL read barrier before a competing HTTP close', async () => {
    const { socket: writer } = await connect();
    const service = app.get<BoardsService>(BoardsService);
    let enter!: () => void, release!: () => void;
    const reached = new Promise<void>((resolve) => (enter = resolve));
    const pause = new Promise<void>((resolve) => (release = resolve));
    const original = service.getBoardState.bind(
      service,
    ) as typeof service.getBoardState;
    let sqlClient: import('pg').PoolClient | undefined;
    jest
      .spyOn(service, 'getBoardState')
      .mockImplementationOnce(
        async (id: string, db?: import('pg').PoolClient) => {
          sqlClient = db;
          const state = await original(id, db);
          enter();
          await pause;
          return state;
        },
      );
    const reader = await f.user();
    const socket = io(base, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
      auth: { sessionId: reader.session!.id },
      extraHeaders: {
        Cookie: `token=${token(reader)}`,
        'X-Session-Id': reader.session!.id,
        Origin: 'http://localhost:3000',
      },
    });
    clients.push(socket);
    bindings.set(socket, randomUUID());
    const ready = once(socket, 'connect');
    socket.connect();
    await ready;
    const snapshot = once(socket, 'board:state');
    const joining = command(socket, 'board:join', request(socket));
    await reached;
    const ordered: TestFrame['changes'] = [];
    socket.on('board:event', (frame: TestFrame) =>
      ordered.push(...frame.changes),
    );
    const closing = fetch(`${base}/api/boards/${board.id}/close`, {
      method: 'POST',
      headers: {
        Cookie: `token=${token(owner)}`,
        'X-Session-Id': owner.session!.id,
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commandIntent()),
    });
    let settled = false;
    void closing.then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);
    expect(sqlClient).toBeDefined();
    release();
    const cut = await snapshot;
    expect((await joining).ok).toBe(true);
    expect(cut.board.phase).toBe('brainstorm');
    expect((await closing).status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      ordered.some(
        (change) =>
          change.event === 'state:board:phase' &&
          (change.payload as { phase: string }).phase === 'closed',
      ),
    ).toBe(true);
    expect(
      (
        await command(writer, 'card:create', {
          columnId: board.columns[0],
          text: 'late',
        })
      ).ok,
    ).toBe(false);
  });
  it('rechecks protected access after waiting for board lock and never sends a stale snapshot', async () => {
    const participant = await f.user();
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET password_hash='protected' WHERE id=$1",
      [board.id],
    );
    await f.boards.roleSet(
      board.id,
      participant.sub,
      'participant',
      'protected',
    );
    const lock = await f.pool.connect();
    await lock.query<Record<string, unknown>>('BEGIN');
    await lock.query<{ id: string }>(
      'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
      [board.id],
    );
    const socket = io(base, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
      auth: { sessionId: participant.session!.id },
      extraHeaders: {
        Cookie: `token=${token(participant)}`,
        Origin: 'http://localhost:3000',
      },
    });
    clients.push(socket);
    bindings.set(socket, randomUUID());
    const ready = once(socket, 'connect');
    socket.connect();
    await ready;
    let snapshots = 0;
    socket.on('board:state', () => snapshots++);
    const joining = command(socket, 'board:join', request(socket));
    try {
      const deadline = Date.now() + 3000;
      while (
        !(
          await f.observer.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
          )
        ).rows[0].n
      ) {
        if (Date.now() > deadline)
          throw new Error('join did not reach SQL lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await lock.query<Record<string, unknown>>(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [board.id, participant.sub],
      );
    } finally {
      await lock.query<Record<string, unknown>>('COMMIT');
      lock.release();
    }
    expect(await joining).toMatchObject({
      ok: false,
      code: 'BOARD_JOIN_FORBIDDEN',
    });
    expect(snapshots).toBe(0);
    expect(gateway.getOnlineBoardsForUser(participant.sub)).toEqual([]);
  });
  it('latest concurrent logical join wins without a stale room or presence', async () => {
    const next = await f.board(owner);
    const { socket } = await connect();
    const lock = await f.pool.connect();
    await lock.query<Record<string, unknown>>('BEGIN');
    await lock.query<{ id: string }>(
      'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
      [board.id],
    );
    const a = command(socket, 'board:join', {
      ...request(socket),
      joinRequestId: randomUUID(),
    });
    const deadline = Date.now() + 3000;
    try {
      while (
        !(
          await f.observer.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
          )
        ).rows[0].n
      ) {
        if (Date.now() > deadline) throw new Error('join did not wait');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const binding = randomUUID();
      bindings.set(socket, binding);
      const b = command(socket, 'board:join', {
        boardId: next.id,
        joinRequestId: binding,
        requestId: randomUUID(),
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await lock.query<Record<string, unknown>>('COMMIT');
      lock.release();
      expect(await a).toMatchObject({ ok: false, code: 'BOARD_NOT_JOINED' });
      expect(await b).toMatchObject({
        ok: true,
        boardId: next.id,
        joinRequestId: binding,
      });
      const server = [...gateway.server.sockets.sockets.values()][0];
      expect(server.rooms.has(board.id)).toBe(false);
      expect(server.rooms.has(next.id)).toBe(true);
      expect(gateway.getOnlineBoardsForUser(owner.sub)).toEqual([next.id]);
    } catch (error) {
      try {
        await lock.query<Record<string, unknown>>('ROLLBACK');
        lock.release();
      } catch {
        /* The lock may already be released after the successful commit. */
      }
      throw error;
    }
  });
});
