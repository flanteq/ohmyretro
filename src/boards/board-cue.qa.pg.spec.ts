import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { io, type Socket } from 'socket.io-client';
import { AppModule } from '../app.module';
import { configureApplication } from '../bootstrap';
import { DbService } from '../db/db.service';
import type { AuthUserExtended } from '../auth/auth.context';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import { registeredToken } from '../../test/auth-fixture';
import { testConfig } from '../../test/config-fixture';
import { gatewayInternals } from '../../test/test-types';
import { BoardsGateway } from './boards.gateway';
import { BoardCoordinator } from './board-coordinator';
import { BoardTrashService } from './trash/board-trash.service';

type Snapshot = {
  epoch: string;
  revision: number;
  board: { lifecycleGeneration: string };
};
type Signal = {
  event: string;
  boardId: string;
  revision: number;
  payload: Record<string, unknown>;
};
type Reply = {
  ok: boolean;
  status?: string;
  code?: string;
  alreadyCelebrated?: boolean;
};
type Peer = {
  socket: Socket;
  binding: { boardId: string; joinRequestId: string };
  snapshot: Snapshot;
  signals: Signal[];
};

r3Describe('Independent ephemeral board signal admission and ordering', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    app: NestExpressApplication,
    base: string;
  let coordinator: BoardCoordinator, gateway: BoardsGateway;
  const sockets: Socket[] = [];
  const headers = (actor: AuthUserExtended) => ({
    Origin: 'http://localhost:3000',
    Cookie: `token=${registeredToken(actor)}`,
    'X-Session-Id': actor.session!.id,
    'Content-Type': 'application/json',
  });
  function once<T>(socket: Socket, event: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Missing native ${event}`)),
        5000,
      );
      socket.once(event, (value: T) => {
        clearTimeout(timeout);
        resolve(value);
      });
    });
  }
  async function connect(actor: AuthUserExtended) {
    const socket = io(base, {
      autoConnect: false,
      forceNew: true,
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId: actor.session!.id },
      extraHeaders: headers(actor),
    });
    sockets.push(socket);
    const connected = new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    socket.connect();
    await connected;
    return socket;
  }
  async function join(
    actor: AuthUserExtended,
    boardId: string,
    generation = '0',
  ): Promise<Peer> {
    const socket = await connect(actor),
      signals: Signal[] = [];
    socket.on('board:signal', (signal: Signal) => signals.push(signal));
    const binding = { boardId, joinRequestId: randomUUID() };
    const pending = once<Snapshot>(socket, 'board:state');
    const ack = (await socket.timeout(5000).emitWithAck('board:join', {
      ...binding,
      requestId: randomUUID(),
      admissionId: randomUUID(),
      admissionMode: 'enter',
      boardProtocol: 'anonymous-v3',
      expectedLifecycleGeneration: generation,
    })) as Reply;
    expect(ack.ok).toBe(true);
    return { socket, binding, snapshot: await pending, signals };
  }
  const input = (peer: Peer, extra: Record<string, unknown> = {}) => ({
    ...peer.binding,
    ...commandIntent(),
    requestId: randomUUID(),
    epoch: peer.snapshot.epoch,
    expectedLifecycleGeneration: peer.snapshot.board.lifecycleGeneration,
    ...extra,
  });
  const send = async (peer: Peer, payload = input(peer)) =>
    (await peer.socket
      .timeout(5000)
      .emitWithAck('board:cue', payload)) as Reply;
  const cues = (peer: Peer) =>
    peer.signals.filter((signal) => signal.event === 'event:board:cue');
  const state = async (id: string) =>
    (
      await f.observer.query<{ value: unknown }>(
        `SELECT jsonb_build_object(
    'board',(SELECT to_jsonb(b) FROM boards b WHERE id=$1),
    'receipts',(SELECT count(*) FROM board_command_receipts),
    'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(j)),'[]') FROM ai_summary_jobs j),
    'quota',(SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') FROM ai_summary_daily_quota q)) AS value`,
        [id],
      )
    ).rows[0].value;

  beforeAll(async () => {
    f = await r3Fixture();
    const config = testConfig();
    const module = await Test.createTestingModule({
      imports: [AppModule.register(config)],
    })
      .overrideProvider('PG_POOL')
      .useValue(f.pool)
      .overrideProvider(DbService)
      .useValue({ ready: () => Promise.resolve(true) })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    configureApplication(app, config);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    coordinator = app.get(BoardCoordinator);
    gateway = app.get(BoardsGateway);
  }, 30000);
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    if (app) {
      gateway.server.disconnectSockets(true);
      for (const present of gatewayInternals(gateway).boardClients.values())
        if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
      await app.close();
    }
    await f?.close();
  });

  it.each([false, true])(
    'admits a current readonly member with identity-free payload (anonymous=%s)',
    async (anonymous) => {
      const owner = await f.user('google'),
        viewer = await f.user('google'),
        outsider = await f.user('google');
      const board = await f.board(owner, 'closed', null, anonymous),
        other = await f.board(outsider, 'closed');
      await f.boards.roleSet(board.id, viewer.sub, 'readonly', 'public');
      const ownerPeer = await join(owner, board.id),
        reader = await join(viewer, board.id),
        foreign = await join(outsider, other.id);
      const before = await state(board.id),
        cursor = coordinator.cursor(reader.socket.id!);
      const seenOwner = once<Signal>(ownerPeer.socket, 'board:signal'),
        seenReader = once<Signal>(reader.socket, 'board:signal');
      expect(await send(reader)).toMatchObject({
        ok: true,
        status: 'applied',
        alreadyCelebrated: false,
      });
      const signals = await Promise.all([seenOwner, seenReader]);
      for (const signal of signals) {
        expect(signal.event).toBe('event:board:cue');
        expect(Object.keys(signal.payload).sort()).toEqual([
          'createdAt',
          'eventId',
          'expiresAt',
          'lifecycleGeneration',
        ]);
        expect(
          Number(signal.payload.expiresAt) - Number(signal.payload.createdAt),
        ).toBe(4500);
        expect(signal.payload.lifecycleGeneration).toBe('0');
        expect(JSON.stringify(signal)).not.toContain(viewer.sub);
      }
      expect(cues(foreign)).toEqual([]);
      expect(await state(board.id)).toEqual(before);
      expect(coordinator.cursor(reader.socket.id!)).toEqual(cursor);
    },
  );

  it('serializes simultaneous current members into one publication and a noop without SQL writes', async () => {
    const owner = await f.user('google'),
      participant = await f.user('google'),
      board = await f.board(owner, 'discussion');
    const a = await join(owner, board.id),
      b = await join(participant, board.id);
    const before = await state(board.id);
    const observed = once<Signal>(a.socket, 'board:signal');
    const replies = await Promise.all([send(a), send(b)]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([
      'applied',
      'noop',
    ]);
    await observed;
    expect(cues(a)).toHaveLength(1);
    expect(cues(b)).toHaveLength(1);
    expect(await state(board.id)).toEqual(before);
  });

  it('does not rebroadcast an exact retry or replay to a newly admitted client', async () => {
    const owner = await f.user('google'),
      board = await f.board(owner, 'closed'),
      a = await join(owner, board.id);
    const payload = input(a),
      observed = once<Signal>(a.socket, 'board:signal');
    expect(await send(a, payload)).toMatchObject({ status: 'applied' });
    await observed;
    expect(await send(a, payload)).toMatchObject({
      ok: true,
      status: 'noop',
      alreadyCelebrated: true,
    });
    const later = await join(await f.user('google'), board.id);
    expect(cues(a)).toHaveLength(1);
    expect(cues(later)).toHaveLength(0);
  });

  it('rejects stale process binding without consuming a current valid claim', async () => {
    const owner = await f.user('google'),
      board = await f.board(owner),
      peer = await join(owner, board.id);
    const before = await state(board.id);
    expect(
      await send(peer, input(peer, { epoch: randomUUID() })),
    ).toMatchObject({ ok: false, code: 'BOARD_CUE_STALE' });
    expect(await state(board.id)).toEqual(before);
    expect(cues(peer)).toHaveLength(0);
    const observed = once<Signal>(peer.socket, 'board:signal');
    expect(await send(peer)).toMatchObject({ ok: true, status: 'applied' });
    await observed;
  });

  it('does not consume a claim when a queued triggering socket disconnects', async () => {
    const owner = await f.user('google'),
      board = await f.board(owner),
      peer = await join(owner, board.id);
    const entered = gate(),
      release = gate();
    const held = coordinator.run(board.id, async () => {
      entered.release();
      await release.wait;
    });
    await entered.wait;
    const queued = gate(),
      nativeRun = coordinator.run.bind(coordinator) as typeof coordinator.run;
    jest.spyOn(coordinator, 'run').mockImplementationOnce((id, operation) => {
      const result = nativeRun(id, operation);
      queued.release();
      return result;
    });
    const pending = send(peer).catch(() => undefined);
    await queued.wait;
    peer.socket.disconnect();
    release.release();
    await held;
    const current = await join(owner, board.id),
      observed = once<Signal>(current.socket, 'board:signal');
    expect(await send(current)).toMatchObject({ status: 'applied' });
    await observed;
    await pending;
  });

  it('retains the process claim through leave-all and native trash/restore of the same board', async () => {
    const owner = await f.user('google'),
      board = await f.board(owner, 'closed'),
      peer = await join(owner, board.id);
    const observed = once<Signal>(peer.socket, 'board:signal');
    expect(await send(peer)).toMatchObject({ status: 'applied' });
    await observed;
    peer.socket.disconnect();
    const trash = app.get(BoardTrashService);
    const revision = (
      await f.pool.query<{ revision: string }>(
        'SELECT commit_revision::text AS revision FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0].revision;
    const trashed = await trash.trash(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: '0',
      expectedRevision: revision,
      confirmedActionItemsTotal: 0,
    });
    if (trashed.lifecycle.state === 'purged')
      throw new Error('Expected temporary trash');
    const restored = await trash.restore(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: trashed.lifecycle.generation,
      expectedRevision: trashed.lifecycle.revision,
      confirmed: true,
    });
    if (restored.lifecycle.state === 'purged')
      throw new Error('Expected restored board');
    const current = await join(owner, board.id, restored.lifecycle.generation);
    expect(await send(current)).toMatchObject({
      ok: true,
      status: 'noop',
      alreadyCelebrated: true,
    });
    expect(cues(current)).toHaveLength(0);
  });
});
