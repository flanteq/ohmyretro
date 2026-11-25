import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import type { BoardsRepository } from './boards.repository';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { ExportRepository } from './export/export.repository';
import { exportOptions } from './export/export.types';
import * as developmentPolicy from '../action-items/development-policy';

r3Describe(
  'AI followups deletion, continuous cancellation age and migration013',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    beforeAll(async () => {
      f = await r3Fixture();
    });
    afterEach(() => {
      jest.restoreAllMocks();
    });
    afterAll(async () => {
      await f?.close();
    });
    async function setup() {
      const owner = await f.user('google'),
        board = await f.board(owner, 'discussion'),
        socket = f.socket(owner, board.id);
      return { owner, board, socket };
    }
    type Setup = Awaited<ReturnType<typeof setup>>;
    const binding = (s: Setup) => ({
      boardId: s.board.id,
      joinRequestId: s.socket.data.boardBinding!.joinRequestId,
    });
    const get = (s: Setup, id: string) =>
      f.actionItems.detail(s.board.id, id, s.owner).then((v) => v.actionItem);
    const dueState = async (s: Setup, id: string) =>
      (
        await f.pool.query<{
          dueDate: string | null;
          version: string;
          revision: string;
        }>(
          `SELECT a.due_date::text AS "dueDate",a.version::text,b.commit_revision::text AS revision
          FROM action_items a JOIN boards b ON b.id=a.source_board_id
          WHERE a.source_board_id=$1 AND a.id=$2`,
          [s.board.id, id],
        )
      ).rows[0];
    const actionEvents = (s: Setup) =>
      f.events.filter(
        (event) =>
          event.boardId === s.board.id &&
          ['event:action-item:upsert', 'event:action-item:delete'].includes(
            event.event,
          ),
      );
    async function seed(s: Setup, dueDate: string | null = null) {
      return f.sessions.read(s.owner, (db) =>
        f.actionItems.repo.create(
          s.board.id,
          null,
          {
            title: 'Decision',
            description: 'Private body',
            assigneeId: s.owner.sub,
            dueDate,
          },
          db,
        ),
      );
    }
    async function status(
      s: Setup,
      id: string,
      value: 'open' | 'in_progress' | 'done' | 'cancelled',
    ) {
      return f.gateway.httpActionItemStatus(s.board.id, id, s.owner, {
        ...commandIntent(),
        expectedVersion: (await get(s, id)).version,
        status: value,
      });
    }
    async function clock(s: Setup, id: string) {
      return (
        await f.pool.query<{
          cancelled_at: Date | null;
          version: string;
          updated_at: Date;
        }>(
          'SELECT cancelled_at,version,updated_at FROM action_items WHERE source_board_id=$1 AND id=$2',
          [s.board.id, id],
        )
      ).rows[0];
    }
    async function eligible(s: Setup, id: string) {
      expect(await status(s, id, 'cancelled')).toMatchObject({ ok: true });
      await f.pool.query(
        "UPDATE action_items SET cancelled_at=clock_timestamp()-interval '169 hours' WHERE id=$1",
        [id],
      );
    }
    async function waitBlocked(db: PoolClient) {
      const pid = (
          await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid,
        end = Date.now() + 5000;
      while (
        !(
          await f.observer.query(
            'SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [pid],
          )
        ).rowCount
      ) {
        if (Date.now() > end) throw new Error('Expected SQL lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }

    it('requires confirmation/current CAS/caps, deletes through the shared executor and replays without a second event', async () => {
      const s = await setup(),
        item = await seed(s),
        input = {
          ...commandIntent(),
          ...binding(s),
          actionItemId: item.id,
          expectedVersion: '1',
          confirmed: true,
        };
      expect((await get(s, item.id)).capabilities.canDelete).toBe(true);
      expect(
        await f.gateway.handleActionItemDelete(
          { ...input, confirmed: false },
          s.socket,
        ),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(
        await f.gateway.httpActionItemDelete(s.board.id, item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '2',
          confirmed: true,
        }),
      ).toMatchObject({ ok: false, code: 'ACTION_ITEM_VERSION_CONFLICT' });
      f.events.length = 0;
      expect(
        await f.gateway.handleActionItemDelete(input, s.socket),
      ).toMatchObject({
        ok: true,
        result: { refs: { actionItemId: item.id }, resourceGone: true },
      });
      const event = f.events.find(
        (e) => e.event === 'event:action-item:delete',
      );
      expect(event?.payload).toEqual({ id: item.id, boardId: s.board.id });
      const before = (await f.boards.getBoardById(s.board.id))!.commit_revision;
      expect(
        await f.gateway.httpActionItemDelete(s.board.id, item.id, s.owner, {
          commandId: input.commandId,
          issuedAt: input.issuedAt,
          expectedVersion: '1',
          confirmed: true,
        }),
      ).toMatchObject({
        ok: true,
        replayed: true,
        value: null,
        result: { resourceGone: true },
      });
      expect((await f.boards.getBoardById(s.board.id))!.commit_revision).toBe(
        before,
      );
      expect(
        f.events.filter((e) => e.event === 'event:action-item:delete'),
      ).toHaveLength(1);
      expect(
        (await f.service.getBoardState(s.board.id)).actionItems,
      ).toHaveLength(0);
      expect((await f.actionItems.personal(s.owner)) as object).toMatchObject({
        items: [],
        pagination: { total: 0 },
      });
      await expect(get(s, item.id)).rejects.toThrow('ACTION_ITEM_NOT_FOUND');
    });

    it('keeps AI delete discussion/closed even though leaders can place cards in all phases; readonly status continues', async () => {
      const s = await setup(),
        item = await seed(s),
        reader = await f.user('github');
      await f.boards.roleSet(s.board.id, reader.sub, 'readonly', 'public');
      await f.pool.query('UPDATE action_items SET assignee_id=$2 WHERE id=$1', [
        item.id,
        reader.sub,
      ]);
      expect(
        (await f.actionItems.detail(s.board.id, item.id, reader)).actionItem
          .capabilities.canDelete,
      ).toBe(false);
      expect(
        await f.gateway.httpActionItemDelete(s.board.id, item.id, reader, {
          ...commandIntent(),
          expectedVersion: '1',
          confirmed: true,
        }),
      ).toMatchObject({ ok: false, code: 'ACTION_ITEM_DELETE_FORBIDDEN' });
      expect(
        await f.gateway.httpActionItemStatus(s.board.id, item.id, reader, {
          ...commandIntent(),
          expectedVersion: '1',
          status: 'done',
        }),
      ).toMatchObject({ ok: true });
      for (const phase of ['created', 'brainstorm', 'voting'] as const) {
        await f.boards.changePhase(s.board.id, phase);
        expect((await get(s, item.id)).capabilities.canDelete).toBe(false);
        expect(
          await f.gateway.httpActionItemDelete(s.board.id, item.id, s.owner, {
            ...commandIntent(),
            expectedVersion: '2',
            confirmed: true,
          }),
        ).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED_IN_PHASE' });
      }
      await f.boards.changePhase(s.board.id, 'closed');
      expect((await get(s, item.id)).capabilities.canDelete).toBe(true);
      const exp = new ExportRepository(f.pool, f.sessions, f.service),
        options = exportOptions({ format: 'markdown', includeAuthors: false }),
        signal = new AbortController().signal;
      const captured = await exp.capture(s.board.id, s.owner, options, signal);
      expect(
        await f.gateway.httpActionItemDelete(s.board.id, item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '2',
          confirmed: true,
        }),
      ).toMatchObject({ ok: true });
      await expect(
        exp.handoff(s.board.id, s.owner, captured, signal, () => {
          throw new Error('Must not deliver stale export');
        }),
      ).rejects.toThrow('EXPORT_STATE_CHANGED');
    });

    it('preserves cancellation age through noop/metadata/source detach and resets it only on status exit/reentry', async () => {
      const s = await setup(),
        item = await seed(s);
      const source = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[0],
        'Source',
      );
      await f.pool.query(
        'UPDATE action_items SET source_card_id=$2 WHERE id=$1',
        [item.id, source.id],
      );
      await eligible(s, item.id);
      const original = await clock(s, item.id);
      expect(await status(s, item.id, 'cancelled')).toMatchObject({
        ok: true,
        status: 'noop',
      });
      expect(await clock(s, item.id)).toEqual(original);
      expect(
        await f.gateway.httpActionItemUpdate(s.board.id, item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '2',
          patch: { title: 'Metadata changed' },
        }),
      ).toMatchObject({ ok: true });
      expect((await clock(s, item.id)).cancelled_at).toEqual(
        original.cancelled_at,
      );
      await f.boards.withBoardTransaction(s.board.id, ({ client }) =>
        f.actionItems.repo.detach(s.board.id, source.id, client),
      );
      expect((await clock(s, item.id)).cancelled_at).toEqual(
        original.cancelled_at,
      );
      expect(await status(s, item.id, 'open')).toMatchObject({ ok: true });
      expect((await clock(s, item.id)).cancelled_at).toBeNull();
      expect(await status(s, item.id, 'cancelled')).toMatchObject({ ok: true });
      expect((await clock(s, item.id)).cancelled_at!.getTime()).toBeGreaterThan(
        original.cancelled_at!.getTime(),
      );
      expect(await f.service.purgeCancelledActionItems()).toBe(0);
    });

    it('bounds actual minute-job cleanup to100, prevents overlapping ticks and preserves system inactivity time', async () => {
      const s = await setup();
      await f.pool.query(
        "INSERT INTO action_items(source_board_id,title,status,cancelled_at) SELECT $1,'Synthetic cancelled','cancelled',clock_timestamp()-interval '169 hours' FROM generate_series(1,101)",
        [s.board.id],
      );
      const before = (await f.boards.getBoardById(s.board.id))!,
        original = f.actionItems.repo.expiredCancelled.bind(
          f.actionItems.repo,
        ) as typeof f.actionItems.repo.expiredCancelled;
      let release!: () => void, entered!: () => void;
      const pause = new Promise<void>((resolve) => {
          release = resolve;
        }),
        ready = new Promise<void>((resolve) => {
          entered = resolve;
        });
      const selection = jest
        .spyOn(f.actionItems.repo, 'expiredCancelled')
        .mockImplementation(async () => {
          const rows = await original();
          entered();
          await pause;
          return rows;
        });
      const pending = f.service.purgeCancelledActionItems();
      await ready;
      expect(await f.service.purgeCancelledActionItems()).toBe(0);
      release();
      expect(await pending).toBe(100);
      selection.mockRestore();
      const after = (await f.boards.getBoardById(s.board.id))!;
      expect(after.last_activity_at).toEqual(before.last_activity_at);
      expect(BigInt(after.commit_revision)).toBe(
        BigInt(before.commit_revision) + 1n,
      );
      expect(await f.service.purgeCancelledActionItems()).toBe(1);
      expect(await f.service.purgeCancelledActionItems()).toBe(0);
    });

    it('rechecks current cancellation after board-lock wait and continues other boards after a per-board SQL fault', async () => {
      const s = await setup(),
        item = await seed(s);
      await eligible(s, item.id);
      const blocker = await f.observer.connect();
      await blocker.query('BEGIN');
      try {
        await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          s.board.id,
        ]);
        const pending = f.service.purgeCancelledActionItems();
        await waitBlocked(blocker);
        await blocker.query(
          "UPDATE action_items SET status='open',cancelled_at=NULL WHERE id=$1",
          [item.id],
        );
        await blocker.query('COMMIT');
        expect(await pending).toBe(0);
        expect((await get(s, item.id)).status).toBe('open');
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
      }
      const good = await setup(),
        bad = await seed(s),
        ok = await seed(good);
      await eligible(s, bad.id);
      await eligible(good, ok.id);
      await f.pool.query(
        `CREATE FUNCTION af_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.source_board_id='${s.board.id}'::uuid THEN RAISE EXCEPTION 'Isolated cleanup fault'; END IF; RETURN OLD; END $$`,
      );
      await f.pool.query(
        'CREATE TRIGGER af_failure BEFORE DELETE ON action_items FOR EACH ROW EXECUTE FUNCTION af_fail()',
      );
      try {
        expect(await f.service.purgeCancelledActionItems()).toBe(1);
        expect(await get(s, bad.id)).toBeDefined();
        await expect(get(good, ok.id)).rejects.toThrow('ACTION_ITEM_NOT_FOUND');
      } finally {
        await f.pool.query(
          'DROP TRIGGER af_failure ON action_items; DROP FUNCTION af_fail()',
        );
      }
      expect(await f.service.purgeCancelledActionItems()).toBe(1);
    });

    it('does not guess removal events after successful cron COMMIT loses confirmation; later snapshots recover', async () => {
      const s = await setup(),
        item = await seed(s);
      await eligible(s, item.id);
      const original = f.boards.transaction.bind(
        f.boards,
      ) as BoardsRepository['transaction'];
      let once = true;
      const failure = jest
        .spyOn(f.boards, 'transaction')
        .mockImplementation(async <T>(work: (db: PoolClient) => Promise<T>) => {
          const result = await original(work);
          if (once) {
            once = false;
            throw Object.assign(
              new Error('Isolated committed cleanup acknowledgement loss'),
              { commitUnknown: true },
            );
          }
          return result;
        });
      f.events.length = 0;
      try {
        expect(await f.service.purgeCancelledActionItems()).toBe(0);
      } finally {
        failure.mockRestore();
      }
      expect(f.events.some((e) => e.event === 'event:action-item:delete')).toBe(
        false,
      );
      expect(f.coordinator.needsSync(s.socket.id)).toBe(true);
      await expect(get(s, item.id)).rejects.toThrow('ACTION_ITEM_NOT_FOUND');
      expect(await f.service.purgeCancelledActionItems()).toBe(0);
    });

    it('explicit source-only dev policy permits past dates in WS create/update and HTTP update without duplicate writes or events', async () => {
      expect(developmentPolicy.DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES).toBe(
        false,
      );
      jest.replaceProperty(
        developmentPolicy,
        'DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES',
        true,
      );
      const s = await setup();
      expect(
        '2026-01-03' <
          (await f.sessions.read(s.owner, (db) =>
            f.actionItems.repo.todayUtc(db),
          )),
      ).toBe(true);
      const create = {
        ...commandIntent(),
        ...binding(s),
        title: 'Past due date for testing',
        description: '',
        dueDate: '2026-01-03',
      };
      f.events.length = 0;
      const created = await f.gateway.handleActionItemCreate(create, s.socket);
      expect(created).toMatchObject({
        ok: true,
        status: 'applied',
        replayed: false,
      });
      if (!created.ok) throw new Error(created.code);
      const id = created.result.refs.actionItemId!;
      expect(await dueState(s, id)).toMatchObject({
        dueDate: create.dueDate,
        version: '1',
      });
      expect(actionEvents(s)).toHaveLength(1);
      expect(actionEvents(s)[0].payload).toMatchObject({
        id,
        dueDate: create.dueDate,
        version: '1',
      });
      expect(
        (await f.boards.getBoardById(s.board.id))!.created_at
          .toISOString()
          .slice(0, 10) > create.dueDate,
      ).toBe(true);
      const createdState = await dueState(s, id);
      expect(
        await f.gateway.handleActionItemCreate(create, s.socket),
      ).toMatchObject({ ok: true, replayed: true });
      expect(await dueState(s, id)).toEqual(createdState);
      expect(actionEvents(s)).toHaveLength(1);

      const update = {
        ...commandIntent(),
        expectedVersion: '1',
        patch: { dueDate: '2026-01-02' },
      };
      expect(
        await f.gateway.httpActionItemUpdate(s.board.id, id, s.owner, update),
      ).toMatchObject({
        ok: true,
        replayed: false,
        value: { id, dueDate: update.patch.dueDate, version: '2' },
      });
      const httpState = await dueState(s, id);
      expect(httpState).toMatchObject({
        dueDate: update.patch.dueDate,
        version: '2',
      });
      expect(actionEvents(s)).toHaveLength(2);
      expect(actionEvents(s)[1].payload).toMatchObject({
        id,
        dueDate: update.patch.dueDate,
        version: '2',
      });
      expect(
        await f.gateway.handleActionItemUpdate(
          { ...update, ...binding(s), actionItemId: id },
          s.socket,
        ),
      ).toMatchObject({ ok: true, replayed: true });
      expect(await dueState(s, id)).toEqual(httpState);
      expect(actionEvents(s)).toHaveLength(2);

      const wsUpdate = {
        ...commandIntent(),
        ...binding(s),
        actionItemId: id,
        expectedVersion: '2',
        patch: { dueDate: '2026-01-01' },
      };
      expect(
        await f.gateway.handleActionItemUpdate(wsUpdate, s.socket),
      ).toMatchObject({ ok: true, status: 'applied', replayed: false });
      const wsState = await dueState(s, id);
      expect(wsState).toMatchObject({
        dueDate: wsUpdate.patch.dueDate,
        version: '3',
      });
      expect(actionEvents(s)).toHaveLength(3);
      expect(actionEvents(s)[2].payload).toMatchObject({
        id,
        dueDate: wsUpdate.patch.dueDate,
        version: '3',
      });
      expect(
        await f.gateway.handleActionItemUpdate(wsUpdate, s.socket),
      ).toMatchObject({ ok: true, replayed: true });
      expect(await dueState(s, id)).toEqual(wsState);
      expect(actionEvents(s)).toHaveLength(3);
      expect((await f.actionItems.repo.counts(s.board.id)).total).toBe(1);
    });

    it('keeps malformed dates, stale versions, phase restrictions and current ACL authoritative with the temporary policy enabled', async () => {
      jest.replaceProperty(
        developmentPolicy,
        'DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES',
        true,
      );
      const s = await setup(),
        item = await seed(s, '2026-01-03');
      const update = () => ({
        ...commandIntent(),
        expectedVersion: '1',
        patch: { dueDate: '2026-01-02' },
      });
      const denied = async (
        operation: () => Promise<unknown>,
        code: string,
      ) => {
        const before = await dueState(s, item.id);
        const counts = await f.actionItems.repo.counts(s.board.id);
        f.events.length = 0;
        expect(await operation()).toMatchObject({ ok: false, code });
        expect(await dueState(s, item.id)).toEqual(before);
        expect(await f.actionItems.repo.counts(s.board.id)).toEqual(counts);
        expect(actionEvents(s)).toEqual([]);
      };
      await denied(
        () =>
          f.gateway.handleActionItemCreate(
            {
              ...commandIntent(),
              ...binding(s),
              title: 'Invalid date',
              description: '',
              dueDate: '2026-02-30',
            },
            s.socket,
          ),
        'VALIDATION_ERROR',
      );
      await denied(
        () =>
          f.gateway.httpActionItemUpdate(s.board.id, item.id, s.owner, {
            ...update(),
            patch: { dueDate: '2026-02-30' },
          }),
        'VALIDATION_ERROR',
      );
      await denied(
        () =>
          f.gateway.httpActionItemUpdate(s.board.id, item.id, s.owner, {
            ...update(),
            expectedVersion: '2',
          }),
        'ACTION_ITEM_VERSION_CONFLICT',
      );
      const reader = await f.user('github');
      await f.boards.roleSet(s.board.id, reader.sub, 'readonly', 'public');
      const readerSocket = f.socket(reader, s.board.id);
      await denied(
        () =>
          f.gateway.handleActionItemUpdate(
            {
              ...update(),
              boardId: s.board.id,
              joinRequestId: readerSocket.data.boardBinding!.joinRequestId,
              actionItemId: item.id,
            },
            readerSocket,
          ),
        'ACTION_ITEM_UPDATE_FORBIDDEN',
      );
      await f.boards.changePhase(s.board.id, 'created');
      await denied(
        () =>
          f.gateway.httpActionItemUpdate(
            s.board.id,
            item.id,
            s.owner,
            update(),
          ),
        'ACTION_NOT_ALLOWED_IN_PHASE',
      );
      await denied(
        () =>
          f.gateway.handleActionItemCreate(
            {
              ...commandIntent(),
              ...binding(s),
              title: 'Forbidden phase',
              description: '',
              dueDate: '2026-01-02',
            },
            s.socket,
          ),
        'ACTION_NOT_ALLOWED_IN_PHASE',
      );
      await f.boards.changePhase(s.board.id, 'discussion');
      await f.pool.query(
        "UPDATE boards SET password_hash='isolated-only' WHERE id=$1",
        [s.board.id],
      );
      const revoked = await f.user('github');
      await f.boards.roleSet(s.board.id, revoked.sub, 'moderator', 'protected');
      const revokedSocket = f.socket(revoked, s.board.id);
      await f.pool.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [s.board.id, revoked.sub],
      );
      await denied(
        () =>
          f.gateway.httpActionItemUpdate(
            s.board.id,
            item.id,
            revoked,
            update(),
          ),
        'ACCESS_DENIED',
      );
      await denied(
        () =>
          f.gateway.handleActionItemUpdate(
            {
              ...update(),
              boardId: s.board.id,
              joinRequestId: revokedSocket.data.boardBinding!.joinRequestId,
              actionItemId: item.id,
            },
            revokedSocket,
          ),
        'ACCESS_DENIED',
      );
    });

    it('rolls back a failing past-date update without an event and allows the original intent to retry', async () => {
      jest.replaceProperty(
        developmentPolicy,
        'DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES',
        true,
      );
      const s = await setup(),
        item = await seed(s, '2026-01-03');
      const input = {
        ...commandIntent(),
        expectedVersion: '1',
        patch: { dueDate: '2026-01-02' },
      };
      const before = await dueState(s, item.id);
      await f.pool.query(
        "CREATE FUNCTION af_due_date_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Isolated due date update fault'; END $$",
      );
      await f.pool.query(
        'CREATE TRIGGER af_due_date_failure AFTER UPDATE ON action_items FOR EACH ROW EXECUTE FUNCTION af_due_date_fail()',
      );
      f.events.length = 0;
      try {
        expect(
          await f.gateway.httpActionItemUpdate(
            s.board.id,
            item.id,
            s.owner,
            input,
          ),
        ).toMatchObject({ ok: false, code: 'SERVER_ERROR' });
        expect(await dueState(s, item.id)).toEqual(before);
        expect(actionEvents(s)).toEqual([]);
      } finally {
        await f.pool.query(
          'DROP TRIGGER af_due_date_failure ON action_items; DROP FUNCTION af_due_date_fail()',
        );
      }
      expect(
        await f.gateway.httpActionItemUpdate(
          s.board.id,
          item.id,
          s.owner,
          input,
        ),
      ).toMatchObject({
        ok: true,
        replayed: false,
        value: { dueDate: input.patch.dueDate, version: '2' },
      });
      expect(await dueState(s, item.id)).toMatchObject({
        dueDate: input.patch.dueDate,
        version: '2',
      });
      expect(actionEvents(s)).toHaveLength(1);
    });

    it('rejects newly selected past days, preserves explicit unchanged past and replays an accepted original intent after the calendar advances', async () => {
      expect(developmentPolicy.DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES).toBe(
        false,
      );
      const s = await setup(),
        item = await seed(s, '2000-01-01');
      expect(
        await f.gateway.httpActionItemUpdate(s.board.id, item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '1',
          patch: { title: 'Keep old date', dueDate: '2000-01-01' },
        }),
      ).toMatchObject({ ok: true });
      expect(
        await f.gateway.httpActionItemUpdate(s.board.id, item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '2',
          patch: { dueDate: '2000-01-02' },
        }),
      ).toMatchObject({
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { issues: [{ field: 'dueDate', code: 'DATE_IN_PAST' }] },
      });
      const fresh = await seed(s),
        blocker = await f.observer.connect();
      await blocker.query('BEGIN');
      let day = '2100-01-01';
      const original = f.actionItems.repo.today.bind(
        f.actionItems.repo,
      ) as typeof f.actionItems.repo.today;
      const authority = jest
        .spyOn(f.actionItems.repo, 'today')
        .mockImplementation(async (db) => {
          await original(db);
          return day;
        });
      try {
        await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          s.board.id,
        ]);
        const pending = f.gateway.httpActionItemUpdate(
          s.board.id,
          fresh.id,
          s.owner,
          {
            ...commandIntent(),
            expectedVersion: '1',
            patch: { dueDate: '2100-01-01' },
          },
        );
        await waitBlocked(blocker);
        expect(authority).not.toHaveBeenCalled();
        day = '2100-01-02';
        await blocker.query('COMMIT');
        expect(await pending).toMatchObject({
          ok: false,
          code: 'VALIDATION_ERROR',
        });
        const intent = {
          ...commandIntent(),
          expectedVersion: '1',
          patch: { dueDate: '2100-01-02' },
        };
        expect(
          await f.gateway.httpActionItemUpdate(
            s.board.id,
            fresh.id,
            s.owner,
            intent,
          ),
        ).toMatchObject({ ok: true });
        const calls = authority.mock.calls.length;
        day = '2100-01-03';
        expect(
          await f.gateway.httpActionItemUpdate(
            s.board.id,
            fresh.id,
            s.owner,
            intent,
          ),
        ).toMatchObject({ ok: true, replayed: true });
        expect(authority.mock.calls.length).toBe(calls);
      } finally {
        authority.mockRestore();
        await blocker.query('ROLLBACK');
        blocker.release();
      }
    });

    it('enforces the normal lower bound for manual/source WS create and both update channels without mutation events', async () => {
      expect(developmentPolicy.DEV_ALLOW_PAST_ACTION_ITEM_DUE_DATES).toBe(
        false,
      );
      const s = await setup();
      const source = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[0],
        'Source stays unchanged',
      );
      for (const sourceCardId of [undefined, source.id]) {
        const before = (await f.boards.getBoardById(s.board.id))!
          .commit_revision;
        f.events.length = 0;
        const rejected = await f.gateway.handleActionItemCreate(
          {
            ...commandIntent(),
            ...binding(s),
            title: 'Invalid past due',
            description: '',
            dueDate: '2000-01-01',
            ...(sourceCardId ? { sourceCardId } : {}),
          },
          s.socket,
        );
        expect(rejected).toMatchObject({
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { issues: [{ field: 'dueDate', code: 'DATE_IN_PAST' }] },
        });
        expect((await f.actionItems.repo.counts(s.board.id)).total).toBe(0);
        expect((await f.boards.getBoardById(s.board.id))!.commit_revision).toBe(
          before,
        );
        expect(actionEvents(s)).toEqual([]);
      }
      const item = await seed(s, '2000-01-01');
      const before = await dueState(s, item.id);
      const ws = {
        ...commandIntent(),
        ...binding(s),
        actionItemId: item.id,
        expectedVersion: '1',
        patch: { dueDate: '2000-01-02' },
      };
      f.events.length = 0;
      expect(
        await f.gateway.handleActionItemUpdate(ws, s.socket),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(
        await f.gateway.httpActionItemUpdate(s.board.id, item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '1',
          patch: { dueDate: '2000-01-02' },
        }),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(await dueState(s, item.id)).toEqual(before);
      expect(actionEvents(s)).toEqual([]);
      expect(
        await f.gateway.httpActionItemStatus(s.board.id, item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '1',
          status: 'done',
        }),
      ).toMatchObject({ ok: true });
      expect(await dueState(s, item.id)).toMatchObject({
        dueDate: '2000-01-01',
        version: '2',
      });
      const today = await f.sessions.read(s.owner, (db) =>
        f.actionItems.repo.today(db),
      );
      expect(
        await f.gateway.handleActionItemCreate(
          {
            ...commandIntent(),
            ...binding(s),
            title: 'Today accepted',
            description: '',
            dueDate: today,
          },
          s.socket,
        ),
      ).toMatchObject({ ok: true });
    });

    it('counts done independently from cancelled and retains separate unfinished filter aggregates', async () => {
      const s = await setup(),
        items = await Promise.all([seed(s), seed(s), seed(s)]);
      await status(s, items[0].id, 'done');
      await status(s, items[1].id, 'cancelled');
      expect(await f.actionItems.repo.counts(s.board.id)).toMatchObject({
        total: 3,
        done: 1,
        open: 1,
      });
      const mine = await f.sessions.read(s.owner, (db) =>
        f.service.getBoardsByUser(s.owner, '1', '1', db, 'open'),
      );
      expect(
        mine.columns.flatMap((c) => c.boards).find((b) => b?.id === s.board.id),
      ).toMatchObject({
        actionItemsDone: 1,
        actionItemsTotal: 3,
        actionItemsOpen: 1,
      });
    });

    it('rolls back a failing manual DELETE and resolves successful COMMIT with lost confirmation using its original receipt', async () => {
      const s = await setup(),
        item = await seed(s),
        input = { ...commandIntent(), expectedVersion: '1', confirmed: true };
      const revision = (await f.boards.getBoardById(s.board.id))!
        .commit_revision;
      await f.pool.query(
        "CREATE FUNCTION af_manual_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Isolated manual delete fault'; END $$",
      );
      await f.pool.query(
        'CREATE TRIGGER af_manual_failure BEFORE DELETE ON action_items FOR EACH ROW EXECUTE FUNCTION af_manual_fail()',
      );
      f.events.length = 0;
      try {
        expect(
          await f.gateway.httpActionItemDelete(
            s.board.id,
            item.id,
            s.owner,
            input,
          ),
        ).toMatchObject({ ok: false, code: 'SERVER_ERROR' });
        expect((await get(s, item.id)).version).toBe('1');
        expect((await f.boards.getBoardById(s.board.id))!.commit_revision).toBe(
          revision,
        );
        expect(
          f.events.some((e) => e.event === 'event:action-item:delete'),
        ).toBe(false);
      } finally {
        await f.pool.query(
          'DROP TRIGGER af_manual_failure ON action_items; DROP FUNCTION af_manual_fail()',
        );
      }
      const transaction = f.boards.transaction.bind(
        f.boards,
      ) as BoardsRepository['transaction'];
      let once = true;
      const failure = jest
        .spyOn(f.boards, 'transaction')
        .mockImplementation(async <T>(work: (db: PoolClient) => Promise<T>) => {
          const result = await transaction(work);
          if (once) {
            once = false;
            throw Object.assign(
              new Error(
                'Isolated manual delete committed without acknowledgement',
              ),
              { commitUnknown: true },
            );
          }
          return result;
        });
      try {
        expect(
          await f.gateway.httpActionItemDelete(
            s.board.id,
            item.id,
            s.owner,
            input,
          ),
        ).toMatchObject({ ok: false, code: 'COMMIT_UNKNOWN' });
      } finally {
        failure.mockRestore();
      }
      expect(f.events.some((e) => e.event === 'event:action-item:delete')).toBe(
        false,
      );
      expect(
        await f.gateway.handleActionItemDelete(
          { ...input, ...binding(s), actionItemId: item.id },
          s.socket,
        ),
      ).toMatchObject({
        ok: true,
        replayed: true,
        result: { resourceGone: true },
      });
      await expect(get(s, item.id)).rejects.toThrow('ACTION_ITEM_NOT_FOUND');
    });

    it('serializes manual delete and status with CAS/not-found outcomes in both board-lock orders', async () => {
      for (const first of ['status', 'delete'] as const) {
        const s = await setup(),
          item = await seed(s),
          blocker = await f.observer.connect();
        await blocker.query('BEGIN');
        try {
          await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
            s.board.id,
          ]);
          const remove = () =>
            f.gateway.httpActionItemDelete(s.board.id, item.id, s.owner, {
              ...commandIntent(),
              expectedVersion: '1',
              confirmed: true,
            });
          const update = () =>
            f.gateway.httpActionItemStatus(s.board.id, item.id, s.owner, {
              ...commandIntent(),
              expectedVersion: '1',
              status: 'done',
            });
          const one = first === 'status' ? update() : remove();
          await waitBlocked(blocker);
          const two = first === 'status' ? remove() : update();
          await blocker.query('COMMIT');
          expect(await one).toMatchObject({ ok: true });
          expect(await two).toMatchObject({
            ok: false,
            code:
              first === 'status'
                ? 'ACTION_ITEM_VERSION_CONFLICT'
                : 'ACTION_ITEM_NOT_FOUND',
          });
        } finally {
          await blocker.query('ROLLBACK');
          blocker.release();
        }
      }
    });

    it('upgrades12 with full legacy grace and rolls back013 schema/data on a backfill SQL failure', async () => {
      const legacy = await r3Fixture(true, true, false);
      try {
        const owner = await legacy.user('google'),
          board = await legacy.board(owner, 'discussion');
        const id = (
          await legacy.pool.query<{ id: string }>(
            "INSERT INTO action_items(source_board_id,title,status,version,updated_at) VALUES($1,'Legacy cancelled','cancelled',9,'2000-01-01T00:00:00Z') RETURNING id",
            [board.id],
          )
        ).rows[0].id;
        const sql = readFileSync(
          join(__dirname, '../../migrations/013_action_item_cancellation.sql'),
          'utf8',
        );
        await legacy.pool.query(
          "CREATE FUNCTION af_migration_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Isolated migration backfill fault'; END $$",
        );
        await legacy.pool.query(
          'CREATE TRIGGER af_migration_failure BEFORE UPDATE ON action_items FOR EACH ROW EXECUTE FUNCTION af_migration_fail()',
        );
        await expect(
          legacy.boards.transaction((db) => db.query(sql)),
        ).rejects.toThrow('Isolated migration backfill fault');
        expect(
          (
            await legacy.pool.query(
              'SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND column_name=$3',
              [legacy.schema, 'action_items', 'cancelled_at'],
            )
          ).rowCount,
        ).toBe(0);
        await legacy.pool.query(
          'DROP TRIGGER af_migration_failure ON action_items; DROP FUNCTION af_migration_fail()',
        );
        await legacy.boards.transaction((db) => db.query(sql));
        const row = (
          await legacy.pool.query<{
            age: number;
            version: string;
            updated: string;
          }>(
            'SELECT extract(epoch FROM clock_timestamp()-cancelled_at)::float8 AS age,version,updated_at::text AS updated FROM action_items WHERE id=$1',
            [id],
          )
        ).rows[0];
        expect(row.age).toBeGreaterThanOrEqual(0);
        expect(row.age).toBeLessThan(10);
        expect(row.version).toBe('9');
        expect(row.updated).toContain('2000-01-01');
        expect(await legacy.actionItems.repo.expiredCancelled()).toEqual([]);
        await expect(
          legacy.pool.query(
            'UPDATE action_items SET cancelled_at=NULL WHERE id=$1',
            [id],
          ),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await legacy.close();
      }
    });
  },
);
