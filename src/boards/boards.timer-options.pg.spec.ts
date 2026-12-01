import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  commandIntent,
  gate,
  r3Describe,
  r3Fixture,
} from '../../test/r3-fixture';
import { editInternals, gatewayInternals } from '../../test/test-types';
import type { FixtureSocket } from '../../test/test-types';
import type { AuthUserExtended } from '../auth/auth.context';
import type { BoardRow, BoardTimer } from './boards.types';
import { SeriesService } from './series/service';
import { SeriesRepository } from './series/repository';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { ColumnsRepository } from '../columns/columns.repository';
import { testRates } from '../../test/auth-fixture';

r3Describe('Board timer auto-transition PostgreSQL', () => {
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
    f.coordinator.edits.destroy();
  });
  afterAll(async () => {
    await f?.close();
  });
  const intent = (s = socket) => ({
    boardId: board.id,
    joinRequestId: s.data.boardBinding!.joinRequestId,
    ...commandIntent(),
  });
  const toggle = (enabled: boolean, s = socket) =>
    f.gateway.handleTimerAutoTransitionSet({ ...intent(s), enabled }, s);
  const state = async () => (await f.boards.getBoardById(board.id))!;
  const seedDue = async () => {
    await f.timers.start(board.id, 1);
    await f.pool.query(
      "UPDATE board_timer SET started_at=clock_timestamp()-interval '61 seconds' WHERE board_id=$1",
      [board.id],
    );
    return await f.timers.get(board.id);
  };
  const instant = (value: BoardTimer['started_at']) =>
    value === null ? null : new Date(value).toISOString();
  const sync = async (s = socket) => {
    expect(
      await f.gateway.handleSync(
        {
          boardId: board.id,
          joinRequestId: s.data.boardBinding!.joinRequestId,
          requestId: randomUUID(),
        },
        s,
      ),
    ).toMatchObject({ ok: true });
    return f.events.findLast((e) => e.event === 'board:state')!.payload as {
      board: BoardRow & { timers: BoardTimer };
    };
  };
  const waitBlocked = async (holder: PoolClient) => {
    const { rows } = await holder.query<{ pid: number }>(
      'SELECT pg_backend_pid() AS pid',
    );
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      if (
        (
          await f.observer.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [rows[0].pid],
          )
        ).rowCount
      )
        return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('Expected real PostgreSQL board lock contention');
  };

  it('defaults ON and persists OFF in normal and anonymous event/snapshot projections across a second client', async () => {
    expect((await state()).timer_auto_transition).toBe(true);
    board = await f.board(owner, 'brainstorm', null, true);
    socket = f.socket(owner, board.id);
    await sync();
    f.events.length = 0;
    expect(await toggle(false)).toMatchObject({
      ok: true,
      status: 'applied',
      replayed: false,
    });
    expect(
      f.events
        .filter((e) => e.event === 'state:board:timer-settings')
        .map((e) => e.payload),
    ).toEqual([{ id: board.id, timer_auto_transition: false }]);
    const second = f.socket(owner, board.id);
    expect((await sync(second)).board.timer_auto_transition).toBe(false);
    await f.boards.changePhase(board.id, 'created');
    expect(await toggle(true)).toMatchObject({ ok: true });
    await f.boards.changePhase(board.id, 'closed');
    const before = await state();
    expect(await toggle(false)).toMatchObject({
      ok: false,
      code: 'ACTION_NOT_ALLOWED_IN_PHASE',
    });
    expect(await state()).toEqual(before);
  });

  it('keeps standard durable noop/replay, fingerprints and validation without repeating events', async () => {
    const input = { ...intent(), enabled: false };
    expect(
      await f.gateway.handleTimerAutoTransitionSet(input, socket),
    ).toMatchObject({ ok: true, status: 'applied' });
    const after = await state();
    f.events.length = 0;
    expect(
      await f.gateway.handleTimerAutoTransitionSet(input, socket),
    ).toMatchObject({ ok: true, replayed: true });
    expect(await state()).toEqual(after);
    expect(
      await f.gateway.handleTimerAutoTransitionSet(
        { ...input, enabled: true },
        socket,
      ),
    ).toMatchObject({ ok: false, code: 'COMMAND_ID_REUSED' });
    expect(await toggle(false)).toMatchObject({ ok: true, status: 'noop' });
    expect(BigInt((await state()).commit_revision)).toBe(
      BigInt(after.commit_revision) + 1n,
    );
    expect(f.events).toEqual([]);
    for (const enabled of [undefined, null, 'false', 0, {}]) {
      expect(
        await f.gateway.handleTimerAutoTransitionSet(
          { ...intent(), enabled: enabled as boolean },
          socket,
        ),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    }
  });

  it('checks current owner/moderator rights and rejects a waiting demoted moderator', async () => {
    const moderator = await f.user('google');
    await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    const other = f.socket(moderator, board.id);
    expect(await toggle(false, other)).toMatchObject({ ok: true });
    const lock = await f.pool.connect();
    let pending: ReturnType<typeof toggle> | undefined;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        board.id,
      ]);
      await f.boards.roleSet(
        board.id,
        moderator.sub,
        'participant',
        'public',
        lock,
      );
      pending = toggle(true, other);
      await waitBlocked(lock);
      await lock.query('COMMIT');
      expect(await pending).toMatchObject({
        ok: false,
        code: 'BOARD_MANAGE_FORBIDDEN',
      });
      expect((await state()).timer_auto_transition).toBe(false);
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    await f.boards.roleSet(board.id, moderator.sub, 'readonly', 'public');
    expect(await toggle(true, other)).toMatchObject({
      ok: false,
      code: 'BOARD_MANAGE_FORBIDDEN',
    });
    await f.pool.query(
      'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
      [board.id, moderator.sub],
    );
    // Qualified registration may still resolve to a participant; neither grants management.
    expect(await toggle(true, other)).toMatchObject({ ok: false });
  });

  it.each(['brainstorm', 'voting', 'discussion'] as const)(
    'expires OFF in %s without changing phase/Blind flags or timer deadline and only once',
    async (phase) => {
      await f.boards.changePhase(board.id, phase);
      await f.pool.query(
        'UPDATE boards SET hide_ideas=true,hide_votes=true WHERE id=$1',
        [board.id],
      );
      await toggle(false);
      const running = await seedDue();
      const before = await state();
      f.events.length = 0;
      await f.gateway.advanceTimers();
      const after = await state();
      expect(after).toMatchObject({
        phase,
        hide_ideas: true,
        hide_votes: true,
        timer_auto_transition: false,
      });
      expect(BigInt(after.commit_revision)).toBe(
        BigInt(before.commit_revision) + 1n,
      );
      expect(
        f.events
          .filter((e) => !['board:event'].includes(e.event))
          .map((e) => e.event),
      ).toEqual(['state:timer']);
      expect((await f.timers.get(board.id)).is_running).toBe(false);
      expect(instant((await f.timers.get(board.id)).started_at)).toBe(
        instant(running.started_at),
      );
      expect((await sync()).board).toMatchObject({
        phase,
        timer_auto_transition: false,
        timers: { is_running: false },
      });
      expect(instant((await sync()).board.timers.started_at)).toBe(
        instant(running.started_at),
      );
      f.events.length = 0;
      await f.gateway.advanceTimers();
      expect(await state()).toEqual(after);
      expect(f.events).toEqual([]);
      expect(await toggle(true)).toMatchObject({ ok: true });
      await f.gateway.advanceTimers();
      expect((await state()).phase).toBe(phase);
      expect(instant((await f.timers.get(board.id)).started_at)).toBe(
        instant(running.started_at),
      );
    },
  );

  it.each([false, true])(
    'rejects a changed setting after an unprocessed deadline under old mode %s, retaining noop',
    async (old) => {
      if (!old) await toggle(false);
      await seedDue();
      const before = await state();
      const receipts = await f.pool.query(
        'SELECT count(*) FROM board_command_receipts WHERE board_id=$1',
        [board.id],
      );
      f.events.length = 0;
      expect(await toggle(!old)).toMatchObject({
        ok: false,
        code: 'TIMER_ALREADY_EXPIRED',
      });
      expect(await state()).toEqual(before);
      expect(
        (
          await f.pool.query(
            'SELECT count(*) FROM board_command_receipts WHERE board_id=$1',
            [board.id],
          )
        ).rows,
      ).toEqual(receipts.rows);
      expect(f.events).toEqual([]);
      expect(await toggle(old)).toMatchObject({ ok: true, status: 'noop' });
      await f.gateway.advanceTimers();
      expect((await state()).phase).toBe(old ? 'voting' : 'brainstorm');
    },
  );

  it('preserves own and foreign edit IDs, owner sockets and absolute lease TTL without heartbeats through OFF expiry', async () => {
    const other = await f.user('google');
    const second = f.socket(other, board.id);
    const ids: string[] = [];
    for (const s of [socket, second]) {
      const result = await f.gateway.handleNewCard(
        { ...intent(s), columnId: board.columns[0], text: 'Draft base' },
        s,
      );
      if (!result.ok || !result.result.refs.cardId)
        throw new Error('Expected card');
      ids.push(result.result.refs.cardId);
      expect(
        await f.gateway.handleEditStart(
          { ...intent(s), cardId: ids.at(-1)! },
          s,
        ),
      ).toMatchObject({ ok: true });
    }
    const leases = gatewayInternals(f.gateway).cardEdits;
    const before = [...editInternals(leases).leases.values()]
      .filter((l) => l.boardId === board.id)
      .map((l) => ({
        cardId: l.cardId,
        editId: l.editId,
        socketId: l.socketId,
        expiresAt: l.expiresAt,
      }));
    await toggle(false);
    await seedDue();
    await f.gateway.advanceTimers();
    const after = [...editInternals(leases).leases.values()]
      .filter((l) => l.boardId === board.id)
      .map((l) => ({
        cardId: l.cardId,
        editId: l.editId,
        socketId: l.socketId,
        expiresAt: l.expiresAt,
      }));
    expect(after).toEqual(before);
    expect((await sync(second)).board.phase).toBe('brainstorm');
    expect(
      leases
        .snapshot(board.id)
        .map((l) => l.editId)
        .sort(),
    ).toEqual(before.map((l) => l.editId).sort());
  });

  it('preserves presentation session, target and version through discussion OFF expiry', async () => {
    const result = await f.gateway.handleNewCard(
      { ...intent(), columnId: board.columns[0], text: 'Present me' },
      socket,
    );
    if (!result.ok || !result.result.refs.cardId)
      throw new Error('Expected card');
    await f.gateway.handlePhaseSet(
      { ...intent(), targetPhase: 'discussion' },
      socket,
    );
    expect(
      await f.gateway.handlePresentationStart(
        {
          ...intent(),
          epoch: f.coordinator.epoch,
          targetCardId: result.result.refs.cardId,
          expectedVersion: 0,
        },
        socket,
      ),
    ).toMatchObject({ ok: true });
    const before = f.coordinator.presentation.read(board.id);
    await toggle(false);
    await seedDue();
    await f.gateway.advanceTimers();
    expect(f.coordinator.presentation.read(board.id)).toEqual(before);
  });

  it.each(['start', 'stop', 'phase', 'toggle'] as const)(
    'skips expiry while independent %s holds the board and uses committed state',
    async (op) => {
      await toggle(false);
      await seedDue();
      const lock = await f.pool.connect();
      try {
        await lock.query('BEGIN');
        await lock.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          board.id,
        ]);
        if (op === 'start') await f.timers.start(board.id, 2, lock);
        if (op === 'stop') await f.timers.stop(board.id, lock);
        if (op === 'phase')
          await f.boards.changePhase(board.id, 'discussion', undefined, lock);
        // This independent SQL setting writer simulates a value committed before the deadline.
        if (op === 'toggle')
          await lock.query(
            'UPDATE boards SET timer_auto_transition=true WHERE id=$1',
            [board.id],
          );
        expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
        await lock.query('COMMIT');
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      await f.gateway.advanceTimers();
      expect((await state()).phase).toBe(
        op === 'phase'
          ? 'discussion'
          : op === 'toggle'
            ? 'voting'
            : 'brainstorm',
      );
      expect((await f.timers.get(board.id)).is_running).toBe(op === 'start');
    },
  );

  it.each(['start', 'stop', 'phase', 'toggle'] as const)(
    'allows independent %s continuation after the OFF expiry transaction commits',
    async (op) => {
      await toggle(false);
      const running = await seedDue();
      const reached = gate(),
        proceed = gate();
      const transaction = f.boards.transaction.bind(
        f.boards,
      ) as typeof f.boards.transaction;
      let expiryClient!: PoolClient;
      jest.spyOn(f.boards, 'transaction').mockImplementationOnce((work) =>
        transaction(async (db) => {
          expiryClient = db;
          const result = await work(db);
          reached.release();
          await proceed.wait;
          return result;
        }),
      );
      const expiry = f.boards.advanceExpiredTimers(board.id);
      await reached.wait;
      let continuation!: Promise<unknown>;
      try {
        if (op === 'start')
          continuation = f.gateway.startTimer(
            { ...intent(), minutes: 2 },
            socket,
          );
        if (op === 'stop') continuation = f.gateway.stopTimer(intent(), socket);
        if (op === 'phase')
          continuation = f.gateway.handlePhaseSet(
            { ...intent(), targetPhase: 'discussion' },
            socket,
          );
        if (op === 'toggle') continuation = toggle(true);
        await waitBlocked(expiryClient);
      } finally {
        proceed.release();
      }
      expect((await expiry)[0]).toMatchObject({
        phase: 'brainstorm',
        timer_auto_transition: false,
      });
      expect(await continuation).toMatchObject({ ok: true });
      expect((await state()).phase).toBe(
        op === 'phase' ? 'discussion' : 'brainstorm',
      );
      if (op === 'toggle') {
        expect(instant((await f.timers.get(board.id)).started_at)).toBe(
          instant(running.started_at),
        );
        expect((await state()).timer_auto_transition).toBe(true);
      }
      expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
    },
  );

  it('rechecks the SQL deadline after waiting on a board lock', async () => {
    await toggle(false);
    await f.timers.start(board.id, 1);
    const lock = await f.pool.connect();
    let pending: ReturnType<typeof toggle> | undefined;
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        board.id,
      ]);
      pending = toggle(true);
      await waitBlocked(lock);
      await lock.query(
        "UPDATE board_timer SET started_at=clock_timestamp()-interval '61 seconds' WHERE board_id=$1",
        [board.id],
      );
      await lock.query('COMMIT');
      expect(await pending).toMatchObject({
        ok: false,
        code: 'TIMER_ALREADY_EXPIRED',
      });
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    expect((await state()).timer_auto_transition).toBe(false);
    await f.gateway.advanceTimers();
    expect((await state()).phase).toBe('brainstorm');
  });

  it('rolls back settings, revision and receipt without a mutation event when SQL fails after update', async () => {
    const before = await state();
    await f.pool
      .query(`CREATE FUNCTION timer_options_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'TIMER_OPTIONS_AFTER_UPDATE'; END $$;
      CREATE TRIGGER timer_options_fail BEFORE UPDATE OF commit_revision ON boards FOR EACH ROW EXECUTE FUNCTION timer_options_fail();`);
    try {
      f.events.length = 0;
      expect(await toggle(false)).toMatchObject({ ok: false });
      expect(await state()).toEqual(before);
      expect(f.events).toEqual([]);
    } finally {
      await f.pool.query(
        'DROP TRIGGER timer_options_fail ON boards; DROP FUNCTION timer_options_fail()',
      );
    }
  });

  it('rolls back OFF expiry marker and revision without publication on failure', async () => {
    await toggle(false);
    await seedDue();
    const before = await state();
    await f.pool
      .query(`CREATE FUNCTION timer_options_fail_expiry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NOT EXISTS(SELECT 1 FROM board_timer WHERE board_id=OLD.id AND NOT is_running AND started_at IS NOT NULL) THEN RAISE EXCEPTION 'MISSING_STOPPED_MARKER'; END IF;
      RAISE EXCEPTION 'TIMER_OPTIONS_AFTER_TIMER'; END $$;
      CREATE TRIGGER timer_options_fail_expiry BEFORE UPDATE OF commit_revision ON boards FOR EACH ROW EXECUTE FUNCTION timer_options_fail_expiry();`);
    try {
      f.events.length = 0;
      await expect(f.gateway.advanceTimers()).rejects.toThrow(
        'TIMER_OPTIONS_AFTER_TIMER',
      );
      expect(await state()).toEqual(before);
      expect(f.events).toEqual([]);
    } finally {
      await f.pool.query(
        'DROP TRIGGER timer_options_fail_expiry ON boards; DROP FUNCTION timer_options_fail_expiry()',
      );
    }
    await f.gateway.advanceTimers();
    expect((await state()).phase).toBe('brainstorm');
    expect((await f.timers.get(board.id)).is_running).toBe(false);
  });

  it('publishes the same-client settings payload after commit and before ACK without touching the active deadline', async () => {
    await f.timers.start(board.id, 2);
    const timer = await f.timers.get(board.id);
    const order: string[] = [];
    const transaction = f.boards.transaction.bind(
      f.boards,
    ) as typeof f.boards.transaction;
    jest.spyOn(f.boards, 'transaction').mockImplementationOnce(async (work) => {
      const value = await transaction(async (db) => {
        const result = await work(db);
        expect(
          (
            await f.observer.query<{ timer_auto_transition: boolean }>(
              'SELECT timer_auto_transition FROM boards WHERE id=$1',
              [board.id],
            )
          ).rows[0].timer_auto_transition,
        ).toBe(true);
        expect(
          (
            await db.query<{ timer_auto_transition: boolean }>(
              'SELECT timer_auto_transition FROM boards WHERE id=$1',
              [board.id],
            )
          ).rows[0].timer_auto_transition,
        ).toBe(false);
        order.push('uncommitted');
        return result;
      });
      order.push('commit');
      return value;
    });
    const emit = socket.emit.bind(socket) as typeof socket.emit;
    socket.emit = (event: string, payload: unknown) => {
      if (event === 'board:event') order.push('event');
      return emit(event, payload);
    };
    const ack = await toggle(false);
    order.push('ack');
    expect(ack).toMatchObject({ ok: true, needsSync: false });
    expect(order).toEqual(['uncommitted', 'commit', 'event', 'ack']);
    expect(
      f.events.findLast((e) => e.event === 'state:board:timer-settings')!
        .payload,
    ).toEqual({ id: board.id, timer_auto_transition: false });
    expect(await f.timers.get(board.id)).toEqual(timer);
  });

  it.each([false, true])(
    'uses a valid active toggle to %s committed while the timer crosses its deadline',
    async (enabled) => {
      if (enabled) await toggle(false);
      await f.timers.start(board.id, 1);
      const reached = gate(),
        proceed = gate();
      const transaction = f.boards.transaction.bind(
        f.boards,
      ) as typeof f.boards.transaction;
      jest.spyOn(f.boards, 'transaction').mockImplementationOnce((work) =>
        transaction(async (db) => {
          const value = await work(db);
          await db.query(
            "UPDATE board_timer SET started_at=clock_timestamp()-interval '61 seconds' WHERE board_id=$1",
            [board.id],
          );
          reached.release();
          await proceed.wait;
          return value;
        }),
      );
      const setting = toggle(enabled);
      await reached.wait;
      try {
        expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
      } finally {
        proceed.release();
      }
      expect(await setting).toMatchObject({ ok: true });
      await f.gateway.advanceTimers();
      expect((await state()).phase).toBe(enabled ? 'voting' : 'brainstorm');
      expect((await f.timers.get(board.id)).is_running).toBe(false);
    },
  );

  it('lets a permitted settings change commit before a waiting role revocation continues', async () => {
    const actor = await f.user('google');
    await f.boards.roleSet(board.id, actor.sub, 'moderator', 'public');
    const second = f.socket(actor, board.id);
    const reached = gate(),
      proceed = gate();
    const transaction = f.boards.transaction.bind(
      f.boards,
    ) as typeof f.boards.transaction;
    let settingClient!: PoolClient;
    jest.spyOn(f.boards, 'transaction').mockImplementationOnce((work) =>
      transaction(async (db) => {
        settingClient = db;
        const result = await work(db);
        reached.release();
        await proceed.wait;
        return result;
      }),
    );
    const setting = toggle(false, second);
    await reached.wait;
    let revoke!: Promise<unknown>;
    try {
      revoke = f.boards.roleSet(board.id, actor.sub, 'readonly', 'public');
      await waitBlocked(settingClient);
    } finally {
      proceed.release();
    }
    expect(await setting).toMatchObject({ ok: true });
    await revoke;
    expect((await state()).timer_auto_transition).toBe(false);
    expect(await toggle(true, second)).toMatchObject({
      ok: false,
      code: 'BOARD_MANAGE_FORBIDDEN',
    });
  });

  it('keeps new series continuations ON when the previous board was OFF', async () => {
    await toggle(false);
    await f.boards.changePhase(board.id, 'closed');
    const series = new SeriesService(
      f.boards,
      new SeriesRepository(),
      f.sessions,
      f.coordinator,
      new CommandReceiptsRepository(f.boards),
      new ColumnsRepository(f.pool),
      testRates(),
    );
    const context = await series.context(owner, board.id);
    const next = await series.continue(owner, board.id, {
      ...commandIntent(),
      expectedContinuationVersion: context.continuation.version,
      seriesName: 'Timer options',
      board: {
        name: 'Next retro',
        columns: [
          { name: 'Good', color: 'blue' },
          { name: 'Improve', color: 'coral' },
        ],
        access: { mode: 'public' },
      },
    });
    expect(
      (await f.boards.getBoardById(next.result.refs.boardId!))!
        .timer_auto_transition,
    ).toBe(true);
  });

  it('keeps empty-board cleanup authoritative for an overdue OFF timer', async () => {
    await toggle(false);
    await seedDue();
    gatewayInternals(f.gateway).capacity.detach(socket.id, false);
    await f.gateway.advanceTimers();
    expect((await state()).phase).toBe('brainstorm');
    expect(await f.timers.get(board.id)).toMatchObject({
      is_running: false,
      started_at: null,
    });
  });
});
