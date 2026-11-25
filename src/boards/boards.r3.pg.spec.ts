import { testConfig, databaseFromUrl } from '../../test/config-fixture';
import { fixtureFingerprint } from '../../test/config-fixture';
import { Pool, type PoolClient } from 'pg';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { runMigrations } from '../../scripts/migrate.cjs';
import type { AuthUserExtended } from '../auth/auth.context';
import {
  gatewayInternals,
  FixtureBoard,
  FixtureSocket,
} from '../../test/test-types';
import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';

r3Describe('R3 durable commands, repair and activity on PostgreSQL', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let owner: AuthUserExtended, board: FixtureBoard, socket: FixtureSocket;
  const body = <T extends Record<string, unknown>>(
    data: T = {} as T,
    intent = commandIntent(),
  ) => ({
    boardId: board.id,
    joinRequestId: socket.data.boardBinding!.joinRequestId,
    ...intent,
    ...data,
  });
  beforeAll(async () => {
    f = await r3Fixture();
  });
  beforeEach(async () => {
    await f.pool.query<Record<string, unknown>>(
      'DELETE FROM board_command_receipts',
    );
    await f.pool.query<Record<string, unknown>>('DELETE FROM boards');
    await f.pool.query<Record<string, unknown>>(
      'DELETE FROM auth_sessions; DELETE FROM users',
    );
    owner = await f.user();
    board = await f.board(owner);
    socket = f.socket(owner, board.id);
    f.events.length = 0;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    f.coordinator.edits.destroy();
  });
  afterAll(async () => {
    await f?.close();
  });
  it('commits one create with its receipt and rejects changed immutable payload', async () => {
    const command = body({ columnId: board.columns[0], text: 'single create' });
    const first = await f.gateway.handleNewCard(command, socket);
    const replay = await f.gateway.handleNewCard(command, socket);
    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(replay).toMatchObject({ ok: true, replayed: true });
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM column_cards',
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM board_command_receipts',
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      await f.gateway.handleNewCard({ ...command, text: 'different' }, socket),
    ).toMatchObject({ ok: false, code: 'COMMAND_ID_REUSED' });
    const receipt = (
      await f.pool.query<Record<string, unknown>>(
        'SELECT * FROM board_command_receipts',
      )
    ).rows[0];
    expect(JSON.stringify(receipt)).not.toContain('single create');
    const state = await f.service.getBoardById(board.id);
    expect(
      (state as { commit_revision?: unknown }).commit_revision,
    ).toBeUndefined();
    expect(
      (state as { password_hash?: unknown }).password_hash,
    ).toBeUndefined();
  });
  it('rolls back both card and receipt after real SQL receipt failure; preserves existing content', async () => {
    const sentinel = await f.cards.createCard(
      owner,
      board.columns[0],
      'existing',
    );
    await f.pool.query<
      Record<string, unknown>
    >(`CREATE FUNCTION fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'PRIVATE_CREDENTIAL_MARKER'; END $$;
      CREATE TRIGGER fail_receipt BEFORE INSERT ON board_command_receipts FOR EACH ROW EXECUTE FUNCTION fail_receipt()`);
    try {
      expect(
        await f.gateway.handleNewCard(
          body({ columnId: board.columns[0], text: 'rollback' }),
          socket,
        ),
      ).toMatchObject({ ok: false, code: 'SERVER_ERROR' });
      expect(
        (
          await f.pool.query<{ text: string }>(
            'SELECT text FROM column_cards ORDER BY text',
          )
        ).rows,
      ).toEqual([{ text: 'existing' }]);
      expect(
        (
          await f.pool.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM board_command_receipts',
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        f.events.filter((event) => event.event === 'event:card:create'),
      ).toHaveLength(0);
      expect((await f.cards.getCardById(board.id, sentinel.id)).text).toBe(
        'existing',
      );
    } finally {
      await f.pool.query<Record<string, unknown>>(
        'DROP TRIGGER fail_receipt ON board_command_receipts; DROP FUNCTION fail_receipt()',
      );
    }
  });
  it('desired likes remain set across new IDs and serialized concurrent requests', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'vote');
    await f.boards.changePhase(board.id, 'voting');
    await f.boards.setLikesLimit(board.id, 1);
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        f.gateway.handleToggleLike(
          body({ cardId: card.id, liked: true }),
          socket,
        ),
      ),
    );
    expect(results.every((result) => result.ok)).toBe(true);
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM card_likes',
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      results.filter((result) => result.status === 'applied'),
    ).toHaveLength(1);
    expect(
      await f.gateway.handleToggleLike(
        body({ cardId: card.id, liked: false }),
        socket,
      ),
    ).toMatchObject({ ok: true, status: 'applied' });
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM card_likes',
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it('same-text SAVE consumes exactly its lease and advances internal marker without activity', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'same');
    const started = await f.gateway.handleEditStart(
      body({ cardId: card.id }),
      socket,
    );
    if (!started.ok || !started.edit)
      throw new Error('START did not grant an edit');
    expect(started.ok).toBe(true);
    const before = (
      await f.pool.query<{ commit_revision: string; last_activity_at: Date }>(
        'SELECT last_activity_at,commit_revision FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0];
    const command = body({
      cardId: card.id,
      editId: started.edit.editId,
      text: 'same',
    });
    expect(await f.gateway.handleEditSave(command, socket)).toMatchObject({
      ok: true,
      status: 'noop',
    });
    const after = (
      await f.pool.query<{ commit_revision: string; last_activity_at: Date }>(
        'SELECT last_activity_at,commit_revision FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0];
    expect(after.last_activity_at).toEqual(before.last_activity_at);
    expect(BigInt(after.commit_revision)).toBe(
      BigInt(before.commit_revision) + 1n,
    );
    expect(f.coordinator.edits.snapshot(board.id)).toEqual([]);
    expect(await f.gateway.handleEditSave(command, socket)).toMatchObject({
      ok: true,
      replayed: true,
    });
  });
  it('resolves committed-but-unacknowledged SAVE before later mutations without cancelling a newer lease', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'old');
    const other = await f.cards.createCard(owner, board.columns[0], 'other');
    const started = await f.gateway.handleEditStart(
      body({ cardId: card.id }),
      socket,
    );
    if (!started.ok || !started.edit)
      throw new Error('START did not grant an edit');
    const original = f.boards.transaction.bind(
      f.boards,
    ) as typeof f.boards.transaction;
    const spy = jest
      .spyOn(f.boards, 'transaction')
      .mockImplementationOnce(async (work) => {
        await original(work);
        throw Object.assign(new Error('transport lost after commit'), {
          commitUnknown: true,
        });
      });
    const command = body({
      cardId: card.id,
      editId: started.edit.editId,
      text: 'committed',
    });
    expect(await f.gateway.handleEditSave(command, socket)).toMatchObject({
      ok: false,
      status: 'unknown',
    });
    spy.mockRestore();
    expect((await f.cards.getCardById(board.id, card.id)).text).toBe(
      'committed',
    );
    expect(f.coordinator.edits.snapshot(board.id)).toHaveLength(1);
    f.coordinator.edits.cancel(
      board.id,
      card.id,
      started.edit.editId,
      socket.id,
    );
    const newer = f.coordinator.edits.acquire(
      board.id,
      other.id,
      socket.id,
      owner.sub,
      owner.name,
    );
    const lease = f.coordinator.edits.assertOwner(
      board.id,
      other.id,
      newer.editId,
      socket.id,
    );
    const expires = lease.expiresAt;
    const next = await f.gateway.handleNewCard(
      body({ columnId: board.columns[0], text: 'after unknown' }),
      socket,
    );
    expect(next).toMatchObject({ ok: true, needsSync: true });
    expect(
      f.coordinator.edits.assertOwner(
        board.id,
        other.id,
        newer.editId,
        socket.id,
      ).expiresAt,
    ).toBe(expires);
    expect(await f.gateway.handleEditSave(command, socket)).toMatchObject({
      ok: true,
      replayed: true,
      needsSync: true,
    });
    expect(f.coordinator.edits.snapshot(board.id)).toMatchObject([
      { editId: newer.editId },
    ]);
  });
  it('publisher failure returns applied and completes lease cleanup before ACK', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'old');
    const start = await f.gateway.handleEditStart(
      body({ cardId: card.id }),
      socket,
    );
    if (!start.ok || !start.edit)
      throw new Error('START did not grant an edit');
    const actual = socket.emit.bind(socket) as typeof socket.emit;
    socket.emit = (event, payload) => {
      if (event === 'board:event') throw new Error('notify');
      return actual(event, payload);
    };
    expect(
      await f.gateway.handleEditSave(
        body({ cardId: card.id, editId: start.edit.editId, text: 'new' }),
        socket,
      ),
    ).toMatchObject({ ok: true, needsSync: true });
    expect(f.coordinator.edits.snapshot(board.id)).toEqual([]);
    expect((await f.cards.getCardById(board.id, card.id)).text).toBe('new');
  });
  it('global create receipt survives board delete and never creates a replacement', async () => {
    const input = commandIntent();
    const data = {
      name: 'protected',
      columns: ['0', '1'],
      column_names: ['a', 'b'],
      password: 'synthetic-secret',
    };
    const made = await f.service.createBoard(owner, data, input);
    if (!made.boardId) throw new Error('Board creation failed');
    await f.boards.deleteBoard(made.boardId);
    expect(await f.service.createBoard(owner, data, input)).toMatchObject({
      ok: true,
      replayed: true,
      result: { resourceGone: true },
    });
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM boards',
        )
      ).rows[0].n,
    ).toBe(1);
    await expect(
      f.service.createBoard(owner, { ...data, password: 'changed' }, input),
    ).rejects.toThrow('COMMAND_ID_REUSED');
    const receipt = (
      await f.pool.query<Record<string, unknown>>(
        "SELECT * FROM board_command_receipts WHERE scope='global'",
      )
    ).rows[0];
    expect(JSON.stringify(receipt)).not.toContain('synthetic-secret');
  });
  it('does not resurrect deleted card on retry and fences expiry before or after GC', async () => {
    const input = body({ columnId: board.columns[0], text: 'once' });
    const made = await f.gateway.handleNewCard(input, socket);
    if (!made.ok) throw new Error('Card creation failed');
    await f.cards.deleteCard(board.id, made.result.refs.cardId!);
    expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
      ok: true,
      replayed: true,
      result: { resourceGone: true },
    });
    await f.pool.query<Record<string, unknown>>(
      "UPDATE board_command_receipts SET expires_at=now()-interval '1 second'",
    );
    expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
      ok: false,
      code: 'COMMAND_EXPIRED',
    });
    const old = commandIntent();
    old.issuedAt -= 700000;
    old.commandId = `${old.issuedAt}:${randomUUID()}`;
    expect(
      await f.gateway.handleNewCard(
        body({ columnId: board.columns[0], text: 'expired' }, old),
        socket,
      ),
    ).toMatchObject({ ok: false, code: 'COMMAND_EXPIRED' });
    expect(
      await f.gateway.handleNewCard({ ...input, issuedAt: Date.now() }, socket),
    ).toMatchObject({ ok: false, code: 'PROTOCOL_MISMATCH' });
  });
  it('checks current read access for replay while ignoring obsolete write phase and released lease', async () => {
    const input = body({
      columnId: board.columns[0],
      text: 'committed before close',
    });
    expect((await f.gateway.handleNewCard(input, socket)).ok).toBe(true);
    await f.boards.changePhase(board.id, 'closed');
    expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
      ok: true,
      replayed: true,
    });
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET password_hash='protected' WHERE id=$1",
      [board.id],
    );
    await f.pool.query<Record<string, unknown>>(
      'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
      [board.id, owner.sub],
    );
    expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
      ok: false,
      code: 'ACCESS_DENIED',
    });
  });
  it('allows retained old receipts before unseen age/cap, refuses capacity without eviction and rejects after pruning', async () => {
    const input = body(
      { columnId: board.columns[0], text: 'retained' },
      commandIntent(),
    );
    input.issuedAt -= 3600000;
    input.commandId = `${input.issuedAt}:${randomUUID()}`;
    const fingerprint = fixtureFingerprint('card:create', {
      boardId: board.id,
      columnId: board.columns[0],
      text: 'retained',
    });
    await f.pool.query<Record<string, unknown>>(
      `INSERT INTO board_command_receipts(actor_id,scope,operation,command_id,issued_at,fingerprint,board_id,changed,refs)
      VALUES($1,$2::text,'card:create',$3,$4,$5,$2::uuid,true,$6)`,
      [
        owner.sub,
        board.id,
        input.commandId,
        input.issuedAt,
        fingerprint,
        JSON.stringify({ boardId: board.id }),
      ],
    );
    await f.pool.query<{ text: string; n: number }>(
      `INSERT INTO board_command_receipts(actor_id,scope,operation,command_id,issued_at,fingerprint,board_id,changed)
      SELECT $1::uuid,$2::text,'test:capacity',n::text,1,'synthetic',$2::uuid,false FROM generate_series(1,9999) n`,
      [owner.sub, board.id],
    );
    expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
      ok: true,
      replayed: true,
    });
    expect(
      await f.gateway.handleNewCard(
        body({ columnId: board.columns[0], text: 'over cap' }),
        socket,
      ),
    ).toMatchObject({ ok: false, code: 'COMMAND_CAPACITY' });
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM board_command_receipts',
        )
      ).rows[0].n,
    ).toBe(10000);
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM column_cards',
        )
      ).rows[0].n,
    ).toBe(0);
    await f.pool.query<Record<string, unknown>>(
      "UPDATE board_command_receipts SET expires_at=now()-interval '1 second'",
    );
    for (let batch = 0; batch < 10; batch++)
      await f.service.pruneCommandReceipts();
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM board_command_receipts',
        )
      ).rows[0].n,
    ).toBe(0);
    expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
      ok: false,
      code: 'COMMAND_EXPIRED',
    });
  });
  it('records human changes but never reads/retries/noops/automatic transitions; cron rechecks latest activity', async () => {
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET last_activity_at=now()-interval '13 hours' WHERE id=$1",
      [board.id],
    );
    const input = body({ columnId: board.columns[0], text: 'active' });
    expect((await f.gateway.handleNewCard(input, socket)).ok).toBe(true);
    const active = (
      await f.pool.query<{ last_activity_at: Date }>(
        'SELECT last_activity_at FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0].last_activity_at;
    expect(await f.boards.cleanupBoard(board.id, false)).toBeNull();
    await f.gateway.handleNewCard(input, socket);
    await f.gateway.handleLikesLimit(body({ limit: 10 }), socket);
    await f.gateway.stopTimer(body(), socket);
    expect(
      (
        await f.pool.query<{ last_activity_at: Date }>(
          'SELECT last_activity_at FROM boards WHERE id=$1',
          [board.id],
        )
      ).rows[0].last_activity_at,
    ).toEqual(active);
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET last_activity_at=now()-interval '13 hours' WHERE id=$1",
      [board.id],
    );
    const old = (
      await f.pool.query<{ last_activity_at: Date }>(
        'SELECT last_activity_at FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0].last_activity_at;
    await f.timers.start(board.id, 1);
    await f.pool.query<Record<string, unknown>>(
      "UPDATE board_timer SET started_at=now()-interval '2 minutes' WHERE board_id=$1",
      [board.id],
    );
    await f.gateway.advanceTimers();
    expect(
      (
        await f.pool.query<{ last_activity_at: Date }>(
          'SELECT last_activity_at FROM boards WHERE id=$1',
          [board.id],
        )
      ).rows[0].last_activity_at,
    ).toEqual(old);
    await f.service.closeInactiveBoards();
    expect((await f.service.getBoardById(board.id))!.phase).toBe('closed');
    expect((await f.timers.get(board.id)).is_running).toBe(false);
    expect(
      (
        await f.pool.query<{ expires_at: Date | null }>(
          'SELECT expires_at FROM boards WHERE id=$1',
          [board.id],
        )
      ).rows[0].expires_at,
    ).not.toBeNull();
  });
  it('START old ID cannot reacquire after cancellation and capacity cannot evict live memo', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'draft');
    const input = body({ cardId: card.id });
    const started = await f.gateway.handleEditStart(input, socket);
    if (!started.ok || !started.edit)
      throw new Error('START did not grant an edit');
    await f.gateway.handleEditCancel(
      body({ cardId: card.id, editId: started.edit.editId }),
      socket,
    );
    expect(await f.gateway.handleEditStart(input, socket)).toMatchObject({
      ok: false,
      code: 'CARD_EDIT_EXPIRED',
    });
    const memos = gatewayInternals(f.gateway).startMemos.get(socket.id)!;
    for (let n = 1; n < 128; n++)
      memos.set(`synthetic-${n}`, { acceptedAt: Date.now() });
    expect(
      await f.gateway.handleEditStart(body({ cardId: card.id }), socket),
    ).toMatchObject({ ok: false, code: 'COMMAND_CAPACITY' });
    expect(memos.has(input.commandId)).toBe(true);
  });
  it('HTTP unknown-delete commit is reconciled on own replay and clears all board presence/bindings', async () => {
    const old = f.boards.transaction.bind(
      f.boards,
    ) as typeof f.boards.transaction;
    jest.spyOn(f.boards, 'transaction').mockImplementationOnce(async (work) => {
      await old(work);
      throw Object.assign(new Error('simulated lost reply'), {
        commitUnknown: true,
      });
    });
    const input = commandIntent();
    expect(await f.gateway.httpDelete(board.id, owner, input)).toMatchObject({
      ok: false,
      status: 'unknown',
    });
    jest.restoreAllMocks();
    expect(await f.gateway.httpDelete(board.id, owner, input)).toMatchObject({
      ok: true,
      replayed: true,
      result: { resourceGone: true },
    });
    expect(socket.data.boardBinding).toBeUndefined();
    expect(f.coordinator.cursor(socket.id)).toBeNull();
  });

  it('retains terminal START until the future-skew unseen fence has strictly expired', async () => {
    const base = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(base);
    const card = await f.cards.createCard(owner, board.columns[0], 'skew');
    const input = body({ cardId: card.id }, commandIntent(base + 120000));
    expect((await f.gateway.handleEditStart(input, socket)).ok).toBe(true);
    clock.mockReturnValue(base + 600001);
    await f.gateway.handleEditStart(body({ cardId: card.id }), socket);
    expect(
      gatewayInternals(f.gateway)
        .startMemos.get(socket.id)!
        .has(input.commandId),
    ).toBe(true);
    expect(await f.gateway.handleEditStart(input, socket)).toMatchObject({
      ok: false,
      code: 'CARD_EDIT_EXPIRED',
    });
    clock.mockReturnValue(base + 720000);
    await f.gateway.handleEditStart(body({ cardId: card.id }), socket);
    expect(
      gatewayInternals(f.gateway)
        .startMemos.get(socket.id)!
        .has(input.commandId),
    ).toBe(true);
    clock.mockReturnValue(base + 720001);
    await f.gateway.handleEditStart(body({ cardId: card.id }), socket);
    expect(
      gatewayInternals(f.gateway)
        .startMemos.get(socket.id)!
        .has(input.commandId),
    ).toBe(false);
    expect(await f.gateway.handleEditStart(input, socket)).toMatchObject({
      ok: false,
      code: 'COMMAND_EXPIRED',
    });
  });
  it('touches activity for each approved real operation and preserves absolute guest expiry', async () => {
    const expiry = (
      await f.pool.query<{ expires_at: Date | null }>(
        'SELECT expires_at FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0].expires_at;
    const changed = async <T extends { ok: boolean }>(
      work: () => Promise<T>,
    ) => {
      await f.pool.query<Record<string, unknown>>(
        "UPDATE boards SET last_activity_at=now()-interval '13 hours' WHERE id=$1",
        [board.id],
      );
      const result = await work();
      expect(result).toMatchObject({ ok: true, status: 'applied' });
      const row = (
        await f.pool.query<{
          last_activity_at: Date;
          expires_at: Date | null;
          active: boolean;
        }>(
          "SELECT last_activity_at>now()-interval '1 minute' AS active,expires_at FROM boards WHERE id=$1",
          [board.id],
        )
      ).rows[0];
      expect(row.active).toBe(true);
      expect(row.expires_at).toEqual(expiry);
      if (!result.ok) throw new Error('Expected an applied activity command');
      return result as T & { ok: true };
    };
    const created = await changed(() =>
      f.gateway.handleNewCard(
        body({ columnId: board.columns[0], text: 'activity' }),
        socket,
      ),
    );
    const cardId = created.result.refs.cardId!;
    const start = await f.gateway.handleEditStart(body({ cardId }), socket);
    if (!start.ok || !start.edit)
      throw new Error('START did not grant an edit');
    await changed(() =>
      f.gateway.handleEditSave(
        body({ cardId, editId: start.edit!.editId, text: 'edited' }),
        socket,
      ),
    );
    const comment = await changed(() =>
      f.gateway.addComment(body({ cardId, text: 'comment' }), socket),
    );
    await changed(() =>
      f.gateway.handleDeleteCardComment(
        body({ cardId, commentId: comment.result.refs.commentId! }),
        socket,
      ),
    );
    await changed(() =>
      f.gateway.handleMoveCard(
        body({
          cardId,
          fromColumn: board.columns[0],
          toColumn: board.columns[1],
        }),
        socket,
      ),
    );
    const parent = await f.cards.createCard(owner, board.columns[1], 'parent');
    await changed(() =>
      f.gateway.handleGroupCard(
        body({
          cardId,
          toCard: parent.id,
          fromColumn: board.columns[1],
          toColumn: board.columns[1],
        }),
        socket,
      ),
    );
    await changed(() => f.gateway.handleDeleteCard(body({ cardId }), socket));
    const participant = await f.user();
    await changed(() =>
      f.gateway.handleUserToggleModerator(
        body({ userId: participant.sub, role: 'moderator' }),
        socket,
      ),
    );
    await changed(() =>
      f.gateway.handleUserToggleModerator(
        body({ userId: participant.sub, role: 'participant' }),
        socket,
      ),
    );
    await changed(() => f.gateway.handleLikesLimit(body({ limit: 1 }), socket));
    await changed(() => f.gateway.startTimer(body({ minutes: 2 }), socket));
    await changed(() => f.gateway.stopTimer(body(), socket));
    await changed(() =>
      f.gateway.handlePhaseSet(body({ targetPhase: 'voting' }), socket),
    );
    await changed(() =>
      f.gateway.handleToggleLike(
        body({ cardId: parent.id, liked: true }),
        socket,
      ),
    );
    await changed(() =>
      f.gateway.handleToggleLike(
        body({ cardId: parent.id, liked: false }),
        socket,
      ),
    );
    await changed(() =>
      f.gateway.httpPhase(
        board.id,
        owner,
        'closed',
        'board:state:close',
        commandIntent(),
      ),
    );
    await changed(() =>
      f.gateway.httpPhase(
        board.id,
        owner,
        'created',
        'board:state:reopen',
        commandIntent(),
      ),
    );
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET password_hash='verified-synthetic' WHERE id=$1",
      [board.id],
    );
    expect(await f.service.roleGet(board.id, participant.sub)).toBeNull();
    await changed(() =>
      f.gateway.httpPasswordJoin(
        board.id,
        participant,
        commandIntent(),
        'verified-synthetic',
      ),
    );
    const before = (
      await f.pool.query<{ last_activity_at: Date }>(
        'SELECT last_activity_at FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0].last_activity_at;
    expect(
      await f.gateway.httpPasswordJoin(
        board.id,
        participant,
        commandIntent(),
        'verified-synthetic',
      ),
    ).toMatchObject({ ok: true, status: 'noop' });
    expect(
      (
        await f.pool.query<{ last_activity_at: Date }>(
          'SELECT last_activity_at FROM boards WHERE id=$1',
          [board.id],
        )
      ).rows[0].last_activity_at,
    ).toEqual(before);
  });
  it('does not touch activity on lease heartbeat, icebreaker renew, avatar notification or failed writes', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'unchanged');
    const start = await f.gateway.handleEditStart(
      body({ cardId: card.id }),
      socket,
    );
    if (!start.ok || !start.edit)
      throw new Error('START did not grant an edit');
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET last_activity_at=now()-interval '11 hours' WHERE id=$1",
      [board.id],
    );
    const before = (
      await f.pool.query<{ last_activity_at: Date }>(
        'SELECT last_activity_at FROM boards WHERE id=$1',
        [board.id],
      )
    ).rows[0].last_activity_at;
    expect(
      await f.gateway.handleEditHeartbeat(
        body({ cardId: card.id, editId: start.edit.editId }),
        socket,
      ),
    ).toMatchObject({ ok: true });
    await f.gateway.notifyUserUpdated({ ...owner, avatarUrl: null });
    await f.gateway.handleNewCard(
      body({ columnId: board.columns[0], text: ' ' }),
      socket,
    );
    await f.boards.changePhase(board.id, 'created');
    const renewalState = async () =>
      (
        await f.pool.query<{ commit_revision: string; receipts: number }>(
          `SELECT commit_revision::text,
            (SELECT count(*)::int FROM board_command_receipts WHERE board_id=$1) AS receipts
          FROM boards WHERE id=$1`,
          [board.id],
        )
      ).rows[0];
    const beforeRenew = await renewalState();
    f.events.length = 0;
    for (let i = 0; i < 2; i++) {
      const data = body();
      expect(await f.gateway.handleIceBreakerRenew(data, socket)).toEqual({
        ok: true,
        commandId: data.commandId,
        joinRequestId: data.joinRequestId,
      });
      expect(
        f.events.filter((event) => event.event === 'event:icebreakers:renew'),
      ).toHaveLength(i + 1);
    }
    expect(await renewalState()).toEqual(beforeRenew);
    await f.service.getBoardState(board.id);
    expect(
      (
        await f.pool.query<{ last_activity_at: Date }>(
          'SELECT last_activity_at FROM boards WHERE id=$1',
          [board.id],
        )
      ).rows[0].last_activity_at,
    ).toEqual(before);
  });
  it('upgrades a populated tracked 001–015 installation through 019 preserving UTC instants, authorship, immutable defaults, sparse preferences, fresh schema and repeat ledger', async () => {
    let preferencesSchema:
      | {
          columns: Record<string, unknown>[];
          constraints: Record<string, unknown>[];
        }
      | undefined;
    for (const fresh of [false, true]) {
      const name = `retro_r3_test_upgrade_${randomUUID().replaceAll('-', '')}`;
      const url = new URL(process.env.R3_TEST_DATABASE_URL!);
      url.pathname = `/${name}`;
      await f.pool.query<Record<string, unknown>>(`CREATE DATABASE ${name}`);
      const db = new Pool({ connectionString: url.href, max: 2 });
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'r3-upgrade-'));
      try {
        const migrations = path.join(__dirname, '../../migrations');
        for (const file of (await fs.readdir(migrations)).filter(
          (file) =>
            /^\d{3}_.*\.sql$/.test(file) && Number(file.slice(0, 3)) <= 15,
        ))
          await fs.copyFile(
            path.join(migrations, file),
            path.join(directory, file),
          );
        const authorId = randomUUID(),
          existingBoardId = randomUUID(),
          columnId = randomUUID(),
          cardId = randomUUID();
        if (!fresh) {
          await runMigrations({
            config: testConfig({ database: databaseFromUrl(url.href) }),
            directory,
          });
          await db.query<Record<string, unknown>>(
            "INSERT INTO users(id,name,type) VALUES($1,'existing author','guest')",
            [authorId],
          );
          await db.query(
            "INSERT INTO boards(id,name,created_at,phase,is_guest,expires_at,hide_ideas,hide_votes) VALUES($1,'existing',now()-interval '3 days','discussion',true,now()+interval '2 days',true,true)",
            [existingBoardId],
          );
          await db.query(
            'INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,$3)',
            [columnId, existingBoardId, 'Existing'],
          );
          await db.query(
            'INSERT INTO column_cards(id,column_id,author_id,text) VALUES($1,$2,$3,$4)',
            [cardId, columnId, authorId, 'Persisted idea'],
          );
          await db.query(
            'INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$2,$3)',
            [cardId, authorId, 'Persisted comment'],
          );
          await db.query(
            'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
            [cardId, authorId],
          );
          expect(
            (
              await db.query<{ n: number }>(
                'SELECT count(*)::int AS n FROM schema_migrations',
              )
            ).rows[0].n,
          ).toBe(15);
        }
        const tables = [
          'users',
          'boards',
          'board_members',
          'board_columns',
          'column_cards',
          'card_likes',
          'card_comments',
          'board_timer',
        ] as const;
        type SnapshotRows = { row: Record<string, unknown> }[];
        // 017 interprets these eight legacy naive columns as UTC. Preserve all
        // microseconds and all other JSON fields exactly, independent of this
        // fixture connection's (possibly non-UTC) PostgreSQL session timezone.
        const canonicalRows = async (
          table: (typeof tables)[number],
          legacy: boolean,
        ): Promise<SnapshotRows> => {
          const fields = table === 'board_timer' ? [] : ['created_at'];
          if (table === 'boards') fields.push('expires_at');
          const dates = fields.map((field) => {
            const utc = legacy
              ? `t.${field}`
              : `(t.${field} AT TIME ZONE 'UTC')`;
            return `'${field}',to_char(${utc},'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
          });
          const projection = dates.length
            ? `to_jsonb(t) || jsonb_build_object(${dates.join(',')})`
            : 'to_jsonb(t)';
          return (
            await db.query<{ row: Record<string, unknown> }>(
              `SELECT ${projection} AS row FROM public.${table} t ORDER BY (${projection})::text`,
            )
          ).rows;
        };
        const snapshot = async (legacy: boolean) => {
          const result: Record<string, SnapshotRows> = {};
          for (const table of tables)
            result[table] = await canonicalRows(table, legacy);
          return result;
        };
        const authorRows = async (legacy = false) => ({
          cards: await canonicalRows('column_cards', legacy),
          comments: await canonicalRows('card_comments', legacy),
          likes: await canonicalRows('card_likes', legacy),
        });
        const authorsBefore = fresh
          ? { cards: [], comments: [], likes: [] }
          : await authorRows(true);
        const before = fresh ? null : await snapshot(true);
        await runMigrations({
          config: testConfig({ database: databaseFromUrl(url.href) }),
        });
        const after = await snapshot(false);
        if (before) {
          expect(after).toEqual({
            ...before,
            boards: before.boards.map(({ row }) => ({
              row: { ...row, anonymous: false },
            })),
          });
        } else {
          for (const table of tables) expect(after[table]).toEqual([]);
        }
        expect(await authorRows()).toEqual(authorsBefore);
        const preferenceRows = async (client: Pool | PoolClient = db) =>
          (
            await client.query<{
              user_id: string;
              palette: string;
              display_time_zone: string | null;
              revision: string;
            }>(
              'SELECT user_id,palette,display_time_zone,revision::text FROM user_preferences ORDER BY user_id',
            )
          ).rows;
        // 018 is additive and sparse: neither an existing user nor a fresh
        // database gets a preference row until an explicit preference write.
        expect(await preferenceRows()).toEqual([]);
        const currentPreferencesSchema = {
          columns: (
            await db.query<Record<string, unknown>>(
              "SELECT column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='user_preferences' ORDER BY ordinal_position",
            )
          ).rows,
          constraints: (
            await db.query<Record<string, unknown>>(
              "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='public.user_preferences'::regclass ORDER BY conname",
            )
          ).rows,
        };
        expect(
          currentPreferencesSchema.columns.map((column) => column.column_name),
        ).toEqual(['user_id', 'palette', 'display_time_zone', 'revision']);
        if (preferencesSchema)
          expect(currentPreferencesSchema).toEqual(preferencesSchema);
        else preferencesSchema = currentPreferencesSchema;
        const preferenceClient = await db.connect();
        await preferenceClient.query('BEGIN');
        try {
          const preferenceUser = randomUUID();
          await preferenceClient.query(
            "INSERT INTO users(id,name,type) VALUES($1,'isolated preference defaults','guest')",
            [preferenceUser],
          );
          await preferenceClient.query(
            'INSERT INTO user_preferences(user_id) VALUES($1)',
            [preferenceUser],
          );
          expect(await preferenceRows(preferenceClient)).toEqual([
            {
              user_id: preferenceUser,
              palette: 'default',
              display_time_zone: 'auto',
              revision: '0',
            },
          ]);
          await preferenceClient.query(
            'UPDATE user_preferences SET display_time_zone=NULL WHERE user_id=$1',
            [preferenceUser],
          );
          expect(await preferenceRows(preferenceClient)).toEqual([
            {
              user_id: preferenceUser,
              palette: 'default',
              display_time_zone: null,
              revision: '0',
            },
          ]);
        } finally {
          await preferenceClient.query('ROLLBACK');
          preferenceClient.release();
        }
        expect(await preferenceRows()).toEqual([]);
        const ordinary = (
          await db.query<{ id: string; anonymous: boolean }>(
            "INSERT INTO boards(name) VALUES('default after 016') RETURNING id,anonymous",
          )
        ).rows[0];
        expect(ordinary.anonymous).toBe(false);
        const anonymous = (
          await db.query<{ id: string; anonymous: boolean }>(
            "INSERT INTO boards(name,anonymous) VALUES('anonymous after 016',true) RETURNING id,anonymous",
          )
        ).rows[0];
        expect(anonymous.anonymous).toBe(true);
        await expect(
          db.query('UPDATE boards SET anonymous=true WHERE id=$1', [
            fresh ? ordinary.id : existingBoardId,
          ]),
        ).rejects.toThrow('BOARD_ANONYMOUS_IMMUTABLE');
        await expect(
          db.query('UPDATE boards SET anonymous=false WHERE id=$1', [
            anonymous.id,
          ]),
        ).rejects.toThrow('BOARD_ANONYMOUS_IMMUTABLE');
        expect(
          (
            await db.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM schema_migrations',
            )
          ).rows[0].n,
        ).toBe(19);
        const ledger = (
          await db.query<Record<string, unknown>>(
            'SELECT * FROM schema_migrations ORDER BY version',
          )
        ).rows;
        expect(ledger.at(-1)).toMatchObject({
          version: 19,
          name: '019_add_palette_presets.sql',
          kind: 'applied',
        });
        await runMigrations({
          config: testConfig({ database: databaseFromUrl(url.href) }),
        });
        expect(
          (
            await db.query<Record<string, unknown>>(
              'SELECT * FROM schema_migrations ORDER BY version',
            )
          ).rows,
        ).toEqual(ledger);
        expect(await preferenceRows()).toEqual([]);
        expect(await authorRows()).toEqual(authorsBefore);
        expect(
          (
            await db.query<{ anonymous: boolean }>(
              'SELECT anonymous FROM boards WHERE id=$1',
              [fresh ? ordinary.id : existingBoardId],
            )
          ).rows[0].anonymous,
        ).toBe(false);
        expect(
          (
            await db.query<{ anonymous: boolean }>(
              'SELECT anonymous FROM boards WHERE id=$1',
              [anonymous.id],
            )
          ).rows[0].anonymous,
        ).toBe(true);
      } finally {
        await db.end();
        await f.pool.query<Record<string, unknown>>(
          `DROP DATABASE ${name} WITH (FORCE)`,
        );
        await fs.rm(directory, { recursive: true, force: true });
      }
    }
  }, 30000);
  it('upgrades populated 018 preferences through 019 without changing old values or revisions and repeats without writes', async () => {
    const name = `retro_r3_test_palette_upgrade_${randomUUID().replaceAll('-', '')}`;
    const url = new URL(process.env.R3_TEST_DATABASE_URL!);
    url.pathname = `/${name}`;
    await f.pool.query<Record<string, unknown>>(`CREATE DATABASE ${name}`);
    const db = new Pool({ connectionString: url.href, max: 2 });
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'r3-palette-upgrade-'),
    );
    try {
      const migrations = path.join(__dirname, '../../migrations');
      for (const file of (await fs.readdir(migrations)).filter(
        (file) =>
          /^\d{3}_.*\.sql$/.test(file) && Number(file.slice(0, 3)) <= 18,
      ))
        await fs.copyFile(
          path.join(migrations, file),
          path.join(directory, file),
        );
      const config = testConfig({ database: databaseFromUrl(url.href) });
      await runMigrations({ config, directory });
      const originalIds: string[] = [];
      const oldPresets = ['default', 'porcelain', 'saffron', 'rosewood'];
      const zones = ['auto', null, 'Europe/Berlin', 'UTC'];
      for (const [index, palette] of oldPresets.entries()) {
        const userId = randomUUID();
        originalIds.push(userId);
        await db.query(
          "INSERT INTO users(id,name,type) VALUES($1,$2,'guest')",
          [userId, `existing ${palette}`],
        );
        await db.query(
          'INSERT INTO user_preferences(user_id,palette,display_time_zone,revision) VALUES($1,$2,$3,$4)',
          [userId, palette, zones[index], 10 + index],
        );
      }
      const rows = async () =>
        (
          await db.query<Record<string, unknown>>(
            'SELECT user_id,palette,display_time_zone,revision::text FROM user_preferences ORDER BY user_id',
          )
        ).rows;
      const ledger = async () =>
        (
          await db.query<Record<string, unknown>>(
            'SELECT * FROM schema_migrations ORDER BY version',
          )
        ).rows;
      const before = await rows();
      const ledger18 = await ledger();
      expect(ledger18).toHaveLength(18);
      expect(ledger18.at(-1)).toMatchObject({
        version: 18,
        name: '018_user_preferences.sql',
        kind: 'applied',
        checksum:
          '901d268f938c15f896550812e4ec80fcc65df66551120778b0d6e1598a39836b',
      });
      await expect(
        db.query('UPDATE user_preferences SET palette=$2 WHERE user_id=$1', [
          originalIds[0],
          'sage',
        ]),
      ).rejects.toThrow('user_preferences_palette_check');
      expect(await rows()).toEqual(before);
      await runMigrations({ config });
      expect(await rows()).toEqual(before);
      const ledger19 = await ledger();
      expect(ledger19).toHaveLength(19);
      expect(ledger19.slice(0, 18)).toEqual(ledger18);
      expect(ledger19.at(-1)).toMatchObject({
        version: 19,
        name: '019_add_palette_presets.sql',
        kind: 'applied',
      });
      for (const palette of ['sage', 'lavender']) {
        const userId = randomUUID();
        await db.query(
          "INSERT INTO users(id,name,type) VALUES($1,$2,'guest')",
          [userId, `new ${palette}`],
        );
        await db.query(
          'INSERT INTO user_preferences(user_id,palette) VALUES($1,$2)',
          [userId, palette],
        );
      }
      const allSix = await rows();
      expect(allSix).toHaveLength(6);
      expect(
        allSix.filter((row) => originalIds.includes(row.user_id as string)),
      ).toEqual(before);
      await expect(
        db.query('UPDATE user_preferences SET palette=$2 WHERE user_id=$1', [
          originalIds[0],
          'graphite',
        ]),
      ).rejects.toThrow('user_preferences_palette_check');
      expect(await rows()).toEqual(allSix);
      await runMigrations({ config });
      expect(await rows()).toEqual(allSix);
      expect(await ledger()).toEqual(ledger19);
    } finally {
      await db.end();
      await f.pool.query<Record<string, unknown>>(
        `DROP DATABASE ${name} WITH (FORCE)`,
      );
      await fs.rm(directory, { recursive: true, force: true });
    }
  }, 30000);
});
