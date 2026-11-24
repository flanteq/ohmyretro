import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { testRates } from '../../test/auth-fixture';
import type { FixtureSocket } from '../../test/test-types';
import type { RetroPhase } from './boards.policy';
import type { BoardRow } from './boards.types';
import { SeriesService } from './series/service';
import { SeriesRepository } from './series/repository';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { ColumnsRepository } from '../columns/columns.repository';

type Message = { event: string; payload: unknown };
r3Describe(
  'R10 persisted view flags and ordinary data delivery PostgreSQL',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    beforeAll(async () => {
      f = await r3Fixture();
    });
    afterEach(() => {
      jest.restoreAllMocks();
      f.coordinator.edits.destroy();
    });
    afterAll(async () => {
      await f?.close();
    });
    const binding = (socket: FixtureSocket) => ({
      boardId: socket.data.boardBinding!.boardId,
      joinRequestId: socket.data.boardBinding!.joinRequestId,
    });
    const intent = (socket: FixtureSocket) => ({
      ...binding(socket),
      ...commandIntent(),
    });
    const capture = (socket: FixtureSocket) => {
      const messages: Message[] = [];
      socket.emit = (event: string, payload: unknown) => {
        messages.push({ event, payload });
        return true;
      };
      return messages;
    };
    const sync = async (socket: FixtureSocket, messages: Message[]) => {
      expect(
        await f.gateway.handleSync(
          { ...binding(socket), requestId: randomUUID() },
          socket,
        ),
      ).toMatchObject({ ok: true });
      return messages
        .filter((message) => message.event === 'board:state')
        .at(-1)!.payload as {
        cards: Record<string, unknown>[];
        comments: Record<string, unknown>[];
        board: BoardRow;
        userLikes: number | string;
      };
    };
    const toggle = (
      socket: FixtureSocket,
      mode: 'ideas' | 'votes',
      hidden: boolean,
    ) =>
      f.gateway.handleVisibilitySet(
        { ...intent(socket), mode, hidden },
        socket,
      );
    const phase = (socket: FixtureSocket, targetPhase: RetroPhase) =>
      f.gateway.handlePhaseSet({ ...intent(socket), targetPhase }, socket);
    const changes = (messages: Message[]) =>
      messages
        .filter((message) => message.event === 'board:event')
        .flatMap(
          (message) => (message.payload as { changes: Message[] }).changes,
        );

    const create = async (
      socket: FixtureSocket,
      columnId: string,
      text: string,
    ) => {
      const result = await f.gateway.handleNewCard(
        { ...intent(socket), columnId, text },
        socket,
      );
      expect(result).toMatchObject({ ok: true });
      if (!result.ok || !result.result.refs.cardId)
        throw new Error('Expected created card');
      return f.cards.getCardById(
        binding(socket).boardId,
        result.result.refs.cardId,
      );
    };
    const prepare = async (socket: FixtureSocket) => {
      const user = socket.data.user;
      expect(
        await f.gateway.httpPhase(
          binding(socket).boardId,
          user,
          'closed',
          'board:state:close',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
      expect(
        await f.gateway.httpPhase(
          binding(socket).boardId,
          user,
          'created',
          'board:state:reopen',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
    };
    const waitBlocked = async (pid: number) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const result = await f.pool.query<{ blocked: boolean }>(
          'SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked',
          [pid],
        );
        if (result.rows[0].blocked) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Expected actual board-lock wait');
    };

    it.each([
      'created',
      'brainstorm',
      'voting',
      'discussion',
      'closed',
    ] as const)(
      'uses current board-wide entities rather than the phase for enabling in %s',
      async (targetPhase) => {
        const owner = await f.user('google'),
          other = await f.user('google'),
          board = await f.board(owner, 'brainstorm'),
          a = f.socket(owner, board.id),
          b = f.socket(other, board.id),
          messages = capture(a);
        const card = await create(b, board.columns[0], 'foreign idea');
        expect(await phase(a, 'voting')).toMatchObject({ ok: true });
        expect(
          await f.gateway.handleToggleLike(
            { ...intent(b), cardId: card.id, liked: true },
            b,
          ),
        ).toMatchObject({ ok: true });
        if (targetPhase === 'created') await prepare(a);
        else expect(await phase(a, targetPhase)).toMatchObject({ ok: true });
        const before = await f.boards.getBoardById(board.id),
          count = messages.length;
        for (const mode of ['ideas', 'votes'] as const)
          expect(await toggle(a, mode, true)).toMatchObject({
            ok: false,
            code: 'BOARD_VISIBILITY_LOCKED',
          });
        expect(await f.boards.getBoardById(board.id)).toEqual(before);
        expect(messages).toHaveLength(count);
        const empty = await f.board(owner, targetPhase),
          e = f.socket(owner, empty.id);
        for (const mode of ['ideas', 'votes'] as const) {
          expect(await toggle(e, mode, true)).toMatchObject({
            ok: true,
            status: 'applied',
            needsSync: false,
          });
          expect(await toggle(e, mode, true)).toMatchObject({
            ok: true,
            status: 'noop',
          });
          expect(await toggle(e, mode, false)).toMatchObject({ ok: true });
          expect(await toggle(e, mode, true)).toMatchObject({ ok: true });
        }
        expect(await f.boards.getBoardById(empty.id)).toMatchObject({
          phase: targetPhase,
          hide_ideas: true,
          hide_votes: true,
        });
      },
    );

    it('enables empty modes while preserving reveal, noop, replay and phase-reset behavior', async () => {
      const owner = await f.user('google'),
        board = await f.board(owner, 'created'),
        a = f.socket(owner, board.id),
        messages = capture(a);
      await sync(a, messages);
      messages.length = 0;
      const first = { ...intent(a), mode: 'ideas' as const, hidden: true };
      expect(await f.gateway.handleVisibilitySet(first, a)).toMatchObject({
        ok: true,
        status: 'applied',
        needsSync: false,
      });
      expect(changes(messages)).toEqual([
        {
          event: 'state:board:visibility',
          payload: { id: board.id, hide_ideas: true, hide_votes: false },
        },
      ]);
      expect(messages.some((message) => message.event === 'board:state')).toBe(
        false,
      );
      expect(f.coordinator.needsSync(a.id)).toBe(false);
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: true,
        needsSync: false,
      });
      expect(await toggle(a, 'ideas', false)).toMatchObject({
        ok: true,
        needsSync: false,
      });
      const before = messages.length;
      expect(await toggle(a, 'ideas', false)).toMatchObject({
        ok: true,
        status: 'noop',
        needsSync: false,
      });
      expect(messages).toHaveLength(before);
      expect(await f.gateway.handleVisibilitySet(first, a)).toMatchObject({
        ok: true,
        replayed: true,
      });
      expect(await f.boards.getBoardById(board.id)).toMatchObject({
        hide_ideas: false,
        hide_votes: true,
      });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      expect(await toggle(a, 'ideas', true)).toMatchObject({
        ok: true,
      });
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: true,
        status: 'noop',
      });
      expect(await toggle(a, 'votes', false)).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: true,
        status: 'applied',
      });
      expect(await toggle(a, 'votes', false)).toMatchObject({ ok: true });
      expect(await phase(a, 'voting')).toMatchObject({ ok: true });
      expect(await toggle(a, 'ideas', false)).toMatchObject({
        ok: true,
      });
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: true,
      });
      expect(await toggle(a, 'votes', false)).toMatchObject({ ok: true });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(board.id)).toMatchObject({
        phase: 'brainstorm',
        hide_ideas: false,
        hide_votes: false,
      });
      expect(await phase(a, 'discussion')).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', false)).toMatchObject({
        ok: true,
      });
      expect(
        await f.gateway.httpPhase(
          board.id,
          owner,
          'closed',
          'board:state:close',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
      expect(
        await f.gateway.httpPhase(
          board.id,
          owner,
          'created',
          'board:state:reopen',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
      expect(await toggle(a, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
      expect((await sync(a, messages)).board).toMatchObject({
        phase: 'created',
        hide_ideas: true,
        hide_votes: true,
      });
    });

    it('preserves ordinary raw delivery and foreign leader edits when populated modes reveal or noop', async () => {
      const owner = await f.user('google'),
        other = await f.user('google'),
        board = await f.board(owner, 'created');
      await f.boards.roleSet(board.id, other.sub, 'moderator', 'public');
      const a = f.socket(owner, board.id),
        b = f.socket(other, board.id),
        ma = capture(a),
        mb = capture(b);
      const on = { ...intent(a), mode: 'ideas' as const, hidden: true };
      expect(await f.gateway.handleVisibilitySet(on, a)).toMatchObject({
        ok: true,
      });
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      const own = await f.cards.createCard(
          owner,
          board.columns[0],
          'owner-text',
        ),
        foreign = await f.cards.createCard(
          other,
          board.columns[0],
          'other-text',
        );
      await f.comments.createComment(other, own.id, 'ordinary comment');
      const edit = await f.gateway.handleEditStart(
        { ...intent(a), cardId: foreign.id },
        a,
      );
      expect(edit).toMatchObject({ ok: true });
      const lease = f.coordinator.edits.own(board.id, a.id);
      const countQuery = jest.spyOn(f.boards, 'hasVisibilityEntities');
      expect(await toggle(a, 'ideas', true)).toMatchObject({
        ok: true,
        status: 'noop',
      });
      expect(await toggle(a, 'ideas', false)).toMatchObject({ ok: true });
      expect(countQuery).not.toHaveBeenCalled();
      expect(f.coordinator.edits.own(board.id, a.id)).toEqual(lease);
      expect(await f.gateway.handleVisibilitySet(on, a)).toMatchObject({
        ok: true,
        replayed: true,
      });
      expect((await f.boards.getBoardById(board.id))!.hide_ideas).toBe(false);
      const state = await sync(a, ma);
      expect(state.cards.map((card) => card.text).sort()).toEqual([
        'other-text',
        'owner-text',
      ]);
      expect(state.comments).toEqual([
        expect.objectContaining({
          text: 'ordinary comment',
          author: other.sub,
        }),
      ]);
      expect(state.cards.every((card) => Array.isArray(card.likes))).toBe(true);
      expect(
        state.cards.every(
          (card) => !('likedByMe' in card) && !('groupedChild' in card),
        ),
      ).toBe(true);
      expect(
        await f.gateway.handleEditSave(
          {
            ...intent(a),
            cardId: foreign.id,
            editId: lease!.editId,
            text: 'normal leader edit',
          },
          a,
        ),
      ).toMatchObject({ ok: true });
      expect((await sync(b, mb)).cards).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: foreign.id,
            text: 'normal leader edit',
          }),
        ]),
      );
      expect(await phase(a, 'voting')).toMatchObject({ ok: true });
      await sync(a, ma);
      await sync(b, mb);
      ma.length = 0;
      mb.length = 0;
      const head = f.coordinator.cursor(a.id)!.revision;
      expect(
        await f.gateway.handleToggleLike(
          { ...intent(b), cardId: own.id, liked: true },
          b,
        ),
      ).toMatchObject({ ok: true });
      expect(f.coordinator.cursor(a.id)!.revision).toBeGreaterThan(head);
      expect(changes(ma)).toEqual(
        expect.arrayContaining([
          {
            event: 'event:card:like',
            payload: {
              id: own.id,
              column: board.columns[0],
              likes: [other.sub],
            },
          },
        ]),
      );
      expect((await sync(a, ma)).cards).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: own.id, likes: [other.sub] }),
        ]),
      );
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: true,
        status: 'noop',
      });
      expect(await toggle(a, 'votes', false)).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: false,
        code: 'BOARD_VISIBILITY_LOCKED',
      });
    });

    it('requires current owner/moderator rights, validates inputs and preserves normal phase/session authorization', async () => {
      const owner = await f.user('google'),
        mod = await f.user('google'),
        board = await f.board(owner, 'created'),
        a = f.socket(owner, board.id),
        b = f.socket(mod, board.id);
      expect(await toggle(b, 'ideas', true)).toMatchObject({
        ok: false,
        code: 'BOARD_MANAGE_FORBIDDEN',
      });
      await f.boards.roleSet(board.id, mod.sub, 'moderator', 'public');
      expect(await toggle(b, 'ideas', true)).toMatchObject({ ok: true });
      await f.boards.roleSet(board.id, mod.sub, 'participant', 'public');
      expect(await toggle(b, 'ideas', false)).toMatchObject({
        ok: false,
        code: 'BOARD_MANAGE_FORBIDDEN',
      });
      expect(
        await f.gateway.handleVisibilitySet(
          { ...intent(a), mode: 'ideas', hidden: 'true' } as never,
          a,
        ),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(
        await f.gateway.handleVisibilitySet(
          { ...intent(a), mode: 'wrong', hidden: true } as never,
          a,
        ),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      const card = await f.cards.createCard(
        mod,
        board.columns[0],
        'own participant card',
      );
      expect(
        await f.gateway.handleEditStart({ ...intent(a), cardId: card.id }, a),
      ).toMatchObject({ ok: true });
      expect(await phase(a, 'discussion')).toMatchObject({ ok: true });
      expect(
        await f.gateway.handleEditStart({ ...intent(a), cardId: card.id }, a),
      ).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED_IN_PHASE' });
      b.disconnect = () => {
        b.connected = false;
        return b;
      };
      const revokedInput = {
        ...intent(b),
        mode: 'votes' as const,
        hidden: true,
      };
      await f.sessions.revoke(mod.session!);
      expect(
        await f.gateway.handleVisibilitySet(revokedInput, b),
      ).toMatchObject({ ok: false, code: 'AUTH_UNAUTHORIZED' });
    });

    it('validates and persists creation defaults and series inheritance/overrides with persistent independent defaults', async () => {
      const owner = await f.user('google');
      const defaults = await f.service.createBoard(owner, {
        name: 'Default',
        columns: ['0', '1'],
        column_names: ['Good', 'Improve'],
      });
      expect(await f.boards.getBoardById(defaults.boardId!)).toMatchObject({
        hide_ideas: false,
        hide_votes: false,
      });
      const made = await f.service.createBoard(owner, {
        name: 'Configured',
        columns: ['0', '1'],
        column_names: ['Good', 'Improve'],
        hide_ideas: true,
        hide_votes: true,
      });
      const id = made.boardId!;
      await f.boards.changePhase(id, 'closed');
      const series = new SeriesService(
        f.boards,
        new SeriesRepository(),
        f.sessions,
        f.coordinator,
        new CommandReceiptsRepository(f.boards),
        new ColumnsRepository(f.pool),
        testRates(),
      );
      const seed = await series.context(owner, id);
      expect(seed.seed).toMatchObject({ hide_ideas: false, hide_votes: false });
      const next = await series.continue(owner, id, {
        ...commandIntent(),
        expectedContinuationVersion: seed.continuation.version!,
        seriesName: 'Team',
        board: {
          name: 'Next',
          columns: [
            { name: 'Good', color: 'blue' },
            { name: 'Improve', color: 'coral' },
          ],
          access: { mode: 'public' },
          hide_votes: true,
        },
      });
      expect(
        await f.boards.getBoardById(next.result.refs.boardId!),
      ).toMatchObject({ hide_ideas: false, hide_votes: true });
    });

    it('applies the canonical target reset table in manual, timer and cron SQL with atomic rollback', async () => {
      const owner = await f.user('google');
      const manual = await f.board(owner, 'created'),
        a = f.socket(owner, manual.id);
      expect(await toggle(a, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      expect(await phase(a, 'discussion')).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(manual.id)).toMatchObject({
        phase: 'discussion',
        hide_ideas: false,
        hide_votes: false,
      });
      const skip = await f.board(owner, 'created'),
        skipSocket = f.socket(owner, skip.id);
      expect(await toggle(skipSocket, 'ideas', true)).toMatchObject({
        ok: true,
      });
      expect(await toggle(skipSocket, 'votes', true)).toMatchObject({
        ok: true,
      });
      expect(await phase(skipSocket, 'brainstorm')).toMatchObject({ ok: true });
      expect(await phase(skipSocket, 'closed')).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(skip.id)).toMatchObject({
        phase: 'closed',
        hide_ideas: false,
        hide_votes: false,
      });
      const created = await f.board(owner, 'created'),
        b = f.socket(owner, created.id);
      expect(await toggle(b, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(b, 'votes', true)).toMatchObject({ ok: true });
      expect(
        await f.gateway.httpPhase(
          created.id,
          owner,
          'closed',
          'board:state:close',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
      expect(
        await f.gateway.httpPhase(
          created.id,
          owner,
          'created',
          'board:state:reopen',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(created.id)).toMatchObject({
        phase: 'created',
        hide_ideas: false,
        hide_votes: false,
      });
      expect(await toggle(b, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(b, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(b, 'brainstorm')).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(created.id)).toMatchObject({
        phase: 'brainstorm',
        hide_ideas: true,
        hide_votes: true,
      });
      const forward = await f.board(owner, 'created'),
        c = f.socket(owner, forward.id);
      expect(await toggle(c, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(c, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(c, 'brainstorm')).toMatchObject({ ok: true });
      expect(await phase(c, 'voting')).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(forward.id)).toMatchObject({
        phase: 'voting',
        hide_ideas: false,
        hide_votes: true,
      });
      expect(await phase(c, 'brainstorm')).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(forward.id)).toMatchObject({
        phase: 'brainstorm',
        hide_ideas: false,
        hide_votes: true,
      });
      expect(await toggle(c, 'ideas', true)).toMatchObject({ ok: true });
      const rollback = await f.board(owner, 'created'),
        r = f.socket(owner, rollback.id);
      expect(await toggle(r, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(r, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(r, 'brainstorm')).toMatchObject({ ok: true });
      await expect(
        f.boards.transaction(async (db) => {
          await f.boards.changePhase(rollback.id, 'discussion', undefined, db);
          throw new Error('isolated flags-and-phase rollback');
        }),
      ).rejects.toThrow('isolated flags-and-phase rollback');
      expect(await f.boards.getBoardById(rollback.id)).toMatchObject({
        phase: 'brainstorm',
        hide_ideas: true,
        hide_votes: true,
      });
      const timer = await f.board(owner, 'created'),
        t = f.socket(owner, timer.id);
      expect(await toggle(t, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(t, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(t, 'brainstorm')).toMatchObject({ ok: true });
      await f.pool.query(
        "INSERT INTO board_timer(board_id,duration_minutes,started_at,is_running) VALUES($1,1,clock_timestamp()-interval '2 minutes',true)",
        [timer.id],
      );
      expect(await f.boards.advanceExpiredTimers(timer.id, () => true)).toEqual(
        [
          expect.objectContaining({
            phase: 'voting',
            hide_ideas: false,
            hide_votes: true,
          }),
        ],
      );
      await f.pool.query(
        "UPDATE board_timer SET started_at=clock_timestamp()-interval '2 minutes',is_running=true WHERE board_id=$1",
        [timer.id],
      );
      expect(await f.boards.advanceExpiredTimers(timer.id, () => true)).toEqual(
        [
          expect.objectContaining({
            phase: 'discussion',
            hide_ideas: false,
            hide_votes: false,
          }),
        ],
      );

      await f.pool.query(
        "UPDATE board_timer SET started_at=clock_timestamp()-interval '2 minutes',is_running=true WHERE board_id=$1",
        [timer.id],
      );
      expect(await f.boards.advanceExpiredTimers(timer.id, () => true)).toEqual(
        [
          expect.objectContaining({
            phase: 'closed',
            hide_ideas: false,
            hide_votes: false,
          }),
        ],
      );
      const cron = await f.board(owner, 'created'),
        q = f.socket(owner, cron.id);
      expect(await toggle(q, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(q, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(q, 'brainstorm')).toMatchObject({ ok: true });
      await f.pool.query(
        "UPDATE boards SET last_activity_at=clock_timestamp()-interval '13 hours' WHERE id=$1",
        [cron.id],
      );
      expect(await f.boards.cleanupBoard(cron.id, false)).toMatchObject({
        phase: 'closed',
        hide_ideas: false,
        hide_votes: false,
      });
    });

    it('counts all authors and child votes, separates modes and allows reenable after deleting current entities', async () => {
      const owner = await f.user('google'),
        other = await f.user('google'),
        board = await f.board(owner, 'created');
      const a = f.socket(owner, board.id),
        b = f.socket(other, board.id),
        messages = capture(a);
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      const root = await create(b, board.columns[0], 'foreign root'),
        child = await create(b, board.columns[0], 'foreign child');
      expect(
        await f.gateway.handleGroupCard(
          {
            ...intent(a),
            cardId: child.id,
            fromColumn: child.column,
            toColumn: root.column,
            toCard: root.id,
          },
          a,
        ),
      ).toMatchObject({ ok: true });
      // Legacy child-vote fixture, not a production child-like or TOCTOU claim.
      await f.boards.withBoardTransaction(board.id, ({ client }) =>
        f.cardsRepo.setLike(other, child.id, true, client),
      );
      await prepare(a);
      const before = await f.boards.getBoardById(board.id),
        eventsBefore = messages.length;
      expect(await toggle(a, 'ideas', true)).toMatchObject({
        ok: false,
        code: 'BOARD_VISIBILITY_LOCKED',
      });
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: false,
        code: 'BOARD_VISIBILITY_LOCKED',
      });
      expect(await f.boards.getBoardById(board.id)).toEqual(before);
      expect(messages).toHaveLength(eventsBefore);
      expect(await toggle(a, 'ideas', false)).toMatchObject({
        ok: true,
        status: 'noop',
      });
      expect(await toggle(a, 'votes', false)).toMatchObject({
        ok: true,
        status: 'noop',
      });
      const unrelated = await f.board(owner, 'created'),
        u = f.socket(owner, unrelated.id);
      expect(await toggle(u, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(u, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      expect(await phase(a, 'voting')).toMatchObject({ ok: true });
      expect(
        await f.gateway.handleToggleLike(
          { ...intent(b), cardId: child.id, liked: false },
          b,
        ),
      ).toMatchObject({ ok: true });
      await prepare(a);
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
      expect(await toggle(a, 'ideas', true)).toMatchObject({
        ok: false,
        code: 'BOARD_VISIBILITY_LOCKED',
      });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      expect(
        await f.gateway.handleDeleteCard({ ...intent(a), cardId: root.id }, a),
      ).toMatchObject({ ok: true });
      expect(
        await f.gateway.handleDeleteCard({ ...intent(a), cardId: child.id }, a),
      ).toMatchObject({ ok: true });
      expect(await f.cards.getCardsByBoard(board.id)).toEqual([]);
      expect(await toggle(a, 'votes', false)).toMatchObject({ ok: true });
      expect(await toggle(a, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: true,
        status: 'applied',
      });
      await prepare(a);
      expect(await toggle(a, 'ideas', true)).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
    });

    it('restores vote eligibility immediately after the last unlike in voting', async () => {
      const owner = await f.user('google'),
        other = await f.user('google'),
        board = await f.board(owner, 'created'),
        a = f.socket(owner, board.id),
        b = f.socket(other, board.id),
        messages = capture(a);
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      const card = await create(b, board.columns[0], 'foreign idea');
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
      expect(await toggle(a, 'ideas', true)).toMatchObject({
        ok: false,
        code: 'BOARD_VISIBILITY_LOCKED',
      });
      expect(await phase(a, 'voting')).toMatchObject({ ok: true });
      expect(
        await f.gateway.handleToggleLike(
          { ...intent(b), cardId: card.id, liked: true },
          b,
        ),
      ).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', false)).toMatchObject({ ok: true });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      const before = await f.boards.getBoardById(board.id),
        eventsBefore = messages.length;
      expect(await toggle(a, 'votes', true)).toMatchObject({
        ok: false,
        code: 'BOARD_VISIBILITY_LOCKED',
      });
      expect(await f.boards.getBoardById(board.id)).toEqual(before);
      expect(messages).toHaveLength(eventsBefore);
      expect(await phase(a, 'voting')).toMatchObject({ ok: true });
      expect(
        await f.gateway.handleToggleLike(
          { ...intent(b), cardId: card.id, liked: false },
          b,
        ),
      ).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
      expect(await phase(a, 'brainstorm')).toMatchObject({ ok: true });
      expect(await toggle(a, 'votes', true)).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(board.id)).toMatchObject({
        hide_ideas: false,
        hide_votes: true,
      });
    });

    it.each(['enable-first', 'start-first'] as const)(
      'serializes the production-valid %s order through SQL board locks',
      async (order) => {
        const owner = await f.user('google'),
          board = await f.board(owner, 'created'),
          a = f.socket(owner, board.id),
          messages = capture(a);
        const blocker = await f.observer.connect();
        let pending: Promise<unknown>[] = [];
        try {
          await blocker.query('BEGIN');
          const pid = (
            await blocker.query<{ pid: number }>(
              'SELECT pg_backend_pid() AS pid',
            )
          ).rows[0].pid;
          await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
            board.id,
          ]);
          const first =
            order === 'enable-first'
              ? toggle(a, 'ideas', true)
              : phase(a, 'brainstorm');
          pending = [first];
          await waitBlocked(pid);
          const second =
            order === 'enable-first'
              ? phase(a, 'brainstorm')
              : toggle(a, 'ideas', true);
          const write = f.gateway.handleNewCard(
            {
              ...intent(a),
              columnId: board.columns[0],
              text: 'first allowed card',
            },
            a,
          );
          pending.push(second, write);
          await blocker.query('COMMIT');
          const [firstResult, secondResult, writeResult] =
            await Promise.all(pending);
          expect(firstResult).toMatchObject({ ok: true });
          expect(secondResult).toMatchObject({ ok: true });
          expect(writeResult).toMatchObject({ ok: true });
          expect(await f.boards.getBoardById(board.id)).toMatchObject({
            phase: 'brainstorm',
            hide_ideas: true,
          });
          expect(
            changes(messages).filter(
              (change) => change.event === 'state:board:visibility',
            ),
          ).toHaveLength(1);
          expect(
            (await f.cards.getCardsByBoard(board.id)).map((card) => card.text),
          ).toEqual(['first allowed card']);
        } finally {
          await blocker.query('ROLLBACK');
          blocker.release();
          await Promise.allSettled(pending);
        }
      },
    );

    it('publishes nothing and preserves flags/revision after a passing empty guard rolls back', async () => {
      const owner = await f.user('google'),
        board = await f.board(owner, 'created'),
        a = f.socket(owner, board.id),
        messages = capture(a);
      const before = await f.boards.getBoardById(board.id);
      jest
        .spyOn(f.sessions, 'final')
        .mockRejectedValueOnce(new Error('isolated final barrier failure'));
      expect(await toggle(a, 'ideas', true)).toMatchObject({ ok: false });
      expect(await f.boards.getBoardById(board.id)).toEqual(before);
      expect(messages).toEqual([]);
    });

    it.each(['presentation-v2', 'visibility-v1', 'visibility-v2'])(
      'rejects incompatible %s before returning board state',
      async (boardProtocol) => {
        const owner = await f.user('google'),
          board = await f.board(owner),
          a = f.socket(owner, board.id),
          messages = capture(a);
        a.disconnect = () => {
          a.connected = false;
          return a;
        };
        expect(
          await f.gateway.handleJoinBoard(
            {
              ...binding(a),
              requestId: randomUUID(),
              admissionId: randomUUID(),
              admissionMode: 'enter',
              boardProtocol,
            } as never,
            a,
          ),
        ).toMatchObject({ ok: false, code: 'PROTOCOL_MISMATCH' });
        expect(
          messages.some((message) => message.event === 'board:state'),
        ).toBe(false);
      },
    );
  },
);

r3Describe('R10 compatible migration defaults', () => {
  it('defaults existing and new boards to false and keeps legacy created boards configurable', async () => {
    const f = await r3Fixture(true, true, true, true, false);
    try {
      const old = (
        await f.pool.query<{ id: string }>(
          "INSERT INTO boards(name) VALUES('legacy public') RETURNING id",
        )
      ).rows[0];
      await f.pool.query(
        readFileSync(
          join(__dirname, '../../migrations/015_board_visibility.sql'),
          'utf8',
        ),
      );
      // Current repository INSERT includes the later independent anonymous flag.
      await f.pool.query(
        readFileSync(
          join(__dirname, '../../migrations/016_board_anonymity.sql'),
          'utf8',
        ),
      );
      expect(await f.boards.getBoardById(old.id)).toMatchObject({
        anonymous: false,
        hide_ideas: false,
        hide_votes: false,
      });
      const owner = await f.user('google'),
        fresh = await f.board(owner, 'created');
      await f.boards.addOwner(old.id, owner);
      const socket = f.socket(owner, old.id);
      expect(
        await f.gateway.handleVisibilitySet(
          {
            ...socket.data.boardBinding!,
            ...commandIntent(),
            mode: 'ideas',
            hidden: true,
          },
          socket,
        ),
      ).toMatchObject({ ok: true });
      expect(await f.boards.getBoardById(old.id)).toMatchObject({
        hide_ideas: true,
        hide_votes: false,
      });
      expect(await f.boards.getBoardById(fresh.id)).toMatchObject({
        hide_ideas: false,
        hide_votes: false,
      });
    } finally {
      await f.close();
    }
  });
});
