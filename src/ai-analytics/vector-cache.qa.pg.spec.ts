import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { validateConfig } from '../../scripts/app-config.cjs';
import { databaseFromUrl, testConfig } from '../../test/config-fixture';
import { stub } from '../../test/test-types';
import { BoardsRepository } from '../boards/boards.repository';
import { BoardTrashRepository } from '../boards/trash/board-trash.repository';
import { CardsRepository } from '../cards/cards.repository';
import { AnalyticsVectorCapability } from './capability';
import {
  buildAnalyticsSourceSnapshot,
  type AnalyticsSourceSnapshot,
} from './source';
import {
  findAnalyticsVectorNeighbors,
  lookupAnalyticsVectorCache,
  storeAnalyticsVectorCache,
} from './vector-cache';

const describeCachePg =
  process.env.RUN_ANALYTICS_VECTOR_CACHE_PG_TESTS === '1'
    ? describe
    : describe.skip;

const SAMPLE = [1, 0, 0];
const SCOPE = {
  spaceKey: 'a'.repeat(64),
  reuseScopeKey: 'b'.repeat(64),
  dimension: SAMPLE.length,
};
const OTHER_SPACE = { ...SCOPE, spaceKey: 'c'.repeat(64) };
const OTHER_SCOPE = { ...SCOPE, reuseScopeKey: 'd'.repeat(64) };
const QA_DB = 'retro_analytics_cache_qa';

type Scope = typeof SCOPE;
type Series = { id: string; owner: string; meetings: Meeting[] };
type Meeting = { id: string; cardId: string };
type VectorEntry = { cardId: string; embedding: readonly number[] };

