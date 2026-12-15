import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { r3Describe, r3Fixture } from '../../../test/r3-fixture';
import { testConfig } from '../../../test/config-fixture';
import {
  assertActiveBoard,
  assertLifecycleGeneration,
  lifecycleGeneration,
  parseLifecycleGeneration,
  type LifecycleBoard,
} from './board-lifecycle';
import { BoardTrashRepository } from './board-trash.repository';

r3Describe('Independent trash C1 PostgreSQL foundations', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let repo: BoardTrashRepository;
  beforeAll(async () => {
    f = await r3Fixture();
    repo = new BoardTrashRepository(f.pool);
    expect(
      (
        await f.pool.query<{ schema: string }>(
          'SELECT current_schema() AS schema',
        )
      ).rows[0].schema,
    ).toBe(f.schema);
  });
  afterAll(async () => {
    await f?.close();
  });

  async function tx<T>(operation: (db: PoolClient) => Promise<T>) {
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      const result = await operation(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }
  async function locked<T>(
    id: string,
    operation: (db: PoolClient, board: LifecycleBoard) => Promise<T>,
  ) {
    return tx(async (db) => {
      const board = await repo.lock(db, id);
      if (!board) throw new Error('BOARD_NOT_FOUND');
      await repo.lockSeries(db, board);
      return operation(db, board);
    });
  }
  async function rawBoard(id: string) {
    return (
      await f.pool.query<{ row: Record<string, unknown> }>(
        'SELECT to_jsonb(b) AS row FROM boards b WHERE id=$1',
        [id],
      )
    ).rows[0]?.row;
  }
  async function waitBlocked(pid: number) {
    for (let i = 0; i < 150; i++) {
      if (
        (
          await f.observer.query<{ blocked: boolean }>(
            'SELECT cardinality(pg_blocking_pids($1))>0 AS blocked',
            [pid],
          )
        ).rows[0].blocked
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Expected actual PostgreSQL lock wait');
  }
  async function seedTrashDeadline(
    id: string,
    actor: string,
    remaining: string,
  ) {
    await f.pool.query(
      `WITH stamp AS (SELECT clock_timestamp() AS at)
      UPDATE boards SET trashed_at=stamp.at-interval '14 days',trash_purge_at=stamp.at+$3::interval,
      trashed_by=$2,lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1
      FROM stamp WHERE id=$1`,
      [id, actor, remaining],
    );
  }
  async function newSeries() {
    const owner = await f.user('google');
    const a = await f.board(owner, 'closed');
    const b = randomUUID(),
      series = randomUUID();
    await tx(async (db) => {
      await db.query('INSERT INTO retro_series(id,name) VALUES($1,$2)', [
        series,
        'Synthetic QA series',
      ]);
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id) VALUES($1,$2)',
        [a.id, series],
      );
      await db.query('UPDATE boards SET series_id=$2 WHERE id=$1', [
        a.id,
        series,
      ]);
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [b, series, a.id],
      );
      await db.query(
        "INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,'Synthetic QA B','closed',false,$2)",
        [b, series],
      );
      await db.query(
        "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',clock_timestamp(),'owner')",
        [b, owner.sub],
      );
    });
    return { owner, a: a.id, b, series };
  }

  it('permits omitted generation only for a legacy zero lifecycle and compares large values losslessly', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    await locked(made.id, async (db, initial) => {
      expect(lifecycleGeneration(initial)).toBe('0');
      expect(() => assertActiveBoard(initial)).not.toThrow();
      expect(() => assertLifecycleGeneration(initial, undefined)).not.toThrow();
      const trashed = await repo.markTrashed(db, initial, owner.sub);
      expect(() => assertActiveBoard(trashed)).toThrow('BOARD_NOT_FOUND');
      expect(() => assertLifecycleGeneration(trashed, undefined)).toThrow(
        'BOARD_LIFECYCLE_STALE',
      );
      const restored = await repo.restore(db, trashed);
      expect(restored.lifecycle_generation).toBe('2');
      for (const expected of [undefined, '0', '1'])
        expect(() => assertLifecycleGeneration(restored, expected)).toThrow(
          'BOARD_LIFECYCLE_STALE',
        );
      expect(() => assertLifecycleGeneration(restored, '2')).not.toThrow();
    });
    const large = '9007199254740993';
    expect(parseLifecycleGeneration(large)).toBe(large);
    const board = (
      await f.pool.query<LifecycleBoard>('SELECT * FROM boards WHERE id=$1', [
        made.id,
      ])
    ).rows[0];
    expect(() =>
      assertLifecycleGeneration(
        { ...board, lifecycle_generation: large },
        '9007199254740992',
      ),
    ).toThrow('BOARD_LIFECYCLE_STALE');
    for (const invalid of [
      null,
      0,
      9007199254740992,
      '00',
      '-1',
      '1.0',
      '9223372036854775808',
      ['0'],
    ])
      expect(() => parseLifecycleGeneration(invalid)).toThrow(
        'VALIDATION_ERROR',
      );
  });

  it('retains board content and ACL through trash/restore, fixes a cycle deadline, and never resumes its timer', async () => {
    const owner = await f.user('google'),
      moderator = await f.user('google');
    const made = await f.board(owner, 'closed', 'synthetic-password-hash');
    await f.boards.roleSet(made.id, moderator.sub, 'moderator', 'protected');
    await f.pool.query(
      'INSERT INTO board_timer(board_id,duration_minutes,is_running,started_at) VALUES($1,5,true,clock_timestamp())',
      [made.id],
    );
    const before = await rawBoard(made.id);
    const members = (
      await f.pool.query(
        'SELECT to_jsonb(m) AS row FROM board_members m WHERE board_id=$1 ORDER BY user_id',
        [made.id],
      )
    ).rows;
    await locked(made.id, async (db, initial) => {
      const trashed = await repo.markTrashed(db, initial, owner.sub);
      expect(trashed.lifecycle_generation).toBe('1');
      expect(BigInt(trashed.commit_revision)).toBe(
        BigInt(initial.commit_revision) + 1n,
      );
      expect(
        Number(
          (
            await db.query<{ seconds: string }>(
              'SELECT EXTRACT(epoch FROM trash_purge_at-trashed_at) AS seconds FROM boards WHERE id=$1',
              [made.id],
            )
          ).rows[0].seconds,
        ),
      ).toBe(14 * 86400);
      const sameCycle = new BoardTrashRepository(
        f.pool,
        testConfig({ boards: { trashRetentionDays: 1 } }),
      );
      const cycle = await rawIn(db, made.id);
      await expect(
        sameCycle.markTrashed(db, initial, owner.sub),
      ).rejects.toThrow('BOARD_LIFECYCLE_STALE');
      expect(await rawIn(db, made.id)).toEqual(cycle);
      const restored = await sameCycle.restore(db, trashed);
      expect(restored.lifecycle_generation).toBe('2');
      expect(restored.trashed_at).toBeNull();
      expect(restored.trash_purge_at).toBeNull();
      expect(restored.trashed_by).toBeNull();
      const nextCycle = await sameCycle.markTrashed(db, restored, owner.sub);
      expect(nextCycle.lifecycle_generation).toBe('3');
      expect(
        Number(
          (
            await db.query<{ seconds: string }>(
              'SELECT EXTRACT(epoch FROM trash_purge_at-trashed_at) AS seconds FROM boards WHERE id=$1',
              [made.id],
            )
          ).rows[0].seconds,
        ),
      ).toBe(86400);
      await sameCycle.restore(db, nextCycle);
    });
    const after = await rawBoard(made.id);
    for (const field of [
      'id',
      'name',
      'created_at',
      'phase',
      'password_hash',
      'anonymous',
      'series_id',
    ])
      expect(after?.[field]).toEqual(before?.[field]);
    expect(
      (
        await f.pool.query(
          'SELECT to_jsonb(m) AS row FROM board_members m WHERE board_id=$1 ORDER BY user_id',
          [made.id],
        )
      ).rows,
    ).toEqual(members);
    expect(
      (
        await f.pool.query(
          'SELECT is_running,started_at FROM board_timer WHERE board_id=$1',
          [made.id],
        )
      ).rows[0],
    ).toEqual({ is_running: false, started_at: null });
  });

  async function rawIn(db: PoolClient, id: string) {
    return (
      await db.query<{ row: unknown }>(
        'SELECT to_jsonb(b) AS row FROM boards b WHERE id=$1',
        [id],
      )
    ).rows[0].row;
  }

  it('limits trash rows, totals, clamping and safe metadata to their actual owner', async () => {
    const owner = await f.user('google'),
      foreign = await f.user('google'),
      moderator = await f.user('google');
    const expired = await f.board(owner, 'closed');
    await seedTrashDeadline(expired.id, owner.sub, '-1 second');
    for (let i = 0; i < 12; i++) {
      const made = await f.board(owner, 'closed');
      if (i === 0)
        await f.boards.roleSet(made.id, moderator.sub, 'moderator', 'public');
      await locked(made.id, (db, board) =>
        repo.markTrashed(db, board, owner.sub),
      );
    }
    await f.board(owner, 'closed');
    const theirs = await f.board(foreign, 'closed');
    await locked(theirs.id, (db, board) =>
      repo.markTrashed(db, board, foreign.sub),
    );
    const page = await tx((db) => repo.list(db, owner.sub, 1));
    expect(page.pagination).toEqual({ total: 13, pages: 3, page: 1 });
    expect(page.items).toHaveLength(5);
    expect(page.items.every((row) => row.canRestore)).toBe(true);
    const last = await tx((db) => repo.list(db, owner.sub, 999));
    expect(last.pagination).toEqual({ total: 13, pages: 3, page: 3 });
    expect(last.items).toHaveLength(3);
    expect(
      last.items.filter((row) => !row.canRestore).map((row) => row.id),
    ).toEqual([expired.id]);
    expect(Object.keys(last.items[2]).sort()).toEqual(
      [
        'id',
        'name',
        'phase',
        'trashedAt',
        'purgeAfter',
        'revision',
        'lifecycleGeneration',
        'canRestore',
      ].sort(),
    );
    expect(
      (await tx((db) => repo.list(db, moderator.sub, 1))).pagination.total,
    ).toBe(0);
    expect(
      (await tx((db) => repo.list(db, foreign.sub, 1))).items.map(
        (row) => row.id,
      ),
    ).toEqual([theirs.id]);
    expect(await tx((db) => repo.owner(db, expired.id, moderator.sub))).toBe(
      false,
    );
  });

  it('rechecks restore cutoff after an actual board-lock wait', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    await seedTrashDeadline(made.id, owner.sub, '700 milliseconds');
    const holder = await f.pool.connect(),
      waiter = await f.pool.connect();
    let pending: Promise<string> | undefined;
    try {
      await holder.query('BEGIN');
      await repo.lock(holder, made.id);
      await waiter.query('BEGIN');
      const pid = (
        await waiter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      pending = (async () => {
        const board = await repo.lock(waiter, made.id);
        if (!board) throw new Error('Missing test board');
        try {
          await repo.restore(waiter, board);
          return 'restored';
        } catch (error) {
          return error instanceof Error ? error.message : 'unexpected';
        }
      })();
      await waitBlocked(pid);
      for (let i = 0; i < 100; i++) {
        if (
          (
            await holder.query<{ expired: boolean }>(
              'SELECT clock_timestamp()>=trash_purge_at AS expired FROM boards WHERE id=$1',
              [made.id],
            )
          ).rows[0].expired
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await holder.query('COMMIT');
      expect(await pending).toBe('BOARD_TRASH_EXPIRED');
      await waiter.query('ROLLBACK');
      expect((await rawBoard(made.id))?.lifecycle_generation).toBe(1);
    } finally {
      await holder.query('ROLLBACK');
      await waiter.query('ROLLBACK');
      if (pending) await pending;
      holder.release();
      waiter.release();
    }
  });

  it('does not let a stale purge selection delete a restored or newly retrashen same UUID', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    let old: LifecycleBoard | undefined;
    await locked(made.id, async (db, board) => {
      old = await repo.markTrashed(db, board, owner.sub);
    });
    if (!old) throw new Error('Missing old trash selection');
    const stale = old;
    await locked(made.id, (db, board) => repo.restore(db, board));
    expect(await tx((db) => repo.purge(db, stale, true))).toBe(false);
    await locked(made.id, (db, board) =>
      repo.markTrashed(db, board, owner.sub),
    );
    expect(await tx((db) => repo.purge(db, stale, false))).toBe(false);
    expect((await rawBoard(made.id))?.lifecycle_generation).toBe(3);
  });

  it('rolls back timer, lifecycle and ancestor versions without changing a neighboring board', async () => {
    const chain = await newSeries(),
      unrelated = await f.board(chain.owner, 'closed');
    await f.pool.query(
      'INSERT INTO board_timer(board_id,duration_minutes,is_running,started_at) VALUES($1,5,true,clock_timestamp())',
      [chain.b],
    );
    const before = await rawBoard(chain.b),
      neighbor = await rawBoard(unrelated.id);
    const nodes = (
      await f.pool.query(
        'SELECT to_jsonb(n) AS row FROM retro_series_nodes n WHERE series_id=$1 ORDER BY id',
        [chain.series],
      )
    ).rows;
    const timer = (
      await f.pool.query(
        'SELECT to_jsonb(t) AS row FROM board_timer t WHERE board_id=$1',
        [chain.b],
      )
    ).rows;
    f.events.length = 0;
    await expect(
      locked(chain.b, async (db, board) => {
        await repo.markTrashed(db, board, chain.owner.sub);
        throw new Error('QA_ROLLBACK_AFTER_LIFECYCLE');
      }),
    ).rejects.toThrow('QA_ROLLBACK_AFTER_LIFECYCLE');
    expect(await rawBoard(chain.b)).toEqual(before);
    expect(await rawBoard(unrelated.id)).toEqual(neighbor);
    expect(
      (
        await f.pool.query(
          'SELECT to_jsonb(n) AS row FROM retro_series_nodes n WHERE series_id=$1 ORDER BY id',
          [chain.series],
        )
      ).rows,
    ).toEqual(nodes);
    expect(
      (
        await f.pool.query(
          'SELECT to_jsonb(t) AS row FROM board_timer t WHERE board_id=$1',
          [chain.b],
        )
      ).rows,
    ).toEqual(timer);
    expect(f.events).toEqual([]);
  });

  it('permits a canonical child after a purged technical tail while keeping tombstones and parents immutable', async () => {
    const chain = await newSeries();
    await locked(chain.b, (db, board) =>
      repo.markTrashed(db, board, chain.owner.sub),
    );
    await locked(chain.b, async (db, board) => {
      expect(await repo.purge(db, board)).toBe(true);
    });
    const tombstone = (
      await f.pool.query<{ row: Record<string, unknown> }>(
        'SELECT to_jsonb(n) AS row FROM retro_series_nodes n WHERE id=$1',
        [chain.b],
      )
    ).rows[0].row;
    expect(tombstone.deleted_at).not.toBeNull();
    const c = randomUUID();
    await tx(async (db) => {
      await db.query('SELECT id FROM retro_series WHERE id=$1 FOR UPDATE', [
        chain.series,
      ]);
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [c, chain.series, chain.b],
      );
      await db.query(
        "INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,'Synthetic QA C','closed',false,$2)",
        [c, chain.series],
      );
    });
    expect(
      (
        await f.pool.query<{ previous_node_id: string }>(
          'SELECT previous_node_id FROM retro_series_nodes WHERE id=$1',
          [c],
        )
      ).rows[0].previous_node_id,
    ).toBe(chain.b);
    await expect(
      tx((db) =>
        db.query(
          'UPDATE retro_series_nodes SET previous_node_id=$2 WHERE id=$1',
          [c, chain.a],
        ),
      ),
    ).rejects.toThrow('SERIES_LINEAGE_IMMUTABLE');
    await expect(
      tx((db) =>
        db.query('UPDATE retro_series_nodes SET deleted_at=NULL WHERE id=$1', [
          chain.b,
        ]),
      ),
    ).rejects.toThrow('SERIES_LINEAGE_IMMUTABLE');
    await expect(
      tx((db) =>
        db.query('DELETE FROM retro_series_nodes WHERE id=$1', [chain.b]),
      ),
    ).rejects.toThrow('SERIES_LINEAGE_IMMUTABLE');
  });

  it('rejects guest trash and illegal deadline/generation changes at the database boundary', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    await f.pool.query('UPDATE boards SET is_guest=true WHERE id=$1', [
      made.id,
    ]);
    await expect(
      locked(made.id, (db, board) => repo.markTrashed(db, board, owner.sub)),
    ).rejects.toThrow('BOARD_NOT_FOUND');
    await expect(
      tx((db) =>
        db.query(
          "UPDATE boards SET trashed_at=clock_timestamp(),trash_purge_at=clock_timestamp()+interval '14 days',lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1 WHERE id=$1",
          [made.id],
        ),
      ),
    ).rejects.toThrow('board_trash_ordinary');
    const normal = await f.board(owner, 'closed');
    await expect(
      tx((db) =>
        db.query(
          "UPDATE boards SET trashed_at=clock_timestamp(),trash_purge_at=clock_timestamp()+interval '14 days' WHERE id=$1",
          [normal.id],
        ),
      ),
    ).rejects.toThrow('BOARD_LIFECYCLE_INVALID');
    await locked(normal.id, (db, board) =>
      repo.markTrashed(db, board, owner.sub),
    );
    await expect(
      tx((db) =>
        db.query(
          "UPDATE boards SET trash_purge_at=trash_purge_at+interval '1 day' WHERE id=$1",
          [normal.id],
        ),
      ),
    ).rejects.toThrow('BOARD_LIFECYCLE_INVALID');
  });
});
