import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../../test/r3-fixture';
import { testRates } from '../../../test/auth-fixture';
import { testConfig } from '../../../test/config-fixture';
import { BoardTrashRepository } from './board-trash.repository';
import { assertLifecycleGeneration } from './board-lifecycle';
import { SeriesRepository } from '../series/repository';
import { SeriesService } from '../series/service';
import { CommandReceiptsRepository } from '../command-receipts.repository';
import { ColumnsRepository } from '../../columns/columns.repository';
import type { AuthUser } from '../../auth/auth.context';

r3Describe(
  'trash C1 PostgreSQL foundations and immutable canonical tail',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    let trash: BoardTrashRepository;
    let series: SeriesService;
    beforeAll(async () => {
      f = await r3Fixture();
      trash = new BoardTrashRepository(f.pool, testConfig());
      series = new SeriesService(
        f.boards,
        new SeriesRepository(),
        f.sessions,
        f.coordinator,
        new CommandReceiptsRepository(f.boards),
        new ColumnsRepository(f.pool),
        testRates(),
      );
    }, 30000);
    afterAll(async () => {
      await f?.close();
    });
    async function next(actor: AuthUser, id: string, name?: string) {
      const context = await series.context(actor, id);
      const result = await series.continue(actor, id, {
        ...commandIntent(),
        expectedContinuationVersion: context.continuation.version,
        ...(name ? { seriesName: name } : {}),
        board: {
          name: 'Synthetic next',
          columns: [
            { name: 'Good', color: 'blue' },
            { name: 'Improve', color: 'coral' },
          ],
          access: { mode: 'public' },
        },
      });
      return result.result.refs.boardId!;
    }
    const modify = (
      actor: AuthUser,
      id: string,
      op: 'trash' | 'restore' | 'purge',
    ) =>
      f.sessions.read(actor, async (db) => {
        const locked = await trash.lock(db, id);
        if (!locked || !(await trash.owner(db, id, actor.sub)))
          throw new Error('OWNER_REQUIRED');
        await trash.lockSeries(db, locked);
        if (op === 'trash') return trash.markTrashed(db, locked, actor.sub);
        if (op === 'restore') return trash.restore(db, locked);
        await trash.purge(db, locked);
        return locked;
      });
    it('retains B in A→B(trash)→C, skips inherited B until restore, then appends after purged tails', async () => {
      const owner = await f.user('google'),
        stranger = await f.user('google');
      const a = await f.board(owner, 'closed');
      const b = await next(owner, a.id, 'Synthetic series');
      await f.boards.changePhase(b, 'closed');
      for (const id of [a.id, b])
        await f.sessions.read(owner, (db) =>
          f.actionItems.repo.create(
            id,
            null,
            {
              title: 'Synthetic task',
              description: '',
              assigneeId: null,
              dueDate: null,
            },
            db,
          ),
        );
      await f.pool.query(
        'INSERT INTO board_timer(board_id,duration_minutes,is_running,started_at) VALUES($1,5,true,clock_timestamp())',
        [b],
      );
      const hidden = await modify(owner, b, 'trash');
      expect(hidden.lifecycle_generation).toBe('1');
      expect(
        new Date(hidden.trash_purge_at!).getTime() -
          new Date(hidden.trashed_at!).getTime(),
      ).toBe(14 * 86400000);
      expect(
        (
          await f.pool.query(
            'SELECT is_running,started_at FROM board_timer WHERE board_id=$1',
            [b],
          )
        ).rows[0],
      ).toEqual({ is_running: false, started_at: null });
      expect(
        (await f.sessions.read(owner, (db) => trash.list(db, owner.sub, 999)))
          .pagination,
      ).toEqual({ total: 1, pages: 1, page: 1 });
      expect(
        (
          await f.sessions.read(stranger, (db) =>
            trash.list(db, stranger.sub, 1),
          )
        ).items,
      ).toEqual([]);
      await expect(series.context(owner, b)).rejects.toThrow('BOARD_NOT_FOUND');
      const c = await next(owner, a.id);
      expect(
        (
          await f.pool.query(
            'SELECT previous_node_id,superseded FROM retro_series_nodes WHERE id=$1',
            [c],
          )
        ).rows[0],
      ).toEqual({ previous_node_id: b, superseded: false });
      expect(
        (await series.inherited(owner, c, 1)).items.map((i) => i.boardId),
      ).toEqual([a.id]);
      const restored = await modify(owner, b, 'restore');
      expect(restored.lifecycle_generation).toBe('2');
      expect(() => assertLifecycleGeneration(restored, '0')).toThrow(
        'BOARD_LIFECYCLE_STALE',
      );
      expect(
        (await series.inherited(owner, c, 1)).items
          .map((i) => i.boardId)
          .sort(),
      ).toEqual([a.id, b].sort());
      await modify(owner, b, 'trash');
      await modify(owner, b, 'purge');
      await modify(owner, c, 'trash');
      await modify(owner, c, 'purge');
      const d = await next(owner, a.id);
      expect(
        (
          await f.pool.query<{ previous_node_id: string }>(
            'SELECT previous_node_id FROM retro_series_nodes WHERE id=$1',
            [d],
          )
        ).rows[0].previous_node_id,
      ).toBe(c);
      expect(
        (
          await f.pool.query(
            'SELECT superseded,deleted_at IS NOT NULL AS deleted FROM retro_series_nodes WHERE id=ANY($1::uuid[])',
            [[b, c]],
          )
        ).rows,
      ).toEqual([
        { superseded: false, deleted: true },
        { superseded: false, deleted: true },
      ]);
    });
    it('rolls back lifecycle/timer changes and never lets stale purge delete a restored generation', async () => {
      const owner = await f.user('google'),
        a = await f.board(owner, 'closed');
      const db = await f.pool.connect();
      try {
        await db.query('BEGIN');
        const original = (await trash.lock(db, a.id))!;
        await trash.markTrashed(db, original, owner.sub);
        await db.query('ROLLBACK');
        expect(
          (
            await f.pool.query(
              'SELECT trashed_at,lifecycle_generation FROM boards WHERE id=$1',
              [a.id],
            )
          ).rows[0],
        ).toEqual({ trashed_at: null, lifecycle_generation: '0' });
      } finally {
        await db.query('ROLLBACK');
        db.release();
      }
      const old = await modify(owner, a.id, 'trash');
      await modify(owner, a.id, 'restore');
      expect(await f.sessions.read(owner, (tx) => trash.purge(tx, old))).toBe(
        false,
      );
      expect(
        (
          await f.pool.query<{ lifecycle_generation: string }>(
            'SELECT lifecycle_generation FROM boards WHERE id=$1',
            [a.id],
          )
        ).rows[0].lifecycle_generation,
      ).toBe('2');
      await expect(
        f.pool.query('UPDATE boards SET lifecycle_generation=0 WHERE id=$1', [
          a.id,
        ]),
      ).rejects.toThrow('BOARD_LIFECYCLE_INVALID');
      const guest = await f.user('guest'),
        g = await f.board(guest);
      await expect(modify(guest, g.id, 'trash')).rejects.toThrow(
        'BOARD_NOT_FOUND',
      );
    });
    it('adds schema21 over a populated schema20 without rewriting old rows or superseded history', async () => {
      const legacy = await r3Fixture(
        true,
        true,
        true,
        true,
        true,
        true,
        {},
        false,
      );
      try {
        const owner = await legacy.user('google'),
          a = await legacy.board(owner, 'closed');
        const sid = randomUUID(),
          b = randomUUID(),
          c = randomUUID();
        const tx = await legacy.pool.connect();
        try {
          await tx.query('BEGIN');
          await tx.query(
            "INSERT INTO retro_series(id,name) VALUES($1,'Synthetic old series')",
            [sid],
          );
          await tx.query(
            'INSERT INTO retro_series_nodes(id,series_id) VALUES($1,$2)',
            [a.id, sid],
          );
          await tx.query('UPDATE boards SET series_id=$2 WHERE id=$1', [
            a.id,
            sid,
          ]);
          await tx.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [b, sid, a.id],
          );
          await tx.query(
            "INSERT INTO boards(id,series_id,name) VALUES($1,$2,'Synthetic old B')",
            [b, sid],
          );
          await tx.query('DELETE FROM boards WHERE id=$1', [b]);
          await tx.query(
            'UPDATE retro_series_nodes SET superseded=true WHERE id=$1',
            [b],
          );
          await tx.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [c, sid, a.id],
          );
          await tx.query(
            "INSERT INTO boards(id,series_id,name) VALUES($1,$2,'Synthetic current C')",
            [c, sid],
          );
          await tx.query('COMMIT');
        } finally {
          await tx.query('ROLLBACK');
          tx.release();
        }
        const snapshot = async () =>
          (
            await legacy.pool.query<{
              data: unknown;
            }>(`SELECT jsonb_build_object(
        'boards',(SELECT jsonb_agg(to_jsonb(t)-'trashed_at'-'trash_purge_at'-'trashed_by'-'lifecycle_generation' ORDER BY id) FROM boards t),
        'nodes',(SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM retro_series_nodes t),
        'members',(SELECT jsonb_agg(to_jsonb(t) ORDER BY board_id,user_id) FROM board_members t)) AS data`)
          ).rows[0].data;
        const before = await snapshot();
        await legacy.pool.query(
          readFileSync(
            join(__dirname, '../../../migrations/021_board_trash.sql'),
            'utf8',
          ),
        );
        expect(await snapshot()).toEqual(before);
        expect(
          (
            await legacy.pool.query<{
              lifecycle_generation: string;
              trashed_at: Date | null;
            }>('SELECT lifecycle_generation,trashed_at FROM boards')
          ).rows.every(
            (r) => r.lifecycle_generation === '0' && r.trashed_at === null,
          ),
        ).toBe(true);
        await expect(
          legacy.pool.query(
            'UPDATE retro_series_nodes SET superseded=false WHERE id=$1',
            [b],
          ),
        ).rejects.toThrow('SERIES_LINEAGE_IMMUTABLE');
      } finally {
        await legacy.close();
      }
    }, 30000);
  },
);
