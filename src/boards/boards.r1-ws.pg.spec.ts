import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { registeredToken } from '../../test/auth-fixture';
import { AuthContextMiddleware } from '../auth/auth.middleware';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { RateLimiter } from '../auth/rate-limiter';
import cookieParser from 'cookie-parser';
import type { INestApplication } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.context';
import { gatewayInternals, editInternals } from '../../test/test-types';
import type {
  TestCommandAck,
  TestEvents,
  TestFrame,
} from '../../test/wire-types';
import { Global, Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { io, Socket } from 'socket.io-client';
import { BoardsModule } from './boards.module';
import { BoardsGateway } from './boards.gateway';
import { BoardsService } from './boards.service';
import { BoardCoordinator } from './board-coordinator';
import { TimerScheduler } from '../timer/timer.scheduler';
import {
  r1Describe,
  r1Fixture,
  gate,
  commandIntent,
} from '../../test/r1-fixture';

r1Describe('R1 real Socket.IO and HTTP serialization', () => {
  let f: Awaited<ReturnType<typeof r1Fixture>>;
  let app: INestApplication;
  let gateway: BoardsGateway;
  let base: string;
  let owner: AuthUser;
  let board: { id: string; columns: string[] };
  let clients: Socket[] = [];
  const bindings = new Map<Socket, string>();
  const token = registeredToken;
  async function waitFor(check: () => Promise<boolean> | boolean) {
    const deadline = Date.now() + 5000;
    while (!(await check())) {
      if (Date.now() > deadline)
        throw new Error('R1 network barrier timed out');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  function event<K extends keyof TestEvents>(
    socket: Socket,
    name: K,
  ): Promise<TestEvents[K]> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(String(name), done);
        reject(new Error(`Missing ${name}`));
      }, 5000);
      function done(data: unknown) {
        clearTimeout(timer);
        resolve(data as TestEvents[K]);
      }
      if (name === 'connect' || name === 'board:state')
        socket.once(String(name), done);
      else {
        const batch = (frame: TestFrame) => {
          const change = frame.changes.find((change) => change.event === name);
          if (change) {
            socket.off('board:event', batch);
            done(change.payload);
          }
        };
        socket.on('board:event', batch);
      }
    });
  }
  async function connect(actor: AuthUser, id = board.id) {
    const socket = io(base, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      transports: ['websocket'],
      auth: { sessionId: actor.session!.id },
      extraHeaders: {
        Cookie: `token=${token(actor)}`,
        'X-Session-Id': actor.session!.id,
        Origin: 'http://localhost:3000',
      },
    });
    clients.push(socket);
    const ready = event(socket, 'connect');
    socket.connect();
    await ready;
    const snapshot = event(socket, 'board:state');
    const joinRequestId = randomUUID();
    bindings.set(socket, joinRequestId);
    socket.emit('board:join', {
      admissionId: randomUUID(),
      boardProtocol: 'anonymous-v3' as const,
      admissionMode: 'enter',
      boardId: id,
      joinRequestId,
      requestId: randomUUID(),
    });
    await snapshot;
    return socket;
  }
  function command(
    socket: Socket,
    name: string,
    data: Record<string, unknown>,
  ): Promise<TestCommandAck> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        socket.off('exception', failed);
      };
      const failed = (error: { message: string }) => {
        cleanup();
        reject(new Error(error.message));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('R1 command timed out'));
      }, 6000);
      socket.once('exception', failed);
      socket.emit(
        name,
        {
          boardId: board.id,
          joinRequestId: bindings.get(socket),
          ...commandIntent(),
          ...data,
        },
        (result: TestCommandAck) => {
          cleanup();
          if (!result?.ok)
            reject(new Error(result?.message || 'Missing acknowledgement'));
          else resolve(result);
        },
      );
    });
  }
  async function http(
    actor: AuthUser,
    path: string,
    body?: Record<string, unknown>,
    method = 'POST',
  ) {
    const response = await fetch(`${base}/api/boards/${path}`, {
      method,
      headers: {
        Cookie: `token=${token(actor)}`,
        'X-Session-Id': actor.session!.id,
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...commandIntent(), ...body }),
    });
    return {
      status: response.status,
      body: (await response.json()) as unknown,
    };
  }
  async function hold() {
    const db = await f.pool.connect();
    await db.query<Record<string, unknown>>('BEGIN');
    await db.query<{ id: string }>(
      'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
      [board.id],
    );
    return db;
  }
  async function waiting() {
    await waitFor(
      async () =>
        Number(
          (
            await f.observer.query<{ n: string }>(
              "SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'",
            )
          ).rows[0].n,
        ) > 0,
    );
  }
  beforeAll(async () => {
    f = await r1Fixture();
    @Global()
    @Module({
      providers: [{ provide: 'PG_POOL', useValue: f.pool }],
      exports: ['PG_POOL'],
    })
    class TestDatabaseModule {}
    const module = await Test.createTestingModule({
      imports: [
        AppConfigModule.register(testConfig()),
        TestDatabaseModule,
        BoardsModule,
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(cookieParser());
    const middleware = new AuthContextMiddleware(
      app.get(SessionService),
      app.get(SecuritySettings),
      app.get(RateLimiter),
    );
    app.use(middleware.use.bind(middleware));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    gateway = app.get(BoardsGateway);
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
  });
  afterEach(async () => {
    clients.forEach((socket) => socket.disconnect());
    clients = [];
    await waitFor(() => gateway.server.sockets.sockets.size === 0);
    for (const entry of gatewayInternals(gateway).boardClients.values())
      if (entry.disconnectTimer) clearTimeout(entry.disconnectTimer);
    gatewayInternals(gateway).boardClients.clear();
    gatewayInternals(gateway).socketToUser.clear();
    app.get<BoardCoordinator>(BoardCoordinator).edits.destroy();
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });

  it('broadcasts committed stack payloads and keeps grouped-child comments forbidden', async () => {
    const parent = await f.cards.createCard(owner, board.columns[0], 'parent');
    const child = await f.cards.createCard(owner, board.columns[0], 'child');
    const one = await connect(owner);
    const two = await connect(await f.user());
    const grouped = event(two, 'event:card:group');
    await command(one, 'card:group', {
      cardId: child.id,
      toCard: parent.id,
      fromColumn: board.columns[0],
      toColumn: board.columns[0],
    });
    const payload = await grouped;
    expect(Number(payload.extraData.toParent.children)).toBe(1);
    expect((await f.cards.getCardById(board.id, child.id)).parent).toBe(
      parent.id,
    );
    await expect(
      command(one, 'comment:create', { cardId: child.id, text: 'not allowed' }),
    ).rejects.toThrow('COMMENT_CHILD_CARD');
    const comment = event(two, 'event:comment:create');
    await command(one, 'comment:create', {
      cardId: parent.id,
      text: 'Allowed',
    });
    expect((await comment).comment.text).toBe('Allowed');
    const moved = event(two, 'event:card:move');
    await command(one, 'card:move', {
      cardId: child.id,
      fromColumn: board.columns[0],
      toColumn: board.columns[1],
      beforeCard: '',
    });
    expect(Number((await moved).extraData.fromParent.children)).toBe(0);
    const deleted = event(two, 'event:card:delete');
    await command(one, 'card:delete', { cardId: parent.id });
    expect((await deleted).card.id).toBe(parent.id);
    expect((await f.cards.getCardById(board.id, child.id)).column).toBe(
      board.columns[1],
    );
  });

  it.each(['upper-first', 'lower-first'])(
    'keeps one SQL-card lease across UUID aliases: %s',
    async (direction) => {
      const card = await f.cards.createCard(owner, board.columns[0], 'before');
      const lower = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
      await f.pool.query('UPDATE column_cards SET id=$1 WHERE id=$2', [
        lower,
        card.id,
      ]);
      const upper = lower.toUpperCase();
      const first = direction === 'upper-first' ? upper : lower;
      const alias = direction === 'upper-first' ? lower : upper;
      const mod = await f.user();
      await f.boards.roleSet(board.id, mod.sub, 'moderator', 'public');
      const editor = await connect(owner),
        other = await connect(mod);
      const start = await command(editor, 'card:edit:start', { cardId: first });
      expect(start.edit).toMatchObject({ cardId: lower });
      await expect(
        command(other, 'card:edit:start', { cardId: alias }),
      ).rejects.toThrow('CARD_EDIT_LOCKED');
      const snapshot = event(editor, 'board:state');
      await command(editor, 'board:sync', { requestId: randomUUID() });
      expect(await snapshot).toMatchObject({
        edits: [{ cardId: lower, editId: start.edit!.editId }],
      });
      expect(app.get(BoardCoordinator).edits.snapshot(board.id)).toHaveLength(
        1,
      );
      await expect(
        command(editor, 'card:edit:heartbeat', {
          cardId: alias,
          editId: start.edit!.editId,
        }),
      ).resolves.toMatchObject({ ok: true });
      const save = {
        ...commandIntent(),
        cardId: alias,
        editId: start.edit!.editId,
        text: 'saved through alias',
      };
      expect(await command(editor, 'card:edit:save', save)).toMatchObject({
        ok: true,
      });
      expect(await command(editor, 'card:edit:save', save)).toMatchObject({
        ok: true,
        replayed: true,
      });
      await expect(
        command(editor, 'card:edit:save', { ...save, cardId: first }),
      ).rejects.toThrow('COMMAND_ID_REUSED');
      expect((await f.cards.getCardById(board.id, lower)).text).toBe(
        'saved through alias',
      );
      expect(app.get(BoardCoordinator).edits.snapshot(board.id)).toEqual([]);
      const next = await command(editor, 'card:edit:start', { cardId: alias });
      const leases = app.get(BoardCoordinator).edits;
      const current = leases.assertOwner(
        board.id,
        first,
        next.edit!.editId,
        editor.id!,
      );
      const expiry = current.expiresAt;
      await command(other, 'card:edit:cancel', {
        cardId: first,
        editId: next.edit!.editId,
      });
      await command(editor, 'card:edit:cancel', {
        cardId: first,
        editId: start.edit!.editId,
      });
      expect(
        leases.assertOwner(board.id, alias, next.edit!.editId, editor.id!)
          .expiresAt,
      ).toBe(expiry);
      await command(editor, 'card:edit:cancel', {
        cardId: first,
        editId: next.edit!.editId,
      });
      expect(leases.snapshot(board.id)).toEqual([]);
    },
  );

  it('enforces parent/child family locks for both card UUID spellings', async () => {
    const parent = await f.cards.createCard(owner, board.columns[0], 'parent');
    const child = await f.cards.createCard(owner, board.columns[0], 'child');
    const mod = await f.user();
    await f.boards.roleSet(board.id, mod.sub, 'moderator', 'public');
    const editor = await connect(owner),
      other = await connect(mod);
    await command(editor, 'card:group', {
      cardId: child.id,
      toCard: parent.id,
      fromColumn: board.columns[0],
      toColumn: board.columns[0],
    });
    const editing = await command(editor, 'card:edit:start', {
      cardId: child.id.toUpperCase(),
    });
    await expect(
      command(other, 'card:edit:start', { cardId: parent.id }),
    ).rejects.toThrow('CARD_EDIT_LOCKED');
    await expect(
      command(other, 'card:delete', { cardId: parent.id.toUpperCase() }),
    ).rejects.toThrow('CARD_EDIT_LOCKED');
    await command(editor, 'card:edit:cancel', {
      cardId: child.id,
      editId: editing.edit!.editId,
    });
    const editingParent = await command(other, 'card:edit:start', {
      cardId: parent.id.toUpperCase(),
    });
    await expect(
      command(editor, 'card:edit:start', { cardId: child.id }),
    ).rejects.toThrow('CARD_EDIT_LOCKED');
    expect(app.get(BoardCoordinator).edits.snapshot(board.id)).toEqual([
      expect.objectContaining({
        cardId: parent.id,
        editId: editingParent.edit!.editId,
      }),
    ]);
    await command(other, 'card:edit:cancel', {
      cardId: parent.id,
      editId: editingParent.edit!.editId,
    });
    expect(app.get(BoardCoordinator).edits.snapshot(board.id)).toEqual([]);
  });

  it('rolls back an aliased SAVE without mutation events and retains its exact socket/edit lease', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'before');
    const observer = await connect(await f.user()),
      editor = await connect(owner);
    const editing = await command(editor, 'card:edit:start', {
      cardId: card.id.toUpperCase(),
    });
    const changes: TestFrame['changes'] = [];
    observer.on('board:event', (frame: TestFrame) =>
      changes.push(...frame.changes),
    );
    await f.pool.query(
      `CREATE FUNCTION r51_alias_save_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'R51_ALIAS_SAVE_FAILURE'; END $$; CREATE TRIGGER r51_alias_save_failure BEFORE UPDATE ON column_cards FOR EACH ROW EXECUTE FUNCTION r51_alias_save_failure()`,
    );
    try {
      await expect(
        command(editor, 'card:edit:save', {
          cardId: card.id,
          editId: editing.edit!.editId,
          text: 'must roll back',
        }),
      ).rejects.toThrow('SERVER_ERROR');
      expect((await f.cards.getCardById(board.id, card.id)).text).toBe(
        'before',
      );
      expect(changes).toEqual([]);
      const leases = app.get(BoardCoordinator).edits;
      expect(
        leases.assertOwner(
          board.id,
          card.id.toUpperCase(),
          editing.edit!.editId,
          editor.id!,
        ),
      ).toMatchObject({
        cardId: card.id,
        editId: editing.edit!.editId,
        socketId: editor.id,
      });
      expect(leases.snapshot(board.id)).toHaveLength(1);
      await command(editor, 'card:edit:cancel', {
        cardId: card.id.toUpperCase(),
        editId: editing.edit!.editId,
      });
      expect(leases.snapshot(board.id)).toEqual([]);
    } finally {
      await f.pool.query('DROP FUNCTION r51_alias_save_failure() CASCADE');
    }
  });

  it.each(['write-first', 'close-first'])(
    'orders HTTP close against a WS write: %s',
    async (order) => {
      const actor = await f.user();
      const socket = await connect(actor);
      const ownerSocket = await connect(owner);
      const observed: string[] = [];
      ownerSocket.on('board:event', (frame: TestFrame) => {
        for (const change of frame.changes) {
          if (change.event === 'event:card:create') observed.push('create');
          if (change.event === 'state:board:phase') observed.push('phase');
        }
      });
      const db = await hold();
      let creating!: Promise<TestCommandAck>;
      let closing!: ReturnType<typeof http>;
      try {
        if (order === 'write-first') {
          creating = command(socket, 'card:create', {
            columnId: board.columns[0],
            text: 'race',
          });
          void creating.catch(() => {});
          await waiting();
          closing = http(owner, `${board.id}/close`);
        } else {
          closing = http(owner, `${board.id}/close`);
          await waiting();
          creating = command(socket, 'card:create', {
            columnId: board.columns[0],
            text: 'race',
          });
          void creating.catch(() => {});
        }
      } finally {
        await db.query<Record<string, unknown>>('COMMIT');
        db.release();
      }
      expect((await closing).status).toBe(201);
      if (order === 'write-first') {
        await expect(creating).resolves.toMatchObject({ ok: true });
        await waitFor(() => observed.length === 2);
        expect(observed).toEqual(['create', 'phase']);
      } else {
        await expect(creating).rejects.toThrow('ACTION_NOT_ALLOWED_IN_PHASE');
        expect(await f.cards.getCardsByBoard(board.id)).toHaveLength(0);
      }
    },
    20000,
  );

  it('orders automatic expiry and timer/HTTP commands without restarting the next phase', async () => {
    const socket = await connect(owner);
    await command(socket, 'timer:start', { minutes: 1 });
    await f.pool.query<Record<string, unknown>>(
      "UPDATE board_timer SET started_at=now()-INTERVAL '2 minutes' WHERE board_id=$1",
      [board.id],
    );
    const coordinator = app.get<BoardCoordinator>(BoardCoordinator);
    const barrier = gate();
    const holding = coordinator.run(board.id, () => barrier.wait);
    const tail = editInternals(coordinator.edits).queues.get(board.id);
    let advance!: Promise<void>;
    let creating!: Promise<TestCommandAck>;
    try {
      advance = app.get<TimerScheduler>(TimerScheduler).advanceExpiredTimers();
      await waitFor(
        () => editInternals(coordinator.edits).queues.get(board.id) !== tail,
      );
      creating = command(socket, 'card:create', {
        columnId: board.columns[0],
        text: 'late',
      });
      void creating.catch(() => {});
    } finally {
      barrier.release();
      await holding;
    }
    await advance;
    await expect(creating).rejects.toThrow('ACTION_NOT_ALLOWED_IN_PHASE');
    expect((await f.service.getBoardById(board.id))!.phase).toBe('voting');
    expect((await f.timers.get(board.id)).is_running).toBe(false);
    await Promise.all([
      command(socket, 'timer:start', { minutes: 2 }).catch(() => {}),
      http(owner, `${board.id}/close`),
    ]);
    expect((await f.service.getBoardById(board.id))!.phase).toBe('closed');
    expect((await f.timers.get(board.id)).is_running).toBe(false);
  }, 20000);

  it('revalidates socket disconnection after waiting and reconnects without a late write', async () => {
    const actor = await f.user();
    const socket = await connect(actor);
    const observer = await connect(owner);
    let created = 0;
    observer.on('board:event', (frame: TestFrame) => {
      created += frame.changes.filter(
        (change) => change.event === 'event:card:create',
      ).length;
    });
    const db = await hold();
    try {
      socket.emit('card:create', {
        boardId: board.id,
        joinRequestId: bindings.get(socket),
        ...commandIntent(),
        columnId: board.columns[0],
        text: 'late',
      });
      await waiting();
      const id = socket.id!;
      socket.disconnect();
      await waitFor(() => !gateway.server.sockets.sockets.has(id));
    } finally {
      await db.query<Record<string, unknown>>('COMMIT');
      db.release();
    }
    await app
      .get<BoardCoordinator>(BoardCoordinator)
      .run(board.id, () => Promise.resolve());
    expect(await f.cards.getCardsByBoard(board.id)).toHaveLength(0);
    expect(created).toBe(0);
    await connect(actor);
  }, 20000);

  it('shares protected password-role changes with selective own/foreign lease revocation', async () => {
    const mod = await f.user();
    board = await f.board(owner, 'brainstorm', 'fixture-password');
    await f.boards.roleSet(board.id, mod.sub, 'moderator', 'protected');
    const own = await f.cards.createCard(mod, board.columns[0], 'own');
    const foreign = await f.cards.createCard(
      owner,
      board.columns[0],
      'foreign',
    );
    const socket = await connect(mod);
    const editor = await command(socket, 'card:edit:start', {
      cardId: own.id.toUpperCase(),
    });
    const locks = app.get(BoardCoordinator).edits;
    const ownExpiry = locks.assertOwner(
      board.id,
      own.id,
      editor.edit!.editId,
      socket.id!,
    ).expiresAt;
    const demotion = event(socket, 'event:role:set');
    expect(
      (
        await http(mod, 'auth', {
          boardId: board.id,
          password: 'fixture-password',
        })
      ).status,
    ).toBe(201);
    await demotion;
    expect(
      locks.assertOwner(
        board.id,
        own.id.toUpperCase(),
        editor.edit!.editId,
        socket.id!,
      ),
    ).toMatchObject({
      editId: editor.edit!.editId,
      socketId: socket.id,
      expiresAt: ownExpiry,
    });
    await expect(
      command(socket, 'card:edit:save', {
        cardId: own.id,
        editId: editor.edit!.editId,
        text: 'saved own',
      }),
    ).resolves.toMatchObject({ ok: true });
    const ownerSocket = await connect(owner);
    await command(ownerSocket, 'role:set', {
      userId: mod.sub,
      role: 'moderator',
    });
    const editing = await command(socket, 'card:edit:start', {
      cardId: foreign.id.toUpperCase(),
    });
    const foreignLease = locks.assertOwner(
      board.id,
      foreign.id,
      editing.edit!.editId,
      socket.id!,
    );
    const foreignExpiry = foreignLease.expiresAt;
    const release = event(socket, 'event:card:editing');
    expect(
      (
        await http(mod, 'auth', {
          boardId: board.id,
          password: 'fixture-password',
        })
      ).status,
    ).toBe(201);
    expect(await release).toMatchObject({
      cardId: foreign.id,
      editId: editing.edit!.editId,
      released: true,
    });
    expect(foreignLease.expiresAt).toBe(foreignExpiry);
    expect(() =>
      locks.assertOwner(
        board.id,
        foreign.id.toUpperCase(),
        editing.edit!.editId,
        socket.id!,
      ),
    ).toThrow('CARD_EDIT_EXPIRED');
    await expect(
      command(socket, 'card:edit:save', {
        cardId: foreign.id,
        editId: editing.edit!.editId,
        text: 'forbidden',
      }),
    ).rejects.toThrow();
    expect((await f.cards.getCardById(board.id, foreign.id)).text).toBe(
      'foreign',
    );
  }, 20000);

  it('publishes background close/delete only after commit and releases active leases', async () => {
    const item = await f.cards.createCard(owner, board.columns[0], 'old');
    const socket = await connect(owner);
    await command(socket, 'card:edit:start', { cardId: item.id });
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET created_at=now()-INTERVAL '2 days',last_activity_at=now()-INTERVAL '2 days' WHERE id=$1",
      [board.id],
    );
    await f.pool.query<Record<string, unknown>>(
      "UPDATE column_cards SET created_at=now()-INTERVAL '2 days' WHERE id=$1",
      [item.id],
    );
    const phase = event(socket, 'state:board:phase');
    await app.get<BoardsService>(BoardsService).closeInactiveBoards();
    expect((await phase).phase).toBe('closed');
    expect(
      app.get<BoardCoordinator>(BoardCoordinator).edits.snapshot(board.id),
    ).toEqual([]);
    await f.pool.query<Record<string, unknown>>(
      "UPDATE boards SET expires_at=now()-INTERVAL '1 minute' WHERE id=$1",
      [board.id],
    );
    const deleted = event(socket, 'event:board:delete');
    await app.get<BoardsService>(BoardsService).cleanupExpiredBoards();
    expect(await deleted).toEqual({ boardId: board.id });
    expect(await f.service.getBoardById(board.id)).toBeNull();
  }, 20000);
});
