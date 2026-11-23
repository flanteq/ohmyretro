import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { PoolClient } from 'pg';
import { r3Describe, r3Fixture, gate } from '../../test/r3-fixture';
import { stub, gatewayInternals, FixtureSocket } from '../../test/test-types';
import type { AuthUserExtended } from '../auth/auth.context';
import { RECONNECT_GRACE_MS } from './board-capacity';

// SQL atomicity uses the explicitly guarded temporary PostgreSQL fixture.
// Native Socket.IO transport/HTTP coverage remains in r51 + independent QA.
r3Describe('Capacity admissions and empty timer transactions', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let owner: AuthUserExtended;
  let board: { id: string; columns: string[] };
  let initialNow: number;
  let priorBoards: string | undefined;
  let priorUsers: string | undefined;
  beforeEach(async () => {
    priorBoards = process.env.MAX_CONCURRENT_BOARDS;
    priorUsers = process.env.MAX_USERS_PER_BOARD;
    process.env.MAX_CONCURRENT_BOARDS = '1';
    process.env.MAX_USERS_PER_BOARD = '2';
    f = await r3Fixture();
    initialNow = Date.now();
    owner = await f.user();
    board = await f.board(owner);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await f?.close();
    if (priorBoards === undefined) delete process.env.MAX_CONCURRENT_BOARDS;
    else process.env.MAX_CONCURRENT_BOARDS = priorBoards;
    if (priorUsers === undefined) delete process.env.MAX_USERS_PER_BOARD;
    else process.env.MAX_USERS_PER_BOARD = priorUsers;
  });
  function candidate(actor = owner) {
    const native = new EventEmitter();
    const frames: { event: string; payload: unknown }[] = [];
    const socket = stub<FixtureSocket>({
      id: randomUUID(),
      connected: true,
      data: { user: actor, authSession: actor.session!.id },
      once: (event: string, listener: (...args: unknown[]) => void) =>
        native.once(event, listener),
      join: () => Promise.resolve(),
      leave: () => Promise.resolve(),
      emit: (event: string, payload: unknown) =>
        frames.push({ event, payload }),
      disconnect: () => {},
    });
    f.gateway.handleConnection(socket);
    return { socket, frames, native };
  }
  async function enter(
    c = candidate(),
    boardId = board.id,
    admissionId = randomUUID(),
    mode: 'enter' | 'resume' = 'enter',
  ) {
    const input = {
      boardId,
      admissionId,
      boardProtocol: 'presentation-v2' as const,
      admissionMode: mode,
      joinRequestId: randomUUID(),
      requestId: randomUUID(),
    };
    const ack = await f.gateway.handleJoinBoard(input, c.socket);
    return { ...c, ack, input };
  }
  function drop(c: ReturnType<typeof candidate>, terminal = false) {
    c.native.emit(
      'disconnecting',
      terminal ? 'client namespace disconnect' : 'transport close',
    );
    c.socket.connected = false;
    f.gateway.handleDisconnect(c.socket);
  }
  async function timerState(boardId = board.id) {
    return (
      await f.pool.query<{
        phase: string;
        commit_revision: string;
        last_activity_at: Date;
        is_running: boolean;
      }>(
        'SELECT b.phase,b.commit_revision,b.last_activity_at,t.is_running FROM boards b JOIN board_timer t ON t.board_id=b.id WHERE b.id=$1',
        [boardId],
      )
    ).rows[0];
  }
  it('holds the last global slot while authorized preparation awaits IO, releases it on rollback', async () => {
    const other = await f.board(owner);
    const reached = gate();
    const proceed = gate();
    const original = stub<typeof f.service.getBoardState>(
      f.service.getBoardState.bind(f.service),
    );
    jest.spyOn(f.service, 'getBoardState').mockImplementationOnce(async () => {
      reached.release();
      await proceed.wait;
      throw new Error('CAPACITY_TEST_SNAPSHOT_FAILURE');
    });
    const first = candidate();
    const preparing = enter(first);
    await reached.wait;
    expect(f.gateway.capacitySnapshot().used).toBe(1);
    const rejected = await enter(candidate(), other.id);
    expect(rejected.ack).toMatchObject({
      ok: false,
      code: 'BOARD_CAPACITY',
      capacityScope: 'concurrent-boards',
    });
    expect(
      rejected.frames.filter((frame) => frame.event === 'board:state'),
    ).toEqual([]);
    proceed.release();
    expect((await preparing).ack.ok).toBe(false);
    expect(f.gateway.capacitySnapshot().used).toBe(0);
    expect((await f.pool.query('SELECT * FROM board_admissions')).rows).toEqual(
      [],
    );
    jest.spyOn(f.service, 'getBoardState').mockImplementation(original);
    expect((await enter(candidate(), other.id)).ack.ok).toBe(true);
  });
  it('preserves takeover at both caps, checks ACL before fullness and does not charge HTTP creation', async () => {
    const first = await enter();
    expect(first.ack.ok).toBe(true);
    const foreign = await f.user();
    expect((await enter(candidate(foreign))).ack.ok).toBe(true);
    expect((await enter(candidate(await f.user()))).ack).toMatchObject({
      code: 'BOARD_CAPACITY',
      capacityScope: 'per-board',
    });
    const replaced = await enter();
    expect(replaced.ack.ok).toBe(true);
    expect(first.socket.data.boardBinding).toBeUndefined();
    const saved = await f.board(owner, 'brainstorm', 'capacity-test-only');
    expect(f.gateway.capacitySnapshot().used).toBe(1);
    expect((await enter(candidate(foreign), saved.id)).ack).toMatchObject({
      code: 'BOARD_JOIN_FORBIDDEN',
    });
    expect((await f.boards.getBoardById(saved.id))?.id).toBe(saved.id);
    expect((await enter(candidate(), saved.id)).ack).toMatchObject({
      code: 'BOARD_CAPACITY',
      capacityScope: 'concurrent-boards',
    });
  });
  it('keeps the timer during live reconnect grace, stops at its deadline without activity or phase change', async () => {
    const first = await enter();
    await f.timers.start(board.id, 1);
    const before = await timerState();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(initialNow + 100);
    drop(first);
    clock.mockReturnValue(initialNow + 100 + RECONNECT_GRACE_MS - 1);
    await f.gateway.advanceTimers();
    expect((await timerState()).is_running).toBe(true);
    clock.mockReturnValue(initialNow + 100 + RECONNECT_GRACE_MS);
    expect(f.gateway.capacitySnapshot().used).toBe(0);
    await f.gateway.advanceTimers();
    const after = await timerState();
    expect(after).toMatchObject({
      is_running: false,
      phase: before.phase,
      last_activity_at: before.last_activity_at,
    });
    expect(BigInt(after.commit_revision)).toBe(
      BigInt(before.commit_revision) + 1n,
    );
  });
  it('allows own resume during grace and terminal native leave releases immediately', async () => {
    const first = await enter();
    await f.timers.start(board.id, 1);
    drop(first);
    expect(f.gateway.capacitySnapshot().used).toBe(1);
    const resumed = await enter(
      candidate(),
      board.id,
      first.input.admissionId,
      'resume',
    );
    expect(resumed.ack.ok).toBe(true);
    expect((await timerState()).is_running).toBe(true);
    drop(resumed, true);
    expect(f.gateway.capacitySnapshot().used).toBe(0);
    await gatewayInternals(f.gateway).coordinator.run(board.id, () =>
      Promise.resolve(),
    );
    expect((await timerState()).is_running).toBe(false);
  });
  it('rechecks deadline after ACL awaits, stopping the old epoch using the held SQL client', async () => {
    const first = await enter();
    await f.timers.start(board.id, 1);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(initialNow + 100);
    drop(first);
    const getRole = stub<typeof f.service.roleGet>(
      f.service.roleGet.bind(f.service),
    );
    jest.spyOn(f.service, 'roleGet').mockImplementationOnce(async (...args) => {
      const role = await getRole(...args);
      clock.mockReturnValue(initialNow + 100 + RECONNECT_GRACE_MS);
      return role;
    });
    const next = await enter(
      candidate(),
      board.id,
      first.input.admissionId,
      'resume',
    );
    expect(next.ack.ok).toBe(true);
    expect((await timerState()).is_running).toBe(false);
    await f.timers.start(board.id, 2);
    await f.gateway.advanceTimers();
    expect((await timerState()).is_running).toBe(true);
  });
  it('rolls empty-stop back without publication, retains its intent and retries without touching activity', async () => {
    const first = await enter();
    await f.timers.start(board.id, 1);
    const before = await timerState();
    // Remove only runtime occupancy to control the scheduler transaction exactly.
    gatewayInternals(f.gateway).capacity.detach(first.socket.id, false);
    first.frames.length = 0;
    const stop = stub<typeof f.timers.stop>(f.timers.stop.bind(f.timers));
    const failure = jest
      .spyOn(f.timers, 'stop')
      .mockImplementationOnce(async (...args) => {
        await stop(...args);
        throw new Error('CAPACITY_TEST_STOP_ROLLBACK');
      });
    await expect(f.gateway.advanceTimers()).rejects.toThrow(
      'CAPACITY_TEST_STOP_ROLLBACK',
    );
    expect(await timerState()).toEqual(before);
    expect(
      first.frames.filter((frame) =>
        JSON.stringify(frame.payload).includes('state:timer'),
      ),
    ).toEqual([]);
    expect(f.gateway.capacitySnapshot().used).toBe(0);
    failure.mockRestore();
    await f.gateway.advanceTimers();
    expect(await timerState()).toMatchObject({
      is_running: false,
      phase: before.phase,
      last_activity_at: before.last_activity_at,
    });
  });
  it('boot recovery suppresses expiry during its window and stops nonexpired orphan timers too', async () => {
    const later = await f.board(owner);
    await f.timers.start(board.id, 1);
    await f.timers.start(later.id, 10);
    await f.pool.query(
      "UPDATE board_timer SET started_at=clock_timestamp()-interval '2 minutes' WHERE board_id=$1",
      [board.id],
    );
    await f.gateway.advanceTimers();
    expect(await timerState()).toMatchObject({
      is_running: true,
      phase: 'brainstorm',
    });
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(initialNow + RECONNECT_GRACE_MS + 1000);
    await f.gateway.advanceTimers();
    expect(await timerState()).toMatchObject({
      is_running: false,
      phase: 'brainstorm',
    });
    expect(await timerState(later.id)).toMatchObject({
      is_running: false,
      phase: 'brainstorm',
    });
    expect(f.gateway.capacitySnapshot().used).toBe(0);
  });
  it('continues an active board expiry when another empty board stop fails, then retries the stop', async () => {
    const first = await enter();
    await f.timers.start(board.id, 1);
    gatewayInternals(f.gateway).capacity.detach(first.socket.id, false);
    const active = await f.board(owner);
    expect((await enter(candidate(), active.id)).ack.ok).toBe(true);
    await f.timers.start(active.id, 1);
    await f.pool.query(
      "UPDATE board_timer SET started_at=clock_timestamp()-interval '2 minutes' WHERE board_id=$1",
      [active.id],
    );
    const stop = stub<typeof f.timers.stop>(f.timers.stop.bind(f.timers));
    const failing = jest
      .spyOn(f.timers, 'stop')
      .mockImplementation(async (id, client) => {
        if (id === board.id)
          throw new Error('CAPACITY_TEST_ONE_BOARD_STOP_FAILURE');
        return await stop(id, client);
      });
    await expect(f.gateway.advanceTimers()).rejects.toThrow(
      'CAPACITY_TEST_ONE_BOARD_STOP_FAILURE',
    );
    expect(await timerState(active.id)).toMatchObject({
      phase: 'voting',
      is_running: false,
    });
    expect((await timerState()).is_running).toBe(true);
    expect(
      gatewayInternals(f.gateway).capacity.stopVersion(board.id),
    ).toBeDefined();
    failing.mockRestore();
    await f.gateway.advanceTimers();
    expect(await timerState()).toMatchObject({
      phase: 'brainstorm',
      is_running: false,
    });
  });
  it('does not falsely confirm a rolled-back stop from an already existing same admission ID', async () => {
    const first = await enter();
    await f.timers.start(board.id, 1);
    const before = await timerState();
    jest
      .spyOn(Date, 'now')
      .mockReturnValue(initialNow + RECONNECT_GRACE_MS + 1000);
    gatewayInternals(f.gateway).capacity.detach(first.socket.id, false);
    const retry = jest
      .spyOn(
        stub<{ queueEmptyStop: (id: string) => void }>(f.gateway),
        'queueEmptyStop',
      )
      .mockImplementation(() => {});
    const transaction = stub<typeof f.boards.transaction>(
      f.boards.transaction.bind(f.boards),
    );
    let faulted = false;
    jest.spyOn(f.boards, 'transaction').mockImplementation((operation) =>
      transaction(async (db: PoolClient) => {
        const value = await operation(db);
        if (!faulted) {
          faulted = true;
          throw Object.assign(new Error('CAPACITY_TEST_UNKNOWN_STOP'), {
            commitUnknown: true,
          });
        }
        return value;
      }),
    );
    first.frames.length = 0;
    const next = await enter(
      candidate(),
      board.id,
      first.input.admissionId,
      'resume',
    );
    expect(next.ack).toMatchObject({ ok: false, code: 'COMMIT_UNKNOWN' });
    expect(await timerState()).toEqual(before);
    expect(
      next.frames.filter((frame) => frame.event === 'board:state'),
    ).toEqual([]);
    expect(
      first.frames.filter((frame) =>
        JSON.stringify(frame.payload).includes('state:timer'),
      ),
    ).toEqual([]);
    expect(f.gateway.capacitySnapshot().used).toBe(0);
    retry.mockRestore();
    await f.gateway.advanceTimers();
    expect((await timerState()).is_running).toBe(false);
  });
});
