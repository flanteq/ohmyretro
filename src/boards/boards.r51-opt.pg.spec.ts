import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { r1Describe, r1Fixture, gate } from '../../test/r1-fixture';
import { stub } from '../../test/test-types';
import { BoardSnapshotCache } from './board-snapshot-cache';
import { BoardSnapshotReadBudget } from './board-snapshot-read-budget';
import { RateLimiter } from '../auth/rate-limiter';

r1Describe(
  'R5.1 snapshot optimization: SQL barriers and current policy',
  () => {
    let f: Awaited<ReturnType<typeof r1Fixture>>;

    beforeEach(async () => {
      f = await r1Fixture();
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      await f?.close();
    });

    async function captureSql<T>(
      operation: () => Promise<T>,
      unknownCommit = false,
    ) {
      const db = await f.pool.connect();
      const query = db.query.bind(db) as PoolClient['query'];
      const release = db.release.bind(db) as PoolClient['release'];
      const commands: string[] = [];
      db.query = stub<PoolClient['query']>((...args: unknown[]) => {
        const input = args[0];
        commands.push(
          typeof input === 'string' ? input : (input as { text: string }).text,
        );
        const result: unknown = Reflect.apply(query, db, args);
        if (input === 'COMMIT' && unknownCommit)
          return Promise.resolve(result).then(() => {
            throw new Error('simulated lost COMMIT confirmation');
          });
        return result;
      });
      db.release = () => {};
      const connect = jest
        .spyOn(f.pool, 'connect')
        .mockImplementation(stub(() => Promise.resolve(db)));
      try {
        return { value: await operation(), commands };
      } finally {
        connect.mockRestore();
        db.query = query;
        db.release = release;
        db.release();
      }
    }

    const request = (socket: ReturnType<typeof f.socket>, boardId: string) => ({
      boardId,
      joinRequestId: socket.data.boardBinding!.joinRequestId,
      requestId: randomUUID(),
    });

    const progressRequest = (
      socket: ReturnType<typeof f.socket>,
      boardId: string,
    ) => {
      const cursor = f.coordinator.cursor(socket.id)!;
      return {
        ...request(socket, boardId),
        subscriptionId: cursor.subscriptionId,
        known: { epoch: cursor.epoch, revision: cursor.revision },
      };
    };

    const internals = () =>
      f.gateway as unknown as {
        snapshotCache: BoardSnapshotCache;
        snapshotReads: BoardSnapshotReadBudget;
        rates: RateLimiter;
      };

    function terminalSocket(socket: ReturnType<typeof f.socket>) {
      socket.disconnect = () => {
        socket.connected = false;
        f.gateway.handleDisconnect(socket);
        return socket;
      };
      return socket;
    }

    async function siblingSession(actor: Awaited<ReturnType<typeof f.user>>) {
      const issued = await f.sessions.transaction((db) =>
        f.sessions.issue(actor, db),
      );
      const identity = await f.sessions.authenticate(issued.token);
      if (!identity) throw new Error('sibling session not registered');
      return { ...actor, session: identity.session };
    }

    it('uses seven ordinary progress SQL statements while retaining session, board and member barriers', async () => {
      const actor = await f.user('google');
      const board = await f.board(actor);
      const socket = f.socket(actor, board.id);
      const { value, commands } = await captureSql(() =>
        f.gateway.handleProgress(progressRequest(socket, board.id), socket),
      );
      expect(value.ok).toBe(true);
      expect(commands).toHaveLength(7);
      expect(commands[0]).toBe('BEGIN');
      expect(commands.at(-1)).toBe('COMMIT');
      expect(
        commands.some(
          (sql) => sql.includes('auth_sessions') && sql.includes('FOR SHARE'),
        ),
      ).toBe(true);
      expect(
        commands.some(
          (sql) => sql.includes('FROM boards') && sql.includes('FOR UPDATE'),
        ),
      ).toBe(true);
      expect(commands.some((sql) => sql.includes('FROM board_members'))).toBe(
        true,
      );
      expect(
        commands.some((sql) => sql.includes('expires_at>clock_timestamp()')),
      ).toBe(true);
      expect(
        commands.some((sql) => sql.includes('LEFT JOIN board_timer')),
      ).toBe(false);
    });

    it('checks a guest board deadline in a separate SQL statement after locking the board', async () => {
      const actor = await f.user('guest');
      const board = await f.board(actor);
      const socket = f.socket(actor, board.id);
      const { value, commands } = await captureSql(() =>
        f.gateway.handleProgress(progressRequest(socket, board.id), socket),
      );
      expect(value.ok).toBe(true);
      const boardLock = commands.findIndex(
        (sql) => sql.includes('FROM boards') && sql.includes('FOR UPDATE'),
      );
      const deadline = commands.filter((sql) =>
        sql.includes('expires_at-clock_timestamp()'),
      );
      expect(boardLock).toBeGreaterThanOrEqual(0);
      expect(deadline).toHaveLength(1);
      expect(deadline[0]).toContain('FROM boards WHERE id=$1 AND is_guest');
      expect(commands[boardLock + 1]).toBe(deadline[0]);
    });

    it('uses thirteen ordinary sync statements and preserves mapped cards, likes and grouping', async () => {
      const actor = await f.user('google');
      const board = await f.board(actor);
      const card = await f.cards.createCard(actor, board.columns[0], 'parent');
      const child = await f.cards.createCard(actor, board.columns[0], 'child');
      await f.pool.query('UPDATE column_cards SET parent_id=$1 WHERE id=$2', [
        card.id,
        child.id,
      ]);
      await f.pool.query(
        'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
        [card.id, actor.sub],
      );
      await f.comments.createComment(actor, card.id, 'comment');
      const expected = await f.service.getBoardState(board.id);
      const socket = f.socket(actor, board.id);
      const emit = jest.spyOn(socket, 'emit');
      const { value, commands } = await captureSql(() =>
        f.gateway.handleSync(request(socket, board.id), socket),
      );
      expect(value.ok).toBe(true);
      expect(commands).toHaveLength(13);
      expect(
        commands.filter((sql) => sql.includes('LEFT JOIN board_timer')),
      ).toHaveLength(1);
      const state = emit.mock.calls.find(
        ([event]) => event === 'board:state',
      )?.[1] as Record<string, unknown>;
      expect(state).toBeDefined();
      for (const field of ['board', 'columns', 'cards', 'comments'] as const)
        expect(JSON.parse(JSON.stringify(state[field]))).toEqual(
          JSON.parse(JSON.stringify(expected[field])),
        );
      expect(state.userLikes).toBe('1');
      expect(
        (state.cards as { id: string; likes: string[] }[]).find(
          (c) => c.id === card.id,
        )?.likes,
      ).toEqual([actor.sub]);
      expect(JSON.stringify(state)).not.toContain('password_hash');
    });

    it.each(['progress', 'sync'] as const)(
      'rejects a protected-board nonmember on %s without using a cached public policy',
      async (kind) => {
        const owner = await f.user();
        const actor = await f.user();
        const board = await f.board(
          owner,
          'brainstorm',
          'isolated-test-password',
        );
        const socket = f.socket(actor, board.id);
        const emit = jest.spyOn(socket, 'emit');
        const result =
          kind === 'progress'
            ? await f.gateway.handleProgress(
                progressRequest(socket, board.id),
                socket,
              )
            : await f.gateway.handleSync(request(socket, board.id), socket);
        expect(result).toMatchObject({ ok: false, code: 'ACCESS_DENIED' });
        expect(emit.mock.calls.some(([event]) => event === 'board:state')).toBe(
          false,
        );
      },
    );

    it('rechecks protected membership after waiting in the board queue', async () => {
      const owner = await f.user();
      const actor = await f.user();
      const board = await f.board(
        owner,
        'brainstorm',
        'isolated-test-password',
      );
      await f.pool.query(
        'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
        [board.id, actor.sub, 'readonly'],
      );
      const socket = f.socket(actor, board.id);
      const entered = gate();
      const resume = gate();
      const held = f.coordinator.run(board.id, async () => {
        entered.release();
        await resume.wait;
      });
      await entered.wait;
      const pending = f.gateway.handleSync(request(socket, board.id), socket);
      try {
        await f.pool.query(
          'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
          [board.id, actor.sub],
        );
      } finally {
        resume.release();
      }
      await held;
      await expect(pending).resolves.toMatchObject({
        ok: false,
        code: 'ACCESS_DENIED',
      });
    });

    it('uses nine SQL statements on a warm sync, retaining fresh personal/profile/cursor data', async () => {
      const actor = await f.user('google');
      const other = await f.user();
      const board = await f.board(actor);
      const card = await f.cards.createCard(actor, board.columns[0], 'shared');
      await f.pool.query(
        'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
        [card.id, actor.sub],
      );
      const first = f.socket(actor, board.id);
      const second = f.socket(other, board.id);
      expect(
        (await f.gateway.handleSync(request(first, board.id), first)).ok,
      ).toBe(true);
      await f.pool.query('UPDATE users SET name=$1 WHERE id=$2', [
        'fresh actor name',
        actor.sub,
      ]);
      const emit = jest.spyOn(second, 'emit');
      const { value, commands } = await captureSql(() =>
        f.gateway.handleSync(request(second, board.id), second),
      );
      expect(value.ok).toBe(true);
      expect(commands).toHaveLength(9);
      expect(
        commands.some((sql) => sql.includes('LEFT JOIN board_timer')),
      ).toBe(false);
      const wire = emit.mock.calls.find(
        ([event]) => event === 'board:state',
      )![1] as {
        users: { id: string; name: string; status: string }[];
        userLikes: string;
        subscriptionId: string;
        cards: { likes: string[] }[];
      };
      expect(wire.userLikes).toBe('0');
      expect(wire.cards[0].likes).toEqual([actor.sub]);
      expect(wire.users.find((user) => user.id === actor.sub)?.name).toBe(
        'fresh actor name',
      );
      expect(wire.users.find((user) => user.id === other.sub)?.status).toBe(
        'online',
      );
      expect(wire.subscriptionId).not.toBe(
        f.coordinator.cursor(first.id)!.subscriptionId,
      );
      expect(internals().snapshotCache.counters).toMatchObject({
        hit: 1,
        installed: 1,
      });
    });

    it('does not install before the outer transaction confirmation returns', async () => {
      const actor = await f.user();
      const board = await f.board(actor);
      const socket = f.socket(actor, board.id);
      const committed = gate();
      const confirm = gate();
      const transaction = f.boards.transaction.bind(
        f.boards,
      ) as typeof f.boards.transaction;
      const spy = jest
        .spyOn(f.boards, 'transaction')
        .mockImplementation(async (operation) => {
          const value = await transaction(operation);
          committed.release();
          await confirm.wait;
          return value;
        });
      const pending = f.gateway.handleSync(request(socket, board.id), socket);
      await committed.wait;
      try {
        expect(internals().snapshotCache.usage.entries).toBe(0);
        expect(internals().snapshotCache.usage.producers).toBe(1);
      } finally {
        confirm.release();
      }
      expect((await pending).ok).toBe(true);
      spy.mockRestore();
      expect(internals().snapshotCache.usage).toMatchObject({
        entries: 1,
        producers: 0,
      });
    });

    it.each(['rollback', 'unknown'] as const)(
      'discards staged data after %s and allows a new uncached read',
      async (failure) => {
        const actor = await f.user('google');
        const board = await f.board(actor);
        const socket = f.socket(actor, board.id);
        const final =
          failure === 'rollback'
            ? jest
                .spyOn(f.sessions, 'final')
                .mockRejectedValueOnce(new Error('AUTH_EXPIRED'))
            : undefined;
        const { value } = await captureSql(
          () => f.gateway.handleSync(request(socket, board.id), socket),
          failure === 'unknown',
        );
        expect(value.ok).toBe(false);
        final?.mockRestore();
        expect(internals().snapshotCache.usage).toEqual({
          entries: 0,
          bytes: 0,
          producers: 0,
        });
        expect(internals().snapshotReads.pendingSockets).toBe(0);
        const next = await captureSql(() =>
          f.gateway.handleSync(request(socket, board.id), socket),
        );
        expect(next.value.ok).toBe(true);
        expect(next.commands).toHaveLength(13);
      },
    );

    it('refreshes after a real durable writer revision and rejects a warmed protected-board revoked member', async () => {
      const owner = await f.user();
      const actor = await f.user();
      const board = await f.board(
        owner,
        'brainstorm',
        'isolated-test-password',
      );
      await f.pool.query(
        'INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,$3)',
        [board.id, actor.sub, 'participant'],
      );
      const member = f.socket(actor, board.id);
      const ownerSocket = f.socket(owner, board.id);
      await f.gateway.handleSync(request(member, board.id), member);
      const created = await f.gateway.handleNewCard(
        { boardId: board.id, columnId: board.columns[0], text: 'committed' },
        ownerSocket,
      );
      expect(created.ok).toBe(true);
      const emit = jest.spyOn(member, 'emit');
      expect(
        (await f.gateway.handleSync(request(member, board.id), member)).ok,
      ).toBe(true);
      const wire = emit.mock.calls.find(
        ([event]) => event === 'board:state',
      )![1] as { cards: { text: string }[] };
      expect(wire.cards.some((card) => card.text === 'committed')).toBe(true);
      await f.pool.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [board.id, actor.sub],
      );
      expect(
        await f.gateway.handleSync(request(member, board.id), member),
      ).toMatchObject({ ok: false, code: 'ACCESS_DENIED' });
    });

    it('bounds queued reads without changing subscription, then permits continuation after completion', async () => {
      const actor = await f.user();
      const board = await f.board(actor);
      const socket = f.socket(actor, board.id);
      const entered = gate();
      const resume = gate();
      const held = f.coordinator.run(board.id, async () => {
        entered.release();
        await resume.wait;
      });
      await entered.wait;
      const cursor = f.coordinator.cursor(socket.id);
      const first = f.gateway.handleSync(request(socket, board.id), socket);
      const second = f.gateway.handleProgress(
        progressRequest(socket, board.id),
        socket,
      );
      try {
        const deniedRequest = request(socket, board.id);
        expect(await f.gateway.handleSync(deniedRequest, socket)).toMatchObject(
          {
            ok: false,
            code: 'RATE_LIMITED',
            retryAfterMs: 1000,
            ...deniedRequest,
          },
        );
        expect(f.coordinator.cursor(socket.id)).toEqual(cursor);
        expect(internals().snapshotReads.pendingSockets).toBe(1);
        const writes = Array.from({ length: 30 }, () =>
          internals().rates.admit(actor.sub, board.id),
        );
        expect(() => internals().rates.admit(actor.sub, board.id)).toThrow(
          'RATE_LIMITED',
        );
        writes.forEach((release) => release());
      } finally {
        resume.release();
      }
      await held;
      expect((await first).ok).toBe(true);
      expect((await second).ok).toBe(true);
      expect(internals().snapshotReads.pendingSockets).toBe(0);
      expect(
        (await f.gateway.handleSync(request(socket, board.id), socket)).ok,
      ).toBe(true);
    });

    it('uses bounded ordinary SQL fallback when both clone producers are occupied', async () => {
      const actor = await f.user('google');
      const board = await f.board(actor);
      const socket = f.socket(actor, board.id);
      const cache = internals().snapshotCache;
      const first = cache.tryProducer('other-board-1', '0')!;
      const second = cache.tryProducer('other-board-2', '0')!;
      try {
        const result = await captureSql(() =>
          f.gateway.handleSync(request(socket, board.id), socket),
        );
        expect(result.value.ok).toBe(true);
        expect(result.commands).toHaveLength(13);
        expect(cache.counters.producerSkipped).toBe(1);
        expect(cache.usage.entries).toBe(0);
        expect(internals().snapshotReads.pendingSockets).toBe(0);
      } finally {
        cache.release(first);
        cache.release(second);
      }
      expect(
        (await f.gateway.handleSync(request(socket, board.id), socket)).ok,
      ).toBe(true);
      expect(cache.usage).toMatchObject({ entries: 1, producers: 0 });
    });

    it('does not release queued read charges on disconnect before handlers actually finish', async () => {
      const actor = await f.user();
      const board = await f.board(actor);
      const socket = f.socket(actor, board.id);
      const entered = gate();
      const resume = gate();
      const held = f.coordinator.run(board.id, async () => {
        entered.release();
        await resume.wait;
      });
      await entered.wait;
      const accepted = gate();
      const budget = internals().snapshotReads;
      const acquire = budget.acquire.bind(
        budget,
      ) as BoardSnapshotReadBudget['acquire'];
      let acquired = 0;
      jest.spyOn(budget, 'acquire').mockImplementation((...args) => {
        const release = acquire(...args);
        if (++acquired === 2) accepted.release();
        return release;
      });
      const first = f.gateway.handleSync(request(socket, board.id), socket);
      const second = f.gateway.handleProgress(
        progressRequest(socket, board.id),
        socket,
      );
      await accepted.wait;
      f.gateway.handleDisconnect(socket);
      try {
        expect(internals().snapshotReads.pendingSockets).toBe(1);
        const writes = Array.from({ length: 30 }, () =>
          internals().rates.admit(actor.sub, board.id),
        );
        expect(() => internals().rates.admit(actor.sub, board.id)).toThrow(
          'RATE_LIMITED',
        );
        writes.forEach((release) => release());
      } finally {
        resume.release();
      }
      await held;
      expect((await first).ok).toBe(false);
      expect((await second).ok).toBe(false);
      expect(internals().snapshotReads.pendingSockets).toBe(0);
      const writes = Array.from({ length: 32 }, () =>
        internals().rates.admit(actor.sub, board.id),
      );
      writes.forEach((release) => release());
    });

    it('keeps own/foreign edit identity and remaining TTL fresh on cache hits without renewing the lease', async () => {
      const actor = await f.user();
      const other = await f.user();
      const board = await f.board(actor);
      const card = await f.cards.createCard(actor, board.columns[0], 'draft');
      const socket = f.socket(actor, board.id);
      const foreign = f.socket(other, board.id);
      const started = await f.gateway.handleEditStart(
        { boardId: board.id, cardId: card.id },
        socket,
      );
      if (!started.ok || !started.edit) throw new Error('edit not acquired');
      await f.gateway.handleSync(request(socket, board.id), socket);
      const before = f.coordinator.edits.assertOwner(
        board.id,
        card.id,
        started.edit.editId,
        socket.id,
      );
      const expiresAt = before.expiresAt;
      const ownEmit = jest.spyOn(socket, 'emit');
      const foreignEmit = jest.spyOn(foreign, 'emit');
      await f.gateway.handleSync(request(socket, board.id), socket);
      await f.gateway.handleSync(request(foreign, board.id), foreign);
      const ownWire = ownEmit.mock.calls.find(
        ([event]) => event === 'board:state',
      )![1] as { ownEdit: { editId: string; cardId: string } };
      const foreignWire = foreignEmit.mock.calls.find(
        ([event]) => event === 'board:state',
      )![1] as { ownEdit: unknown; edits: { editId: string }[] };
      expect(ownWire.ownEdit).toEqual({
        cardId: card.id,
        editId: started.edit.editId,
      });
      expect(foreignWire.ownEdit).toBeNull();
      expect(foreignWire.edits[0].editId).toBe(started.edit.editId);
      const after = f.coordinator.edits.assertOwner(
        board.id,
        card.id,
        started.edit.editId,
        socket.id,
      );
      expect(after.socketId).toBe(socket.id);
      expect(after.expiresAt).toBe(expiresAt);
      expect(internals().snapshotCache.counters.hit).toBe(2);
    });

    it.each(['sync', 'progress'] as const)(
      'rejects queued %s after real session revocation without state or a pending-budget leak',
      async (kind) => {
        const actor = await f.user();
        const sibling = await siblingSession(actor);
        const other = await f.user();
        const board = await f.board(actor);
        const socket = terminalSocket(f.socket(actor, board.id));
        const siblingSocket = f.socket(sibling, board.id);
        const otherSocket = f.socket(other, board.id);
        expect(
          (await f.gateway.handleSync(request(socket, board.id), socket)).ok,
        ).toBe(true);
        const emit = jest.spyOn(socket, 'emit');
        const entered = gate();
        const resume = gate();
        const accepted = gate();
        const budget = internals().snapshotReads;
        const acquire = budget.acquire.bind(
          budget,
        ) as BoardSnapshotReadBudget['acquire'];
        const acquireSpy = jest
          .spyOn(budget, 'acquire')
          .mockImplementation((...args) => {
            const release = acquire(...args);
            accepted.release();
            return release;
          });
        const held = f.coordinator.run(board.id, async () => {
          entered.release();
          await resume.wait;
        });
        await entered.wait;
        const pending =
          kind === 'sync'
            ? f.gateway.handleSync(request(socket, board.id), socket)
            : f.gateway.handleProgress(
                progressRequest(socket, board.id),
                socket,
              );
        await accepted.wait;
        try {
          await f.sessions.revoke(actor.session!);
          expect(socket.data.user).toBeUndefined();
          expect(budget.pendingSockets).toBe(1);
        } finally {
          resume.release();
        }
        await held;
        await expect(pending).resolves.toMatchObject({
          ok: false,
          code: 'AUTH_UNAUTHORIZED',
        });
        acquireSpy.mockRestore();
        expect(emit.mock.calls.some(([event]) => event === 'board:state')).toBe(
          false,
        );
        expect(budget.pendingSockets).toBe(0);
        const writes = Array.from({ length: 32 }, () =>
          internals().rates.admit(actor.sub, board.id),
        );
        writes.forEach((release) => release());
        expect(
          (
            await f.gateway.handleSync(
              request(siblingSocket, board.id),
              siblingSocket,
            )
          ).ok,
        ).toBe(true);
        expect(
          (
            await f.gateway.handleProgress(
              progressRequest(otherSocket, board.id),
              otherSocket,
            )
          ).ok,
        ).toBe(true);
        expect(
          (
            await f.gateway.handleSync(
              request(otherSocket, board.id),
              otherSocket,
            )
          ).ok,
        ).toBe(true);
      },
    );

    it.each(['cold-sync', 'warm-sync', 'progress', 'join'] as const)(
      'rejects terminal logout during %s metadata await using the original validated principal',
      async (kind) => {
        const actor = await f.user();
        const sibling = await siblingSession(actor);
        const board = await f.board(actor);
        const socket = terminalSocket(f.socket(actor, board.id));
        const siblingSocket = f.socket(sibling, board.id);
        socket.join = () => Promise.resolve();
        if (kind === 'warm-sync')
          expect(
            (await f.gateway.handleSync(request(socket, board.id), socket)).ok,
          ).toBe(true);
        const emit = jest.spyOn(socket, 'emit');
        const metadata = f.service.getUsersByBoard.bind(
          f.service,
        ) as typeof f.service.getUsersByBoard;
        const entered = gate();
        const resume = gate();
        const spy = jest
          .spyOn(f.service, 'getUsersByBoard')
          .mockImplementationOnce(async (...args) => {
            const value = await metadata(...args); // Real SQL, under the read session SHARE lock.
            entered.release();
            await resume.wait;
            return value;
          });
        const pending =
          kind === 'progress'
            ? f.gateway.handleProgress(
                progressRequest(socket, board.id),
                socket,
              )
            : kind === 'join'
              ? f.gateway.handleJoinBoard(
                  {
                    boardId: board.id,
                    joinRequestId: randomUUID(),
                    requestId: randomUUID(),
                    admissionId: randomUUID(),
                    boardProtocol: 'anonymous-v3' as const,
                    admissionMode: 'enter',
                  },
                  socket,
                )
              : f.gateway.handleSync(request(socket, board.id), socket);
        await entered.wait;
        // SQL revoke may wait for SHARE. Exercise the immediate terminal-memory /
        // transport path separately, release the read, THEN await revoke completion.
        const revoked = f.sessions.revoke(actor.session!);
        try {
          f.gateway.disconnectSession(actor.sub, actor.session!.id, 'logout');
          expect(socket.data.user).toBeUndefined();
        } finally {
          resume.release();
        }
        const result = await pending;
        await revoked;
        spy.mockRestore();
        expect(result).toMatchObject({ ok: false, code: 'AUTH_UNAUTHORIZED' });
        expect(emit.mock.calls.some(([event]) => event === 'board:state')).toBe(
          false,
        );
        expect(internals().snapshotReads.pendingSockets).toBe(0);
        expect(internals().snapshotCache.usage.producers).toBe(0);
        if (kind === 'cold-sync' || kind === 'join')
          expect(internals().snapshotCache.usage.entries).toBe(0);
        expect(
          (
            await f.gateway.handleSync(
              request(siblingSocket, board.id),
              siblingSocket,
            )
          ).ok,
        ).toBe(true);
      },
    );
  },
);
