import type { AuthUserExtended } from '../auth/auth.context';
import { editInternals, FixtureSocket } from '../../test/test-types';
import { randomUUID } from 'node:crypto';
import { CardsRepository } from '../cards/cards.repository';
import {
  r1Describe,
  r1Fixture,
  gate,
  migration004,
} from '../../test/r1-fixture';

r1Describe('R1 PostgreSQL operations and constraints', () => {
  let f: Awaited<ReturnType<typeof r1Fixture>>;
  let owner: AuthUserExtended;
  let board: { id: string; columns: string[] };
  let client: FixtureSocket;

  const rows = async () =>
    (
      await f.observer.query<{
        id: string;
        column_id: string;
        parent_id: string | null;
        author_id: string;
        text: string;
      }>(
        'SELECT id,column_id,parent_id,text,author_id FROM column_cards ORDER BY id',
      )
    ).rows;
  const card = async (
    text: string,
    column = board.columns[0],
    author = owner,
  ) => f.cards.createCard(author, column, text);
  const group = (
    id: string,
    target: string,
    from = board.columns[0],
    to = board.columns[0],
  ) =>
    f.gateway.handleGroupCard(
      {
        boardId: board.id,
        cardId: id,
        toCard: target,
        fromColumn: from,
        toColumn: to,
      },
      client,
    );
  async function tree() {
    const parent = await card('parent'),
      child = await card('child');
    await group(child.id, parent.id);
    f.events.length = 0;
    return { parent, child };
  }
  beforeAll(async () => {
    f = await r1Fixture();
  }, 30000);
  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    await f.pool.query<Record<string, unknown>>(
      'DELETE FROM board_command_receipts',
    );
    await f.pool.query<Record<string, unknown>>('DELETE FROM boards');
    await f.pool.query<Record<string, unknown>>(
      'DELETE FROM auth_sessions; DELETE FROM users',
    );
    owner = await f.user();
    board = await f.board(owner);
    client = f.socket(owner, board.id);
    f.events.length = 0;
  });
  afterEach(() => {
    f?.coordinator.edits.destroy();
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await f?.close();
  });

  it('atomically detaches children without deleting their votes or comments', async () => {
    const { parent, child } = await tree();
    await f.pool.query<Record<string, unknown>>(
      'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
      [child.id, owner.sub],
    );
    await f.comments.createComment(owner, child.id, 'existing child comment');
    await expect(
      f.gateway.handleDeleteCard(
        { boardId: board.id, cardId: parent.id },
        client,
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(await rows()).toEqual([
      expect.objectContaining({ id: child.id, parent_id: null }),
    ]);
    expect((await f.cards.getCardById(board.id, child.id)).likes).toEqual([
      owner.sub,
    ]);
    expect(
      Number((await f.cards.getCardById(board.id, child.id)).comments),
    ).toBe(1);
    expect(f.events.map((e) => e.event)).toEqual(['event:card:delete']);
  });

  it('moves complete stacks, flattens groups and publishes final parent counts', async () => {
    const { parent, child } = await tree();
    const target = await card('target', board.columns[1]);
    await f.gateway.handleMoveCard(
      {
        boardId: board.id,
        cardId: parent.id,
        fromColumn: board.columns[0],
        toColumn: board.columns[1],
        beforeCard: '',
      },
      client,
    );
    await group(parent.id, target.id, board.columns[1], board.columns[1]);
    const final = await rows();
    expect(final.every((row) => row.column_id === board.columns[1])).toBe(true);
    expect(final.find((row) => row.id === child.id)?.parent_id).toBe(target.id);
    expect(final.find((row) => row.id === parent.id)?.parent_id).toBe(
      target.id,
    );
    const published = f.events
      .filter((e) => e.event === 'event:card:group')
      .at(-1)!.payload as { extraData: { toParent: { children: string } } };
    expect(Number(published.extraData.toParent.children)).toBe(2);
    f.events.length = 0;
    await group(child.id, target.id, board.columns[1], board.columns[1]);
    expect(f.events.map((e) => e.event)).toEqual(['event:card:release']);
  });

  it.each(['delete', 'move', 'group', 'commit'])(
    'rolls back %s faults without a mutation event',
    async (stage) => {
      const { parent, child } = await tree();
      const target = await card('target', board.columns[1]);
      const before = await rows();
      const db = await f.pool.connect();
      try {
        await db.query<Record<string, unknown>>(
          `CREATE FUNCTION r1_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'R1 injected fault'; END $$`,
        );
        const operation = stage === 'delete' ? 'DELETE' : 'UPDATE';
        const targetId = stage === 'move' ? child.id : parent.id;
        if (stage === 'commit')
          await db.query<Record<string, unknown>>(
            `CREATE CONSTRAINT TRIGGER r1_test_failure AFTER UPDATE ON column_cards DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION r1_test_fail()`,
          );
        else
          await db.query<Record<string, unknown>>(
            `CREATE TRIGGER r1_test_failure AFTER ${operation} ON column_cards FOR EACH ROW WHEN (${operation === 'DELETE' ? 'OLD' : 'NEW'}.id='${targetId}'::uuid) EXECUTE FUNCTION r1_test_fail()`,
          );
        f.events.length = 0;
        let native: unknown;
        const transaction = f.boards.transaction.bind(
          f.boards,
        ) as typeof f.boards.transaction;
        jest.spyOn(f.boards, 'transaction').mockImplementation(async (work) => {
          try {
            return await transaction(work);
          } catch (error) {
            native = error;
            throw error;
          }
        });
        const beforeMarker = (
          await f.pool.query<{ commit_revision: string }>(
            'SELECT commit_revision FROM boards WHERE id=$1',
            [board.id],
          )
        ).rows[0].commit_revision;
        const beforeReceipts = (
          await f.pool.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM board_command_receipts',
          )
        ).rows[0].n;
        const pending =
          stage === 'delete'
            ? f.gateway.handleDeleteCard(
                { boardId: board.id, cardId: parent.id },
                client,
              )
            : stage === 'move'
              ? f.gateway.handleMoveCard(
                  {
                    boardId: board.id,
                    cardId: parent.id,
                    fromColumn: board.columns[0],
                    toColumn: board.columns[1],
                    beforeCard: '',
                  },
                  client,
                )
              : group(parent.id, target.id, board.columns[0], board.columns[1]);
        await expect(pending).rejects.toThrow('SERVER_ERROR');
        expect(native).toMatchObject({
          code: 'P0001',
          message: 'R1 injected fault',
        });
        expect(
          (
            await f.pool.query<{ commit_revision: string }>(
              'SELECT commit_revision FROM boards WHERE id=$1',
              [board.id],
            )
          ).rows[0].commit_revision,
        ).toBe(beforeMarker);
        expect(
          (
            await f.pool.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM board_command_receipts',
            )
          ).rows[0].n,
        ).toBe(beforeReceipts);
        expect(await rows()).toEqual(before);
        expect(f.events).toEqual([]);
      } finally {
        await db.query<Record<string, unknown>>(
          'DROP TRIGGER IF EXISTS r1_test_failure ON column_cards',
        );
        await db.query<Record<string, unknown>>(
          'DROP FUNCTION IF EXISTS r1_test_fail()',
        );
        db.release();
      }
      await expect(
        f.gateway.handleDeleteCard(
          { boardId: board.id, cardId: parent.id },
          client,
        ),
      ).resolves.toMatchObject({ ok: true });
    },
  );

  it('rolls back a failure while hydrating the surviving parent on the same client', async () => {
    const { parent, child } = await tree();
    const before = await rows();
    const original = f.cards.getCardById.bind(
      f.cards,
    ) as typeof f.cards.getCardById;
    jest
      .spyOn(f.cards, 'getCardById')
      .mockImplementation(async (id, cardId, db) => {
        const result = await original(id, cardId, db);
        if (cardId === parent.id) {
          expect(db).toBeDefined();
          expect(Number(result.children)).toBe(0);
          await db!.query<Record<string, unknown>>('SELECT 1/0');
        }
        return result;
      });
    await expect(
      f.gateway.handleDeleteCard(
        { boardId: board.id, cardId: child.id },
        client,
      ),
    ).rejects.toThrow();
    expect(await rows()).toEqual(before);
    expect(f.events).toEqual([]);
  });

  it.each(['disconnect', 'expiry'])(
    'does not commit saved text when %s happens after the SQL update',
    async (reason) => {
      const item = await card('original');
      const started = await f.gateway.handleEditStart(
        { boardId: board.id, cardId: item.id },
        client,
      );
      if (!started.ok || !started.edit)
        throw new Error('START did not grant an edit');
      expect(started.ok).toBe(true);
      const write = f.cards.editCard.bind(f.cards) as typeof f.cards.editCard;
      let wrote = false;
      const editSpy = jest
        .spyOn(f.cards, 'editCard')
        .mockImplementation(async (...args) => {
          const result = await write(...args);
          wrote = true;
          if (reason === 'disconnect') {
            client.connected = false;
            f.gateway.handleDisconnect(client);
          } else
            editInternals(f.coordinator.edits).leases.get(
              `${board.id}:${item.id}`,
            )!.expiresAt = Date.now() - 1;
          return result;
        });
      f.events.length = 0;
      const result = await f.gateway.handleEditSave(
        {
          boardId: board.id,
          cardId: item.id,
          editId: started.edit.editId,
          text: 'forbidden',
        },
        client,
      );
      expect(result.ok).toBe(false);
      expect((await f.cards.getCardById(board.id, item.id)).text).toBe(
        'original',
      );
      expect(f.events.some((e) => e.event === 'event:card:update')).toBe(false);
      expect(editSpy).toHaveBeenCalledTimes(1);
      expect(wrote).toBe(true);
    },
  );

  it('serializes independent vote writers after a held board lock and respects current limits', async () => {
    const one = await card('one'),
      two = await card('two');
    await f.boards.changePhase(board.id, 'voting');
    await f.boards.setLikesLimit(board.id, 1);
    const blocker = await f.pool.connect();
    await blocker.query<Record<string, unknown>>('BEGIN');
    await blocker.query<{ id: string }>(
      'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
      [board.id],
    );
    const other = new CardsRepository(f.pool);
    const pending = Promise.allSettled([
      f.cardsRepo.toggleLike(owner, one.id),
      other.toggleLike(owner, two.id),
    ]);
    try {
      const end = Date.now() + 5000;
      while (true) {
        const locked = await f.observer.query<{
          n: number;
        }>(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND query LIKE 'SELECT id%FROM boards%FOR UPDATE%'`);
        if (locked.rows[0].n >= 2) break;
        if (Date.now() > end)
          throw new Error('Both vote writers did not reach the board lock');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } finally {
      await blocker.query<Record<string, unknown>>('COMMIT');
      blocker.release();
    }
    const outcomes = await pending;
    expect(outcomes.filter((row) => row.status === 'fulfilled')).toHaveLength(
      1,
    );
    expect(outcomes.filter((row) => row.status === 'rejected')).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({
          message: 'LIKE_LIMIT_REACHED',
        }) as unknown,
      }),
    ]);
    expect(
      Number((await f.boards.getUserLikesCount(board.id, owner)).count),
    ).toBe(1);
    await f.boards.setLikesLimit(board.id, 0);
    const liked = await f.pool.query<{ card_id: string }>(
      'SELECT card_id FROM card_likes WHERE author_id=$1',
      [owner.sub],
    );
    const missing = liked.rows[0].card_id === one.id ? two.id : one.id;
    await other.toggleLike(owner, missing);
    await f.gateway.handleLikesLimit({ boardId: board.id, limit: 1 }, client);
    expect(
      Number((await f.boards.getUserLikesCount(board.id, owner)).count),
    ).toBe(2);
    const third = await card('third');
    await expect(
      f.gateway.handleToggleLike(
        { boardId: board.id, cardId: third.id, liked: true },
        client,
      ),
    ).rejects.toThrow('LIKE_LIMIT_REACHED');
    await f.gateway.handleToggleLike(
      { boardId: board.id, cardId: one.id, liked: false },
      client,
    );
    await expect(
      f.gateway.handleToggleLike(
        { boardId: board.id, cardId: third.id, liked: true },
        client,
      ),
    ).rejects.toThrow('LIKE_LIMIT_REACHED');
    await f.gateway.handleToggleLike(
      { boardId: board.id, cardId: two.id, liked: false },
      client,
    );
    await expect(
      f.gateway.handleToggleLike(
        { boardId: board.id, cardId: third.id, liked: true },
        client,
      ),
    ).resolves.toMatchObject({ ok: true });
  }, 20000);

  it.each(['phase', 'role', 'author'])(
    'rereads %s after acquiring the board lock',
    async (change) => {
      const participant = await f.user();
      const item = await card('mine', board.columns[0], participant);
      const actor = f.socket(participant, board.id);
      const db = await f.pool.connect();
      await db.query<Record<string, unknown>>('BEGIN');
      await db.query<{ id: string }>(
        'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
        [board.id],
      );
      const pending = f.gateway.handleDeleteCard(
        { boardId: board.id, cardId: item.id },
        actor,
      );
      try {
        if (change === 'phase')
          await db.query<Record<string, unknown>>(
            "UPDATE boards SET phase='closed' WHERE id=$1",
            [board.id],
          );
        if (change === 'role')
          await db.query<Record<string, unknown>>(
            "INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,'readonly')",
            [board.id, participant.sub],
          );
        if (change === 'author')
          await db.query<Record<string, unknown>>(
            'UPDATE column_cards SET author_id=$2 WHERE id=$1',
            [item.id, owner.sub],
          );
      } finally {
        await db.query<Record<string, unknown>>('COMMIT');
        db.release();
      }
      await expect(pending).rejects.toThrow();
      expect((await f.cards.getCardById(board.id, item.id)).text).toBe('mine');
      expect(f.events).toEqual([]);
    },
  );

  it('preserves an authorized own lease across demotion without extending its TTL; cancels foreign leases', async () => {
    const moderator = await f.user();
    await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    const own = await card('own', board.columns[0], moderator);
    const foreign = await card('foreign');
    const mod = f.socket(moderator, board.id);
    const started = await f.gateway.handleEditStart(
      { boardId: board.id, cardId: own.id },
      mod,
    );
    if (!started.ok || !started.edit)
      throw new Error('START did not grant an edit');
    const before = editInternals(f.coordinator.edits).leases.get(
      `${board.id}:${own.id}`,
    );
    if (!before) throw new Error('Expected a live lease before demotion');
    const expiry = before.expiresAt;
    const editId = before.editId;
    const socketId = before.socketId;
    await f.gateway.handleUserToggleModerator(
      { boardId: board.id, userId: moderator.sub, role: 'participant' },
      client,
    );
    const preserved = editInternals(f.coordinator.edits).leases.get(
      `${board.id}:${own.id}`,
    );
    if (!preserved) throw new Error('Own lease was removed by demotion');
    expect({
      id: preserved.editId,
      socket: preserved.socketId,
      expiry: preserved.expiresAt,
    }).toEqual({ id: editId, socket: socketId, expiry });
    f.events.length = 0;
    await expect(
      f.gateway.handleEditSave(
        {
          boardId: board.id,
          cardId: own.id,
          editId: started.edit.editId,
          text: 'saved',
        },
        mod,
      ),
    ).resolves.toMatchObject({ ok: true });
    const recipients = new Set(f.events.map((event) => event.socketId));
    expect(recipients.size).toBe(2);
    for (const recipient of recipients)
      expect(
        f.events
          .filter((event) => event.socketId === recipient)
          .map((event) => event.event),
      ).toEqual(['event:card:update', 'event:card:editing']);
    expect(f.events[1].payload).toMatchObject({
      editId: started.edit.editId,
      released: true,
    });
    await f.gateway.handleUserToggleModerator(
      { boardId: board.id, userId: moderator.sub, role: 'moderator' },
      client,
    );
    const editing = await f.gateway.handleEditStart(
      { boardId: board.id, cardId: foreign.id },
      mod,
    );
    if (!editing.ok || !editing.edit)
      throw new Error('START did not grant an edit');
    expect(editing.ok).toBe(true);
    await f.gateway.handleUserToggleModerator(
      { boardId: board.id, userId: moderator.sub, role: 'participant' },
      client,
    );
    expect(f.coordinator.edits.snapshot(board.id)).toEqual([]);
    expect(
      (
        await f.gateway.handleEditSave(
          {
            boardId: board.id,
            cardId: foreign.id,
            editId: editing.edit.editId,
            text: 'forbidden',
          },
          mod,
        )
      ).ok,
    ).toBe(false);
    expect((await f.cards.getCardById(board.id, foreign.id)).text).toBe(
      'foreign',
    );
  });

  it('permits an already queued own save behind demotion and never holds a SQL transaction for a browser lease', async () => {
    const moderator = await f.user();
    await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    const own = await card('own', board.columns[0], moderator);
    const mod = f.socket(moderator, board.id);
    const started = await f.gateway.handleEditStart(
      { boardId: board.id, cardId: own.id },
      mod,
    );
    if (!started.ok || !started.edit)
      throw new Error('START did not grant an edit');
    expect(started.ok).toBe(true);
    expect(
      Number(
        (
          await f.observer.query<{ n: string }>(
            "SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'",
          )
        ).rows[0].n,
      ),
    ).toBe(0);
    const db = await f.pool.connect();
    await db.query<Record<string, unknown>>('BEGIN');
    await db.query<{ id: string }>(
      'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
      [board.id],
    );
    const demoting = f.gateway.handleUserToggleModerator(
      { boardId: board.id, userId: moderator.sub, role: 'participant' },
      client,
    );
    const saving = f.gateway.handleEditSave(
      {
        boardId: board.id,
        cardId: own.id,
        editId: started.edit.editId,
        text: 'queued own',
      },
      mod,
    );
    await db.query<Record<string, unknown>>('COMMIT');
    db.release();
    await demoting;
    await expect(saving).resolves.toMatchObject({ ok: true });
    expect((await f.cards.getCardById(board.id, own.id)).text).toBe(
      'queued own',
    );
  });

  it('allows leader same-parent no-op in closed while denying an unrelated participant', async () => {
    const { parent, child } = await tree();
    await f.boards.changePhase(board.id, 'closed');
    await expect(group(child.id, parent.id)).resolves.toMatchObject({
      ok: true,
    });
    const participant = await f.user(),
      actor = f.socket(participant, board.id);
    await expect(
      f.gateway.handleGroupCard(
        {
          boardId: board.id,
          cardId: child.id,
          toCard: parent.id,
          fromColumn: board.columns[0],
          toColumn: board.columns[0],
        },
        actor,
      ),
    ).rejects.toThrow('CARD_MOVE_FORBIDDEN');
    expect(f.events.some((e) => e.event === 'event:card:group')).toBe(false);
  });

  it('locks the subject before the own-author check until the permitted save commits', async () => {
    const participant = await f.user();
    const item = await card('original own', board.columns[0], participant);
    const actor = f.socket(participant, board.id);
    const editing = await f.gateway.handleEditStart(
      { boardId: board.id, cardId: item.id },
      actor,
    );
    if (!editing.ok || !editing.edit)
      throw new Error('START did not grant an edit');
    expect(editing.ok).toBe(true);
    const checked = gate();
    const proceed = gate();
    const validate = f.permission.assertCan.bind(
      f.permission,
    ) as typeof f.permission.assertCan;
    jest
      .spyOn(f.permission, 'assertCan')
      .mockImplementation(async (...args) => {
        await validate(...args);
        if (args[2] === 'card:edit') {
          checked.release();
          await proceed.wait;
        }
      });
    const saving = f.gateway.handleEditSave(
      {
        boardId: board.id,
        cardId: item.id,
        editId: editing.edit.editId,
        text: 'saved before ownership change',
      },
      actor,
    );
    await checked.wait;
    let changed = false;
    const transfer = f.observer
      .query<
        Record<string, unknown>
      >('UPDATE column_cards SET author_id=$2 WHERE id=$1', [item.id, owner.sub])
      .then(() => {
        changed = true;
      });
    void transfer.catch(() => {});
    try {
      const deadline = Date.now() + 5000;
      while (true) {
        const blocked = await f.pool.query<{ n: string }>(
          "SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE 'UPDATE column_cards SET author_id=%'",
        );
        if (Number(blocked.rows[0].n) > 0) break;
        if (Date.now() > deadline)
          throw new Error('Author writer did not wait for the locked subject');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(changed).toBe(false);
    } finally {
      proceed.release();
      await saving;
      await transfer;
    }
    expect(await saving).toMatchObject({ ok: true });
    const final = await f.cards.getCardById(board.id, item.id);
    expect(final).toMatchObject({
      author: owner.sub,
      text: 'saved before ownership change',
    });
    expect(
      (
        await f.gateway.handleEditStart(
          { boardId: board.id, cardId: item.id },
          actor,
        )
      ).ok,
    ).toBe(false);
  }, 20000);

  it('preserves valid data when upgrading and reapplying 004, and rejects invalid direct writes', async () => {
    const legacy = await r1Fixture(false);
    try {
      const user = await legacy.user();
      const old = await legacy.board(user);
      const root = await legacy.cards.createCard(user, old.columns[0], 'root');
      const child = await legacy.cards.createCard(
        user,
        old.columns[0],
        'child',
      );
      await legacy.pool.query<Record<string, unknown>>(
        'UPDATE column_cards SET parent_id=$2 WHERE id=$1',
        [child.id, root.id],
      );
      const snapshot = await legacy.pool.query<Record<string, unknown>>(
        'SELECT * FROM column_cards ORDER BY id',
      );
      for (let i = 0; i < 2; i++) {
        const db = await legacy.pool.connect();
        try {
          await db.query<Record<string, unknown>>('BEGIN');
          await db.query(migration004());
          await db.query<Record<string, unknown>>('COMMIT');
        } catch (error) {
          await db.query<Record<string, unknown>>('ROLLBACK');
          throw error;
        } finally {
          db.release();
        }
      }
      expect(
        (
          await legacy.pool.query<Record<string, unknown>>(
            'SELECT * FROM column_cards ORDER BY id',
          )
        ).rows,
      ).toEqual(snapshot.rows);
      await expect(
        legacy.pool.query<Record<string, unknown>>(
          'DELETE FROM column_cards WHERE id=$1',
          [root.id],
        ),
      ).rejects.toMatchObject({ code: '23503' });
      await expect(
        legacy.pool.query<Record<string, unknown>>(
          'UPDATE column_cards SET parent_id=id WHERE id=$1',
          [root.id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        legacy.pool.query<Record<string, unknown>>(
          'UPDATE column_cards SET column_id=$2 WHERE id=$1',
          [child.id, old.columns[1]],
        ),
      ).rejects.toThrow('CARD_FAMILY_INVALID');
      await expect(
        legacy.pool.query<Record<string, unknown>>(
          'UPDATE column_cards SET parent_id=$2 WHERE id=$1',
          [root.id, child.id],
        ),
      ).rejects.toThrow();
      await expect(
        legacy.pool.query<Record<string, unknown>>(
          'INSERT INTO board_timer(board_id,duration_minutes) VALUES($1,0)',
          [old.id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        legacy.pool.query<Record<string, unknown>>(
          'UPDATE column_cards SET author_id=$2 WHERE id=$1',
          [root.id, randomUUID()],
        ),
      ).rejects.toMatchObject({ code: '23503' });
      expect(
        (
          await legacy.pool.query<Record<string, unknown>>(
            'SELECT * FROM column_cards ORDER BY id',
          )
        ).rows,
      ).toEqual(snapshot.rows);
    } finally {
      await legacy.close();
    }
  }, 30000);

  it.each([
    'card_authors',
    'like_authors',
    'comment_authors',
    'missing_parents',
    'self_parents',
    'cross_column_parents',
    'nested_parents',
    'nonpositive_timers',
  ])(
    'fails nondestructively before DDL for dirty %s',
    async (kind) => {
      const legacy = await r1Fixture(false);
      try {
        const actor = await legacy.user();
        const old = await legacy.board(actor);
        const one = await legacy.cards.createCard(actor, old.columns[0], 'one');
        const two = await legacy.cards.createCard(actor, old.columns[1], 'two');
        if (kind === 'card_authors')
          await legacy.pool.query<Record<string, unknown>>(
            'UPDATE column_cards SET author_id=$2 WHERE id=$1',
            [one.id, randomUUID()],
          );
        if (kind === 'like_authors')
          await legacy.pool.query<Record<string, unknown>>(
            'INSERT INTO card_likes VALUES($1,$2,now())',
            [one.id, randomUUID()],
          );
        if (kind === 'comment_authors')
          await legacy.pool.query<Record<string, unknown>>(
            "INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$2,'dirty')",
            [one.id, randomUUID()],
          );
        if (kind === 'missing_parents')
          await legacy.pool.query<Record<string, unknown>>(
            'UPDATE column_cards SET parent_id=$2 WHERE id=$1',
            [one.id, randomUUID()],
          );
        if (kind === 'self_parents')
          await legacy.pool.query<Record<string, unknown>>(
            'UPDATE column_cards SET parent_id=id WHERE id=$1',
            [one.id],
          );
        if (kind === 'cross_column_parents')
          await legacy.pool.query<Record<string, unknown>>(
            'UPDATE column_cards SET parent_id=$2 WHERE id=$1',
            [one.id, two.id],
          );
        if (kind === 'nested_parents')
          await legacy.pool.query<Record<string, unknown>>(
            'UPDATE column_cards SET parent_id=$2 WHERE id=$1 OR id=$2',
            [one.id, two.id],
          );
        if (kind === 'nonpositive_timers')
          await legacy.pool.query<Record<string, unknown>>(
            'INSERT INTO board_timer(board_id,duration_minutes) VALUES($1,-1)',
            [old.id],
          );
        const snapshot = (
          await legacy.pool.query<Record<string, unknown>>(
            'SELECT * FROM column_cards ORDER BY id',
          )
        ).rows;
        const db = await legacy.pool.connect();
        try {
          await db.query<Record<string, unknown>>('BEGIN');
          await expect(db.query(migration004())).rejects.toThrow(
            'R1 integrity preflight failed',
          );
          await db.query<Record<string, unknown>>('ROLLBACK');
        } finally {
          db.release();
        }
        expect(
          (
            await legacy.pool.query<Record<string, unknown>>(
              'SELECT * FROM column_cards ORDER BY id',
            )
          ).rows,
        ).toEqual(snapshot);
        expect(
          Number(
            (
              await legacy.pool.query<{ n: string }>(
                "SELECT count(*) AS n FROM pg_constraint WHERE conrelid='column_cards'::regclass AND conname LIKE 'r1_%'",
              )
            ).rows[0].n,
          ),
        ).toBe(0);
      } finally {
        await legacy.close();
      }
    },
    30000,
  );
});
