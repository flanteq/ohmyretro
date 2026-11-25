import { databaseFromUrl } from '../../test/config-fixture';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { databaseConfig } from '../../scripts/pg-client.cjs';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { testRates } from '../../test/auth-fixture';
import { SeriesRepository } from './series/repository';
import { SeriesService } from './series/service';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { ColumnsRepository } from '../columns/columns.repository';
import { ExportRepository } from './export/export.repository';
import { exportOptions } from './export/export.types';
import { myBoardsQuery } from './my-boards-query';

const migration = () =>
  readFileSync(
    join(__dirname, '../../migrations/017_absolute_time_utc.sql'),
    'utf8',
  );
const legacyColumns = [
  ['users', 'created_at'],
  ['boards', 'created_at'],
  ['boards', 'expires_at'],
  ['board_members', 'created_at'],
  ['board_columns', 'created_at'],
  ['column_cards', 'created_at'],
  ['card_likes', 'created_at'],
  ['card_comments', 'created_at'],
] as const;
type PreservedInstants = {
  timer: { started_at: string };
  session: { issued_at: string; expires_at: string };
  item: { due_date: string; created_at: string };
};

r3Describe('R13 UTC schema and every absolute-time projection', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  afterEach(async () => {
    await f?.close();
  });

  it('pins SQL connections to UTC on a non-UTC server without changing Node TZ', async () => {
    f = await r3Fixture();
    const pool = new Pool(
      databaseConfig(databaseFromUrl(f.config.connectionString), { max: 1 }),
    );
    try {
      const row = (
        await pool.query<{ zone: string; at: Date; utc: string }>(
          `SELECT current_setting('TimeZone') AS zone,clock_timestamp() AS at,
          to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc`,
        )
      ).rows[0];
      expect(row.zone).toBe('UTC');
      expect(
        Math.abs(row.at.getTime() - new Date(row.utc).getTime()),
      ).toBeLessThan(1000);
    } finally {
      await pool.end();
    }
  });

  it('upgrades all populated legacy columns as UTC and preserves DATE, existing instants and indexes', async () => {
    f = await r3Fixture(true, true, true, true, true, false);
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    const card = await f.cardsRepo.createCard(
      owner,
      board.columns[0],
      'UTC card',
    );
    await f.pool.query(
      'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
      [card.id, owner.sub],
    );
    await f.pool.query(
      'INSERT INTO card_comments(id,card_id,author_id,text) VALUES(uuid_generate_v4(),$1,$2,$3)',
      [card.id, owner.sub, 'UTC comment'],
    );
    const item = await f.sessions.read(owner, (db) =>
      f.actionItems.repo.create(
        board.id,
        null,
        {
          title: 'Calendar date',
          description: '',
          assigneeId: owner.sub,
          dueDate: '2026-11-25',
        },
        db,
      ),
    );
    await f.pool.query(
      'INSERT INTO board_timer(board_id,duration_minutes,is_running,started_at) VALUES($1,5,true,clock_timestamp())',
      [board.id],
    );
    const before = (
      await f.pool.query<PreservedInstants>(
        `SELECT
      (SELECT to_jsonb(t) FROM board_timer t WHERE board_id=$1) AS timer,
      (SELECT to_jsonb(s) FROM auth_sessions s WHERE id=$2) AS session,
      (SELECT to_jsonb(a) FROM action_items a WHERE id=$3) AS item`,
        [board.id, owner.session!.id, item.id],
      )
    ).rows[0];
    const db = await f.pool.connect();
    try {
      // A real upgrade starts from committed legacy rows. Deferred board/card
      // triggers from fixture writes must finish before ALTER TABLE starts.
      for (const [table, column] of legacyColumns)
        await db.query(
          `UPDATE ${table} SET ${column}='2026-11-24 23:59:59.123456'::timestamp`,
        );
      await db.query('BEGIN');
      await db.query("SET LOCAL TimeZone='America/Los_Angeles'");
      await db.query(migration());
      for (const [table, column] of legacyColumns) {
        const row = (
          await db.query<{ at: Date; type: string }>(
            `SELECT ${column} AS at,pg_typeof(${column})::text AS type FROM ${table} LIMIT 1`,
          )
        ).rows[0];
        expect(row.type).toBe('timestamp with time zone');
        expect(row.at.toISOString()).toBe('2026-11-24T23:59:59.123Z');
      }
      const after = (
        await db.query<PreservedInstants>(
          `SELECT
        (SELECT to_jsonb(t) FROM board_timer t WHERE board_id=$1) AS timer,
        (SELECT to_jsonb(s) FROM auth_sessions s WHERE id=$2) AS session,
        (SELECT to_jsonb(a) FROM action_items a WHERE id=$3) AS item`,
          [board.id, owner.session!.id, item.id],
        )
      ).rows[0];
      // Compare absolute values independently of JSON's session-zone formatting.
      for (const key of ['started_at'] as const)
        expect(new Date(after.timer[key]).getTime()).toBe(
          new Date(before.timer[key]).getTime(),
        );
      for (const key of ['issued_at', 'expires_at'] as const)
        expect(new Date(after.session[key]).getTime()).toBe(
          new Date(before.session[key]).getTime(),
        );
      expect(after.item.due_date).toBe('2026-11-25');
      expect(new Date(after.item.created_at).getTime()).toBe(
        new Date(before.item.created_at).getTime(),
      );
      expect(
        (
          await db.query<{ name: string }>(
            `SELECT indexrelid::regclass::text AS name FROM pg_index WHERE indrelid='boards'::regclass AND indisvalid`,
          )
        ).rows.map((r) => r.name),
      ).toEqual(
        expect.arrayContaining([
          'idx_boards_guest_expiry',
          'boards_series_created',
        ]),
      );
      // Existing defaults now yield instants, even if the SQL session uses LA.
      const created = (
        await db.query<{ at: Date; now: Date }>(
          "INSERT INTO users(name,type) VALUES('UTC default','guest') RETURNING created_at AS at,now() AS now",
        )
      ).rows[0];
      expect(created.at.getTime()).toBe(created.now.getTime());
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  });

  it('rolls the type conversion and its ledger write back together on failure', async () => {
    f = await r3Fixture(true, true, true, true, true, false);
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    await f.pool.query(
      "UPDATE boards SET created_at='2026-11-24 23:59:59.123456'::timestamp WHERE id=$1",
      [board.id],
    );
    const db = await f.pool.connect();
    try {
      await db.query(
        'CREATE TABLE utc_test_ledger(version integer PRIMARY KEY)',
      );
      await db.query('BEGIN');
      await db.query(migration());
      await db.query('INSERT INTO utc_test_ledger VALUES(17)');
      await expect(db.query('SELECT 1/0')).rejects.toMatchObject({
        code: '22012',
      });
      await db.query('ROLLBACK');
      expect(
        (
          await db.query(
            'SELECT created_at::text AS raw,pg_typeof(created_at)::text AS type FROM boards WHERE id=$1',
            [board.id],
          )
        ).rows[0],
      ).toEqual({
        raw: '2026-11-24 23:59:59.123456',
        type: 'timestamp without time zone',
      });
      expect((await db.query('SELECT * FROM utc_test_ledger')).rowCount).toBe(
        0,
      );
    } finally {
      db.release();
    }
  });

  it('keeps create/continue, SQL JSON, action items, timer and frozen report on the same instants in every session zone', async () => {
    f = await r3Fixture();
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    const card = await f.cardsRepo.createCard(
      owner,
      board.columns[0],
      'UTC card',
    );
    await f.pool.query(
      'INSERT INTO card_comments(id,card_id,author_id,text) VALUES(uuid_generate_v4(),$1,$2,$3)',
      [card.id, owner.sub, 'UTC comment'],
    );
    const item = await f.sessions.read(owner, (db) =>
      f.actionItems.repo.create(
        board.id,
        null,
        {
          title: 'UTC item',
          description: '',
          assigneeId: owner.sub,
          dueDate: '2026-11-25',
        },
        db,
      ),
    );
    await f.pool.query(
      'INSERT INTO board_timer(board_id,duration_minutes,is_running,started_at) VALUES($1,5,true,clock_timestamp())',
      [board.id],
    );
    const repo = new SeriesRepository();
    const series = new SeriesService(
      f.boards,
      repo,
      f.sessions,
      f.coordinator,
      new CommandReceiptsRepository(f.boards),
      new ColumnsRepository(f.pool),
      testRates(),
    );
    const child = await series.continue(owner, board.id, {
      ...commandIntent(),
      expectedContinuationVersion: '0',
      seriesName: 'UTC series',
      board: {
        name: 'UTC child',
        columns: [
          { name: 'Good', color: 'blue' },
          { name: 'Improve', color: 'coral' },
        ],
        access: { mode: 'public' },
      },
    });
    const childId = child.result.refs.boardId!;
    const original = await f.boards.getBoardById(board.id);
    const childBoard = await f.boards.getBoardById(childId);
    expect(original!.created_at.getTime()).toBeLessThanOrEqual(Date.now());
    expect(childBoard!.created_at.getTime()).toBeLessThanOrEqual(Date.now());
    for (const zone of [
      'UTC',
      'Europe/Moscow',
      'Asia/Tokyo',
      'America/Los_Angeles',
    ]) {
      await f.sessions.read(owner, async (db) => {
        await db.query("SELECT set_config('TimeZone',$1,true)", [zone]);
        const list = await f.boards.myBoards(
          owner,
          1,
          1,
          'all',
          db,
          myBoardsQuery({ view: 'all' }),
        );
        const listed = list
          .flatMap((r) => r.boards)
          .find((b) => b.id === board.id)!;
        expect(listed.created_at).toBe(original!.created_at.toISOString());
        expect(listed.last_activity_at).toBe(
          original!.last_activity_at.toISOString(),
        );
        expect(listed.expires_at).toBeNull();
        const snapshot = await f.boards.getBoardById(board.id, db);
        expect(snapshot!.timers).toEqual(original!.timers);
        const context = await repo.context(db, owner.sub, board.id);
        expect(context.board!.created_at).toBe(
          original!.created_at.toISOString(),
        );
        const history = await repo.history(db, owner.sub, board.id, 1);
        expect(history.items.find((r) => r.id === board.id)!.createdAt).toBe(
          original!.created_at.toISOString(),
        );
        const inherited = await repo.inherited(db, owner.sub, childId, 1);
        const inheritedItem = inherited.items.find((r) => r.id === item.id)!;
        expect(inheritedItem.board_created_at).toBe(
          original!.created_at.toISOString(),
        );
        expect(new Date(inheritedItem.created_at as string).getTime()).toBe(
          new Date(item.createdAt).getTime(),
        );
        expect(inheritedItem.created_at).toMatch(/Z$/);
        expect(inheritedItem.updated_at).toMatch(/Z$/);
        expect(inheritedItem.due_date_wire).toBe('2026-11-25');
        const personal = await f.actionItems.repo.personal(
          owner.sub,
          { page: 1, filter: 'all', sort: 'retro_date' },
          db,
        );
        const personalItem = personal.items.find((r) => r.id === item.id)!;
        expect(new Date(personalItem.board_created_at).getTime()).toBe(
          original!.created_at.getTime(),
        );
        expect(personalItem.created_at).toMatch(/Z$/);
        expect(personalItem.updated_at).toMatch(/Z$/);
        expect(personalItem.due_date).toBe('2026-11-25');
        const sections = await f.actionItems.repo.personalSections(
          owner.sub,
          {
            view: 'sections',
            tasksPage: 1,
            overduePage: 1,
            tasksFilter: 'all',
            sort: 'retro_date',
          },
          db,
        );
        expect(
          sections.flatMap((r) => r.items).find((r) => r.id === item.id)!
            .created_at,
        ).toMatch(/Z$/);
      });
      // capture owns its transaction; use a pool with this explicit session zone.
      const pool = new Pool({
        ...f.config,
        options: `-c search_path=${f.schema},public -c TimeZone=${zone}`,
      });
      try {
        const frozen = await new ExportRepository(
          pool,
          f.sessions,
          f.service,
        ).capture(
          board.id,
          owner,
          exportOptions({ format: 'markdown' }),
          new AbortController().signal,
        );
        expect(frozen.report.created).toBe(original!.created_at.toISOString());
        expect(new Date(frozen.report.created).getTime()).toBeLessThanOrEqual(
          new Date(frozen.report.captured).getTime(),
        );
        expect(frozen.report.columns[0].cards[0].created).toBe(
          card.created_at.toISOString(),
        );
        expect(frozen.report.columns[0].cards[0].comments[0].created).toMatch(
          /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
        );
      } finally {
        await pool.end();
      }
    }
  });

  it('keeps JS guest expiry identical to SQL cleanup and export checks in non-UTC sessions', async () => {
    f = await r3Fixture();
    const owner = await f.user();
    const board = await f.board(owner, 'closed');
    for (const zone of ['Europe/Moscow', 'America/Los_Angeles']) {
      for (const offset of [60000, -60000]) {
        const at = new Date(Date.now() + offset);
        await f.sessions.read(owner, async (db) => {
          await db.query("SELECT set_config('TimeZone',$1,true)", [zone]);
          await db.query('UPDATE boards SET expires_at=$2 WHERE id=$1', [
            board.id,
            at,
          ]);
          const value = (
            await db.query<{ at: Date; expired: boolean }>(
              'SELECT expires_at AS at,expires_at<clock_timestamp() AS expired FROM boards WHERE id=$1',
              [board.id],
            )
          ).rows[0];
          expect(value.at.toISOString()).toBe(at.toISOString());
          expect(value.expired).toBe(offset < 0);
        });
        expect(
          (await f.boards.getCleanupBoardIds(true)).includes(board.id),
        ).toBe(offset < 0);
        const status = new ExportRepository(
          f.pool,
          f.sessions,
          f.service,
        ).status(board.id, owner, new AbortController().signal);
        if (offset < 0) await expect(status).rejects.toThrow('BOARD_NOT_FOUND');
        else await expect(status).resolves.toMatchObject({ canExport: true });
      }
    }
  });
});
