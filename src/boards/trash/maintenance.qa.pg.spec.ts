import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { r3Describe, r3Fixture, gate } from '../../../test/r3-fixture';
import { stub } from '../../../test/test-types';
import { BoardTrashRepository } from './board-trash.repository';

r3Describe('Independent trash C2 maintenance and progress barriers', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let repo: BoardTrashRepository;
  beforeAll(async () => {
    f = await r3Fixture();
    repo = new BoardTrashRepository(f.pool);
  }, 30000);
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await f?.close();
  });

  async function captureSql<T>(operation: () => Promise<T>) {
    const db = await f.pool.connect();
    const query = db.query.bind(db) as PoolClient['query'];
    const release = db.release.bind(db) as PoolClient['release'];
    const commands: string[] = [];
    db.query = stub<PoolClient['query']>((...args: unknown[]) => {
      const sql = args[0];
      commands.push(
        typeof sql === 'string' ? sql : (sql as { text: string }).text,
      );
      const result: unknown = Reflect.apply(query, db, args);
      return result;
    });
    db.release = () => {};
    const connect = jest
      .spyOn(f.pool, 'connect')
      .mockImplementation(stub(() => Promise.resolve(db)));
    try {
      return { value: await operation(), commands };
    } finally {
      connect.mockRestore();
      db.query = query;
      db.release = release;
      db.release();
    }
  }
  async function transition(id: string, actor: string, restore = false) {
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      const board = await repo.lock(db, id);
      if (!board) throw new Error('Missing isolated board');
      await repo.lockSeries(db, board);
      const result = restore
        ? await repo.restore(db, board)
        : await repo.markTrashed(db, board, actor);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  it('keeps the seven-query progress path and still rejects a stale cached generation from the database', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'brainstorm');
    const socket = f.socket(owner, made.id),
      cursor = f.coordinator.cursor(socket.id)!;
    const request = {
      boardId: made.id,
      joinRequestId: socket.data.boardBinding!.joinRequestId,
      requestId: randomUUID(),
      expectedLifecycleGeneration: '0',
      subscriptionId: cursor.subscriptionId,
      known: { epoch: cursor.epoch, revision: cursor.revision },
    };
    const normal = await captureSql(() =>
      f.gateway.handleProgress(request, socket),
    );
    expect(normal.value.ok).toBe(true);
    expect(normal.commands).toHaveLength(7);
    expect(normal.commands[0]).toBe('BEGIN');
    expect(normal.commands.at(-1)).toBe('COMMIT');
    expect(
      normal.commands.some(
        (sql) => sql.includes('auth_sessions') && sql.includes('FOR SHARE'),
      ),
    ).toBe(true);
    expect(
      normal.commands.some(
        (sql) => sql.includes('FROM boards') && sql.includes('FOR UPDATE'),
      ),
    ).toBe(true);
    expect(
      normal.commands.some((sql) => sql.includes('FROM board_members')),
    ).toBe(true);
    expect(
      normal.commands.some((sql) => sql.includes('LEFT JOIN board_timer')),
    ).toBe(false);
    const badInput = await captureSql(() =>
      f.gateway.handleProgress(
        { ...request, expectedLifecycleGeneration: '1' },
        socket,
      ),
    );
    expect(badInput.value).toMatchObject({
      ok: false,
      code: 'BOARD_LIFECYCLE_STALE',
    });
    expect(badInput.commands).toHaveLength(0);
    // Simulate another process changing lifecycle before notification arrives:
    // the old binding and its valid-looking G0 must not replace SQL truth G2.
    await transition(made.id, owner.sub);
    await transition(made.id, owner.sub, true);
    expect(await f.gateway.handleProgress(request, socket)).toMatchObject({
      ok: false,
      code: 'BOARD_LIFECYCLE_STALE',
    });
  });

  it('pauses cancelled GC during trash including a previously selected item, then resumes with the original clock', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed'),
      id = randomUUID();
    await f.pool.query(
      "INSERT INTO action_items(id,source_board_id,title,status,cancelled_at) VALUES($1,$2,'Synthetic old cancellation','cancelled',clock_timestamp()-interval '8 days')",
      [id, made.id],
    );
    const clock = async () =>
      (
        await f.pool.query<{ value: string }>(
          'SELECT cancelled_at::text AS value FROM action_items WHERE id=$1',
          [id],
        )
      ).rows[0]?.value;
    const originalClock = await clock();
    const selected = gate(),
      release = gate();
    const original = f.actionItems.repo.expiredCancelled.bind(
      f.actionItems.repo,
    ) as typeof f.actionItems.repo.expiredCancelled;
    const selection = jest
      .spyOn(f.actionItems.repo, 'expiredCancelled')
      .mockImplementation(async () => {
        const rows = await original();
        selected.release();
        await release.wait;
        return rows;
      });
    const pending = f.service.purgeCancelledActionItems();
    try {
      await selected.wait;
      await transition(made.id, owner.sub);
      selection.mockRestore();
      release.release();
      expect(await pending).toBe(0);
      expect(await clock()).toBe(originalClock);
      expect(await f.actionItems.repo.expiredCancelled()).toEqual([]);
      expect(await f.service.purgeCancelledActionItems()).toBe(0);
      await transition(made.id, owner.sub, true);
      expect(await clock()).toBe(originalClock);
      expect(
        (await f.actionItems.repo.expiredCancelled()).map((row) => row.id),
      ).toContain(id);
      expect(await f.service.purgeCancelledActionItems()).toBe(1);
      expect(await clock()).toBeUndefined();
    } finally {
      release.release();
      selection.mockRestore();
      await pending.catch(() => {});
    }
  });
});