describeCachePg(
  'Independent analytics vector cache on PostgreSQL + pgvector',
  () => {
    let pool: Pool;
    let boards: BoardsRepository;
    let trash: BoardTrashRepository;
    let cards: CardsRepository;

    beforeAll(async () => {
      const raw = process.env.ANALYTICS_VECTOR_CACHE_QA_DSN;
      if (!raw)
        throw new Error('Explicit Analytics cache QA database is required');
      const target = databaseFromUrl(raw);
      if (target.host !== 'db' || target.port !== 5432 || target.name !== QA_DB)
        throw new Error(
          'Analytics cache tests require the isolated QA database',
        );
      pool = new Pool({
        connectionString: raw,
        max: 4,
        connectionTimeoutMillis: 5000,
        statement_timeout: 15000,
        lock_timeout: 10000,
      });
      const { rows } = await pool.query<{
        database: string;
        port: number;
        pgMajor: number;
        vectorSchema: string;
      }>(
        `SELECT current_database() AS database, inet_server_port() AS port,
        current_setting('server_version_num')::integer / 10000 AS "pgMajor",
        (SELECT ns.nspname FROM pg_extension ext JOIN pg_namespace ns ON ns.oid=ext.extnamespace
         WHERE ext.extname='vector') AS "vectorSchema"`,
      );
      expect(rows[0]).toEqual({
        database: QA_DB,
        port: 5432,
        pgMajor: 16,
        vectorSchema: 'public',
      });
      const disabled = testConfig();
      expect(disabled.ai?.analytics?.enabled).toBe(false);
      boards = new BoardsRepository(pool, disabled);
      trash = new BoardTrashRepository(pool, disabled);
      cards = new CardsRepository(pool);
    }, 30000);

    afterAll(async () => {
      await pool?.end();
    });

    async function tx<T>(
      work: (db: PoolClient) => Promise<T>,
      begin = 'BEGIN ISOLATION LEVEL READ COMMITTED',
    ) {
      const db = await pool.connect();
      try {
        await db.query(begin);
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

    async function insertMeeting(db: PoolClient, series: Series) {
      const id = randomUUID();
      const cardId = randomUUID();
      const column = randomUUID();
      const previous = series.meetings.at(-1)?.id ?? null;
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [id, series.id, previous],
      );
      await db.query(
        "INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,$2,'closed',false,$3)",
        [id, 'Synthetic vector cache meeting', series.id],
      );
      await db.query(
        "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',statement_timestamp(),'owner')",
        [id, series.owner],
      );
      await db.query(
        'INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,$3)',
        [column, id, 'Improve'],
      );
      await db.query(
        'INSERT INTO column_cards(id,column_id,author_id,text) VALUES($1,$2,$3,$4)',
        [cardId, column, series.owner, 'Réunion release décalée'],
      );
      return { id, cardId };
    }

    async function append(series: Series) {
      const meeting = await tx((db) => insertMeeting(db, series));
      series.meetings.push(meeting);
      return meeting;
    }

    async function createSeries(size = 2): Promise<Series> {
      // The series constraint checks for a root at commit, so seed it with the
      // first meeting in the same transaction.
      const series: Series = {
        id: randomUUID(),
        owner: randomUUID(),
        meetings: [],
      };
      const root = await tx(async (db) => {
        await db.query(
          "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,'Synthetic Vector QA','google',$1::text)",
          [series.owner],
        );
        await db.query('INSERT INTO retro_series(id,name) VALUES($1,$2)', [
          series.id,
          'Synthetic vector cache series',
        ]);
        return insertMeeting(db, series);
      });
      series.meetings.push(root);
      for (let index = 1; index < size; index++) await append(series);
      return series;
    }

    function snapshot(series: Series) {
      return tx((db) =>
        buildAnalyticsSourceSnapshot(db, series.id, series.owner),
      );
    }

    function ids(source: AnalyticsSourceSnapshot) {
      return source.meetings.flatMap((meeting) =>
        meeting.cards.map(({ id }) => id),
      );
    }

    function entries(source: AnalyticsSourceSnapshot) {
      return ids(source).map((cardId) => ({ cardId, embedding: SAMPLE }));
    }

    function lookup(
      source: AnalyticsSourceSnapshot,
      scope: Scope = SCOPE,
      cardIds = ids(source),
    ) {
      return tx((db) => lookupAnalyticsVectorCache(db, source, scope, cardIds));
    }

    function store(
      source: AnalyticsSourceSnapshot,
      scope: Scope = SCOPE,
      batch: readonly VectorEntry[] = entries(source),
    ) {
      return tx((db) => storeAnalyticsVectorCache(db, source, scope, batch));
    }

    async function physicalRows(series: Series, cardId?: string) {
      const { rows } = await pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM retro_analytics.card_embeddings
       WHERE series_id=$1 AND ($2::uuid IS NULL OR card_id=$2)`,
        [series.id, cardId ?? null],
      );
      return rows[0].count;
    }

    async function trashOrRestore(
      series: Series,
      meeting: Meeting,
      action: 'trash' | 'restore' | 'purge',
    ) {
      await tx(async (db) => {
        const locked = await trash.lock(db, meeting.id);
        if (!locked) throw new Error('Missing fixture meeting');
        await trash.lockSeries(db, locked);
        if (action === 'trash')
          await trash.markTrashed(db, locked, series.owner);
        if (action === 'restore') await trash.restore(db, locked);
        if (action === 'purge')
          expect(await trash.purge(db, locked)).toBe(true);
      });
    }

    async function lockBoard(db: PoolClient, meeting: Meeting) {
      await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        meeting.id,
      ]);
    }

    async function backendPid(db: PoolClient) {
      const { rows } = await db.query<{ pid: number }>(
        'SELECT pg_backend_pid() AS pid',
      );
      return rows[0].pid;
    }

    async function waitForLock(blocked: number, blocker: number) {
      for (let attempt = 0; attempt < 300; attempt++) {
        const { rows } = await pool.query<{ blocked: boolean }>(
          'SELECT $2::integer = ANY(pg_blocking_pids($1)) AS blocked',
          [blocked, blocker],
        );
        if (rows[0].blocked) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Expected real PostgreSQL lock wait');
    }

    async function withParallelTransactions<T>(
      callback: (first: PoolClient, second: PoolClient) => Promise<T>,
    ) {
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await first.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await second.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        return await callback(first, second);
      } finally {
        await Promise.allSettled([
          first.query('ROLLBACK'),
          second.query('ROLLBACK'),
        ]);
        first.release();
        second.release();
      }
    }

    function enabledConfig() {
      return validateConfig({
        version: 1,
        app: { publicOrigins: ['https://retro.example.invalid'] },
        database: { host: 'db', name: QA_DB, user: 'test', password: '' },
        auth: { jwtSecret: 'synthetic-only' },
        ai: { analytics: { enabled: true } },
      });
    }

    it('uses the dedicated optional ledger without changing the common ledger', async () => {
      const { rows } = await pool.query<{
        common: number[];
        optional: number[];
      }>(
        `SELECT ARRAY(SELECT version FROM public.schema_migrations ORDER BY version) AS common,
        ARRAY(SELECT version FROM retro_analytics.schema_migrations ORDER BY version) AS optional`,
      );
      expect(rows[0]).toEqual({
        common: [1, 2, 3, 4, 5],
        optional: [1, 2, 3, 4, 5],
      });
      const capability = new AnalyticsVectorCapability(enabledConfig(), pool);
      await capability.onApplicationBootstrap();
      expect(capability.status).toBe('installed');
      expect(capability.storageReady).toBe(true);
    });

    it('fails storage readiness on a real checksum mismatch and recovers after rollback', async () => {
      const warning = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const db = await pool.connect();
      const config = enabledConfig();
      try {
        await db.query('BEGIN');
        const { rowCount } = await db.query(
          'UPDATE retro_analytics.schema_migrations SET checksum=$1 WHERE version=1 AND checksum <> $1',
          ['0'.repeat(64)],
        );
        expect(rowCount).toBe(1);
        const capability = new AnalyticsVectorCapability(
          config,
          stub<Pool>({ query: (sql: string) => db.query(sql) }),
        );
        await capability.onApplicationBootstrap();
        expect(capability.status).toBe('installed');
        expect(capability.storageReady).toBe(false);
        expect(warning.mock.calls).toEqual([
          [expect.stringContaining('AI_ANALYTICS_STORAGE_UNAVAILABLE')],
        ]);
      } finally {
        await db.query('ROLLBACK');
        db.release();
        warning.mockRestore();
      }
      const clean = new AnalyticsVectorCapability(config, pool);
      await clean.onApplicationBootstrap();
      expect(clean.storageReady).toBe(true);
    });

    it('reuses six meetings and requests only new documents on 6→7 and 6→8', async () => {
      const series = await createSeries(6);
      const first = await snapshot(series);
      expect(first.meetings).toHaveLength(6);
      await expect(lookup(first)).resolves.toEqual([]);
      expect(new Set(await store(first))).toEqual(new Set(ids(first)));
      const seven = await append(series);
      const subsequent = await snapshot(series);
      const sevenHits = new Set(
        (await lookup(subsequent)).map(({ cardId }) => cardId),
      );
      expect(Array.from(sevenHits).sort()).toEqual(ids(first).sort());
      expect(ids(subsequent).filter((id) => !sevenHits.has(id))).toEqual([
        seven.cardId,
      ]);
      const eight = await append(series);
      const both = await snapshot(series);
      const eightHits = new Set(
        (await lookup(both)).map(({ cardId }) => cardId),
      );
      expect(both.meetings).toHaveLength(8);
      expect(ids(both).filter((id) => !eightHits.has(id))).toEqual([
        seven.cardId,
        eight.cardId,
      ]);
      await store(
        both,
        SCOPE,
        entries(both).filter(({ cardId }) => !eightHits.has(cardId)),
      );
      expect(await lookup(both)).toHaveLength(8);
      expect(await physicalRows(series)).toBe(8);
    });

    it('invalidates exact edited text, hides reopened and trashed sources, and misses old generations on restore', async () => {
      const series = await createSeries();
      const [changed, stable] = series.meetings;
      const before = await snapshot(series);
      await store(before);
      await boards.withBoardTransaction(changed.id, ({ client }) =>
        cards.editCard(
          changed.id,
          changed.cardId,
          'Réunion release décalée'.normalize('NFD'),
          client,
        ),
      );
      const edited = await snapshot(series);
      expect(edited.digest).not.toBe(before.digest);
      await expect(lookup(before)).resolves.toEqual([
        { cardId: stable.cardId, embedding: SAMPLE },
      ]);
      await expect(lookup(edited)).resolves.toEqual([
        { cardId: stable.cardId, embedding: SAMPLE },
      ]);
      await expect(
        store(before, SCOPE, [{ cardId: changed.cardId, embedding: SAMPLE }]),
      ).resolves.toEqual([]);
      await expect(
        store(edited, SCOPE, [{ cardId: changed.cardId, embedding: SAMPLE }]),
      ).resolves.toEqual([changed.cardId]);
      await boards.changePhase(changed.id, 'brainstorm');
      await expect(lookup(edited, SCOPE, [changed.cardId])).resolves.toEqual(
        [],
      );
      await expect(
        store(edited, SCOPE, [{ cardId: changed.cardId, embedding: SAMPLE }]),
      ).resolves.toEqual([]);
      await boards.changePhase(changed.id, 'closed');
      const reclosed = await snapshot(series);
      await expect(lookup(reclosed, SCOPE, [changed.cardId])).resolves.toEqual([
        { cardId: changed.cardId, embedding: SAMPLE },
      ]);
      await trashOrRestore(series, changed, 'trash');
      expect(await physicalRows(series, changed.cardId)).toBe(1);
      await expect(lookup(reclosed, SCOPE, [changed.cardId])).resolves.toEqual(
        [],
      );
      await expect(
        store(reclosed, SCOPE, [{ cardId: changed.cardId, embedding: SAMPLE }]),
      ).resolves.toEqual([]);
      await trashOrRestore(series, changed, 'restore');
      const restored = await snapshot(series);
      await expect(lookup(restored, SCOPE, [changed.cardId])).resolves.toEqual(
        [],
      );
      await expect(
        store(reclosed, SCOPE, [{ cardId: changed.cardId, embedding: SAMPLE }]),
      ).resolves.toEqual([]);
      await store(restored, SCOPE, [
        { cardId: changed.cardId, embedding: SAMPLE },
      ]);
      await expect(lookup(restored, SCOPE, [changed.cardId])).resolves.toEqual([
        { cardId: changed.cardId, embedding: SAMPLE },
      ]);
      expect(await physicalRows(series)).toBe(2);
    });

    it('cascades ordinary card delete and board purge with analytics configuration disabled', async () => {
      const series = await createSeries(3);
      const [deleted, purged, stable] = series.meetings;
      const before = await snapshot(series);
      await store(before);
      expect(await physicalRows(series)).toBe(3);
      await boards.withBoardTransaction(deleted.id, ({ client }) =>
        cards.deleteCard(deleted.id, deleted.cardId, client),
      );
      expect(await physicalRows(series, deleted.cardId)).toBe(0);
      await trashOrRestore(series, purged, 'trash');
      expect(await physicalRows(series, purged.cardId)).toBe(1);
      await trashOrRestore(series, purged, 'purge');
      expect(await physicalRows(series, purged.cardId)).toBe(0);
      expect(await physicalRows(series, stable.cardId)).toBe(1);
      await expect(lookup(before)).resolves.toEqual([
        { cardId: stable.cardId, embedding: SAMPLE },
      ]);
    });

    it('isolates same-text documents by series, scope, space and vector dimension', async () => {
      const series = await createSeries();
      const elsewhere = await createSeries();
      const source = await snapshot(series);
      const other = await snapshot(elsewhere);
      const note = series.meetings[0].cardId;
      expect(source.meetings[0].cards[0].text).toBe(
        other.meetings[0].cards[0].text,
      );
      await store(source);
      await expect(lookup(other)).resolves.toEqual([]);
      await expect(lookup(source, OTHER_SPACE)).resolves.toEqual([]);
      await expect(lookup(source, OTHER_SCOPE)).resolves.toEqual([]);
      await expect(lookup(source, { ...SCOPE, dimension: 2 })).resolves.toEqual(
        [],
      );
      const wrongSeries = { ...source, seriesId: elsewhere.id };
      await expect(lookup(wrongSeries)).resolves.toEqual([]);
      await expect(store(wrongSeries)).resolves.toEqual([]);
      expect(await physicalRows(elsewhere)).toBe(0);
      await store(source, OTHER_SCOPE, [
        { cardId: note, embedding: [0, 1, 0] },
      ]);
      await expect(lookup(source, SCOPE, [note])).resolves.toEqual([]);
      await expect(lookup(source, OTHER_SCOPE, [note])).resolves.toEqual([
        { cardId: note, embedding: [0, 1, 0] },
      ]);
      expect(await physicalRows(series, note)).toBe(1);
    });

    it('rejects invalid batches and preserves the first compatible vector on a valid retry', async () => {
      const series = await createSeries();
      const source = await snapshot(series);
      const [first, second] = ids(source);
      for (const invalid of [
        [1, 0],
        [0, 0, 0],
        [1, Infinity, 0],
        [1, NaN, 0],
      ]) {
        await expect(
          store(source, SCOPE, [
            { cardId: first, embedding: SAMPLE },
            { cardId: second, embedding: invalid },
          ]),
        ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_INVALID' });
      }
      expect(await physicalRows(series)).toBe(0);
      await expect(
        store(source, SCOPE, [{ cardId: first, embedding: SAMPLE }]),
      ).resolves.toEqual([first]);
      await expect(
        store(source, SCOPE, [{ cardId: first, embedding: [0, 1, 0] }]),
      ).resolves.toEqual([first]);
      await expect(lookup(source)).resolves.toEqual([
        { cardId: first, embedding: SAMPLE },
      ]);
      expect(await physicalRows(series)).toBe(1);
      await expect(
        tx(
          (db) =>
            storeAnalyticsVectorCache(db, source, SCOPE, [
              { cardId: second, embedding: SAMPLE },
            ]),
          'BEGIN ISOLATION LEVEL REPEATABLE READ',
        ),
      ).rejects.toMatchObject({ code: 'ANALYTICS_VECTOR_CACHE_TRANSACTION' });
      expect(await physicalRows(series)).toBe(1);
    });

    it('waits for the normal board writer and refuses a stale completion after its commit', async () => {
      const series = await createSeries();
      const source = await snapshot(series);
      const [note] = series.meetings;
      await withParallelTransactions(async (editor, worker) => {
        const [editorPid, workerPid] = await Promise.all([
          backendPid(editor),
          backendPid(worker),
        ]);
        await lockBoard(editor, note);
        await cards.editCard(note.id, note.cardId, 'Winner edit', editor);
        const pending = storeAnalyticsVectorCache(worker, source, SCOPE, [
          { cardId: note.cardId, embedding: SAMPLE },
        ]).then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        await waitForLock(workerPid, editorPid);
        await editor.query('COMMIT');
        expect(await pending).toEqual({ value: [] });
        await worker.query('COMMIT');
      });
      expect(await physicalRows(series)).toBe(0);
      const current = await snapshot(series);
      await expect(
        store(current, SCOPE, [{ cardId: note.cardId, embedding: SAMPLE }]),
      ).resolves.toEqual([note.cardId]);
    });

    it('matches vectors to their original batch ordinals around a stale document', async () => {
      const series = await createSeries(3);
      const approved = await snapshot(series);
      const [first, stale, last] = series.meetings;
      await boards.withBoardTransaction(stale.id, ({ client }) =>
        cards.editCard(
          stale.id,
          stale.cardId,
          'Changed after approval',
          client,
        ),
      );
      const lastVector = [0, 0, 1];
      const staleVector = [0, 1, 0];
      await expect(
        store(approved, SCOPE, [
          { cardId: last.cardId, embedding: lastVector },
          { cardId: stale.cardId, embedding: staleVector },
          { cardId: first.cardId, embedding: SAMPLE },
        ]),
      ).resolves.toEqual([last.cardId, first.cardId]);
      expect(await physicalRows(series)).toBe(2);
      expect(await physicalRows(series, stale.cardId)).toBe(0);
      const current = await snapshot(series);
      await expect(lookup(current)).resolves.toEqual([
        { cardId: first.cardId, embedding: SAMPLE },
        { cardId: last.cardId, embedding: lastVector },
      ]);
    });

    it('lets the editor proceed after a cache commit without exposing the superseded input', async () => {
      const series = await createSeries();
      const source = await snapshot(series);
      const [note] = series.meetings;
      await withParallelTransactions(async (worker, editor) => {
        const [workerPid, editorPid] = await Promise.all([
          backendPid(worker),
          backendPid(editor),
        ]);
        await expect(
          storeAnalyticsVectorCache(worker, source, SCOPE, [
            { cardId: note.cardId, embedding: SAMPLE },
          ]),
        ).resolves.toEqual([note.cardId]);
        const pending = lockBoard(editor, note)
          .then(() =>
            cards.editCard(note.id, note.cardId, 'After cache commit', editor),
          )
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        await waitForLock(editorPid, workerPid);
        await worker.query('COMMIT');
        expect(await pending).toEqual({
          value: { id: note.cardId, text: 'After cache commit' },
        });
        await editor.query('COMMIT');
      });
      await expect(lookup(source)).resolves.toEqual([]);
      const current = await snapshot(series);
      await expect(lookup(current)).resolves.toEqual([]);
      await store(current, SCOPE, [
        { cardId: note.cardId, embedding: [0, 0, 1] },
      ]);
      await expect(lookup(current)).resolves.toEqual([
        { cardId: note.cardId, embedding: [0, 0, 1] },
      ]);
      expect(await physicalRows(series)).toBe(1);
    });

    it('returns exact scoped nearest neighbors with independently computed cosine distances', async () => {
      const series = await createSeries(4);
      const foreign = await createSeries();
      const source = await snapshot(series);
      const opaque = await snapshot(foreign);
      const [same, diagonal, perpendicular, hidden] = ids(source);
      await store(source, SCOPE, [
        { cardId: same, embedding: SAMPLE },
        { cardId: diagonal, embedding: [1, 1, 0] },
        { cardId: perpendicular, embedding: [0, 0, 1] },
      ]);
      await store(source, OTHER_SCOPE, [{ cardId: hidden, embedding: SAMPLE }]);
      await store(opaque);
      const visible = await tx((db) =>
        findAnalyticsVectorNeighbors(db, source, SCOPE, ids(source), SAMPLE, 3),
      );
      expect(visible.map(({ cardId }) => cardId)).toEqual([
        same,
        diagonal,
        perpendicular,
      ]);
      expect(visible[0].distance).toBeCloseTo(0, 6);
      expect(visible[1].distance).toBeCloseTo(1 - 1 / Math.sqrt(2), 6);
      expect(visible[2].distance).toBeCloseTo(1, 6);
      const limited = await tx((db) =>
        findAnalyticsVectorNeighbors(
          db,
          source,
          SCOPE,
          [diagonal, perpendicular],
          SAMPLE,
          1,
        ),
      );
      expect(limited.map(({ cardId }) => cardId)).toEqual([diagonal]);
    });

    it('keeps exact cosine results finite for small and large nonzero float32 inputs', async () => {
      const series = await createSeries();
      const source = await snapshot(series);
      const [small, large] = ids(source);
      await store(source, SCOPE, [
        { cardId: small, embedding: [1e-40, 0, 0] },
        { cardId: large, embedding: [3e38, 0, 0] },
      ]);
      const nearest = await tx((db) =>
        findAnalyticsVectorNeighbors(
          db,
          source,
          SCOPE,
          [small, large],
          SAMPLE,
          2,
        ),
      );
      expect(new Set(nearest.map(({ cardId }) => cardId))).toEqual(
        new Set([small, large]),
      );
      for (const { distance } of nearest) expect(distance).toBeCloseTo(0, 6);
    });
  },
);
