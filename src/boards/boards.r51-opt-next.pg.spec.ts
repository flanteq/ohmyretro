import { randomBytes, randomUUID } from 'node:crypto';
import { gate, r1Describe, r1Fixture } from '../../test/r1-fixture';
import { stub } from '../../test/test-types';
import { avatarVersionUrl } from '../auth/avatar.util';
import type { BoardProgressRequest } from './boards.gateway';

r1Describe(
  'R5.1 next optimization: repair and authoritative profile publication',
  () => {
    let f: Awaited<ReturnType<typeof r1Fixture>>;
    beforeEach(async () => {
      f = await r1Fixture();
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      await f?.close();
    });

    type Socket = ReturnType<typeof f.socket>;
    const request = (socket: Socket, boardId: string) => ({
      boardId,
      joinRequestId: socket.data.boardBinding!.joinRequestId,
      requestId: randomUUID(),
    });
    const progress = (socket: Socket, boardId: string) => {
      const cursor = f.coordinator.cursor(socket.id)!;
      return {
        ...request(socket, boardId),
        subscriptionId: cursor.subscriptionId,
        known: { epoch: cursor.epoch, revision: cursor.revision },
      };
    };
    const sync = (socket: Socket, boardId: string) =>
      f.gateway.handleSync(request(socket, boardId), socket);
    async function avatar(userId: string) {
      const version = randomBytes(32).toString('hex');
      await f.pool.query('UPDATE users SET avatar_version=$1 WHERE id=$2', [
        version,
        userId,
      ]);
      return version;
    }
    async function setup() {
      const actor = await f.user();
      const board = await f.board(actor);
      const socket = f.socket(actor, board.id);
      expect((await sync(socket, board.id)).ok).toBe(true);
      return { actor, board, socket };
    }

    it('returns repair=false for an older valid cursor while publishing the authoritative head', async () => {
      const { actor, board, socket } = await setup();
      const pending = progress(socket, board.id);
      f.coordinator.emit(board.id, 'event:client:update', {
        id: actor.sub,
        avatarUrl: null,
      });
      const head = f.coordinator.cursor(socket.id)!;
      expect(head.revision).toBe(pending.known.revision + 1);
      const ack = await f.gateway.handleProgress(pending, socket);
      if (!ack.ok || !('revision' in ack))
        throw new Error('Expected a successful progress cursor');
      expect(ack).toMatchObject({
        ok: true,
        needsSync: false,
        revision: head.revision,
      });
      // A client that lost the final event still sees ACK head > its actual r.
      expect(ack.revision).toBeGreaterThan(pending.known.revision);
      expect(f.coordinator.cursor(socket.id)?.subscriptionId).toBe(
        pending.subscriptionId,
      );
    });

    it.each([
      'missing',
      'negative',
      'fractional',
      'nan',
      'infinity',
      'unsafe',
      'string',
      'future',
      'epoch',
      'subscription',
    ])('keeps %s known input on the conservative repair path', async (kind) => {
      const { board, socket } = await setup();
      const input: Record<string, unknown> = progress(socket, board.id);
      const valid = progress(socket, board.id).known;
      if (kind === 'missing') delete input.known;
      else if (kind === 'epoch')
        input.known = { ...valid, epoch: randomUUID() };
      else if (kind === 'subscription') input.subscriptionId = randomUUID();
      else
        input.known = {
          ...valid,
          revision: {
            negative: -1,
            fractional: 0.5,
            nan: NaN,
            infinity: Infinity,
            unsafe: Number.MAX_SAFE_INTEGER + 1,
            string: '0',
            future: valid.revision + 1,
          }[kind],
        };
      const invalidShape = [
        'negative',
        'fractional',
        'nan',
        'infinity',
        'unsafe',
        'string',
      ].includes(kind);
      expect(
        await f.gateway.handleProgress(
          stub<BoardProgressRequest>(input),
          socket,
        ),
      ).toMatchObject(
        invalidShape
          ? {
              ok: false,
              code: 'VALIDATION_ERROR',
              details: {
                issues: [{ field: 'known.revision', code: 'OUT_OF_RANGE' }],
              },
            }
          : { ok: true, needsSync: true },
      );
      expect(
        await f.gateway.handleProgress(progress(socket, board.id), socket),
      ).toMatchObject({ ok: true, needsSync: false });
    });

    it.each(['head', 'dirty', 'logout'] as const)(
      'rechecks %s after the queued operation before ACK composition',
      async (kind) => {
        const { actor, board, socket } = await setup();
        socket.disconnect = () => {
          socket.connected = false;
          f.gateway.handleDisconnect(socket);
          return socket;
        };
        const input = progress(socket, board.id);
        const run = f.coordinator.run.bind(
          f.coordinator,
        ) as typeof f.coordinator.run;
        const intercept = jest
          .spyOn(f.coordinator, 'run')
          .mockImplementationOnce(async (id, operation) => {
            const result = await run(id, operation);
            if (kind === 'dirty') f.coordinator.dirty(board.id);
            else if (kind === 'head')
              f.coordinator.emit(board.id, 'event:client:update', {
                id: actor.sub,
              });
            else
              f.gateway.disconnectSession(
                actor.sub,
                actor.session!.id,
                'logout',
              );
            return result;
          });
        const ack = await f.gateway.handleProgress(input, socket);
        intercept.mockRestore();
        if (kind === 'logout')
          expect(ack).toMatchObject({ ok: false, code: 'AUTH_UNAUTHORIZED' });
        else
          expect(ack).toMatchObject({
            ok: true,
            needsSync: kind === 'dirty',
            revision: f.coordinator.cursor(socket.id)!.revision,
          });
      },
    );

    it('publishes current DB avatar despite reversed stale notify DTOs, without forcing a snapshot', async () => {
      const { actor, board, socket } = await setup();
      const version = await avatar(actor.sub);
      const stale = { ...actor, avatarUrl: '/captured-older-value' };
      await f.gateway.notifyUserUpdated(stale);
      await f.gateway.notifyUserUpdated({ ...actor, avatarUrl: null });
      const events = f.events.filter(
        (event) => event.event === 'event:client:update',
      );
      expect(events).toHaveLength(1);
      for (const event of events) {
        const payload = event.payload as {
          id: string;
          avatarUrl: string | null;
        };
        expect(payload.id).toBe(actor.sub);
        expect(payload.avatarUrl).toContain(version);
      }
      expect(
        await f.gateway.handleProgress(progress(socket, board.id), socket),
      ).toMatchObject({ ok: true, needsSync: false });
    });

    it('reconciles A then B in cursor order and ignores the delayed notification of A', async () => {
      const { actor, board, socket } = await setup();
      const initial = progress(socket, board.id);
      const first = await avatar(actor.sub);
      const firstUrl = avatarVersionUrl(actor.sub, first);
      expect(await f.gateway.handleProgress(initial, socket)).toMatchObject({
        ok: true,
        needsSync: false,
        subscriptionId: initial.subscriptionId,
        revision: initial.known.revision + 1,
      });
      const second = await avatar(actor.sub);
      const secondUrl = avatarVersionUrl(actor.sub, second);
      await f.gateway.notifyUserUpdated({ ...actor, avatarUrl: secondUrl });
      await f.gateway.notifyUserUpdated({ ...actor, avatarUrl: firstUrl });
      expect(
        f.events
          .filter(({ event }) => event === 'event:client:update')
          .map(({ payload }) => payload),
      ).toEqual([
        { id: actor.sub, name: actor.name, avatarUrl: firstUrl },
        { id: actor.sub, name: actor.name, avatarUrl: secondUrl },
      ]);
      expect(await f.gateway.handleProgress(initial, socket)).toMatchObject({
        ok: true,
        needsSync: false,
        subscriptionId: initial.subscriptionId,
        revision: initial.known.revision + 2,
      });
    });

    it('never publishes a profile sourced only from an anonymous card, and repairs visible members', async () => {
      const owner = await f.user('google');
      const hidden = await f.user('google');
      const { boardId } = await f.service.createBoard(owner, {
        name: 'Isolated anonymous board',
        columns: ['0', '1'],
        column_names: ['Start', 'Stop'],
        anonymous: true,
      });
      if (!boardId) throw new Error('Missing isolated board');
      const { rows } = await f.pool.query<{ id: string }>(
        'SELECT id FROM board_columns WHERE board_id=$1',
        [boardId],
      );
      await f.cards.createCard(hidden, rows[0].id, 'Anonymous fixture');
      const socket = f.socket(owner, boardId);
      expect((await sync(socket, boardId)).ok).toBe(true);
      const initial = progress(socket, boardId);
      const hiddenVersion = await avatar(hidden.sub);
      const from = f.events.length;
      await f.gateway.notifyUserUpdated(hidden);
      const silence = await f.gateway.handleProgress(initial, socket);
      expect(silence).toMatchObject({
        ok: true,
        needsSync: false,
        revision: initial.known.revision,
      });
      expect(f.events.slice(from)).toEqual([]);
      const visibleVersion = await avatar(owner.sub);
      expect(await f.gateway.handleProgress(initial, socket)).toMatchObject({
        ok: true,
        needsSync: false,
        revision: initial.known.revision + 1,
      });
      const wire = JSON.stringify(f.events.slice(from));
      expect(wire).toContain(avatarVersionUrl(owner.sub, visibleVersion));
      expect(wire).not.toContain(hidden.sub);
      expect(wire).not.toContain(hiddenVersion);
    });

    it.each(['sync', 'join'] as const)(
      'publishes a missed avatar delta to existing subscribers when a %s captures it',
      async (kind) => {
        const { actor, board, socket } = await setup();
        const other = await f.user();
        await f.pool.query(
          'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
          [board.id, other.sub, 'readonly'],
        );
        const sibling = f.socket(other, board.id);
        await sync(sibling, board.id);
        await sync(socket, board.id);
        const version = await avatar(actor.sub); // Committed metadata without notify.
        const before = f.events.length;
        if (kind === 'sync')
          expect((await sync(sibling, board.id)).ok).toBe(true);
        else {
          sibling.join = () => Promise.resolve();
          expect(
            await f.gateway.handleJoinBoard(
              {
                boardId: board.id,
                joinRequestId: randomUUID(),
                requestId: randomUUID(),
                admissionId: randomUUID(),
                boardProtocol: 'anonymous-v3' as const,
                admissionMode: 'enter',
              },
              sibling,
            ),
          ).toMatchObject({ ok: true });
        }
        expect(f.events.slice(before)).toContainEqual({
          socketId: socket.id,
          boardId: board.id,
          event: 'event:client:update',
          payload: {
            id: actor.sub,
            name: actor.name,
            avatarUrl: avatarVersionUrl(actor.sub, version),
          },
        });
        expect(
          await f.gateway.handleProgress(progress(socket, board.id), socket),
        ).toMatchObject({ ok: true, needsSync: false });
      },
    );

    it.each(['unrelated-avatar', 'coverage'] as const)(
      'does not absorb %s drift into a clean target notification baseline',
      async (kind) => {
        const { actor, board, socket } = await setup();
        const other = await f.user();
        if (kind === 'unrelated-avatar') {
          await f.pool.query(
            'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
            [board.id, other.sub, 'readonly'],
          );
          await sync(socket, board.id);
          await avatar(other.sub);
        } else
          await f.pool.query(
            'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
            [board.id, other.sub, 'readonly'],
          );
        await avatar(actor.sub);
        await f.gateway.notifyUserUpdated(actor);
        expect(
          await f.gateway.handleProgress(progress(socket, board.id), socket),
        ).toMatchObject({ ok: true, needsSync: true });
      },
    );

    it('retains existing forced dirty across a valid notification and repairs with a fresh sync', async () => {
      const { actor, board, socket } = await setup();
      f.coordinator.dirty(board.id);
      await avatar(actor.sub);
      await f.gateway.notifyUserUpdated(actor);
      expect(
        await f.gateway.handleProgress(progress(socket, board.id), socket),
      ).toMatchObject({ ok: true, needsSync: true });
      expect((await sync(socket, board.id)).ok).toBe(true);
      expect(
        await f.gateway.handleProgress(progress(socket, board.id), socket),
      ).toMatchObject({ ok: true, needsSync: false });
    });

    it.each(['history-author', 'role-only'] as const)(
      'preserves %s coverage through notification or progress fallback',
      async (kind) => {
        const { board, socket } = await setup();
        const other = await f.user();
        if (kind === 'history-author')
          await f.cards.createCard(other, board.columns[0], 'offline author');
        else
          await f.pool.query(
            'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
            [board.id, other.sub, 'readonly'],
          );
        await sync(socket, board.id);
        const version = await avatar(other.sub);
        const before = f.events.length;
        await f.gateway.notifyUserUpdated({ ...other, avatarUrl: null });
        const updated = f.events
          .slice(before)
          .filter((event) => event.event === 'event:client:update');
        if (kind === 'history-author') {
          expect(updated).toHaveLength(1);
          const payload = updated[0].payload as {
            id: string;
            avatarUrl: string | null;
          };
          expect(payload.id).toBe(other.sub);
          expect(payload.avatarUrl).toContain(version);
        } else expect(updated).toHaveLength(0); // Existing getAllUserBoards deliberately has no role-only lookup.
        const pending = progress(socket, board.id);
        expect(await f.gateway.handleProgress(pending, socket)).toMatchObject({
          ok: true,
          needsSync: false,
          revision: pending.known.revision + (kind === 'role-only' ? 1 : 0),
        });
      },
    );

    it.each(['two-unrelated-avatars', 'removed-member'] as const)(
      'repairs %s committed while notification metadata awaits confirmation',
      async (kind) => {
        const { actor, board, socket } = await setup();
        const other = await f.user();
        await f.pool.query(
          'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
          [board.id, other.sub, 'readonly'],
        );
        const third = await f.user();
        await f.pool.query(
          'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
          [board.id, third.sub, 'readonly'],
        );
        await sync(socket, board.id);
        await avatar(actor.sub);
        const entered = gate();
        const resume = gate();
        const metadata = f.service.getUsersByBoard.bind(
          f.service,
        ) as typeof f.service.getUsersByBoard;
        const spy = jest
          .spyOn(f.service, 'getUsersByBoard')
          .mockImplementationOnce(async (...args) => {
            const value = await metadata(...args);
            entered.release();
            await resume.wait;
            return value;
          });
        const pending = f.gateway.notifyUserUpdated(actor);
        await entered.wait;
        try {
          if (kind === 'two-unrelated-avatars') {
            await avatar(other.sub);
            await avatar(third.sub);
          } else
            await f.pool.query(
              'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
              [board.id, other.sub],
            );
        } finally {
          resume.release();
        }
        await pending;
        spy.mockRestore();
        expect(
          await f.gateway.handleProgress(progress(socket, board.id), socket),
        ).toMatchObject({ ok: true, needsSync: true });
        expect((await sync(socket, board.id)).ok).toBe(true);
        expect(
          await f.gateway.handleProgress(progress(socket, board.id), socket),
        ).toMatchObject({ ok: true, needsSync: false });
      },
    );

    it.each(['rollback', 'unknown-commit'] as const)(
      'publishes no profile or clean baseline on %s',
      async (kind) => {
        const { actor, board, socket } = await setup();
        await avatar(actor.sub);
        const before = f.events.length;
        const transaction = f.boards.transaction.bind(
          f.boards,
        ) as typeof f.boards.transaction;
        const spy = jest
          .spyOn(f.boards, 'transaction')
          .mockImplementationOnce(async (operation) => {
            if (kind === 'rollback')
              return transaction(async (db) => {
                await operation(db);
                throw new Error('simulated rollback');
              });
            await transaction(operation);
            throw new Error('simulated unknown COMMIT confirmation');
          });
        await expect(f.gateway.notifyUserUpdated(actor)).rejects.toThrow(
          'simulated',
        );
        spy.mockRestore();
        expect(
          f.events
            .slice(before)
            .some((event) => event.event === 'event:client:update'),
        ).toBe(false);
        expect(
          await f.gateway.handleProgress(progress(socket, board.id), socket),
        ).toMatchObject({ ok: true, needsSync: true });
        expect((await sync(socket, board.id)).ok).toBe(true);
      },
    );

    it('waits for confirmed metadata COMMIT before profile publication or baseline advance', async () => {
      const { actor, board, socket } = await setup();
      await avatar(actor.sub);
      const before = f.events.length;
      const entered = gate();
      const resume = gate();
      const transaction = f.boards.transaction.bind(
        f.boards,
      ) as typeof f.boards.transaction;
      const spy = jest
        .spyOn(f.boards, 'transaction')
        .mockImplementationOnce(async (operation) => {
          const value = await transaction(operation);
          entered.release();
          await resume.wait;
          return value;
        });
      const pending = f.gateway.notifyUserUpdated(actor);
      await entered.wait;
      try {
        expect(
          f.events
            .slice(before)
            .some((event) => event.event === 'event:client:update'),
        ).toBe(false);
        expect(f.coordinator.needsSync(socket.id)).toBe(false);
      } finally {
        resume.release();
      }
      await pending;
      spy.mockRestore();
      expect(
        await f.gateway.handleProgress(progress(socket, board.id), socket),
      ).toMatchObject({ ok: true, needsSync: false });
    });

    it('forces repair on a publisher failure and allows a later fresh sync', async () => {
      const { actor, board, socket } = await setup();
      await avatar(actor.sub);
      const emit = jest.spyOn(socket, 'emit').mockImplementationOnce(() => {
        throw new Error('temporary publication failure');
      });
      await f.gateway.notifyUserUpdated(actor);
      emit.mockRestore();
      expect(
        await f.gateway.handleProgress(progress(socket, board.id), socket),
      ).toMatchObject({ ok: true, needsSync: true });
      expect((await sync(socket, board.id)).ok).toBe(true);
    });

    it('delivers current progress deltas to a clean sibling without clearing another subscription failure', async () => {
      const { actor, board, socket } = await setup();
      const siblingActor = await f.user();
      await f.pool.query(
        'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
        [board.id, siblingActor.sub, 'readonly'],
      );
      const sibling = f.socket(siblingActor, board.id);
      expect((await sync(sibling, board.id)).ok).toBe(true);
      expect((await sync(socket, board.id)).ok).toBe(true);
      const brokenPublisher = jest
        .spyOn(socket, 'emit')
        .mockImplementationOnce(() => {
          throw new Error('Isolated failed subscriber');
        });
      const first = await avatar(actor.sub);
      const before = progress(sibling, board.id);
      expect(await f.gateway.handleProgress(before, sibling)).toMatchObject({
        ok: true,
        needsSync: false,
        revision: before.known.revision + 1,
      });
      brokenPublisher.mockRestore();
      expect(f.coordinator.needsSync(socket.id)).toBe(true);
      expect(f.coordinator.needsSync(sibling.id)).toBe(false);
      expect(f.events).toContainEqual({
        boardId: board.id,
        socketId: sibling.id,
        event: 'event:client:update',
        payload: {
          id: actor.sub,
          name: actor.name,
          avatarUrl: avatarVersionUrl(actor.sub, first),
        },
      });
      const second = await avatar(actor.sub);
      await f.gateway.notifyUserUpdated(actor);
      expect(f.coordinator.needsSync(socket.id)).toBe(true);
      expect(f.coordinator.needsSync(sibling.id)).toBe(false);
      const received = jest.spyOn(socket, 'emit');
      expect(await sync(socket, board.id)).toMatchObject({ ok: true });
      expect(JSON.stringify(received.mock.calls)).toContain(
        avatarVersionUrl(actor.sub, second),
      );
      expect(f.coordinator.needsSync(socket.id)).toBe(false);
    });

    it('conservatively dirties a missing target and skips a disappeared board without stale publication', async () => {
      const { actor, socket } = await setup();
      const before = f.events.length;
      const metadata = jest
        .spyOn(f.service, 'getUsersByBoard')
        .mockResolvedValueOnce([]);
      await f.gateway.notifyUserUpdated(actor);
      metadata.mockRestore();
      expect(
        f.events
          .slice(before)
          .some((event) => event.event === 'event:client:update'),
      ).toBe(false);
      expect(f.coordinator.needsSync(socket.id)).toBe(true);
      const boards = jest
        .spyOn(f.boards, 'getAllUserBoards')
        .mockResolvedValueOnce([randomUUID()]);
      await expect(f.gateway.notifyUserUpdated(actor)).resolves.toBeUndefined();
      boards.mockRestore();
    });
  },
);
