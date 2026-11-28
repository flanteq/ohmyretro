import { r3Describe, r3Fixture, gate } from '../../../test/r3-fixture';
import { BoardTrashRepository } from '../trash/board-trash.repository';
import { ExportRepository } from './export.repository';
import { exportOptions } from './export.types';

r3Describe('Export lifecycle capture and handoff PostgreSQL barriers', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let exports: ExportRepository;
  let trash: BoardTrashRepository;
  const signal = () => new AbortController().signal;
  beforeEach(async () => {
    f = await r3Fixture();
    exports = new ExportRepository(f.pool, f.sessions, f.service);
    trash = new BoardTrashRepository(f.pool);
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await f?.close();
  });
  async function lifecycle(id: string, owner: string, restore = false) {
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      const board = await trash.lock(db, id);
      if (!board) throw new Error('Missing synthetic board');
      await trash.lockSeries(db, board);
      const result = restore
        ? await trash.restore(db, board)
        : await trash.markTrashed(db, board, owner);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }
  async function waitBlocked(pid: number, blocker = false) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const found = (
        await f.observer.query<{ blocked: boolean }>(
          blocker
            ? 'SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE $1=ANY(pg_blocking_pids(a.pid))) AS blocked'
            : 'SELECT cardinality(pg_blocking_pids($1))>0 AS blocked',
          [pid],
        )
      ).rows[0].blocked;
      if (found) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Expected real PostgreSQL lock wait');
  }
  it('hides trashed reports and rejects missing or old generation before accepting a restored export', async () => {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    await expect(
      exports.status(board.id, owner, signal()),
    ).resolves.toMatchObject({
      lifecycleGeneration: '0',
      canExport: true,
    });
    const accepted = jest.fn();
    await lifecycle(board.id, owner.sub);
    await expect(exports.status(board.id, owner, signal())).rejects.toThrow(
      'BOARD_NOT_FOUND',
    );
    await expect(
      exports.capture(
        board.id,
        owner,
        exportOptions({ format: 'markdown', expectedLifecycleGeneration: '0' }),
        signal(),
        accepted,
      ),
    ).rejects.toThrow('BOARD_NOT_FOUND');
    await lifecycle(board.id, owner.sub, true);
    for (const generation of [undefined, '0'])
      await expect(
        exports.capture(
          board.id,
          owner,
          exportOptions({
            format: 'markdown',
            expectedLifecycleGeneration: generation,
          }),
          signal(),
          accepted,
        ),
      ).rejects.toThrow('BOARD_LIFECYCLE_STALE');
    expect(accepted).not.toHaveBeenCalled();
    await expect(
      exports.status(board.id, owner, signal()),
    ).resolves.toMatchObject({ lifecycleGeneration: '2', canExport: true });
    const frozen = await exports.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown', expectedLifecycleGeneration: '2' }),
      signal(),
      accepted,
    );
    expect(frozen.lifecycleGeneration).toBe('2');
    expect(accepted).toHaveBeenCalledTimes(1);
    const send = jest.fn();
    await exports.handoff(board.id, owner, frozen, signal(), send);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('does not deliver the old rendered snapshot after trash and restoration of the same UUID', async () => {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    const frozen = await exports.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown' }),
      signal(),
    );
    await lifecycle(board.id, owner.sub);
    await lifecycle(board.id, owner.sub, true);
    const send = jest.fn();
    await expect(
      exports.handoff(board.id, owner, frozen, signal(), send),
    ).rejects.toThrow('BOARD_LIFECYCLE_STALE');
    expect(send).not.toHaveBeenCalled();
  });
  it('rechecks a board hidden by the writer that a handoff actually waited for', async () => {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    const frozen = await exports.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown' }),
      signal(),
    );
    const db = await f.pool.connect();
    const send = jest.fn();
    let pending: Promise<void> | undefined;
    try {
      await db.query('BEGIN');
      const locked = await trash.lock(db, board.id);
      if (!locked) throw new Error('Missing synthetic board');
      const pid = (
        await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await trash.markTrashed(db, locked, owner.sub);
      pending = exports.handoff(board.id, owner, frozen, signal(), send);
      void pending.catch(() => {});
      await waitBlocked(pid, true);
      expect(send).not.toHaveBeenCalled();
      await db.query('COMMIT');
      await expect(pending).rejects.toThrow('BOARD_NOT_FOUND');
      expect(send).not.toHaveBeenCalled();
    } finally {
      await db.query('ROLLBACK').catch(() => {});
      db.release();
      await pending?.catch(() => {});
    }
  });
  it('allows a handoff already holding the read lock and serializes trash after its enqueue', async () => {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    const frozen = await exports.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown' }),
      signal(),
    );
    const entered = gate(),
      finishRead = gate();
    const originalFinal = f.sessions.final.bind(
      f.sessions,
    ) as typeof f.sessions.final;
    jest.spyOn(f.sessions, 'final').mockImplementation(async (db, actor) => {
      await originalFinal(db, actor);
      entered.release();
      await finishRead.wait;
    });
    const send = jest.fn();
    const handing = exports.handoff(board.id, owner, frozen, signal(), send);
    void handing.catch(() => {});
    const writer = await f.pool.connect();
    let writing: Promise<unknown> | undefined;
    try {
      await entered.wait;
      expect(send).not.toHaveBeenCalled();
      await writer.query('BEGIN');
      const pid = (
        await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      writing = (async () => {
        const locked = await trash.lock(writer, board.id);
        if (!locked) throw new Error('Missing synthetic board');
        await trash.markTrashed(writer, locked, owner.sub);
      })();
      void writing.catch(() => {});
      await waitBlocked(pid);
      finishRead.release();
      await handing;
      await writing;
      await writer.query('COMMIT');
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      finishRead.release();
      await writer.query('ROLLBACK').catch(() => {});
      writer.release();
      await handing.catch(() => {});
      await writing?.catch(() => {});
    }
  });
});
