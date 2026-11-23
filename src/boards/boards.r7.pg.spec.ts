import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { ExportRepository } from './export/export.repository';
import { exportOptions } from './export/export.types';
import type { BoardsRepository } from './boards.repository';
import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';

r3Describe('R7 native transactional action items', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  beforeAll(async () => {
    f = await r3Fixture();
  });
  afterAll(async () => {
    await f?.close();
  });
  async function setup(password: string | null = null) {
    const owner = await f.user('google'),
      board = await f.board(owner, 'discussion', password),
      socket = f.socket(owner, board.id);
    return { owner, board, socket };
  }
  async function create(
    s: Awaited<ReturnType<typeof setup>>,
    extra: Record<string, unknown> = {},
  ) {
    const input = {
      ...commandIntent(),
      boardId: s.board.id,
      joinRequestId: s.socket.data.boardBinding!.joinRequestId,
      title: 'Обязательство',
      description: 'Описание',
      ...extra,
    };
    const ack = await f.gateway.handleActionItemCreate(input, s.socket);
    expect(ack).toMatchObject({
      ok: true,
      status: 'applied',
      result: {
        refs: {
          boardId: s.board.id,
          actionItemId: expect.any(String) as unknown,
        },
      },
    });
    if (!ack.ok) throw new Error(ack.code);
    return { ack, input, id: ack.result.refs.actionItemId! };
  }
  async function get(s: Awaited<ReturnType<typeof setup>>, id: string) {
    return (await f.actionItems.detail(s.board.id, id, s.owner)).actionItem;
  }
  it('creates multiple independent obligations/manual, refuses guest boards and cross-board source', async () => {
    const s = await setup();
    const card = await f.cardsRepo.createCard(
      s.owner,
      s.board.columns[0],
      'Идея',
    );
    const original = await f.cards.getCardById(s.board.id, card.id);
    const made = await create(s, { sourceCardId: card.id });
    await create(s, { sourceCardId: card.id });
    await create(s);
    expect(await f.cards.getCardById(s.board.id, card.id)).toEqual(original);
    const replay = await f.gateway.handleActionItemCreate(made.input, s.socket);
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(
      (await f.service.getBoardState(s.board.id)).actionItems,
    ).toHaveLength(3);
    const other = await setup();
    expect(
      await f.gateway.handleActionItemCreate(
        {
          ...made.input,
          ...commandIntent(),
          boardId: other.board.id,
          joinRequestId: other.socket.data.boardBinding!.joinRequestId,
        },
        other.socket,
      ),
    ).toMatchObject({ ok: false, code: 'CARD_NOT_FOUND' });
    const guest = await f.user(),
      gb = await f.board(guest, 'discussion'),
      gs = f.socket(guest, gb.id);
    const before = await f.pool.query(
      'SELECT commit_revision FROM boards WHERE id=$1',
      [gb.id],
    );
    expect(
      await f.gateway.handleActionItemCreate(
        {
          ...commandIntent(),
          boardId: gb.id,
          joinRequestId: gs.data.boardBinding!.joinRequestId,
          title: 'Forbidden',
          description: '',
        },
        gs,
      ),
    ).toMatchObject({ ok: false, code: 'ACTION_ITEMS_GUEST_FORBIDDEN' });
    expect(
      (
        await f.pool.query('SELECT commit_revision FROM boards WHERE id=$1', [
          gb.id,
        ])
      ).rows,
    ).toEqual(before.rows);
  });
  it('shares HTTP/WS receipts, checks CAS before noop and preserves closed status/export barrier', async () => {
    const s = await setup(),
      made = await create(s);
    await f.gateway.httpPhase(
      s.board.id,
      s.owner,
      'closed',
      'board:state:close',
      commandIntent(),
    );
    const repo = new ExportRepository(f.pool, f.sessions, f.service),
      signal = new AbortController().signal;
    const frozen = await repo.capture(
      s.board.id,
      s.owner,
      exportOptions({ format: 'markdown', includeAuthors: false }),
      signal,
    );
    const intent = {
      ...commandIntent(),
      expectedVersion: '1',
      status: 'in_progress' as const,
    };
    const first = await f.gateway.httpActionItemStatus(
      s.board.id,
      made.id,
      s.owner,
      intent,
    );
    expect(first).toMatchObject({
      ok: true,
      replayed: false,
      stream: null,
      value: { version: '2', status: 'in_progress' },
    });
    const retry = await f.gateway.handleActionItemStatus(
      {
        ...intent,
        boardId: s.board.id,
        actionItemId: made.id,
        joinRequestId: s.socket.data.boardBinding!.joinRequestId,
      },
      s.socket,
    );
    expect(retry).toMatchObject({ ok: true, replayed: true });
    expect(
      await f.gateway.httpActionItemStatus(s.board.id, made.id, s.owner, {
        ...intent,
        ...commandIntent(),
      }),
    ).toMatchObject({ ok: false, code: 'ACTION_ITEM_VERSION_CONFLICT' });
    const noop = await f.gateway.httpActionItemStatus(
      s.board.id,
      made.id,
      s.owner,
      { ...intent, ...commandIntent(), expectedVersion: '2' },
    );
    expect(noop).toMatchObject({
      ok: true,
      status: 'noop',
      value: { version: '2' },
    });
    expect((await f.boards.getBoardById(s.board.id))!.phase).toBe('closed');
    await expect(
      repo.handoff(s.board.id, s.owner, frozen, signal, () => {
        throw new Error('must not send');
      }),
    ).rejects.toThrow('EXPORT_STATE_CHANGED');
    expect(
      (
        await repo.capture(
          s.board.id,
          s.owner,
          exportOptions({ format: 'markdown', includeAuthors: false }),
          signal,
        )
      ).report.actionItems,
    ).toMatchObject([{ title: 'Обязательство', status: 'in_progress' }]);
  });
  it('authorizes current readonly assignee, excludes strangers, reassignments and revoked personal rows', async () => {
    const s = await setup('isolated-only-password'),
      assignee = await f.user('github');
    await f.boards.roleSet(s.board.id, assignee.sub, 'readonly', 'protected');
    const made = await create(s, {
      assigneeId: assignee.sub,
      dueDate: '9999-12-31',
    });
    expect((await f.actionItems.personal(assignee)) as object).toMatchObject({
      items: [
        {
          id: made.id,
          version: '1',
          capabilities: { allowedStatuses: ['open', 'in_progress', 'done'] },
        },
      ],
    });
    expect(
      await f.gateway.httpActionItemStatus(s.board.id, made.id, assignee, {
        ...commandIntent(),
        expectedVersion: '1',
        status: 'done',
      }),
    ).toMatchObject({ ok: true, value: { version: '2' } });
    expect(
      await f.gateway.httpActionItemStatus(s.board.id, made.id, assignee, {
        ...commandIntent(),
        expectedVersion: '2',
        status: 'cancelled',
      }),
    ).toMatchObject({ ok: false, code: 'ACTION_ITEM_STATUS_FORBIDDEN' });
    await f.boards.withBoardTransaction(s.board.id, async ({ client }) => {
      await client.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [s.board.id, assignee.sub],
      );
    });
    expect(await f.actionItems.personal(assignee)).toMatchObject({
      items: [],
      pagination: { total: 0 },
    });
    await expect(
      f.actionItems.personal(assignee, undefined, made.id),
    ).rejects.toThrow('ACTION_ITEM_NOT_FOUND');
    expect(
      await f.gateway.httpActionItemStatus(s.board.id, made.id, assignee, {
        ...commandIntent(),
        expectedVersion: '2',
        status: 'open',
      }),
    ).toMatchObject({ ok: false, code: 'ACCESS_DENIED' });
    expect((await get(s, made.id)).assigneeId).toBe(assignee.sub);
  });
  it('serializes competing CAS writes and detaches only deleted root while preserving child references', async () => {
    const s = await setup();
    const root = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[0],
        'Root',
      ),
      child = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[0],
        'Child',
      );
    await f.pool.query('UPDATE column_cards SET parent_id=$1 WHERE id=$2', [
      root.id,
      child.id,
    ]);
    const r = await create(s, { sourceCardId: root.id }),
      c = await create(s, { sourceCardId: child.id });
    const outcomes = await Promise.all(
      ['done', 'in_progress'].map((status) =>
        f.gateway.httpActionItemStatus(s.board.id, r.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '1',
          status,
        }),
      ),
    );
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.filter((o) => !o.ok)).toMatchObject([
      { code: 'ACTION_ITEM_VERSION_CONFLICT' },
    ]);
    const start = f.events.length;
    expect(
      await f.gateway.handleDeleteCard(
        {
          ...commandIntent(),
          boardId: s.board.id,
          cardId: root.id,
          joinRequestId: s.socket.data.boardBinding!.joinRequestId,
        },
        s.socket,
      ),
    ).toMatchObject({ ok: true });
    expect((await get(s, r.id)).sourceCardId).toBeNull();
    expect((await get(s, c.id)).sourceCardId).toBe(child.id);
    const events = f.events
      .slice(start)
      .filter((e) =>
        ['event:action-item:upsert', 'event:card:delete'].includes(e.event),
      );
    expect(events.map((e) => e.event)).toEqual([
      'event:action-item:upsert',
      'event:card:delete',
    ]);
  });
  it('requires fresh board-delete confirmation, cascades items, and replays without recreating', async () => {
    const s = await setup(),
      made = await create(s);
    expect(
      await f.gateway.httpDelete(s.board.id, s.owner, commandIntent()),
    ).toMatchObject({ ok: false, code: 'BOARD_DELETE_CONFIRMATION_REQUIRED' });
    const preview = await f.actionItems.deleteConfirmation(s.board.id, s.owner);
    await f.gateway.httpActionItemStatus(s.board.id, made.id, s.owner, {
      ...commandIntent(),
      expectedVersion: '1',
      status: 'done',
    });
    expect(
      await f.gateway.httpDelete(s.board.id, s.owner, {
        ...commandIntent(),
        expectedRevision: preview.commitRevision,
        confirmedActionItemsTotal: preview.actionItemsTotal,
      }),
    ).toMatchObject({ ok: false, code: 'BOARD_DELETE_CONFIRMATION_CHANGED' });
    const fresh = await f.actionItems.deleteConfirmation(s.board.id, s.owner),
      intent = {
        ...commandIntent(),
        expectedRevision: fresh.commitRevision,
        confirmedActionItemsTotal: fresh.actionItemsTotal,
      };
    expect(
      await f.gateway.httpDelete(s.board.id, s.owner, intent),
    ).toMatchObject({ ok: true });
    expect(
      (await f.pool.query('SELECT id FROM action_items WHERE id=$1', [made.id]))
        .rowCount,
    ).toBe(0);
    expect(
      await f.gateway.httpDelete(s.board.id, s.owner, intent),
    ).toMatchObject({
      ok: true,
      replayed: true,
      result: { resourceGone: true },
    });
  });
  it('checks revoked ACL after waiting on the real SQL lock and rolls back failed writes without an event', async () => {
    const s = await setup('isolated-password'),
      assignee = await f.user('github');
    await f.boards.roleSet(s.board.id, assignee.sub, 'readonly', 'protected');
    const made = await create(s, { assigneeId: assignee.sub }),
      db = await f.observer.connect();
    await db.query('BEGIN');
    try {
      const blocker = (
        await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        s.board.id,
      ]);
      const pending = f.gateway.httpActionItemStatus(
        s.board.id,
        made.id,
        assignee,
        { ...commandIntent(), expectedVersion: '1', status: 'done' },
      );
      const deadline = Date.now() + 5000;
      for (;;) {
        if (
          (
            await f.observer.query(
              'SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
              [blocker],
            )
          ).rowCount
        )
          break;
        if (Date.now() > deadline) throw new Error('Missing SQL lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await db.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [s.board.id, assignee.sub],
      );
      await db.query('COMMIT');
      expect(await pending).toMatchObject({ ok: false, code: 'ACCESS_DENIED' });
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
    const start = f.events.length;
    const before = (await f.boards.getBoardById(s.board.id))!.commit_revision;
    await f.pool.query(
      `CREATE FUNCTION r7_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic isolated failure'; END $$; CREATE TRIGGER r7_fail BEFORE UPDATE ON action_items FOR EACH ROW EXECUTE FUNCTION r7_fail()`,
    );
    try {
      expect(
        await f.gateway.httpActionItemStatus(s.board.id, made.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '1',
          status: 'done',
        }),
      ).toMatchObject({ ok: false, code: 'SERVER_ERROR' });
    } finally {
      await f.pool.query(
        'DROP TRIGGER r7_fail ON action_items; DROP FUNCTION r7_fail()',
      );
    }
    expect((await f.boards.getBoardById(s.board.id))!.commit_revision).toBe(
      before,
    );
    expect((await get(s, made.id)).version).toBe('1');
    expect(
      f.events
        .slice(start)
        .filter((e) => e.event === 'event:action-item:upsert'),
    ).toEqual([]);
  });
  it('filters MyBoards before totals/pagination with distinct aggregates and preserves string versions in personal reads', async () => {
    const s = await setup(),
      other = await create(s);
    await create(s);
    const all = await f.sessions.read(s.owner, (db) =>
      f.service.getBoardsByUser(s.owner, '1', '1', db, 'any'),
    );
    expect(all.columns[0]).toMatchObject({
      pagination: { total: 1 },
      boards: [{ id: s.board.id, actionItemsTotal: 2, actionItemsOpen: 2 }],
    });
    const assignee = await f.user('github');
    await f.boards.roleSet(s.board.id, assignee.sub, 'readonly', 'public');
    await f.pool.query(
      'UPDATE action_items SET assignee_id=$1,version=9007199254740993 WHERE id=$2',
      [assignee.sub, other.id],
    );
    expect(await f.actionItems.personal(assignee)).toMatchObject({
      items: [{ version: '9007199254740993' }],
    });
    const protectedBoard = await setup('isolated-password');
    await f.cardsRepo.createCard(
      assignee,
      protectedBoard.board.columns[0],
      'historical',
    );
    const hidden = await f.sessions.read(assignee, (db) =>
      f.service.getBoardsByUser(assignee, '1', '1', db, 'all'),
    );
    expect(
      hidden.columns
        .flatMap((c) => c.boards)
        .find((b) => b?.id === protectedBoard.board.id),
    ).toBeUndefined();
  });
  it('paginates MyBoards in independent eight-board groups, clamps removed pages and filters before pagination', async () => {
    const user = await f.user('google');
    const other = await f.user('github');
    const owned: string[] = [];
    const participated: string[] = [];
    const read = (ownerPage = '1', participantPage = '1', filter = 'all') =>
      f.sessions.read(user, (db) =>
        f.service.getBoardsByUser(user, ownerPage, participantPage, db, filter),
      );
    expect((await read('999', '999')).columns.map((c) => c.pagination)).toEqual(
      [
        { total: 0, pages: 1, page: 1 },
        { total: 0, pages: 1, page: 1 },
      ],
    );
    for (let i = 0; i < 17; i++) {
      const board = await f.board(user, 'discussion');
      owned.unshift(board.id);
      // Explicit ordering keeps this test independent of timestamp resolution.
      await f.pool.query(
        "UPDATE boards SET created_at='2026-01-01'::timestamptz + $2 * interval '1 minute' WHERE id=$1",
        [board.id, i],
      );
      if ([7, 8, 15, 16].includes(i)) {
        const group = (await read()).columns[0];
        expect(group.pagination).toEqual({
          total: i + 1,
          pages: Math.ceil((i + 1) / 8),
          page: 1,
        });
        expect(group.boards.map((b) => b?.id)).toEqual(owned.slice(0, 8));
      }
    }
    for (let i = 0; i < 9; i++) {
      const board = await f.board(other, 'discussion');
      await f.boards.roleSet(board.id, user.sub, 'moderator', 'public');
      await f.pool.query(
        "UPDATE boards SET created_at='2026-01-01'::timestamptz + $2 * interval '1 minute' WHERE id=$1",
        [board.id, i],
      );
      participated.unshift(board.id);
    }
    for (const [op, pp] of [
      [1, 1],
      [2, 1],
      [3, 2],
      [999, 999],
    ]) {
      const groups = (await read(String(op), String(pp))).columns;
      for (const [index, ids, requested] of [
        [0, owned, op],
        [1, participated, pp],
      ] as const) {
        const page = Math.min(requested, Math.ceil(ids.length / 8));
        expect(groups[index].pagination).toEqual({
          total: ids.length,
          pages: Math.ceil(ids.length / 8),
          page,
        });
        expect(groups[index].boards.map((b) => b?.id)).toEqual(
          ids.slice((page - 1) * 8, page * 8),
        );
      }
    }
    for (const id of owned.slice(0, 9))
      await f.sessions.read(user, (db) =>
        f.actionItems.repo.create(
          id,
          null,
          {
            title: 'Follow-up',
            description: '',
            assigneeId: null,
            dueDate: null,
          },
          db,
        ),
      );
    const filtered = (await read('999', '999', 'any')).columns;
    expect(filtered[0].pagination).toEqual({ total: 9, pages: 2, page: 2 });
    expect(filtered[0].boards.map((b) => b?.id)).toEqual(owned.slice(8, 9));
    expect(filtered[1]).toMatchObject({
      boards: [],
      pagination: { total: 0, pages: 1, page: 1 },
    });
    await f.pool.query('DELETE FROM boards WHERE id=$1', [owned.at(-1)]);
    const afterDelete = (await read('3', '2')).columns;
    expect(afterDelete[0].pagination).toEqual({ total: 16, pages: 2, page: 2 });
    expect(afterDelete[0].boards.map((b) => b?.id)).toEqual(owned.slice(8, 16));
    expect(afterDelete[1].pagination).toEqual({ total: 9, pages: 2, page: 2 });
  });
  it('resolves an uncertain committed create via receipt without another event or duplicate item', async () => {
    const s = await setup();
    const input = {
      ...commandIntent(),
      boardId: s.board.id,
      joinRequestId: s.socket.data.boardBinding!.joinRequestId,
      title: 'Uncertain decision',
      description: '',
    };
    const original = f.boards.transaction.bind(
      f.boards,
    ) as BoardsRepository['transaction'];
    let once = true;
    const failure = jest
      .spyOn(f.boards, 'transaction')
      .mockImplementation(
        async <T>(operation: (db: PoolClient) => Promise<T>) => {
          const value = await original(operation);
          if (once) {
            once = false;
            throw Object.assign(
              new Error('isolated lost COMMIT confirmation'),
              {
                commitUnknown: true,
              },
            );
          }
          return value;
        },
      );
    const start = f.events.length;
    try {
      expect(
        await f.gateway.handleActionItemCreate(input, s.socket),
      ).toMatchObject({ ok: false, code: 'COMMIT_UNKNOWN' });
    } finally {
      failure.mockRestore();
    }
    expect(
      f.events
        .slice(start)
        .filter((e) => e.event === 'event:action-item:upsert'),
    ).toEqual([]);
    const retry = await f.gateway.handleActionItemCreate(input, s.socket);
    expect(retry).toMatchObject({ ok: true, replayed: true, needsSync: true });
    expect(
      (await f.service.getBoardState(s.board.id)).actionItems,
    ).toHaveLength(1);
    if (!retry.ok) throw new Error(retry.code);
    await f.pool.query('DELETE FROM action_items WHERE id=$1', [
      retry.result.refs.actionItemId,
    ]);
    expect(
      await f.gateway.handleActionItemCreate(input, s.socket),
    ).toMatchObject({
      ok: true,
      replayed: true,
      result: { resourceGone: true },
    });
    expect(
      (await f.service.getBoardState(s.board.id)).actionItems,
    ).toHaveLength(0);
  });
  it('preserves a permitted lease on a refused task create, then creates a discussion task without editing its source', async () => {
    const s = await setup(),
      card = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[0],
        'Original',
      );
    const phase = async (targetPhase: 'brainstorm' | 'discussion') => {
      expect(
        await f.gateway.handlePhaseSet(
          {
            ...commandIntent(),
            boardId: s.board.id,
            joinRequestId: s.socket.data.boardBinding!.joinRequestId,
            targetPhase,
          },
          s.socket,
        ),
      ).toMatchObject({ ok: true });
    };
    await phase('brainstorm');
    const start = await f.gateway.handleEditStart(
      {
        ...commandIntent(),
        boardId: s.board.id,
        cardId: card.id,
        joinRequestId: s.socket.data.boardBinding!.joinRequestId,
      },
      s.socket,
    );
    if (!start.ok || !start.edit) throw new Error('Missing edit lease');
    const lease = f.coordinator.edits.assertOwner(
        s.board.id,
        card.id,
        start.edit.editId,
        s.socket.id,
      ),
      expires = lease.expiresAt;
    expect(
      await f.gateway.handleActionItemCreate(
        {
          ...commandIntent(),
          boardId: s.board.id,
          joinRequestId: s.socket.data.boardBinding!.joinRequestId,
          title: 'Refused in brainstorm',
          description: '',
          sourceCardId: card.id,
        },
        s.socket,
      ),
    ).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED_IN_PHASE' });
    const after = f.coordinator.edits.assertOwner(
      s.board.id,
      card.id,
      start.edit.editId,
      s.socket.id,
    );
    expect(after.expiresAt).toBe(expires);
    expect(after.socketId).toBe(s.socket.id);
    expect((await f.actionItems.repo.counts(s.board.id)).total).toBe(0);
    await phase('discussion');
    expect(() =>
      f.coordinator.edits.assertOwner(
        s.board.id,
        card.id,
        start.edit!.editId,
        s.socket.id,
      ),
    ).toThrow('CARD_EDIT_EXPIRED');
    const acquire = jest.spyOn(f.coordinator.edits, 'acquire');
    const cancel = jest.spyOn(f.coordinator.edits, 'cancel');
    const renew = jest.spyOn(f.coordinator.edits, 'renew');
    try {
      const made = await create(s, { sourceCardId: card.id });
      expect(
        await f.gateway.httpActionItemStatus(s.board.id, made.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '1',
          status: 'done',
        }),
      ).toMatchObject({ ok: true });
      expect(acquire).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      expect(renew).not.toHaveBeenCalled();
      expect(f.coordinator.edits.snapshot(s.board.id)).toEqual([]);
    } finally {
      acquire.mockRestore();
      cancel.mockRestore();
      renew.mockRestore();
    }
    expect((await f.cards.getCardById(s.board.id, card.id)).text).toBe(
      'Original',
    );
  });
  it('keeps empty legacy password hashes public across candidates, personal and MyBoards SQL policies', async () => {
    const s = await setup(),
      assignee = await f.user('github');
    await f.pool.query("UPDATE boards SET password_hash='' WHERE id=$1", [
      s.board.id,
    ]);
    await f.pool.query(
      'INSERT INTO board_admissions(board_id,user_id,admission_id) VALUES($1,$2,$3)',
      [s.board.id, assignee.sub, randomUUID()],
    );
    const made = await create(s, { assigneeId: assignee.sub });
    expect(await f.actionItems.personal(assignee)).toMatchObject({
      items: [{ id: made.id }],
    });
    await f.cardsRepo.createCard(
      assignee,
      s.board.columns[0],
      'Public historical contribution',
    );
    // Isolate legacy empty-hash ACL reading with an explicit qualifying fixture.
    await f.boards.withBoardTransaction(s.board.id, ({ client }) =>
      f.boards.recordParticipation(
        s.board.id,
        assignee.sub,
        'active_phase',
        client,
      ),
    );
    const boards = await f.sessions.read(assignee, (db) =>
      f.service.getBoardsByUser(assignee, '1', '1', db, 'any'),
    );
    expect(boards.columns[1]).toMatchObject({
      boards: [{ id: s.board.id, actionItemsTotal: 1 }],
      pagination: { total: 1 },
    });
  });
});
