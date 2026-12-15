import { setTimeout as delay } from 'node:timers/promises';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { PoolClient } from 'pg';
import { AppModule } from '../../app.module';
import { configureApplication } from '../../bootstrap';
import { DbService } from '../../db/db.service';
import type { AuthUserExtended } from '../../auth/auth.context';
import { BoardCoordinator } from '../board-coordinator';
import { registeredToken } from '../../../test/auth-fixture';
import { testConfig } from '../../../test/config-fixture';
import { commandIntent, r3Describe, r3Fixture } from '../../../test/r3-fixture';

const trashPath = '/api/boards/trash';

type TrashItem = { id: string; revision: string; lifecycleGeneration: string };
type TrashList = {
  items: TrashItem[];
  snapshot: string;
  pagination: { total: number; pages: number; page: number };
};

r3Describe('Clear all owner trash through HTTP and PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof r3Fixture>>;
  let base: string;
  let peer: string;
  const apps: NestExpressApplication[] = [];

  async function startApp() {
    const config = testConfig();
    const module = await Test.createTestingModule({
      imports: [AppModule.register(config)],
    })
      .overrideProvider('PG_POOL')
      .useValue(fixture.pool)
      .overrideProvider(DbService)
      .useValue({ ready: () => Promise.resolve(true) })
      .compile();
    const app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    apps.push(app);
    configureApplication(app, config);
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  beforeAll(async () => {
    fixture = await r3Fixture();
    base = await startApp();
    peer = await startApp();
  }, 30000);

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
    await fixture?.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function request<T = Record<string, unknown>>(
    path: string,
    actor?: AuthUserExtended,
    method = 'GET',
    body?: unknown,
    endpoint = base,
  ) {
    const response = await fetch(endpoint + path, {
      method,
      headers: {
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
        ...(actor && {
          Cookie: `token=${registeredToken(actor)}`,
          'X-Session-Id': actor.session!.id,
        }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(6000),
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  async function list(actor: AuthUserExtended, page = 1) {
    const result = await request<TrashList>(`${trashPath}?page=${page}`, actor);
    expect(result.status).toBe(200);
    expect(result.body.snapshot).toMatch(/^[a-f0-9]{64}$/);
    return result.body;
  }

  function clear(actor: AuthUserExtended, snapshot: string, endpoint = base) {
    return request(
      trashPath,
      actor,
      'DELETE',
      { confirmed: true, snapshot },
      endpoint,
    );
  }

  async function trash(actor: AuthUserExtended, id: string, endpoint = base) {
    const confirmation = await request<{
      commitRevision: string;
      actionItemsTotal: number;
      lifecycleGeneration: string;
    }>(
      `/api/boards/${id}/delete-confirmation`,
      actor,
      'GET',
      undefined,
      endpoint,
    );
    expect(confirmation.status).toBe(200);
    const response = await request(
      `/api/boards/${id}`,
      actor,
      'DELETE',
      {
        ...commandIntent(),
        expectedRevision: confirmation.body.commitRevision,
        confirmedActionItemsTotal: confirmation.body.actionItemsTotal,
        expectedLifecycleGeneration: confirmation.body.lifecycleGeneration,
      },
      endpoint,
    );
    expect(response).toMatchObject({
      status: 200,
      body: { message: 'BOARD_DELETED', lifecycle: { state: 'trashed' } },
    });
  }

  function restore(actor: AuthUserExtended, row: TrashItem, endpoint = base) {
    return request(
      `/api/boards/${row.id}/restore`,
      actor,
      'POST',
      {
        ...commandIntent(),
        expectedRevision: row.revision,
        expectedLifecycleGeneration: row.lifecycleGeneration,
        confirmed: true,
      },
      endpoint,
    );
  }

  async function boardStates(ids: string[]) {
    return (
      await fixture.pool.query<{ id: string; trashed: boolean }>(
        `SELECT id, trashed_at IS NOT NULL AS trashed FROM boards
         WHERE id = ANY($1::uuid[]) ORDER BY id`,
        [ids],
      )
    ).rows;
  }

  async function holdTransaction(operation: (db: PoolClient) => Promise<void>) {
    const db = await fixture.observer.connect();
    try {
      await db.query('BEGIN');
      await operation(db);
      await db.query('COMMIT');
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  }

  async function waitForLockWaiters(count: number) {
    const until = Date.now() + 1500;
    while (Date.now() < until) {
      const { rows } = await fixture.observer.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_stat_activity
         WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`,
      );
      if (rows[0].count >= count) return;
      await delay(15);
    }
    throw new Error(`Expected ${count} PostgreSQL lock waiters`);
  }

  it('clears every page and preserves active, foreign, and guest boards', async () => {
    const owner = await fixture.user('google');
    const other = await fixture.user('google');
    const guest = await fixture.user('guest');
    const active = await fixture.board(owner);
    const foreign = await fixture.board(other);
    const guestBoard = await fixture.board(guest);
    await trash(other, foreign.id);
    await fixture.pool.query(
      `INSERT INTO board_members (board_id,user_id,role) VALUES ($1,$2,'moderator')`,
      [foreign.id, owner.sub],
    );
    const owned: string[] = [];
    for (let i = 0; i < 13; i++) {
      const board = await fixture.board(owner);
      await trash(owner, board.id);
      owned.push(board.id);
    }

    const pageOne = await list(owner);
    const pageTwo = await list(owner, 2);
    const pageThree = await list(owner, 3);
    expect(pageOne.pagination).toEqual({ total: 13, pages: 3, page: 1 });
    expect(pageTwo.pagination).toEqual({ total: 13, pages: 3, page: 2 });
    expect(pageThree.pagination).toEqual({ total: 13, pages: 3, page: 3 });
    expect(pageOne.items).toHaveLength(5);
    expect(pageTwo.items).toHaveLength(5);
    expect(pageThree.items).toHaveLength(3);
    expect(await list(owner, 99)).toEqual(pageThree);
    expect(
      [...pageOne.items, ...pageTwo.items, ...pageThree.items]
        .map(({ id }) => id)
        .sort(),
    ).toEqual(owned.slice().sort());
    expect(pageOne.snapshot).toBe(pageTwo.snapshot);
    expect(pageOne.snapshot).toBe(pageThree.snapshot);

    const allIds = [...owned, active.id, foreign.id, guestBoard.id];
    const protectedBoards = await boardStates([
      active.id,
      foreign.id,
      guestBoard.id,
    ]);
    const foreignTrash = await list(other);
    expect(await clear(owner, foreignTrash.snapshot)).toMatchObject({
      status: 409,
      body: { code: 'BOARD_DELETE_CONFIRMATION_CHANGED' },
    });
    expect(await clear(owner, pageTwo.snapshot)).toEqual({
      status: 200,
      body: { message: 'BOARD_TRASH_CLEARED', deleted: 13 },
    });
    expect(await boardStates(allIds)).toEqual(protectedBoards);
    expect(await list(other)).toEqual(foreignTrash);
    const empty = await list(owner);
    expect(empty.items).toEqual([]);
    expect(empty.pagination.total).toBe(0);
    expect(await clear(owner, empty.snapshot)).toEqual({
      status: 200,
      body: { message: 'BOARD_TRASH_CLEARED', deleted: 0 },
    });

    await trash(owner, active.id);
    const current = await list(owner);
    for (const oldSnapshot of [pageTwo.snapshot, empty.snapshot]) {
      expect(await clear(owner, oldSnapshot)).toMatchObject({
        status: 409,
        body: { code: 'BOARD_DELETE_CONFIRMATION_CHANGED' },
      });
    }
    expect(await list(owner)).toEqual(current);
  });

  it('requires an authenticated owner, explicit confirmation and a valid snapshot', async () => {
    const owner = await fixture.user('google');
    const guest = await fixture.user('guest');
    const { id } = await fixture.board(owner);
    await trash(owner, id);
    const current = await list(owner);
    const { snapshot } = current;

    for (const body of [
      undefined,
      { snapshot },
      { confirmed: false, snapshot },
      { confirmed: 'true', snapshot },
      { confirmed: true },
      { confirmed: true, snapshot: 'x'.repeat(64) },
      { confirmed: true, snapshot, ownerId: owner.sub },
    ]) {
      expect((await request(trashPath, owner, 'DELETE', body)).status).toBe(
        400,
      );
    }
    expect(await request(trashPath, guest)).toMatchObject({
      status: 403,
      body: { code: 'BOARD_TRASH_FORBIDDEN' },
    });
    expect(await clear(guest, snapshot)).toMatchObject({
      status: 403,
      body: { code: 'BOARD_TRASH_FORBIDDEN' },
    });
    expect(
      (
        await request(trashPath, undefined, 'DELETE', {
          confirmed: true,
          snapshot,
        })
      ).status,
    ).toBe(401);
    expect(await list(owner)).toEqual(current);
  });

  it.each(['restore', 'clear'] as const)(
    'serializes %s first against another HTTP instance through PostgreSQL locks',
    async (first) => {
      const owner = await fixture.user('google');
      const { id } = await fixture.board(owner);
      await trash(owner, id);
      const {
        items: [row],
        snapshot,
      } = await list(owner);
      const operations = {
        restore: () => restore(owner, row, first === 'restore' ? base : peer),
        clear: () => clear(owner, snapshot, first === 'clear' ? base : peer),
      };
      let restoring!: ReturnType<typeof restore>;
      let clearing!: ReturnType<typeof clear>;
      await holdTransaction(async (db) => {
        await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [id]);
        if (first === 'restore') restoring = operations.restore();
        else clearing = operations.clear();
        await waitForLockWaiters(1);
        if (first === 'restore') clearing = operations.clear();
        else restoring = operations.restore();
        await waitForLockWaiters(2);
      });
      const [restored, cleared] = await Promise.all([restoring, clearing]);
      if (first === 'restore') {
        expect(restored).toMatchObject({
          status: 200,
          body: { message: 'BOARD_RESTORED' },
        });
        expect(cleared).toMatchObject({
          status: 409,
          body: { code: 'BOARD_DELETE_CONFIRMATION_CHANGED' },
        });
        expect(await boardStates([id])).toEqual([{ id, trashed: false }]);

        await trash(owner, id);
        expect((await list(owner)).snapshot).not.toBe(snapshot);
        expect(await clear(owner, snapshot)).toMatchObject({
          status: 409,
          body: { code: 'BOARD_DELETE_CONFIRMATION_CHANGED' },
        });
        expect(await boardStates([id])).toEqual([{ id, trashed: true }]);
      } else {
        expect(cleared).toEqual({
          status: 200,
          body: { message: 'BOARD_TRASH_CLEARED', deleted: 1 },
        });
        expect(restored).toMatchObject({
          status: 404,
          body: { code: 'BOARD_TRASH_NOT_FOUND' },
        });
        expect(await boardStates([id])).toEqual([]);
      }
    },
  );

  it('rejects a session revoked after HTTP authentication while the write waits for the session row', async () => {
    const owner = await fixture.user('google');
    const { id } = await fixture.board(owner);
    await trash(owner, id);
    const { snapshot } = await list(owner);
    let response!: ReturnType<typeof clear>;

    await holdTransaction(async (db) => {
      await db.query(
        'UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1',
        [owner.session!.id],
      );
      response = clear(owner, snapshot);
      await waitForLockWaiters(1);
    });
    expect(await response).toMatchObject({
      status: 401,
      body: { code: 'AUTH_UNAUTHORIZED' },
    });
    expect(await clear(owner, snapshot)).toMatchObject({
      status: 401,
      body: { code: 'AUTH_UNAUTHORIZED' },
    });
    expect(await boardStates([id])).toEqual([{ id, trashed: true }]);
  });

  it('rejects the whole operation if board ownership is revoked while clear waits', async () => {
    const owner = await fixture.user('google');
    const target = await fixture.board(owner);
    const other = await fixture.board(owner);
    for (const id of [target.id, other.id]) await trash(owner, id);
    const { snapshot } = await list(owner);
    let response!: ReturnType<typeof clear>;

    await holdTransaction(async (db) => {
      await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        target.id,
      ]);
      await db.query(
        `UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2`,
        [target.id, owner.sub],
      );
      response = clear(owner, snapshot);
      await waitForLockWaiters(1);
    });
    expect(await response).toMatchObject({
      status: 409,
      body: { code: 'BOARD_DELETE_CONFIRMATION_CHANGED' },
    });
    expect(await boardStates([target.id, other.id])).toHaveLength(2);
    expect((await list(owner)).items.map(({ id }) => id)).toEqual([other.id]);
  });

  it('keeps new soft-trash writes behind clear after it has started deleting', async () => {
    const owner = await fixture.user('google');
    const removed = await fixture.board(owner);
    const added = await fixture.board(owner);
    await trash(owner, removed.id);
    const { snapshot } = await list(owner);
    await fixture.pool
      .query(`CREATE FUNCTION trash_qa_hold_purge() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(212069283, 3);
        RETURN OLD;
      END $$;
      CREATE TRIGGER trash_qa_hold_purge BEFORE DELETE ON boards
      FOR EACH ROW EXECUTE FUNCTION trash_qa_hold_purge();`);

    let clearing!: ReturnType<typeof clear>;
    let trashing!: ReturnType<typeof trash>;
    try {
      await holdTransaction(async (db) => {
        await db.query('SELECT pg_advisory_xact_lock(212069283, 3)');
        clearing = clear(owner, snapshot);
        await waitForLockWaiters(1);
        trashing = trash(owner, added.id, peer);
        await waitForLockWaiters(2);
      });
      const [cleared] = await Promise.all([clearing, trashing]);
      expect(cleared).toEqual({
        status: 200,
        body: { message: 'BOARD_TRASH_CLEARED', deleted: 1 },
      });
    } finally {
      await Promise.allSettled([clearing, trashing]);
      await fixture.pool.query(`DROP TRIGGER trash_qa_hold_purge ON boards;
        DROP FUNCTION trash_qa_hold_purge();`);
    }
    expect(await clear(owner, snapshot)).toMatchObject({
      status: 409,
      body: { code: 'BOARD_DELETE_CONFIRMATION_CHANGED' },
    });
    expect(await boardStates([removed.id, added.id])).toEqual([
      { id: added.id, trashed: true },
    ]);
  });

  it('rolls back earlier deletions and cascades when PostgreSQL rejects the second deletion', async () => {
    const owner = await fixture.user('google');
    const first = await fixture.board(owner);
    const second = await fixture.board(owner);
    const ids = [first.id, second.id];
    for (const id of ids) await trash(owner, id);
    const before = await list(owner);
    const columns = [...first.columns, ...second.columns].sort();
    const coordinator = apps[0].get(BoardCoordinator);
    const dirty = jest.spyOn(coordinator, 'dirty');
    const emitted = jest.spyOn(coordinator, 'emit');
    const signaled = jest.spyOn(coordinator, 'signal');
    await fixture.pool.query(`CREATE SEQUENCE trash_qa_purge_attempts;
      CREATE FUNCTION trash_qa_fail_second_purge() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF nextval('trash_qa_purge_attempts') = 2 THEN
          RAISE EXCEPTION 'synthetic second purge failure';
        END IF;
        RETURN OLD;
      END $$;
      CREATE TRIGGER trash_qa_fail_second_purge AFTER DELETE ON boards
      FOR EACH ROW EXECUTE FUNCTION trash_qa_fail_second_purge();`);

    try {
      expect(await clear(owner, before.snapshot)).toMatchObject({
        status: 500,
        body: { code: 'SERVER_ERROR' },
      });
      const attempts = await fixture.pool.query<{ last_value: string }>(
        'SELECT last_value FROM trash_qa_purge_attempts',
      );
      expect(attempts.rows[0].last_value).toBe('2');
      for (const id of ids) {
        expect(dirty).not.toHaveBeenCalledWith(id);
        expect(emitted.mock.calls.some(([boardId]) => boardId === id)).toBe(
          false,
        );
        expect(signaled.mock.calls.some(([boardId]) => boardId === id)).toBe(
          false,
        );
      }
      expect(await list(owner)).toEqual(before);
      const remainingColumns = await fixture.pool.query<{ id: string }>(
        'SELECT id FROM board_columns WHERE board_id = ANY($1::uuid[]) ORDER BY id',
        [ids],
      );
      expect(remainingColumns.rows.map(({ id }) => id)).toEqual(columns);
    } finally {
      await fixture.pool
        .query(`DROP TRIGGER trash_qa_fail_second_purge ON boards;
        DROP FUNCTION trash_qa_fail_second_purge();
        DROP SEQUENCE trash_qa_purge_attempts;`);
    }
    expect(await clear(owner, before.snapshot)).toEqual({
      status: 200,
      body: { message: 'BOARD_TRASH_CLEARED', deleted: 2 },
    });
    expect(await boardStates(ids)).toEqual([]);
  });
});
