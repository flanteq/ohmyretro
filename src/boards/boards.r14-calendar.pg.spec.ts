import { r3Describe, r3Fixture } from '../../test/r3-fixture';
import { testConfig } from '../../test/config-fixture';
import { ActionItemsRepository } from '../action-items/repository';
import { BoardsRepository } from './boards.repository';
import { randomUUID } from 'node:crypto';

r3Describe('R14 global calendar against isolated PostgreSQL', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  beforeEach(async () => {
    f = await r3Fixture();
  });
  afterEach(async () => {
    await f?.close();
  });
  it('uses one global business day for overdue filters/counts while preserving DATE and UTC', async () => {
    const owner = await f.user('google'),
      board = await f.board(owner, 'closed');
    const east = new ActionItemsRepository(
      f.pool,
      testConfig({ app: { displayTimeZone: 'Pacific/Kiritimati' } }),
    );
    const west = new ActionItemsRepository(
      f.pool,
      testConfig({ app: { displayTimeZone: 'America/Adak' } }),
    );
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      const e = await east.calendar(db),
        w = await west.calendar(db);
      expect(e.today > w.today).toBe(true);
      expect(e.todayUtc).toBe(w.todayUtc);
      const id = randomUUID();
      await db.query(
        'INSERT INTO action_items(id,source_board_id,title,assignee_id,due_date) VALUES($1,$2,$3,$4,$5)',
        [id, board.id, 'Synthetic calendar', owner.sub, w.today],
      );
      const query = {
        page: 1,
        filter: 'overdue' as const,
        sort: 'retro_date' as const,
      };
      const overdueEast = await east.personal(owner.sub, query, db);
      const overdueWest = await west.personal(owner.sub, query, db);
      expect(overdueEast.total).toBe(1);
      expect(overdueWest.total).toBe(0);
      expect(overdueEast.items[0].due_date).toBe(w.today);
      expect(overdueEast.today).toBe(e.today);
      expect(overdueEast.today_utc).toBe(e.todayUtc);
      const sections = await east.personalSections(
        owner.sub,
        {
          view: 'sections',
          tasksFilter: 'all',
          sort: 'deadline',
          overduePage: 1,
          tasksPage: 1,
        },
        db,
      );
      expect(
        sections.find((section) => section.section === 'overdue')?.total,
      ).toBe(1);
      expect(
        (await db.query<{ TimeZone: string }>('SHOW TimeZone')).rows[0]
          .TimeZone,
      ).toBe('UTC');
      await db.query('ROLLBACK');
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  });
  it('uses local midnight and the next local midnight across the 23-hour DST day', async () => {
    const owner = await f.user('google');
    const moments = [
      '2026-03-28T22:59:59.999Z',
      '2026-03-28T23:00:00Z',
      '2026-03-29T21:59:59.999Z',
      '2026-03-29T22:00:00Z',
    ];
    const ids: string[] = [];
    for (const moment of moments) {
      const board = await f.board(owner, 'closed');
      ids.push(board.id);
      await f.pool.query(
        'UPDATE boards SET created_at=$2::timestamptz WHERE id=$1',
        [board.id, moment],
      );
    }
    const repository = new BoardsRepository(
      f.pool,
      testConfig({ app: { displayTimeZone: 'Europe/Berlin' } }),
    );
    const db = await f.pool.connect();
    try {
      const result = await repository.myBoards(owner, 1, 1, 'all', db, {
        view: 'all',
        page: 1,
        createdFrom: '2026-03-29',
        createdTo: '2026-03-29',
      });
      const found = result.flatMap((group) =>
        group.boards.map((board) => board.id),
      );
      expect(found.sort()).toEqual([ids[1], ids[2]].sort());
    } finally {
      db.release();
    }
  });
});
