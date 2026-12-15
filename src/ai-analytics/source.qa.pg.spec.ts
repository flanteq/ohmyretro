import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { validateConfig } from '../../scripts/app-config.cjs';
import { testRates } from '../../test/auth-fixture';
import { syntheticAiSummary } from '../../test/config-fixture';
import { commandIntent, r3Describe, r3Fixture } from '../../test/r3-fixture';
import type { AuthUser } from '../auth/auth.context';
import type { RetroPhase } from '../boards/boards.policy';
import { CommandReceiptsRepository } from '../boards/command-receipts.repository';
import { SeriesRepository } from '../boards/series/repository';
import { SeriesService } from '../boards/series/service';
import { BoardTrashRepository } from '../boards/trash/board-trash.repository';
import { ColumnsRepository } from '../columns/columns.repository';
import { AnalyticsVectorCapability } from './capability';
import { buildAnalyticsSourceSnapshot, canReadAnalyticsSeries } from './source';

r3Describe(
  'Independent analytics source and access checks on PostgreSQL',
  () => {
    let fixture: Awaited<ReturnType<typeof r3Fixture>>;

    beforeAll(async () => {
      fixture = await r3Fixture();
    }, 30000);

    afterAll(async () => {
      await fixture?.close();
    });

    it('probes installed vector on the migrated database and keeps the separate Summary route', async () => {
      const { rows } = await fixture.pool.query<{ installed: boolean }>(
        "SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector') AS installed",
      );
      const config = validateConfig({
        version: 1,
        app: { publicOrigins: ['https://retro.example.invalid'] },
        database: {
          host: 'db',
          name: 'isolated_test',
          user: 'test',
          password: '',
        },
        auth: { jwtSecret: 'synthetic-only' },
        ai: { summary: syntheticAiSummary(), analytics: { enabled: true } },
      });
      const capability = new AnalyticsVectorCapability(config, fixture.pool);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await capability.onApplicationBootstrap();
        await capability.onApplicationBootstrap();
        expect(capability.status).toBe(
          rows[0].installed ? 'installed' : 'missing',
        );
        expect(warn.mock.calls).toEqual(
          rows[0].installed
            ? []
            : [[expect.stringContaining('AI_ANALYTICS_VECTOR_MISSING')]],
        );
        expect(config.ai?.analytics?.enabled).toBe(true);
        expect(config.ai?.summary.default?.model).toBe('fixture-model');
      } finally {
        warn.mockRestore();
      }
    });

    async function transaction<T>(
      work: (db: PoolClient) => Promise<T>,
      isolation: 'BEGIN' | 'BEGIN ISOLATION LEVEL REPEATABLE READ' = 'BEGIN',
    ) {
      const db = await fixture.pool.connect();
      try {
        await db.query(isolation);
        const result = await work(db);
        await db.query('COMMIT');
        return result;
      } catch (error) {
        await db.query('ROLLBACK');
        throw error;
      } finally {
        db.release();
      }
    }

    type MeetingSeed = {
      phase?: RetroPhase;
      password?: string;
      anonymous?: boolean;
    };

    function seriesService() {
      return new SeriesService(
        fixture.boards,
        new SeriesRepository(),
        fixture.sessions,
        fixture.coordinator,
        new CommandReceiptsRepository(fixture.boards),
        new ColumnsRepository(fixture.pool),
        testRates(),
      );
    }

    async function continueMeeting(
      service: SeriesService,
      actor: AuthUser,
      parentId: string,
      seed: MeetingSeed,
      seriesName?: string,
    ) {
      const context = await service.context(actor, parentId);
      const continuation = await service.continue(actor, parentId, {
        ...commandIntent(),
        expectedContinuationVersion: context.continuation.version,
        ...(seriesName ? { seriesName } : {}),
        board: {
          name: 'Synthetic next meeting',
          columns: [
            { name: 'Good', color: 'blue' },
            { name: 'Improve', color: 'coral' },
          ],
          anonymous: seed.anonymous ?? false,
          access: seed.password
            ? { mode: 'protected', password: seed.password }
            : { mode: 'public' },
        },
      });
      const id = continuation.result.refs.boardId!;
      const { rows } = await fixture.pool.query<{ id: string }>(
        'SELECT id FROM board_columns WHERE board_id=$1 ORDER BY position',
        [id],
      );
      await fixture.boards.changePhase(id, 'closed');
      return { id, columns: rows.map((row) => row.id) };
    }

    async function createSeries(owner: AuthUser, seeds: MeetingSeed[]) {
      const root = seeds[0];
      const boards = [
        await fixture.board(
          owner,
          'closed',
          root.password ?? null,
          root.anonymous ?? false,
        ),
      ];
      const service = seriesService();
      for (const [index, seed] of seeds.slice(1).entries()) {
        boards.push(
          await continueMeeting(
            service,
            owner,
            boards[index].id,
            seed,
            index === 0 ? 'Synthetic analytics QA series' : undefined,
          ),
        );
      }
      for (const [index, { phase }] of seeds.entries()) {
        if (phase && phase !== 'closed')
          await fixture.boards.changePhase(boards[index].id, phase);
      }
      const seriesId = (await fixture.boards.getBoardById(boards[0].id))!
        .series_id!;
      return { seriesId, boards };
    }

    function snapshot(seriesId: string, owner: AuthUser) {
      return transaction((db) =>
        buildAnalyticsSourceSnapshot(db, seriesId, owner.sub),
      );
    }

    function canRead(seriesId: string, reader: AuthUser) {
      return transaction((db) =>
        canReadAnalyticsSeries(db, seriesId, reader.sub),
      );
    }

    async function setMembership(
      boardId: string,
      actor: AuthUser,
      role: 'owner' | 'participant' | 'readonly' | null,
      qualified: boolean,
    ) {
      await fixture.pool.query(
        `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
       VALUES($1,$2,$3,CASE WHEN $4 THEN statement_timestamp() END,
              CASE WHEN $4 THEN 'join' END)
       ON CONFLICT(board_id,user_id) DO UPDATE SET
         role=EXCLUDED.role,qualified_at=EXCLUDED.qualified_at,basis=EXCLUDED.basis`,
        [boardId, actor.sub, role, qualified],
      );
    }

    it('lets the common owner start even if a moderator continued the series', async () => {
      const owner = await fixture.user('google');
      const moderator = await fixture.user('ldap');
      const parent = await fixture.board(owner, 'closed');
      await fixture.boards.roleSet(
        parent.id,
        moderator.sub,
        'moderator',
        'public',
      );
      const service = seriesService();
      const child = await continueMeeting(
        service,
        moderator,
        parent.id,
        {},
        'Synthetic owner inheritance series',
      );
      const seriesId = (await fixture.boards.getBoardById(child.id))?.series_id;
      expect(seriesId).toBeTruthy();
      const source = await snapshot(seriesId!, owner);
      expect(source.canStart).toBe(true);
      expect(source.meetings.map(({ id }) => id)).toEqual([
        parent.id,
        child.id,
      ]);
      await expect(snapshot(seriesId!, moderator)).rejects.toMatchObject({
        code: 'ANALYTICS_SOURCE_FORBIDDEN',
      });
    });

    it('distinguishes an unauthorized actor, inconsistent owners and a missing series', async () => {
      const owner = await fixture.user('google');
      const otherOwner = await fixture.user('google');
      const { seriesId, boards } = await createSeries(owner, [
        {},
        { password: 'synthetic-board-password' },
      ]);
      await setMembership(boards[1].id, otherOwner, 'participant', true);
      await expect(snapshot(seriesId, otherOwner)).rejects.toMatchObject({
        code: 'ANALYTICS_SOURCE_FORBIDDEN',
      });
      await expect(snapshot(randomUUID(), owner)).rejects.toMatchObject({
        code: 'ANALYTICS_SOURCE_NOT_FOUND',
      });
      await fixture.pool.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [boards[1].id, owner.sub],
      );
      await expect(snapshot(seriesId, owner)).rejects.toMatchObject({
        code: 'ANALYTICS_SOURCE_INCONSISTENT',
      });
      await setMembership(boards[1].id, otherOwner, 'owner', true);
      for (const actor of [owner, otherOwner]) {
        await expect(snapshot(seriesId, actor)).rejects.toMatchObject({
          code: 'ANALYTICS_SOURCE_INCONSISTENT',
        });
      }
      await setMembership(boards[1].id, owner, 'owner', true);
      await expect(snapshot(seriesId, owner)).rejects.toMatchObject({
        code: 'ANALYTICS_SOURCE_INCONSISTENT',
      });
    });

    it('requires qualified membership, and admits it even on a new open meeting outside the source range', async () => {
      const owner = await fixture.user('google');
      const viewer = await fixture.user('google');
      const { seriesId, boards } = await createSeries(owner, [
        { password: 'synthetic-source-password' },
        {},
        { phase: 'brainstorm' },
      ]);
      expect(
        (await snapshot(seriesId, owner)).meetings.map(({ id }) => id),
      ).toEqual([boards[0].id, boards[1].id]);
      await expect(canRead(seriesId, viewer)).resolves.toBe(false);
      await setMembership(boards[2].id, viewer, 'readonly', false);
      await expect(canRead(seriesId, viewer)).resolves.toBe(false);
      await setMembership(boards[2].id, viewer, null, true);
      await expect(canRead(seriesId, viewer)).resolves.toBe(true);
      await expect(snapshot(seriesId, viewer)).rejects.toMatchObject({
        code: 'ANALYTICS_SOURCE_FORBIDDEN',
      });
    });

    it('requires qualification and password ACL on the same board and denies a reader after role loss', async () => {
      const owner = await fixture.user('google');
      const viewer = await fixture.user('google');
      const { seriesId, boards } = await createSeries(owner, [
        { password: 'synthetic-first-password' },
        { password: 'synthetic-second-password' },
      ]);
      await setMembership(boards[0].id, viewer, null, true);
      await setMembership(boards[1].id, viewer, 'participant', false);
      await expect(canRead(seriesId, viewer)).resolves.toBe(false);
      await setMembership(boards[0].id, viewer, 'readonly', true);
      await expect(canRead(seriesId, viewer)).resolves.toBe(true);
      await setMembership(boards[0].id, viewer, null, true);
      await expect(canRead(seriesId, viewer)).resolves.toBe(false);
      await setMembership(boards[1].id, viewer, 'participant', true);
      await expect(canRead(seriesId, viewer)).resolves.toBe(true);
      await fixture.pool.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [boards[1].id, viewer.sub],
      );
      await expect(canRead(seriesId, viewer)).resolves.toBe(false);
    });

    it('keeps an empty meeting and includes anonymous stack children with only allowed source fields', async () => {
      const owner = await fixture.user('google');
      const author = await fixture.user('ldap');
      const { seriesId, boards } = await createSeries(owner, [
        {},
        { anonymous: true, password: 'synthetic-hidden-password' },
      ]);
      const parent = await fixture.cards.createCard(
        author,
        boards[1].columns[0],
        'Root observation',
      );
      const child = await fixture.cards.createCard(
        author,
        boards[1].columns[0],
        'Дочернее наблюдение',
      );
      await fixture.pool.query(
        'UPDATE column_cards SET parent_id=$1 WHERE id=$2',
        [parent.id, child.id],
      );
      await fixture.pool.query(
        'INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$2,$3)',
        [child.id, author.sub, 'excluded-comment-marker'],
      );
      await fixture.pool.query(
        'INSERT INTO action_items(source_board_id,source_card_id,title,description,assignee_id) VALUES($1,$2,$3,$4,$5)',
        [
          boards[1].id,
          child.id,
          'excluded-task-title-marker',
          'excluded-task-description-marker',
          author.sub,
        ],
      );
      await fixture.pool.query(
        'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
        [parent.id, author.sub],
      );
      const result = await snapshot(seriesId, owner);
      expect(result).toMatchObject({
        version: 'analytics-source-v1',
        seriesId,
        canStart: true,
      });
      expect(result.meetings.map(({ id, order }) => [id, order])).toEqual([
        [boards[0].id, 1],
        [boards[1].id, 2],
      ]);
      expect(result.meetings[0].cards).toEqual([]);
      expect(result.meetings[1].columns).toEqual([
        { id: boards[1].columns[0], position: 0, name: 'Good' },
        { id: boards[1].columns[1], position: 1, name: 'Improve' },
      ]);
      const sourceCards = result.meetings[1].cards;
      expect(sourceCards).toHaveLength(2);
      expect(
        sourceCards.map(({ createdAt, ...fields }) => {
          expect(createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
          return fields;
        }),
      ).toEqual(
        expect.arrayContaining([
          {
            id: parent.id,
            parentId: null,
            columnId: boards[1].columns[0],
            text: 'Root observation',
          },
          {
            id: child.id,
            parentId: parent.id,
            columnId: boards[1].columns[0],
            text: 'Дочернее наблюдение',
          },
        ]),
      );
      const encoded = JSON.stringify(result);
      for (const marker of [
        author.sub,
        owner.sub,
        'excluded-comment-marker',
        'excluded-task-title-marker',
        'excluded-task-description-marker',
        'synthetic-hidden-password',
        'author_id',
        'authorId',
        'password_hash',
      ]) {
        expect(encoded).not.toContain(marker);
      }
      expect((await snapshot(seriesId, owner)).digest).toBe(result.digest);
    });

    it('honors completion state and includes all newly completed meetings at the next snapshot', async () => {
      const owner = await fixture.user('google');
      const { seriesId, boards } = await createSeries(owner, [
        {},
        { phase: 'brainstorm' },
        { phase: 'discussion' },
      ]);
      const inProgress = await fixture.cards.createCard(
        owner,
        boards[1].columns[0],
        'Synthetic still-open observation',
      );
      const original = await snapshot(seriesId, owner);
      expect(original.canStart).toBe(false);
      expect(original.meetings.map(({ id }) => id)).toEqual([boards[0].id]);
      await fixture.pool.query(
        "UPDATE boards SET phase='closed' WHERE id=ANY($1::uuid[])",
        [[boards[1].id, boards[2].id]],
      );
      const current = await snapshot(seriesId, owner);
      expect(current.canStart).toBe(true);
      expect(current.meetings.map(({ id }) => id)).toEqual(
        boards.map(({ id }) => id),
      );
      expect(current.meetings[1].cards.map(({ id }) => id)).toEqual([
        inProgress.id,
      ]);
      expect(current.meetings[2].cards).toEqual([]);
      expect(current.digest).not.toBe(original.digest);
    });

    it('omits trashed/reopened meetings and keeps source order through restore and reclose', async () => {
      const owner = await fixture.user('google');
      const reader = await fixture.user('google');
      const { seriesId, boards } = await createSeries(owner, [{}, {}, {}]);
      await setMembership(boards[1].id, reader, null, true);
      const trash = new BoardTrashRepository(fixture.pool);
      const root = await snapshot(seriesId, owner);
      expect(root.meetings.map(({ order }) => order)).toEqual([1, 2, 3]);
      await transaction(async (db) => {
        const board = await trash.lock(db, boards[1].id);
        await trash.lockSeries(db, board!);
        await trash.markTrashed(db, board!, owner.sub);
      });
      const afterTrash = await snapshot(seriesId, owner);
      expect(afterTrash.meetings.map(({ id, order }) => [id, order])).toEqual([
        [boards[0].id, 1],
        [boards[2].id, 3],
      ]);
      expect(afterTrash.canStart).toBe(true);
      await expect(canRead(seriesId, reader)).resolves.toBe(false);
      await transaction(async (db) => {
        const board = await trash.lock(db, boards[1].id);
        await trash.lockSeries(db, board!);
        await trash.restore(db, board!);
      });
      const restored = await snapshot(seriesId, owner);
      expect(restored.meetings.map(({ id }) => id)).toEqual(
        boards.map(({ id }) => id),
      );
      expect(restored.meetings[1].contentDigest).toBe(
        root.meetings[1].contentDigest,
      );
      expect(restored.meetings[1].lifecycleGeneration).not.toBe(
        root.meetings[1].lifecycleGeneration,
      );
      await expect(canRead(seriesId, reader)).resolves.toBe(true);
      await fixture.boards.changePhase(boards[1].id, 'brainstorm');
      expect(
        (await snapshot(seriesId, owner)).meetings.map(({ order }) => order),
      ).toEqual([1, 3]);
      await expect(canRead(seriesId, reader)).resolves.toBe(true);
      await fixture.boards.changePhase(boards[1].id, 'closed');
      expect(
        (await snapshot(seriesId, owner)).meetings.map(({ id }) => id),
      ).toEqual(boards.map(({ id }) => id));
    });

    it('holds a repeatable read across a real concurrent source and ACL commit', async () => {
      const owner = await fixture.user('google');
      const reader = await fixture.user('google');
      const { seriesId, boards } = await createSeries(owner, [
        { password: 'synthetic-race-password' },
        {},
        { phase: 'discussion' },
      ]);
      await setMembership(boards[0].id, reader, 'participant', true);
      const note = await fixture.cards.createCard(
        owner,
        boards[0].columns[0],
        'Before writer',
      );
      const afterCommit = await transaction(async (readerDb) => {
        const before = await buildAnalyticsSourceSnapshot(
          readerDb,
          seriesId,
          owner.sub,
        );
        expect(before.meetings).toHaveLength(2);
        await expect(
          canReadAnalyticsSeries(readerDb, seriesId, reader.sub),
        ).resolves.toBe(true);
        await transaction(async (writerDb) => {
          await writerDb.query('UPDATE column_cards SET text=$2 WHERE id=$1', [
            note.id,
            'After writer',
          ]);
          await writerDb.query("UPDATE boards SET phase='closed' WHERE id=$1", [
            boards[2].id,
          ]);
          await writerDb.query(
            'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
            [boards[0].id, reader.sub],
          );
        });
        await expect(
          buildAnalyticsSourceSnapshot(readerDb, seriesId, owner.sub),
        ).resolves.toEqual(before);
        await expect(
          canReadAnalyticsSeries(readerDb, seriesId, reader.sub),
        ).resolves.toBe(true);
        return before;
      }, 'BEGIN ISOLATION LEVEL REPEATABLE READ');
      const current = await snapshot(seriesId, owner);
      expect(current.meetings).toHaveLength(3);
      expect(current.digest).not.toBe(afterCommit.digest);
      expect(current.meetings[0].cards[0].text).toBe('After writer');
      await expect(canRead(seriesId, reader)).resolves.toBe(false);
    });
  },
);
