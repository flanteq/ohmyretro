import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { editInternals, FixtureSocket } from '../../test/test-types';
import { testRates } from '../../test/auth-fixture';
import { ExportRepository } from './export/export.repository';
import { exportOptions } from './export/export.types';
import { renderMarkdown } from './export/report-render';
import { SeriesService } from './series/service';
import { SeriesRepository } from './series/repository';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { ColumnsRepository } from '../columns/columns.repository';
import { UsersRepository } from '../users/users.repository';
import type { AuthUserExtended } from '../auth/auth.context';

type Frame = { event: string; payload: unknown };
type Snapshot = {
  cards: Record<string, unknown>[];
  comments: Record<string, unknown>[];
  ownEdit: { cardId: string; editId: string } | null;
  edits: { cardId: string; editing: boolean }[];
};
r3Describe(
  'R12 persisted authorship and private publications on isolated PostgreSQL',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    beforeAll(async () => {
      f = await r3Fixture();
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
      await f?.close();
    });

    function capture(user: AuthUserExtended, boardId: string) {
      const socket = f.socket(user, boardId),
        frames: Frame[] = [];
      socket.emit = (event: string, payload: unknown) => {
        frames.push({ event, payload });
        return true;
      };
      return { socket, frames };
    }
    const input = (socket: FixtureSocket) => ({
      boardId: socket.data.boardBinding!.boardId,
      joinRequestId: socket.data.boardBinding!.joinRequestId,
      ...commandIntent(),
    });
    const changes = (frames: Frame[]) =>
      frames
        .filter((frame) => frame.event === 'board:event')
        .flatMap((frame) => (frame.payload as { changes: Frame[] }).changes);
    async function sync(socket: FixtureSocket, frames: Frame[]) {
      expect(
        await f.gateway.handleSync(
          { ...socket.data.boardBinding!, requestId: randomUUID() },
          socket,
        ),
      ).toMatchObject({ ok: true });
      return frames.filter((frame) => frame.event === 'board:state').at(-1)!
        .payload as Snapshot;
    }
    async function create(
      socket: FixtureSocket,
      columnId: string,
      text = 'Anonymous idea',
    ) {
      const ack = await f.gateway.handleNewCard(
        { ...input(socket), columnId, text },
        socket,
      );
      expect(ack).toMatchObject({ ok: true });
      if (!ack.ok || !('result' in ack))
        throw new Error('Expected creation refs');
      return ack.result.refs.cardId!;
    }

    it('defaults old-style inserts to false; rejects SQL/API/WS anonymous changes', async () => {
      const owner = await f.user('google'),
        b = await f.board(owner, 'brainstorm', null, true);
      const plain = (
        await f.pool.query<{ anonymous: boolean }>(
          'INSERT INTO boards(name) VALUES($1) RETURNING anonymous',
          ['old client'],
        )
      ).rows[0];
      expect(plain.anonymous).toBe(false);
      await expect(
        f.pool.query('UPDATE boards SET anonymous=false WHERE id=$1', [b.id]),
      ).rejects.toThrow('BOARD_ANONYMOUS_IMMUTABLE');
      const c = capture(owner, b.id);
      const before = await f.boards.getBoardById(b.id);
      expect(
        await f.gateway.handlePhaseSet(
          {
            ...input(c.socket),
            targetPhase: 'voting',
            anonymous: false,
          } as never,
          c.socket,
        ),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(
        await f.gateway.httpPhase(b.id, owner, 'closed', 'board:state:close', {
          ...commandIntent(),
          anonymous: false,
        } as never),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(await f.boards.getBoardById(b.id)).toEqual(before);
      expect(c.frames).toEqual([]);
    });

    it('persists authors but personalizes create/comments/votes and cold/warm snapshots for every viewer', async () => {
      const owner = await f.user('google'),
        author = await f.user('google'),
        viewer = await f.user('google');
      const b = await f.board(owner, 'brainstorm', null, true);
      const a = capture(author, b.id),
        v = capture(viewer, b.id),
        o = capture(owner, b.id);
      const id = await create(a.socket, b.columns[0]);
      expect(await f.cards.getCardById(b.id, id)).toMatchObject({
        author: author.sub,
      });
      for (const [client, mine] of [
        [a, true],
        [v, false],
        [o, false],
      ] as const) {
        const event = changes(client.frames).find(
          (frame) => frame.event === 'event:card:create',
        )!.payload;
        expect(event).toMatchObject({
          id,
          isMine: mine,
          likesCount: 0,
          likedByMe: false,
        });
        expect(event).not.toHaveProperty('author');
        expect(event).not.toHaveProperty('likes');
      }
      expect(
        await f.gateway.handleEditStart(
          { ...input(v.socket), cardId: id },
          v.socket,
        ),
      ).toMatchObject({ ok: false, code: 'CARD_EDIT_FORBIDDEN' });
      await f.boards.changePhase(b.id, 'voting');
      expect(
        await f.gateway.handleToggleLike(
          { ...input(a.socket), cardId: id, liked: true },
          a.socket,
        ),
      ).toMatchObject({ ok: true });
      const stateA = await sync(a.socket, a.frames),
        stateV = await sync(v.socket, v.frames);
      expect(stateA.cards[0]).toMatchObject({
        isMine: true,
        likedByMe: true,
        likesCount: 1,
      });
      expect(stateV.cards[0]).toMatchObject({
        isMine: false,
        likedByMe: false,
        likesCount: 1,
      });
      expect(stateV.cards[0]).not.toHaveProperty('author');
      expect(stateV.cards[0]).not.toHaveProperty('likes');
      await f.boards.changePhase(b.id, 'discussion');
      expect(
        await f.gateway.addComment(
          { ...input(a.socket), cardId: id, text: 'Anonymous comment' },
          a.socket,
        ),
      ).toMatchObject({ ok: true });
      const comment = changes(v.frames).find(
        (frame) => frame.event === 'event:comment:create',
      )!.payload as {
        comment: Record<string, unknown>;
        card: Record<string, unknown>;
      };
      expect(comment.comment).toMatchObject({
        isMine: false,
        text: 'Anonymous comment',
      });
      expect(comment.comment).not.toHaveProperty('author');
      expect(comment.card).not.toHaveProperty('author');
      const mine = await sync(a.socket, a.frames);
      expect(mine.comments[0]).toMatchObject({ isMine: true });
      const sql = await f.pool.query<{ author_id: string }>(
        'SELECT author_id FROM card_comments WHERE card_id=$1',
        [id],
      );
      expect(sql.rows[0].author_id).toBe(author.sub);
    });

    it('keeps socket-owned START/replay and neutral status, preserving own D10 TTL and cancelling foreign D10', async () => {
      const owner = await f.user('google'),
        mod = await f.user('google'),
        b = await f.board(owner, 'brainstorm', null, true);
      await f.boards.roleSet(b.id, mod.sub, 'moderator', 'public');
      const a = capture(mod, b.id),
        o = capture(owner, b.id);
      const own = await create(a.socket, b.columns[0]),
        foreign = await create(o.socket, b.columns[0]);
      const startInput = { ...input(a.socket), cardId: own };
      const started = await f.gateway.handleEditStart(startInput, a.socket);
      expect(started).toMatchObject({ ok: true, edit: { cardId: own } });
      if (!started.ok || !('edit' in started) || !started.edit)
        throw new Error('Expected own lease');
      expect(Object.keys(started.edit).sort()).toEqual(['cardId', 'editId']);
      const before = editInternals(f.coordinator.edits).leases.get(
        `${b.id}:${own}`,
      )!;
      const ttl = before.expiresAt,
        editId = before.editId;
      expect(
        await f.gateway.handleEditStart(startInput, a.socket),
      ).toMatchObject({
        ok: true,
        replayed: true,
        edit: { cardId: own, editId },
      });
      const observerEditing = changes(o.frames)
        .filter((frame) => frame.event === 'event:card:editing')
        .at(-1)!.payload;
      expect(observerEditing).toEqual({ cardId: own, editing: true });
      expect(
        changes(o.frames).some((frame) => frame.event === 'state:edit:own'),
      ).toBe(false);
      const anotherSocket = capture(mod, b.id);
      const anotherState = await sync(
        anotherSocket.socket,
        anotherSocket.frames,
      );
      expect(anotherState.ownEdit).toBeNull();
      expect(anotherState.edits).toEqual([{ cardId: own, editing: true }]);
      expect((await sync(a.socket, a.frames)).ownEdit).toEqual({
        cardId: own,
        editId,
      });
      expect(
        await f.gateway.handleUserToggleModerator(
          { ...input(o.socket), userId: mod.sub, role: 'participant' },
          o.socket,
        ),
      ).toMatchObject({ ok: true });
      const after = editInternals(f.coordinator.edits).leases.get(
        `${b.id}:${own}`,
      )!;
      expect({
        editId: after.editId,
        socketId: after.socketId,
        ttl: after.expiresAt,
      }).toEqual({ editId, socketId: a.socket.id, ttl });
      expect(
        await f.gateway.handleEditSave(
          { ...input(a.socket), cardId: own, editId, text: 'saved own' },
          a.socket,
        ),
      ).toMatchObject({ ok: true });
      expect(
        changes(a.frames)
          .filter((frame) => frame.event === 'state:edit:own')
          .at(-1)!.payload,
      ).toBeNull();
      await f.boards.roleSet(b.id, mod.sub, 'moderator', 'public');
      const foreignStart = await f.gateway.handleEditStart(
        { ...input(a.socket), cardId: foreign },
        a.socket,
      );
      if (!foreignStart.ok || !('edit' in foreignStart) || !foreignStart.edit)
        throw new Error('Expected foreign lease while mod');
      expect(
        await f.gateway.handleUserToggleModerator(
          { ...input(o.socket), userId: mod.sub, role: 'participant' },
          o.socket,
        ),
      ).toMatchObject({ ok: true });
      expect(f.coordinator.edits.own(b.id, a.socket.id)).toBeNull();
      expect(
        await f.gateway.handleEditSave(
          {
            ...input(a.socket),
            cardId: foreign,
            editId: foreignStart.edit.editId,
            text: 'forbidden',
          },
          a.socket,
        ),
      ).toMatchObject({ ok: false });
    });

    it('publishes no mutation on rollback and replays refs without leaking saved DTO', async () => {
      const owner = await f.user('google'),
        b = await f.board(owner, 'brainstorm', null, true),
        a = capture(owner, b.id);
      jest
        .spyOn(f.sessions, 'final')
        .mockRejectedValueOnce(new Error('synthetic final failure'));
      expect(
        await f.gateway.handleNewCard(
          { ...input(a.socket), columnId: b.columns[0], text: 'rolled back' },
          a.socket,
        ),
      ).toMatchObject({ ok: false });
      expect(changes(a.frames)).toEqual([]);
      expect(await f.cards.getCardsByBoard(b.id)).toEqual([]);
      const request = {
        ...input(a.socket),
        columnId: b.columns[0],
        text: 'accepted',
      };
      const accepted = await f.gateway.handleNewCard(request, a.socket);
      const frameCount = a.frames.length;
      expect(await f.gateway.handleNewCard(request, a.socket)).toMatchObject({
        ok: true,
        replayed: true,
        needsSync: true,
      });
      expect(a.frames).toHaveLength(frameCount);
      expect(JSON.stringify(accepted)).not.toContain(owner.sub);
    });

    it('rechecks role after a real SQL wait before allowing a foreign START', async () => {
      const owner = await f.user('google'),
        mod = await f.user('google'),
        b = await f.board(owner, 'brainstorm', null, true);
      await f.boards.roleSet(b.id, mod.sub, 'moderator', 'public');
      const a = capture(mod, b.id),
        foreign = await f.cards.createCard(owner, b.columns[0], 'foreign');
      const held = await f.observer.connect();
      let pending: ReturnType<typeof f.gateway.handleEditStart> | undefined;
      try {
        await held.query('BEGIN');
        const pid = (
          await held.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
        await held.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          b.id,
        ]);
        await held.query(
          'UPDATE board_members SET role=$3 WHERE board_id=$1 AND user_id=$2',
          [b.id, mod.sub, 'participant'],
        );
        pending = f.gateway.handleEditStart(
          { ...input(a.socket), cardId: foreign.id },
          a.socket,
        );
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          blocked = (
            await f.observer.query<{ blocked: boolean }>(
              'SELECT EXISTS(SELECT 1 FROM pg_stat_activity a WHERE $1=ANY(pg_blocking_pids(a.pid))) AS blocked',
              [pid],
            )
          ).rows[0].blocked;
          if (blocked) break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
        await held.query('COMMIT');
        expect(await pending).toMatchObject({
          ok: false,
          code: 'CARD_EDIT_FORBIDDEN',
        });
        expect(f.coordinator.edits.own(b.id, a.socket.id)).toBeNull();
      } finally {
        await held.query('ROLLBACK');
        held.release();
        if (pending) await pending;
      }
    });

    it('never includes authors in captured reports even includeAuthors:true; keeps explicit assignees and series source ACL', async () => {
      const owner = await f.user('google'),
        assignee = await f.user('google'),
        b = await f.board(owner, 'closed', 'source-password', true);
      await f.pool.query('UPDATE users SET name=$2 WHERE id=$1', [
        owner.sub,
        'UNIQUE_R12_AUTHOR',
      ]);
      await f.pool.query('UPDATE users SET name=$2 WHERE id=$1', [
        assignee.sub,
        'ASSIGNEE_R12',
      ]);
      await f.boards.roleSet(b.id, assignee.sub, 'participant', 'protected');
      const c = await f.cards.createCard(owner, b.columns[0], 'Source idea');
      await f.comments.createComment(owner, c.id, 'Source comment');
      const a = capture(owner, b.id);
      const taskAck = await f.gateway.handleActionItemCreate(
        {
          ...input(a.socket),
          title: 'Explicit task',
          description: 'Decision text',
          sourceCardId: c.id,
          assigneeId: assignee.sub,
          dueDate: null,
        },
        a.socket,
      );
      expect(taskAck).toMatchObject({ ok: true });
      const repo = new ExportRepository(f.pool, f.sessions, f.service),
        signal = new AbortController().signal;
      expect(await repo.status(b.id, owner, signal)).toMatchObject({
        authorsAllowed: false,
      });
      const options = exportOptions({
        format: 'markdown',
        includeAuthors: true,
      });
      const frozen = await repo.capture(b.id, owner, options, signal);
      expect(JSON.stringify(frozen.report)).not.toContain('"author"');
      expect(renderMarkdown(frozen.report, options).toString()).not.toContain(
        'UNIQUE_R12_AUTHOR',
      );
      expect(frozen.report.actionItems).toEqual([
        expect.objectContaining({ assignee: 'ASSIGNEE_R12' }),
      ]);
      const service = new SeriesService(
        f.boards,
        new SeriesRepository(),
        f.sessions,
        f.coordinator,
        new CommandReceiptsRepository(f.boards),
        new ColumnsRepository(f.pool),
        testRates(),
      );
      const context = await service.context(owner, b.id);
      expect(context.seed.anonymous).toBe(true);
      const next = await service.continue(owner, b.id, {
        ...commandIntent(),
        expectedContinuationVersion: context.continuation.version,
        seriesName: 'Team',
        board: {
          name: 'Next',
          anonymous: false,
          columns: [
            { name: 'A', color: 'blue' },
            { name: 'B', color: 'coral' },
          ],
          access: { mode: 'public' },
        },
      });
      const childId = next.result.refs.boardId!;
      expect(await f.boards.getBoardById(childId)).toMatchObject({
        anonymous: false,
      });
      expect(await f.boards.getBoardById(b.id)).toMatchObject({
        anonymous: true,
      });
      const history = await service.history(owner, childId, 1);
      expect(history.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: b.id, anonymous: true }),
          expect.objectContaining({ id: childId, anonymous: false }),
        ]),
      );
      const inherited = await service.inherited(assignee, childId, 1);
      expect(inherited.items).toHaveLength(1);
      expect(inherited.items[0]).toMatchObject({
        sourceCardId: c.id,
        assigneeId: assignee.sub,
        board: { anonymous: true },
      });
      expect(inherited.items[0]).not.toHaveProperty('author');
      await f.pool.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [b.id, assignee.sub],
      );
      expect((await service.inherited(assignee, childId, 1)).items).toEqual([]);
    });

    it('does not derive anonymous roster membership from authored-only content', async () => {
      const owner = await f.user('google'),
        hidden = await f.user('google'),
        b = await f.board(owner, 'brainstorm', null, true);
      await f.cards.createCard(hidden, b.columns[0], 'Offline legacy author');
      const users = new UsersRepository(f.pool);
      expect(
        await users.getUsersByBoard(b.id, undefined, [], true),
      ).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ id: hidden.sub })]),
      );
      expect(await users.getUsersByBoard(b.id, undefined, [], false)).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: hidden.sub })]),
      );
    });
  },
);
