import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { Global, Module, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, Socket } from 'socket.io-client';
import { randomUUID } from 'node:crypto';
import type { PoolClient, QueryResult } from 'pg';
import { BoardsModule } from './boards.module';
import { BoardsGateway } from './boards.gateway';
import { BoardsRepository } from './boards.repository';
import { BoardsService } from './boards.service';
import { CardsService } from '../cards/cards.service';
import { BoardCoordinator } from './board-coordinator';
import { SecuritySettings } from '../auth/security.settings';
import { SessionService } from '../auth/session.service';
import type { AuthUser } from '../auth/auth.context';
import { registeredToken } from '../../test/auth-fixture';
import { registerPrincipal } from '../../test/auth-fixture';
import {
  r1Describe,
  r1Fixture,
  commandIntent,
  gate,
} from '../../test/r1-fixture';
import { stub } from '../../test/test-types';

type Ack = {
  ok: boolean;
  code?: string;
  admissionId?: string;
  subscriptionId?: string;
  epoch?: string;
  revision?: number;
  replayed?: boolean;
  edit?: { editId: string };
};
type Page = {
  socket: Socket;
  admissionId: string;
  joinRequestId: string;
  ack: Ack;
  states: Record<string, unknown>[];
};
r1Describe('R5.1 actual Socket.IO admission and durable ownership', () => {
  let f: Awaited<ReturnType<typeof r1Fixture>>;
  let app: INestApplication;
  let base: string;
  let gateway: BoardsGateway;
  let owner: import('../auth/auth.context').AuthUserExtended;
  let board: { id: string; columns: string[] };
  let clients: Socket[];
  async function boot(port = 0) {
    @Global()
    @Module({
      providers: [{ provide: 'PG_POOL', useValue: f.pool }],
      exports: ['PG_POOL'],
    })
    class Database {}
    const module = await Test.createTestingModule({
      imports: [AppConfigModule.register(testConfig()), Database, BoardsModule],
    }).compile();
    app = module.createNestApplication({ logger: false });
    await app.listen(port, '127.0.0.1');
    base = await app.getUrl();
    gateway = app.get(BoardsGateway);
  }
  beforeEach(async () => {
    f = await r1Fixture();
    owner = await f.user();
    board = await f.board(owner);
    clients = [];
    await boot();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    clients.forEach((socket) => socket.disconnect());
    await app?.close();
    await f?.close();
  });
  const send = (socket: Socket, event: string, data: unknown) =>
    socket.timeout(5000).emitWithAck(event, data) as Promise<Ack>;
  async function transport(
    actor: AuthUser,
    states?: Record<string, unknown>[],
  ) {
    const socket = io(base, {
      autoConnect: false,
      forceNew: true,
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId: actor.session!.id },
      extraHeaders: {
        Cookie: `token=${registeredToken(actor)}`,
        Origin: 'http://localhost:3000',
      },
    });
    clients.push(socket);
    const connected = new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    if (states)
      socket.on('board:state', (state: Record<string, unknown>) =>
        states.push(state),
      );
    socket.connect();
    await connected;
    return socket;
  }
  async function page(
    actor: AuthUser = owner,
    admissionId: string = randomUUID(),
    admissionMode: 'enter' | 'resume' = 'enter',
    boardId = board.id,
  ): Promise<Page> {
    const states: Record<string, unknown>[] = [];
    const socket = await transport(actor, states);
    const joinRequestId = randomUUID();
    const ack = await send(socket, 'board:join', {
      boardId,
      joinRequestId,
      requestId: randomUUID(),
      admissionId,
      boardProtocol: 'anonymous-v3' as const,
      admissionMode,
    });
    return { socket, admissionId, joinRequestId, ack, states };
  }
  const request = (p: Page) => ({
    boardId: board.id,
    joinRequestId: p.joinRequestId,
    requestId: randomUUID(),
  });
  const create = (p: Page, text: string) =>
    send(p.socket, 'card:create', {
      ...request(p),
      ...commandIntent(),
      columnId: board.columns[0],
      text,
    });
  const internals = () =>
    stub<{
      promotionReservations: Map<string, unknown>;
      sockets: Map<string, import('./boards.gateway').BoardSocket>;
      pendingReplacements: Set<string>;
      replacementTimers: Map<string, ReturnType<typeof setTimeout>>;
      socketSlots: Map<string, unknown>;
      uncertainAdmissions: Set<string>;
    }>(gateway);
  const latest = async (actor = owner) =>
    (
      await f.pool.query<{ admission_id: string }>(
        'SELECT admission_id FROM board_admissions WHERE board_id=$1 AND user_id=$2',
        [board.id, actor.sub],
      )
    ).rows[0]?.admission_id;

  it('replaces only this identity/board, releases its exact lease, and preserves other boards/account sessions', async () => {
    const first = await page();
    const otherBoard = await f.board(owner);
    const elsewhere = await page(owner, randomUUID(), 'enter', otherBoard.id);
    const card = await f.cards.createCard(owner, board.columns[0], 'before');
    const editing = await send(first.socket, 'card:edit:start', {
      ...request(first),
      ...commandIntent(),
      cardId: card.id,
    });
    expect(editing.ok).toBe(true);
    const controls: unknown[] = [];
    first.socket.on('board:signal', (signal: unknown) => controls.push(signal));
    const second = await page();
    expect(second.ack.ok).toBe(true);
    expect(controls).toContainEqual(
      expect.objectContaining({
        event: 'event:board:connection:replaced',
        joinRequestId: first.joinRequestId,
        payload: {
          code: 'BOARD_CONNECTION_REPLACED',
          admissionId: first.admissionId,
        },
      }),
    );
    expect(second.states[0].edits).toEqual([]);
    expect(app.get(BoardCoordinator).edits.snapshot(board.id)).toEqual([]);
    expect(elsewhere.socket.connected).toBe(true);
    expect(gateway.getOnlineBoardsForUser(owner.sub).sort()).toEqual(
      [board.id, otherBoard.id].sort(),
    );
    expect(
      await app.get(SessionService).authenticate(registeredToken(owner)),
    ).not.toBeNull();
    const oldResume = await page(owner, first.admissionId, 'resume');
    expect(oldResume.ack).toMatchObject({
      ok: false,
      code: 'BOARD_CONNECTION_REPLACED',
    });
    expect(await create(second, 'new owner')).toMatchObject({ ok: true });
    const alias = {
      ...request(second),
      boardId: board.id.toUpperCase(),
      ...commandIntent(),
      columnId: board.columns[0],
      text: 'raw UUID receipt',
    };
    expect(await send(second.socket, 'card:create', alias)).toMatchObject({
      ok: true,
    });
    expect(await send(second.socket, 'card:create', alias)).toMatchObject({
      ok: true,
      replayed: true,
    });
    expect(
      (
        await send(second.socket, 'card:create', {
          ...alias,
          boardId: board.id,
        })
      ).code,
    ).toBe('COMMAND_ID_REUSED');
  });

  it('preserves current resume and rejects replaced/never-delivered claims across process restart', async () => {
    const old = await page();
    const current = await page();
    const port = Number(new URL(base).port);
    await app.close();
    await boot(port);
    expect((await page(owner, current.admissionId, 'resume')).ack.ok).toBe(
      true,
    );
    expect((await page(owner, old.admissionId, 'resume')).ack.code).toBe(
      'BOARD_CONNECTION_REPLACED',
    );
    const never = await f.user();
    expect((await page(never, randomUUID(), 'resume')).ack.code).toBe(
      'BOARD_CONNECTION_EXPIRED',
    );
    expect((await page(never)).ack.ok).toBe(true);
  });

  it('keeps 50 admitted sockets, rejects51, replaces own slot at50 and permits entry after terminal leave', async () => {
    const first = await page();
    for (let i = 0; i < 48; i++)
      expect((await page(await f.user())).ack.ok).toBe(true);
    const lastTwo = await Promise.all([
      page(await f.user()),
      page(await f.user()),
    ]);
    expect(lastTwo.filter((p) => p.ack.ok)).toHaveLength(1);
    expect(lastTwo.find((p) => !p.ack.ok)?.ack.code).toBe('BOARD_CAPACITY');
    expect(
      [...internals().sockets.values()].filter(
        (s) => s.data.boardBinding?.boardId === board.id,
      ),
    ).toHaveLength(50);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const replacement = await page(
      owner,
      randomUUID().toUpperCase(),
      'enter',
      board.id.toUpperCase(),
    );
    expect(replacement.ack.ok).toBe(true);
    expect(await latest()).toBe(replacement.admissionId.toLowerCase());
    expect(gateway.capacitySnapshot().used).toBe(1);
    expect(
      [...internals().sockets.values()].filter(
        (s) => s.data.boardBinding?.boardId === board.id,
      ),
    ).toHaveLength(50);
    expect((await page(owner, first.admissionId, 'resume')).ack.code).toBe(
      'BOARD_CONNECTION_REPLACED',
    );
    lastTwo.find((p) => p.ack.ok)!.socket.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await page(await f.user())).ack.ok).toBe(true);
    expect(
      [...internals().sockets.values()].filter(
        (s) => s.data.boardBinding?.boardId === board.id,
      ),
    ).toHaveLength(50);
  }, 30000);

  it('checks ACL and failed preparation before takeover, without publishing a candidate snapshot or claim', async () => {
    app.get(SecuritySettings).limits.sockets = 1;
    const first = await page();
    const original = await latest();
    const snapshot = jest
      .spyOn(app.get(BoardsService), 'getBoardState')
      .mockRejectedValueOnce(new Error('R51_SNAPSHOT_FAILURE'));
    expect((await page()).ack.ok).toBe(false);
    snapshot.mockRestore();
    expect(await latest()).toBe(original);
    expect(await create(first, 'still active')).toMatchObject({ ok: true });
    const role = jest
      .spyOn(app.get(BoardsService), 'roleGet')
      .mockResolvedValueOnce(stub<import('./boards.policy').BoardRole>(null));
    expect((await page()).ack.code).toBe('BOARD_JOIN_FORBIDDEN');
    role.mockRestore();
    expect(await latest()).toBe(original);
    expect(await create(first, 'still permitted')).toMatchObject({ ok: true });
  });

  it('orders an in-flight mutation before takeover and fences queued old work after it', async () => {
    const first = await page();
    const blocker = gate();
    const reached = gate();
    const cards = app.get(CardsService);
    const original = stub<typeof cards.createCard>(
      cards.createCard.bind(cards),
    );
    jest.spyOn(cards, 'createCard').mockImplementationOnce(async (...args) => {
      reached.release();
      await blocker.wait;
      return original(...args);
    });
    const mutation = create(first, 'committed before replacement');
    await reached.wait;
    const entering = page();
    blocker.release();
    expect((await mutation).ok).toBe(true);
    const second = await entering;
    expect(second.ack.ok).toBe(true);
    expect((await page(owner, first.admissionId, 'resume')).ack.code).toBe(
      'BOARD_CONNECTION_REPLACED',
    );
    expect(
      (
        await f.pool.query<{ text: string }>('SELECT text FROM column_cards')
      ).rows.map((r) => r.text),
    ).toEqual(['committed before replacement']);
  });

  function nativeCommitFault(truthUnavailable: boolean) {
    const repository = app.get(BoardsRepository);
    const transaction = stub<typeof repository.transaction>(
      repository.transaction.bind(repository),
    );
    let fired = false;
    const fault: typeof repository.transaction = async (operation) => {
      let restore: (() => void) | undefined;
      try {
        return await transaction(async (db: PoolClient) => {
          const original = Object.getOwnPropertyDescriptor(db, 'query');
          const query = stub<
            (
              sql: string,
              values?: unknown[],
            ) => Promise<QueryResult<Record<string, unknown>>>
          >(db.query.bind(db));
          let admission = false;
          db.query = stub<typeof db.query>(
            async (sql: string, values?: unknown[]) => {
              if (sql.includes('INSERT INTO board_admissions'))
                admission = true;
              const result = await query(sql, values);
              if (sql === 'COMMIT' && admission && !fired) {
                fired = true;
                throw new Error('R51_SIMULATED_COMMIT_REPLY_LOSS');
              }
              return result;
            },
          );
          restore = () => {
            if (original) Object.defineProperty(db, 'query', original);
            else Reflect.deleteProperty(db, 'query');
          };
          return operation(db);
        });
      } finally {
        restore?.();
      }
    };
    jest.spyOn(repository, 'transaction').mockImplementation(fault);
    if (truthUnavailable)
      jest
        .spyOn(repository, 'withBoardTransaction')
        .mockRejectedValueOnce(new Error('R51_TRUTH_OFFLINE'));
  }

  it('resolves native repository ambiguousCOMMIT from real SQL truth before owner swap', async () => {
    app.get(SecuritySettings).limits.sockets = 1;
    const first = await page();
    nativeCommitFault(false);
    const next = await page();
    expect(next.ack.ok).toBe(true);
    expect(await latest()).toBe(next.admissionId);
    expect((await page(owner, first.admissionId, 'resume')).ack.code).toBe(
      'BOARD_CONNECTION_REPLACED',
    );
  });

  it('fences old writes when COMMIT truth was unavailable, then terminally resolves after recovery', async () => {
    app.get(SecuritySettings).limits.sockets = 1;
    const first = await page();
    nativeCommitFault(true);
    const next = await page();
    expect(next.ack).toMatchObject({ ok: false, code: 'COMMIT_UNKNOWN' });
    expect(next.states).toEqual([]);
    expect(internals().promotionReservations.size).toBe(0);
    expect(await latest()).toBe(next.admissionId);
    expect(first.socket.connected).toBe(true);
    expect(
      internals().uncertainAdmissions.has(`${board.id}:${owner.sub}`),
    ).toBe(true);
    const repository = app.get(BoardsRepository);
    jest
      .spyOn(repository, 'transaction')
      .mockRejectedValueOnce(new Error('R51_DATABASE_OFFLINE'));
    expect((await create(first, 'must not write while offline')).ok).toBe(
      false,
    );
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM column_cards',
        )
      ).rows[0].n,
    ).toBe(0);
    const recovered = await create(first, 'must not write after recovery');
    expect(recovered.code).toBe('BOARD_CONNECTION_REPLACED');
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM column_cards',
        )
      ).rows[0].n,
    ).toBe(0);
    expect((await page(owner, next.admissionId, 'resume')).ack.ok).toBe(true);
  });

  it('uses bounded transport/session reserve only for replacement and cleans timers on promotion/error/timeout', async () => {
    const settings = app.get(SecuritySettings);
    expect(settings.limits.sockets).toBe(5000);
    expect(settings.limits.socketReserve).toBe(64);
    expect(settings.limits.socketsPerSession).toBe(16);
    expect(settings.limits.replacementTimeoutMs).toBe(5000);
    settings.limits.sockets = 2;
    settings.limits.socketsPerSession = 1;
    const first = await page();
    const otherActor = await f.user();
    const elsewhere = await page(otherActor);
    const closed = new Promise<void>((resolve) =>
      first.socket.once('disconnect', () => resolve()),
    );
    const next = await page();
    expect(next.ack.ok).toBe(true);
    await closed;
    expect(first.socket.connected).toBe(false);
    expect(elsewhere.socket.connected).toBe(true);
    expect(internals().pendingReplacements.size).toBe(0);
    expect(internals().replacementTimers.size).toBe(0);
    const foreign = await page(await f.user());
    expect(foreign.ack.code).toBe('RATE_LIMITED');
    expect(internals().pendingReplacements.size).toBe(0);
    expect(internals().replacementTimers.size).toBe(0);
    const otherBoard = await f.board(owner);
    expect(
      (await page(owner, randomUUID(), 'enter', otherBoard.id)).ack.code,
    ).toBe('RATE_LIMITED');
    expect(next.socket.connected).toBe(true);
    const idle = io(base, {
      autoConnect: false,
      forceNew: true,
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId: owner.session!.id },
      extraHeaders: {
        Cookie: `token=${registeredToken(owner)}`,
        Origin: 'http://localhost:3000',
      },
    });
    clients.push(idle);
    const connected = new Promise<void>((resolve, reject) => {
      idle.once('connect', resolve);
      idle.once('connect_error', reject);
    });
    const expired = new Promise<void>((resolve) =>
      idle.once('disconnect', () => resolve()),
    );
    idle.connect();
    await connected;
    expect(internals().pendingReplacements.size).toBe(1);
    await expired;
    expect(internals().pendingReplacements.size).toBe(0);
    expect(internals().replacementTimers.size).toBe(0);
    expect(next.socket.connected).toBe(true);
  }, 15000);

  it('does not subtract a replaced transport belonging to another auth session from this session budget', async () => {
    const settings = app.get(SecuritySettings);
    settings.limits.socketsPerSession = 1;
    const first = await page();
    const secondSession = { ...owner, session: undefined };
    await registerPrincipal(secondSession, f.pool, f.sessions);
    const otherBoard = await f.board(owner);
    const elsewhere = await page(
      secondSession,
      randomUUID(),
      'enter',
      otherBoard.id,
    );
    expect(elsewhere.ack.ok).toBe(true);
    expect((await page(secondSession)).ack.code).toBe('RATE_LIMITED');
    expect(await latest()).toBe(first.admissionId);
    expect(first.socket.connected).toBe(true);
    expect(elsewhere.socket.connected).toBe(true);
    expect(internals().pendingReplacements.size).toBe(0);
  });
  async function disconnected(socket: Socket) {
    const id = socket.id!;
    socket.disconnect();
    for (let i = 0; i < 100; i++) {
      if (!internals().socketSlots.has(id)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Server disconnect did not release its slot');
  }
  function snapshotBarrier(boardId: string) {
    const service = app.get(BoardsService);
    const original = stub<typeof service.getBoardState>(
      service.getBoardState.bind(service),
    );
    const reached = gate(),
      release = gate();
    jest.spyOn(service, 'getBoardState').mockImplementation(async (id, db) => {
      const state = await original(id, db);
      if (id === boardId) {
        reached.release();
        await release.wait;
      }
      return state;
    });
    return { reached: reached.wait, release: release.release };
  }
  const rawJoin = (socket: Socket, boardId: string) =>
    send(socket, 'board:join', {
      boardId,
      admissionId: randomUUID(),
      boardProtocol: 'anonymous-v3' as const,
      admissionMode: 'enter',
      joinRequestId: randomUUID(),
      requestId: randomUUID(),
    });

  it('reserves a released global working slot across boards before COMMIT and leaves the losing current owner intact', async () => {
    const settings = app.get(SecuritySettings);
    settings.limits.sockets = 2;
    const first = await page();
    const otherActor = await f.user();
    const currentOther = await page(otherActor);
    const actorC = await f.user(),
      actorD = await f.user();
    const boardC = await f.board(actorC),
      boardD = await f.board(actorD);
    const pendingC = await transport(actorC),
      pendingD = await transport(actorD);
    await disconnected(first.socket);
    const barrier = snapshotBarrier(boardC.id);
    const entering = rawJoin(pendingC, boardC.id);
    try {
      await barrier.reached;
      expect(internals().promotionReservations.size).toBe(1);
      const denied = await rawJoin(pendingD, boardD.id);
      expect(denied.code).toBe('RATE_LIMITED');
      expect(
        (
          await f.pool.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM board_admissions WHERE board_id=$1',
            [boardD.id],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(currentOther.socket.connected).toBe(true);
      expect(
        await create(
          currentOther,
          'owner continues while unrelated admission loses',
        ),
      ).toMatchObject({ ok: true });
    } finally {
      barrier.release();
    }
    expect((await entering).ok).toBe(true);
    expect(internals().promotionReservations.size).toBe(0);
    expect(internals().pendingReplacements.size).toBe(0);
    expect(internals().socketSlots.size).toBe(2);
  });

  it('keeps a reserved session slot after the replaced transport disconnects and rejects a second pending auth', async () => {
    const settings = app.get(SecuritySettings);
    settings.limits.socketsPerSession = 2;
    const first = await page();
    const otherBoard = await f.board(owner);
    const other = await page(owner, randomUUID(), 'enter', otherBoard.id);
    const pending = await transport(owner);
    const barrier = snapshotBarrier(board.id);
    const entering = rawJoin(pending, board.id);
    try {
      await barrier.reached;
      await disconnected(first.socket);
      expect(internals().promotionReservations.size).toBe(1);
      await expect(transport(owner)).rejects.toMatchObject({
        message: 'RATE_LIMITED',
      });
      expect(other.socket.connected).toBe(true);
      expect(internals().promotionReservations.size).toBe(1);
    } finally {
      barrier.release();
    }
    expect((await entering).ok).toBe(true);
    expect(internals().promotionReservations.size).toBe(0);
    expect(internals().pendingReplacements.size).toBe(0);
    expect(other.socket.connected).toBe(true);
  });
});
