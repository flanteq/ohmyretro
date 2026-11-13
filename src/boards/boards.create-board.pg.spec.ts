import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as bcrypt from 'bcrypt';
import { Pool, PoolClient } from 'pg';
import { AuthUser } from '../auth/auth.context';
import { DEFAULT_COLUMN_COLORS } from '../columns/column-colors';
import { ColumnsRepository } from '../columns/columns.repository';
import { BoardsRepository } from './boards.repository';
import { BoardsService } from './boards.service';

// QA supplies this database on its isolated Docker network. Never use DATABASE_URL.
const runPostgres = process.env.RUN_CREATE_BOARD_PG_TESTS === '1';
const postgresDescribe = runPostgres ? describe : describe.skip;

postgresDescribe('CreateBoard with isolated PostgreSQL', () => {
  const databaseName = 'retro_create_board_test_be01a';
  const schema = `be01a_${randomBytes(8).toString('hex')}`;
  const input = {
    name: 'Ретроспектива',
    columns: ['3', '0', '4', '1'],
    column_names: ['First', 'Second', 'Unused', 'Fourth', 'Fifth'],
  };
  let admin: Pool | undefined;
  let pool: Pool;
  let observer: Pool;
  let schemaCreated = false;
  let connectionString: string;
  let service: BoardsService;
  let owner: AuthUser;
  let log: jest.SpyInstance;

  function createPool(max = 1) {
    return new Pool({
      connectionString,
      max,
      options: `-c search_path=${schema},public`,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      lock_timeout: 5000,
    });
  }

  function createService(repository: BoardsRepository, sourcePool: Pool) {
    return new BoardsService(
      repository,
      new ColumnsRepository(sourcePool),
      {} as any,
      {} as any,
      {} as any,
    );
  }

  async function counts() {
    const { rows } = await observer.query(`
      SELECT (SELECT count(*)::int FROM boards) AS boards,
             (SELECT count(*)::int FROM board_columns) AS columns,
             (SELECT count(*)::int FROM board_members) AS members
    `);
    return rows[0];
  }

  async function setFailure(stage: string | null) {
    await observer.query('UPDATE be01a_failure SET stage = $1', [stage]);
  }

  async function snapshotBoard(boardId: string) {
    const board = await observer.query('SELECT * FROM boards WHERE id = $1', [
      boardId,
    ]);
    const columns = await observer.query(
      'SELECT * FROM board_columns WHERE board_id = $1 ORDER BY position, id',
      [boardId],
    );
    const members = await observer.query(
      'SELECT * FROM board_members WHERE board_id = $1 ORDER BY user_id',
      [boardId],
    );
    return { board: board.rows, columns: columns.rows, members: members.rows };
  }

  beforeAll(async () => {
    let target: URL;
    try {
      target = new URL(process.env.CREATE_BOARD_TEST_DATABASE_URL || '');
    } catch {
      throw new Error(
        'An explicit isolated CREATE_BOARD_TEST_DATABASE_URL is required',
      );
    }
    if (
      !['postgres:', 'postgresql:'].includes(target.protocol) ||
      target.hostname !== 'db' ||
      target.port !== '5432' ||
      target.pathname !== `/${databaseName}`
    ) {
      throw new Error(
        'CreateBoard PostgreSQL tests require the dedicated QA database at db:5432',
      );
    }
    connectionString = target.href;
    admin = new Pool({
      connectionString,
      max: 1,
      connectionTimeoutMillis: 5000,
    });
    const { rows } = await admin.query(
      'SELECT current_database() AS name, inet_server_addr() AS address',
    );
    expect(rows[0].name).toBe(databaseName);
    expect(rows[0].address).not.toBeNull();
    await admin.query(
      'CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public',
    );
    await admin.query(`CREATE SCHEMA "${schema}"`);
    schemaCreated = true;
    pool = createPool();
    observer = createPool();
    for (const migration of [
      '001_init.sql',
      '002_board_phase.sql',
      '003_reset_inactive_timers.sql',
    ]) {
      await pool.query(
        readFileSync(join(__dirname, '../../migrations', migration), 'utf8'),
      );
    }
    await pool.query(`
      CREATE TABLE be01a_failure (stage text);
      INSERT INTO be01a_failure VALUES (NULL);
      CREATE FUNCTION be01a_fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE failure text;
      BEGIN
        SELECT stage INTO failure FROM be01a_failure;
        IF TG_TABLE_NAME = 'boards' AND failure = 'board' THEN
          RAISE EXCEPTION 'BE01a injected board failure';
        ELSIF TG_TABLE_NAME = 'board_columns' THEN
          IF failure = 'column:' || NEW.position::text THEN
            RAISE EXCEPTION 'BE01a injected column failure';
          END IF;
        ELSIF TG_TABLE_NAME = 'board_members' AND failure = 'owner' THEN
          RAISE EXCEPTION 'BE01a injected owner failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER be01a_board AFTER INSERT ON boards
        FOR EACH ROW EXECUTE FUNCTION be01a_fail_insert();
      CREATE TRIGGER be01a_column AFTER INSERT ON board_columns
        FOR EACH ROW EXECUTE FUNCTION be01a_fail_insert();
      CREATE TRIGGER be01a_owner AFTER INSERT ON board_members
        FOR EACH ROW EXECUTE FUNCTION be01a_fail_insert();
      CREATE FUNCTION be01a_fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (SELECT stage FROM be01a_failure) = 'commit' THEN
          RAISE EXCEPTION 'BE01a injected deferred commit failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE CONSTRAINT TRIGGER be01a_commit AFTER INSERT ON board_members
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION be01a_fail_commit();
    `);
    service = createService(new BoardsRepository(pool), pool);
  }, 30000);

  beforeEach(async () => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    await setFailure(null);
    await observer.query('DELETE FROM boards');
    await observer.query('DELETE FROM users');
    owner = { sub: randomUUID(), name: 'Fixture owner', type: 'guest' };
    await observer.query(
      'INSERT INTO users (id, name, type) VALUES ($1, $2, $3)',
      [owner.sub, owner.name, owner.type],
    );
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await pool?.end();
    await observer?.end();
    try {
      if (schemaCreated) await admin!.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await admin?.end();
    }
  });

  it.each([
    'board',
    'column:0',
    'column:1',
    'column:2',
    'column:3',
    'owner',
    'commit',
  ])(
    'rolls back a real SQL failure at %s and reuses the same connection',
    async (stage) => {
      const sentinel = await service.createBoard(owner, {
        ...input,
        name: 'Existing sentinel',
      });
      const savedSentinel = await snapshotBoard(sentinel.boardId);
      log.mockClear();
      const before = await pool.query('SELECT pg_backend_pid() AS pid');
      await setFailure(stage);
      await expect(service.createBoard(owner, input)).rejects.toMatchObject({
        code: 'P0001',
      });
      expect(log).not.toHaveBeenCalled();
      expect(await counts()).toEqual({ boards: 1, columns: 4, members: 1 });
      expect(await snapshotBoard(sentinel.boardId)).toEqual(savedSentinel);
      const after = await pool.query(
        'SELECT pg_backend_pid() AS pid, 1 AS reusable',
      );
      expect(after.rows[0]).toEqual({ pid: before.rows[0].pid, reusable: 1 });

      await setFailure(null);
      const result = await service.createBoard(owner, input);
      expect(result.url).toBe(`/board/${result.boardId}`);
      expect(await counts()).toEqual({ boards: 2, columns: 8, members: 2 });
      expect(await snapshotBoard(sentinel.boardId)).toEqual(savedSentinel);
      expect(log).toHaveBeenCalledTimes(1);
    },
  );

  it('rolls back board and columns when the real owner foreign key rejects the membership', async () => {
    const sentinel = await service.createBoard(owner, {
      ...input,
      name: 'Existing sentinel',
    });
    const savedSentinel = await snapshotBoard(sentinel.boardId);
    log.mockClear();
    await expect(
      service.createBoard({ ...owner, sub: randomUUID() }, input),
    ).rejects.toMatchObject({ code: '23503' });
    expect(await counts()).toEqual({ boards: 1, columns: 4, members: 1 });
    expect(await snapshotBoard(sentinel.boardId)).toEqual(savedSentinel);
    expect(log).not.toHaveBeenCalled();
    await expect(service.createBoard(owner, input)).resolves.toHaveProperty(
      'boardId',
    );
    expect(await counts()).toEqual({ boards: 2, columns: 8, members: 2 });
    expect(await snapshotBoard(sentinel.boardId)).toEqual(savedSentinel);
  });

  it('preserves guest retention, the actor owner, selection order and default colors', async () => {
    const before = Date.now();
    const result = await service.createBoard(owner, input);
    const after = Date.now();
    const { rows: boards } = await observer.query(
      'SELECT * FROM boards WHERE id = $1',
      [result.boardId],
    );
    expect(Object.keys(result).sort()).toEqual(['boardId', 'createdAt', 'url']);
    expect(result.createdAt).toEqual(boards[0].created_at);
    expect(boards[0]).toMatchObject({
      name: input.name,
      phase: 'created',
      is_guest: true,
      password_hash: null,
    });
    expect(boards[0].expires_at.getTime()).toBeGreaterThanOrEqual(
      before + 7 * 86400000,
    );
    expect(boards[0].expires_at.getTime()).toBeLessThanOrEqual(
      after + 7 * 86400000,
    );
    const { rows: columns } = await observer.query(
      'SELECT name, style, position FROM board_columns WHERE board_id = $1 ORDER BY position',
      [result.boardId],
    );
    expect(columns).toEqual(
      input.columns.map((slot, position) => ({
        name: input.column_names[slot],
        style: DEFAULT_COLUMN_COLORS[slot],
        position,
      })),
    );
    const { rows: members } = await observer.query(
      'SELECT user_id, role FROM board_members WHERE board_id = $1',
      [result.boardId],
    );
    expect(members).toEqual([{ user_id: owner.sub, role: 'owner' }]);
  });

  it('preserves permanent boards, a trimmed bcrypt password and explicit colors', async () => {
    const permanent = { ...owner, type: 'google' as const };
    await observer.query("UPDATE users SET type = 'google' WHERE id = $1", [
      owner.sub,
    ]);
    const colors = ['blue', 'coral', 'violet', 'amber', 'cyan'];
    const result = await service.createBoard(permanent, {
      ...input,
      password: ' test-only-password ',
      column_colors: colors,
    });
    const { rows: boards } = await observer.query(
      'SELECT * FROM boards WHERE id = $1',
      [result.boardId],
    );
    expect(boards[0]).toMatchObject({ is_guest: false, expires_at: null });
    expect(
      await bcrypt.compare('test-only-password', boards[0].password_hash),
    ).toBe(true);
    const { rows: columns } = await observer.query(
      'SELECT style FROM board_columns WHERE board_id = $1 ORDER BY position',
      [result.boardId],
    );
    expect(columns.map((column) => column.style)).toEqual(
      input.columns.map((slot) => colors[slot]),
    );
    expect(await counts()).toEqual({ boards: 1, columns: 4, members: 1 });
  });

  it('keeps concurrent independent creations invisible until each complete transaction commits', async () => {
    const concurrentPool = createPool(2);
    const repository = new BoardsRepository(concurrentPool);
    const writeOwner = repository.addOwner.bind(repository);
    let arrivals = 0;
    let reachBarrier!: () => void;
    let releaseBarrier!: () => void;
    const bothAtCommit = new Promise<void>((resolve) => {
      reachBarrier = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    jest
      .spyOn(repository, 'addOwner')
      .mockImplementation(
        async (boardId: string, user: AuthUser, client?: PoolClient) => {
          const result = await writeOwner(boardId, user, client);
          arrivals += 1;
          if (arrivals === 2) reachBarrier();
          await release;
          return result;
        },
      );
    const concurrent = createService(repository, concurrentPool);
    let settled = 0;
    const operations = ['Concurrent A', 'Concurrent B'].map((name) =>
      concurrent.createBoard(owner, { ...input, name }).then((result) => {
        settled += 1;
        return result;
      }),
    );
    const results = Promise.all(operations);
    void results.catch(() => {});
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        bothAtCommit,
        results.then(() => {
          throw new Error('Creation completed before its commit barrier');
        }),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () => reject(new Error('CreateBoard commit barrier timed out')),
            10000,
          );
        }),
      ]);
      expect(settled).toBe(0);
      expect(log).not.toHaveBeenCalled();
      expect(await counts()).toEqual({ boards: 0, columns: 0, members: 0 });
    } finally {
      if (deadline) clearTimeout(deadline);
      releaseBarrier();
      await Promise.allSettled(operations);
      await concurrentPool.end();
    }
    const created = await results;
    expect(new Set(created.map((board) => board.boardId)).size).toBe(2);
    expect(settled).toBe(2);
    expect(log).toHaveBeenCalledTimes(2);
    expect(await counts()).toEqual({ boards: 2, columns: 8, members: 2 });
    const { rows } = await observer.query(`
      SELECT b.name, count(DISTINCT c.id)::int AS columns,
             count(DISTINCT m.user_id)::int AS owners
      FROM boards b
      LEFT JOIN board_columns c ON c.board_id = b.id
      LEFT JOIN board_members m ON m.board_id = b.id AND m.role = 'owner'
      GROUP BY b.id ORDER BY b.name
    `);
    expect(rows).toEqual([
      { name: 'Concurrent A', columns: 4, owners: 1 },
      { name: 'Concurrent B', columns: 4, owners: 1 },
    ]);
  }, 20000);
});
