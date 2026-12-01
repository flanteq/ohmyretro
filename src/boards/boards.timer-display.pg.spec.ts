import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  commandIntent,
  gate,
  r3Describe,
  r3Fixture,
} from '../../test/r3-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import type { FixtureSocket } from '../../test/test-types';
import type { BoardTimer } from './boards.types';

r3Describe('Timer display expiry markers on PostgreSQL', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let owner: AuthUserExtended;
  let board: { id: string; columns: string[] };
  let socket: FixtureSocket;

  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  beforeEach(async () => {
    owner = await f.user('google');
    board = await f.board(owner);
    socket = f.socket(owner, board.id);
    f.events.length = 0;
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await f?.close();
  });

  const intent = () => ({
    boardId: board.id,
    joinRequestId: socket.data.boardBinding!.joinRequestId,
    ...commandIntent(),
  });
  const instant = (value: BoardTimer['started_at']) =>
    value === null ? null : new Date(value).toISOString();
  const state = async () => {
    const value = await f.boards.getBoardById(board.id);
    if (!value) throw new Error('Expected fixture board');
    return value;
  };
  const seedDue = async () => {
    await f.timers.start(board.id, 1);
    await f.pool.query(
      "UPDATE board_timer SET started_at=clock_timestamp()-interval '61 seconds' WHERE board_id=$1",
      [board.id],
    );
    return await f.timers.get(board.id);
  };
  const expectReset = async () => {
    expect(await f.timers.get(board.id)).toMatchObject({
      duration_minutes: 1,
      started_at: null,
      is_running: false,
    });
  };
  const waitBlocked = async (pid: number) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = await f.observer.query<{ blocked: boolean }>(
        'SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked',
        [pid],
      );
      if (result.rows[0].blocked) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Timer writer did not reach the actual SQL board lock');
  };

  it.each([
    ['brainstorm', 'voting'],
    ['voting', 'discussion'],
    ['discussion', 'closed'],
  ] as const)(
    'retains the expiry deadline through %s -> %s events and a fresh snapshot exactly once',
    async (previous, next) => {
      await f.boards.changePhase(board.id, previous);
      const running = await seedDue();
      f.events.length = 0;
      await f.gateway.advanceTimers();
      const stopped = await f.timers.get(board.id);
      expect(stopped).toMatchObject({
        duration_minutes: 1,
        is_running: false,
      });
      expect(instant(stopped.started_at)).toBe(instant(running.started_at));
      expect((await state()).phase).toBe(next);
      const changes = f.events.filter((message) =>
        ['state:board:phase', 'state:timer'].includes(message.event),
      );
      expect(changes.map((message) => message.event)).toEqual([
        'state:board:phase',
        'state:timer',
      ]);
      const phase = changes[0].payload as { phase: string; timers: BoardTimer };
      expect(phase.phase).toBe(next);
      expect(phase.timers).toEqual(changes[1].payload);
      expect(instant(phase.timers.started_at)).toBe(
        instant(running.started_at),
      );
      expect(phase.timers.is_running).toBe(false);

      const second = f.socket(owner, board.id);
      expect(
        await f.gateway.handleSync(
          {
            boardId: board.id,
            joinRequestId: second.data.boardBinding!.joinRequestId,
            requestId: randomUUID(),
          },
          second,
        ),
      ).toMatchObject({ ok: true });
      const snapshot = f.events.findLast(
        (message) => message.event === 'board:state',
      )!.payload as { board: { phase: string; timers: BoardTimer } };
      expect(snapshot.board.phase).toBe(next);
      expect(snapshot.board.timers.is_running).toBe(false);
      expect(instant(snapshot.board.timers.started_at)).toBe(
        instant(running.started_at),
      );
      const before = await state();
      f.events.length = 0;
      await f.gateway.advanceTimers();
      expect(await state()).toEqual(before);
      expect(f.events).toEqual([]);
    },
  );

  it.each(['running', 'expired'] as const)(
    'clears a %s timer immediately on manual stop and makes a repeated stop a noop',
    async (mode) => {
      await seedDue();
      if (mode === 'expired') await f.gateway.advanceTimers();
      expect(await f.gateway.stopTimer(intent(), socket)).toMatchObject({
        ok: true,
        status: 'applied',
      });
      await expectReset();
      expect(await f.gateway.stopTimer(intent(), socket)).toMatchObject({
        ok: true,
        status: 'noop',
      });
      await expectReset();
    },
  );

  it('replaces an expiry marker on restart and never creates a timer for an empty stop', async () => {
    expect(await f.gateway.stopTimer(intent(), socket)).toMatchObject({
      ok: true,
      status: 'noop',
    });
    expect(await f.timers.get(board.id)).toBeNull();
    const expired = await seedDue();
    await f.gateway.advanceTimers();
    expect(
      await f.gateway.startTimer({ ...intent(), minutes: 3 }, socket),
    ).toMatchObject({ ok: true });
    const started = await f.timers.get(board.id);
    expect(started).toMatchObject({ duration_minutes: 3, is_running: true });
    expect(new Date(started.started_at!).getTime()).toBeGreaterThan(
      new Date(expired.started_at!).getTime(),
    );
    expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
    expect((await state()).phase).toBe('voting');
  });

  it('clears markers on phase, HTTP close/reopen and inactive cleanup while an unchanged close stays a noop', async () => {
    await seedDue();
    await f.gateway.advanceTimers();
    expect(
      await f.gateway.handlePhaseSet(
        { ...intent(), targetPhase: 'discussion' },
        socket,
      ),
    ).toMatchObject({ ok: true });
    await expectReset();
    await seedDue();
    await f.gateway.advanceTimers();
    const expired = await f.timers.get(board.id);
    expect((await state()).phase).toBe('closed');
    expect(
      await f.gateway.httpPhase(
        board.id,
        owner,
        'closed',
        'board:state:close',
        commandIntent(),
      ),
    ).toMatchObject({ ok: true, status: 'noop' });
    expect(await f.timers.get(board.id)).toEqual(expired);
    expect(
      await f.gateway.httpPhase(
        board.id,
        owner,
        'created',
        'board:state:reopen',
        commandIntent(),
      ),
    ).toMatchObject({ ok: true });
    await expectReset();

    await f.boards.changePhase(board.id, 'brainstorm');
    await seedDue();
    await f.gateway.advanceTimers();
    expect(
      await f.gateway.httpPhase(
        board.id,
        owner,
        'closed',
        'board:state:close',
        commandIntent(),
      ),
    ).toMatchObject({ ok: true });
    await expectReset();

    await f.boards.changePhase(board.id, 'brainstorm');
    await seedDue();
    await f.gateway.advanceTimers();
    await f.pool.query(
      "UPDATE boards SET last_activity_at=clock_timestamp()-interval '13 hours' WHERE id=$1",
      [board.id],
    );
    expect(await f.boards.cleanupBoard(board.id, false)).toMatchObject({
      phase: 'closed',
    });
    await expectReset();
  });

  it.each(['start', 'stop', 'phase'] as const)(
    'skips a board held by an independent %s transaction and rechecks its committed timer',
    async (operation) => {
      await seedDue();
      const first = await f.pool.connect();
      try {
        await first.query('BEGIN');
        await first.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          board.id,
        ]);
        if (operation === 'start') await f.timers.start(board.id, 2, first);
        else if (operation === 'stop') await f.timers.stop(board.id, first);
        else await f.boards.changePhase(board.id, 'voting', undefined, first);
        expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
        await first.query('COMMIT');
      } finally {
        await first.query('ROLLBACK');
        first.release();
      }
      expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
      expect((await state()).phase).toBe(
        operation === 'phase' ? 'voting' : 'brainstorm',
      );
      expect(await f.timers.get(board.id)).toMatchObject(
        operation === 'start'
          ? { duration_minutes: 2, is_running: true }
          : { started_at: null, is_running: false },
      );
    },
  );

  it.each(['start', 'stop', 'phase'] as const)(
    'lets an independent %s writer continue after committed expiry without reusing the old deadline',
    async (operation) => {
      const running = await seedDue();
      const reached = gate(),
        proceed = gate();
      const transaction = f.boards.transaction.bind(
        f.boards,
      ) as typeof f.boards.transaction;
      let expiryClient!: PoolClient;
      // Pause before the real COMMIT; SQL and its locks use the actual PG client.
      jest.spyOn(f.boards, 'transaction').mockImplementationOnce((work) =>
        transaction(async (client) => {
          expiryClient = client;
          const result = await work(client);
          reached.release();
          await proceed.wait;
          return result;
        }),
      );
      const expiry = f.boards.advanceExpiredTimers(board.id);
      await reached.wait;
      let continuation!: Promise<void>;
      try {
        const { rows } = await expiryClient.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        if (operation === 'start') continuation = f.timers.start(board.id, 2);
        else if (operation === 'stop') continuation = f.timers.stop(board.id);
        else
          continuation = f.boards
            .changePhase(board.id, 'discussion')
            .then(() => {});
        await waitBlocked(rows[0].pid);
      } finally {
        proceed.release();
      }
      const [transition] = await expiry;
      expect(transition.phase).toBe('voting');
      expect(instant(transition.timers!.started_at)).toBe(
        instant(running.started_at),
      );
      await continuation;
      expect((await state()).phase).toBe(
        operation === 'phase' ? 'discussion' : 'voting',
      );
      const final = await f.timers.get(board.id);
      if (operation === 'start') {
        expect(final).toMatchObject({ duration_minutes: 2, is_running: true });
        expect(new Date(final.started_at!).getTime()).toBeGreaterThan(
          new Date(running.started_at!).getTime(),
        );
      } else
        expect(final).toMatchObject({ is_running: false, started_at: null });
      expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
    },
  );

  it('rolls back marker, phase and revision without an event when SQL fails after the timer update', async () => {
    await seedDue();
    const before = await state();
    await f.pool.query(`
      CREATE FUNCTION timer_display_fail_phase() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NOT EXISTS(SELECT 1 FROM board_timer WHERE board_id=OLD.id AND NOT is_running AND started_at IS NOT NULL) THEN
          RAISE EXCEPTION 'TIMER_TEST_MARKER_MISSING';
        END IF;
        RAISE EXCEPTION 'TIMER_TEST_AFTER_TIMER_UPDATE';
      END $$;
      CREATE TRIGGER timer_display_fail_phase BEFORE UPDATE OF phase ON boards
        FOR EACH ROW EXECUTE FUNCTION timer_display_fail_phase();
    `);
    try {
      f.events.length = 0;
      await expect(f.gateway.advanceTimers()).rejects.toThrow(
        'TIMER_TEST_AFTER_TIMER_UPDATE',
      );
      expect(await state()).toEqual(before);
      expect(f.events).toEqual([]);
    } finally {
      await f.pool.query(
        'DROP TRIGGER timer_display_fail_phase ON boards; DROP FUNCTION timer_display_fail_phase()',
      );
    }
    await f.gateway.advanceTimers();
    expect((await state()).phase).toBe('voting');
    expect(await f.timers.get(board.id)).toMatchObject({
      is_running: false,
      started_at: expect.any(Date) as unknown,
    });
  });
});
