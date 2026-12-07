import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { Global, Module, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ScheduleModule } from '@nestjs/schedule';
import cookieParser from 'cookie-parser';
import { io, Socket } from 'socket.io-client';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { registeredToken } from '../../test/auth-fixture';
import type { AuthUser } from '../auth/auth.context';
import { AuthModule } from '../auth/auth.module';
import { AuthContextMiddleware } from '../auth/auth.middleware';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { RateLimiter } from '../auth/rate-limiter';
import { BoardsModule } from './boards.module';
import { BoardsGateway } from './boards.gateway';
import { BoardsRepository } from './boards.repository';
import { BoardsService } from './boards.service';
import { BoardCoordinator } from './board-coordinator';
import type { BoardTransaction } from './board-transaction';
import {
  BOARD_PROTOCOL,
  PRESENTATION_GRACE_MS,
  type LostPresentationLeader,
  type PresentationState,
  type PresentationHands,
  type PresentationReactionSignal,
} from './board-presentation';

type Ack = {
  ok: boolean;
  code?: string;
  replayed?: boolean;
  status?: string;
  stream?: { revision: number };
  needsSync?: boolean;
  edit?: { editId: string };
};
type Snapshot = {
  presentation: PresentationState;
  presentationHands: PresentationHands;
  boardProtocol: string;
  epoch: string;
  boardId: string;
  revision: number;
};
type Batch = {
  revision: number;
  changes: { event: string; payload: unknown }[];
};
type Page = {
  actor: AuthUser;
  socket: Socket;
  boardId: string;
  binding: string;
  states: Snapshot[];
  events: Batch[];
};

r3Describe(
  'R9 presentation SQL, real WS, lifecycle and protocol barriers',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    let app: INestApplication,
      base: string,
      gateway: BoardsGateway,
      coordinator: BoardCoordinator;
    const sockets: Socket[] = [];
    beforeAll(async () => {
      f = await r3Fixture();
      @Global()
      @Module({
        providers: [{ provide: 'PG_POOL', useValue: f.pool }],
        exports: ['PG_POOL'],
      })
      class Database {}
      const module = await Test.createTestingModule({
        imports: [
          AppConfigModule.register(testConfig()),
          Database,
          BoardsModule,
          AuthModule,
          ScheduleModule.forRoot(),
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
      coordinator = app.get(BoardCoordinator);
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
      for (const socket of sockets) socket.disconnect();
      gateway?.server.disconnectSockets(true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      await app?.close();
      await f?.close();
    });
    const waitFor = async (predicate: () => boolean, timeout = 4000) => {
      const until = Date.now() + timeout;
      while (!predicate()) {
        if (Date.now() > until)
          throw new Error('Expected presentation transition');
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
    };
    async function waitBlocked(holder: PoolClient) {
      const pid = (
        await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      const until = Date.now() + 4000;
      while (
        !(
          await f.observer.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [pid],
          )
        ).rowCount
      ) {
        if (Date.now() > until)
          throw new Error('Expected real board lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    async function join(
      actor: AuthUser,
      boardId: string,
      protocol: string | null = BOARD_PROTOCOL,
    ) {
      const socket = io(base, {
        transports: ['websocket'],
        reconnection: false,
        autoConnect: false,
        auth: { sessionId: actor.session!.id },
        extraHeaders: {
          Cookie: `token=${registeredToken(actor)}`,
          Origin: 'http://localhost:3000',
        },
      });
      sockets.push(socket);
      const states: Snapshot[] = [],
        events: Batch[] = [];
      socket.on('board:state', (state: Snapshot) => states.push(state));
      socket.on('board:event', (batch: Batch) => events.push(batch));
      const connected = new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      socket.connect();
      await connected;
      const binding = randomUUID();
      const wire: unknown = await socket
        .timeout(5000)
        .emitWithAck('board:join', {
          boardId,
          joinRequestId: binding,
          requestId: randomUUID(),
          admissionId: randomUUID(),
          admissionMode: 'enter',
          ...(protocol === null ? {} : { boardProtocol: protocol }),
        });
      const ack = wire as Ack;
      return {
        page: {
          actor,
          socket,
          boardId,
          binding,
          states,
          events,
        } satisfies Page,
        ack,
      };
    }
    const request = (
      actor: AuthUser,
      path: string,
      body?: unknown,
      method = body === undefined ? 'GET' : 'POST',
    ) =>
      fetch(base + path, {
        method,
        headers: {
          Cookie: `token=${registeredToken(actor)}`,
          'X-Session-Id': actor.session!.id,
          Origin: 'http://localhost:3000',
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    async function setup(type: 'google' | 'guest' = 'google') {
      const owner = await f.user(type),
        board = await f.board(owner, 'discussion');
      const root = await f.cardsRepo.createCard(
        owner,
        board.columns[0],
        'Parent',
      );
      const child = await f.cardsRepo.createCard(
        owner,
        board.columns[0],
        'Child',
      );
      const other = await f.cardsRepo.createCard(
        owner,
        board.columns[0],
        'Independent',
      );
      await f.boards.withBoardTransaction(board.id, ({ client }) =>
        f.cardsRepo.groupCard(
          child.id,
          board.columns[0],
          board.columns[0],
          root.id,
          client,
        ),
      );
      const connected = await join(owner, board.id);
      expect(connected.ack.ok).toBe(true);
      return { owner, board, root, child, other, page: connected.page };
    }
    const send = async (
      page: Page,
      event: string,
      payload: Record<string, unknown> = {},
      intent = commandIntent(),
    ): Promise<Ack> => {
      const result: unknown = await page.socket
        .timeout(5000)
        .emitWithAck(event, {
          ...payload,
          ...intent,
          boardId: page.boardId,
          joinRequestId: page.binding,
        });
      return result as Ack;
    };
    const start = (
      page: Page,
      cardId: string,
      intent = commandIntent(),
      version = coordinator.presentation.read(page.boardId).version,
    ) =>
      send(
        page,
        'presentation:start',
        {
          epoch: coordinator.epoch,
          expectedVersion: version,
          targetCardId: cardId,
        },
        intent,
      );
    const stop = (
      page: Page,
      sessionId = coordinator.presentation.read(page.boardId).sessionId!,
    ) =>
      send(page, 'presentation:stop', {
        epoch: coordinator.epoch,
        sessionId,
        expectedTargetGeneration:
          coordinator.presentation.read(page.boardId).targetGeneration ?? 1,
      });
    const presentationEvents = (page: Page) =>
      page.events
        .flatMap((batch) => batch.changes)
        .filter((change) => change.event === 'state:presentation');
    async function sync(page: Page) {
      const wire: unknown = await page.socket
        .timeout(5000)
        .emitWithAck('board:sync', {
          boardId: page.boardId,
          joinRequestId: page.binding,
          requestId: randomUUID(),
        });
      const ack = wire as Ack;
      expect(ack.ok).toBe(true);
      return page.states[page.states.length - 1];
    }
    async function sqlCards(boardId: string) {
      return (
        await f.pool.query<{
          id: string;
          column_id: string;
          parent_id: string | null;
          text: string;
        }>(
          'SELECT id,column_id,parent_id,text FROM column_cards WHERE column_id=ANY(SELECT id FROM board_columns WHERE board_id=$1) ORDER BY id',
          [boardId],
        )
      ).rows;
    }
    function loseCommitReply(
      matches: (sql: string, values: unknown) => boolean,
    ) {
      const open = f.pool.connect.bind(f.pool) as Pool['connect'];
      const seen = new WeakSet<PoolClient>();
      let once = true;
      const spy = jest
        .spyOn(f.pool, 'connect')
        .mockImplementation((...args: unknown[]): unknown => {
          if (typeof args[0] === 'function')
            return Reflect.apply(open, f.pool, args) as unknown;
          return open().then((db) => {
            if (!seen.has(db)) {
              seen.add(db);
              const query = db.query.bind(db) as PoolClient['query'];
              let targeted = false;
              jest
                .spyOn(db, 'query')
                .mockImplementation((...queryArgs: unknown[]): unknown => {
                  const sql =
                    typeof queryArgs[0] === 'string' ? queryArgs[0] : '';
                  if (sql === 'BEGIN') targeted = false;
                  if (matches(sql, queryArgs[1])) targeted = true;
                  const result: unknown = Reflect.apply(query, db, queryArgs);
                  if (sql === 'COMMIT' && targeted && once) {
                    once = false;
                    return Promise.resolve(result).then(() => {
                      throw Object.assign(
                        new Error('Isolated lost COMMIT reply'),
                        {
                          code: 'EPIPE',
                        },
                      );
                    });
                  }
                  return result;
                });
            }
            return db;
          });
        });
      return { spy, fired: () => !once };
    }

    it('rejects old or unknown board protocol before admission and keeps the account session valid', async () => {
      const s = await setup(),
        actor = await f.user('github');
      for (const protocol of [null, 'presentation-v1', 'unknown']) {
        const rejected = await join(actor, s.board.id, protocol);
        expect(rejected.ack).toMatchObject({
          ok: false,
          code: 'PROTOCOL_MISMATCH',
        });
        expect(rejected.page.states).toEqual([]);
      }
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM board_admissions WHERE board_id=$1 AND user_id=$2',
            [s.board.id, actor.sub],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM board_members WHERE board_id=$1 AND user_id=$2',
            [s.board.id, actor.sub],
          )
        ).rowCount,
      ).toBe(0);
      expect((await request(actor, '/api/action-items/my')).status).toBe(200);
      expect(s.page.states[0]).toMatchObject({
        boardProtocol: BOARD_PROTOCOL,
        presentation: {
          version: 0,
          sessionId: null,
          targetCardId: null,
          leaderLostDeadline: null,
        },
      });
    });

    it('orders start/stop before ACK, repairs cache-hit/late join and rejects stale commands without resurrecting a stopped session', async () => {
      const s = await setup(),
        intent = commandIntent();
      const started = await start(s.page, s.root.id, intent, 0);
      expect(started).toMatchObject({
        ok: true,
        replayed: false,
        status: 'applied',
      });
      expect(presentationEvents(s.page)).toHaveLength(1);
      const first = coordinator.presentation.read(s.board.id);
      expect(presentationEvents(s.page)[0].payload).toEqual(first);
      expect(s.page.events[s.page.events.length - 1].revision).toBe(
        started.stream!.revision,
      );
      const viewer = await f.user('github'),
        late = await join(viewer, s.board.id);
      expect(late.page.states[0].presentation).toEqual(first);
      expect((await sync(late.page)).presentation).toEqual(first);
      expect((await sync(late.page)).presentation).toEqual(first);
      expect(await stop(s.page)).toMatchObject({ ok: true });
      expect((await sync(late.page)).presentation.sessionId).toBeNull();
      expect(await start(s.page, s.other.id)).toMatchObject({ ok: true });
      const next = coordinator.presentation.read(s.board.id),
        count = presentationEvents(s.page).length;
      expect(await stop(s.page, first.sessionId!)).toMatchObject({
        ok: false,
        code: 'PRESENTATION_STALE',
      });
      expect(await start(s.page, s.root.id, intent, 0)).toMatchObject({
        ok: true,
        replayed: true,
        needsSync: true,
      });
      expect(coordinator.presentation.read(s.board.id)).toEqual(next);
      expect(presentationEvents(s.page)).toHaveLength(count);
      expect(
        await send(
          s.page,
          'presentation:stop',
          {
            epoch: coordinator.epoch,
            sessionId: next.sessionId,
            expectedTargetGeneration: next.targetGeneration,
          },
          intent,
        ),
      ).toMatchObject({ ok: false, code: 'COMMAND_ID_REUSED' });
      expect(await start(s.page, s.child.id)).toMatchObject({
        ok: false,
        code: 'PRESENTATION_ALREADY_ACTIVE',
      });
      expect(await stop(s.page)).toMatchObject({ ok: true });
      expect(await start(s.page, s.child.id)).toMatchObject({
        ok: false,
        code: 'PRESENTATION_TARGET_INVALID',
      });
      expect(
        await send(s.page, 'presentation:start', {
          epoch: randomUUID(),
          expectedVersion: next.version,
          targetCardId: s.root.id,
        }),
      ).toMatchObject({ ok: false, code: 'PRESENTATION_STALE' });
    });

    it('serializes competing switches, fences ABA stop, shares visited and preserves the running timer', async () => {
      const s = await setup(),
        moderator = await f.user('github');
      await f.boards.roleSet(s.board.id, moderator.sub, 'moderator', 'public');
      const m = (await join(moderator, s.board.id)).page;
      const third = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[1],
        'Third root',
      );
      expect(await start(s.page, s.root.id)).toMatchObject({ ok: true });
      expect(await send(s.page, 'timer:start', { minutes: 2 })).toMatchObject({
        ok: true,
      });
      const timerBefore = (
        await f.pool.query('SELECT * FROM board_timer WHERE board_id=$1', [
          s.board.id,
        ])
      ).rows[0] as unknown;
      const original = coordinator.presentation.read(s.board.id);
      const input = {
        epoch: coordinator.epoch,
        sessionId: original.sessionId,
        expectedTargetGeneration: 1,
      };
      const outcomes = await Promise.all([
        send(s.page, 'presentation:switch', {
          ...input,
          targetCardId: s.other.id,
        }),
        send(m, 'presentation:switch', { ...input, targetCardId: third.id }),
      ]);
      expect(outcomes.filter((a) => a.ok)).toHaveLength(1);
      expect(outcomes.filter((a) => !a.ok)).toEqual([
        expect.objectContaining({ code: 'PRESENTATION_STALE' }),
      ]);
      const switched = coordinator.presentation.read(s.board.id);
      expect(switched).toMatchObject({
        sessionId: original.sessionId,
        targetGeneration: 2,
      });
      expect(switched.visitedRootCardIds).toEqual([
        s.root.id,
        switched.targetCardId,
      ]);
      expect((await sync(m)).presentation).toEqual(switched);
      expect(
        (
          await f.pool.query('SELECT * FROM board_timer WHERE board_id=$1', [
            s.board.id,
          ])
        ).rows[0],
      ).toEqual(timerBefore);
      expect(await send(s.page, 'presentation:stop', input)).toMatchObject({
        ok: false,
        code: 'PRESENTATION_STALE',
      });
      const command = commandIntent();
      const revisit = {
        ...input,
        expectedTargetGeneration: 2,
        targetCardId: s.root.id,
      };
      expect(
        await send(m, 'presentation:switch', revisit, command),
      ).toMatchObject({ ok: true });
      expect(coordinator.presentation.read(s.board.id)).toMatchObject({
        targetGeneration: 3,
        visitedRootCardIds: switched.visitedRootCardIds,
      });
      expect(await send(s.page, 'presentation:stop', input)).toMatchObject({
        ok: false,
        code: 'PRESENTATION_STALE',
      });
      const count = presentationEvents(m).length;
      expect(
        await send(m, 'presentation:switch', revisit, command),
      ).toMatchObject({ ok: true, replayed: true, needsSync: true });
      expect(presentationEvents(m)).toHaveLength(count);
      expect(
        await send(s.page, 'card:delete', { cardId: s.child.id }),
      ).toMatchObject({ ok: false, code: 'PRESENTATION_TARGET_LOCKED' });
      expect(await send(s.page, 'timer:stop')).toMatchObject({ ok: true });
      expect(coordinator.presentation.read(s.board.id).sessionId).toBe(
        original.sessionId,
      );
      expect(await stop(s.page)).toMatchObject({ ok: true });
      expect((await sync(m)).presentation).toMatchObject({
        sessionId: null,
        visitedRootCardIds: [],
      });
    });

    it('allows readonly social actions without receipts or activity writes, orders hands and fences stale moderation', async () => {
      const s = await setup(),
        reader = await f.user('github'),
        other = await f.user('github');
      await f.boards.roleSet(s.board.id, reader.sub, 'readonly', 'public');
      const r = (await join(reader, s.board.id)).page,
        p = (await join(other, s.board.id)).page;
      expect(await start(s.page, s.root.id)).toMatchObject({ ok: true });
      const before = (
        await f.pool.query(
          'SELECT commit_revision,last_activity_at FROM boards WHERE id=$1',
          [s.board.id],
        )
      ).rows[0] as unknown;
      const hand = {
        epoch: coordinator.epoch,
        sessionId: coordinator.presentation.read(s.board.id).sessionId,
        raised: true,
        expectedHandRevision: null,
      };
      const intent = commandIntent();
      expect(
        await send(r, 'presentation:hand:set', hand, intent),
      ).toMatchObject({ ok: true });
      expect(await send(p, 'presentation:hand:set', hand)).toMatchObject({
        ok: true,
      });
      let snapshot = await sync(r);
      expect(snapshot.presentationHands.entries.map((h) => h.userId)).toEqual([
        reader.sub,
        other.sub,
      ]);
      const first = snapshot.presentationHands.ownHand!.revision;
      expect(
        await send(p, 'presentation:hand:set', {
          ...hand,
          raised: false,
          userId: reader.sub,
          expectedHandRevision: first,
        }),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(
        coordinator.presentation.readHands(s.board.id, reader.sub).ownHand,
      ).toEqual({ raised: true, revision: first });
      expect(
        await send(p, 'presentation:hand:lower', {
          epoch: hand.epoch,
          sessionId: hand.sessionId,
          userId: reader.sub,
          expectedHandRevision: first,
        }),
      ).toMatchObject({ ok: false, code: 'PRESENTATION_HAND_FORBIDDEN' });
      expect(
        await send(s.page, 'presentation:hand:lower', {
          epoch: hand.epoch,
          sessionId: hand.sessionId,
          userId: reader.sub,
          expectedHandRevision: first,
        }),
      ).toMatchObject({ ok: true });
      snapshot = await sync(r);
      const lower = snapshot.presentationHands.ownHand!.revision;
      expect(lower).not.toBe(first);
      expect(
        await send(r, 'presentation:hand:set', {
          ...hand,
          expectedHandRevision: lower,
        }),
      ).toMatchObject({ ok: true });
      expect(
        await send(s.page, 'presentation:hand:lower', {
          epoch: hand.epoch,
          sessionId: hand.sessionId,
          userId: reader.sub,
          expectedHandRevision: first,
        }),
      ).toMatchObject({ ok: false, code: 'PRESENTATION_HAND_STALE' });
      expect(
        await send(r, 'presentation:hand:set', hand, intent),
      ).toMatchObject({ ok: true, replayed: true, needsSync: true });
      snapshot = await sync(r);
      expect(snapshot.presentationHands.entries.map((h) => h.userId)).toEqual([
        other.sub,
        reader.sub,
      ]);
      const reactionIntent = commandIntent();
      const reaction = {
        epoch: coordinator.epoch,
        sessionId: hand.sessionId,
        expectedTargetGeneration: 1,
        emoji: 'heart',
      };
      const signals: { event: string; payload: unknown }[] = [];
      r.socket.on(
        'board:signal',
        (signal: { event: string; payload: unknown }) => signals.push(signal),
      );
      const head = coordinator.cursor(r.socket.id!)!.revision;
      expect(
        await send(r, 'presentation:reaction', {
          ...reaction,
          actorId: s.owner.sub,
        }),
      ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      expect(
        signals.filter((e) => e.event === 'event:presentation:reaction'),
      ).toHaveLength(0);
      expect(
        await send(r, 'presentation:reaction', reaction, reactionIntent),
      ).toMatchObject({
        ok: true,
        replayed: false,
        stream: { revision: head },
      });
      expect(
        await send(r, 'presentation:reaction', reaction, reactionIntent),
      ).toMatchObject({ ok: true, replayed: true, needsSync: true });
      expect(
        signals.filter((e) => e.event === 'event:presentation:reaction'),
      ).toHaveLength(1);
      expect(
        signals.find((e) => e.event === 'event:presentation:reaction')!.payload,
      ).toMatchObject({ actorId: reader.sub });
      expect(
        await send(r, 'presentation:reaction', { ...reaction, emoji: 'clap' }),
      ).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
      expect(
        (
          await f.pool.query(
            'SELECT commit_revision,last_activity_at FROM boards WHERE id=$1',
            [s.board.id],
          )
        ).rows[0],
      ).toEqual(before);
      expect(
        (
          await f.pool.query(
            "SELECT 1 FROM board_command_receipts WHERE board_id=$1 AND operation LIKE 'presentation:%'",
            [s.board.id],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        await send(r, 'comment:create', {
          cardId: s.root.id,
          text: 'Still forbidden',
        }),
      ).toMatchObject({ ok: false, code: 'COMMENT_CREATE_FORBIDDEN' });
      expect(await stop(s.page)).toMatchObject({ ok: true });
      expect((await sync(r)).presentationHands).toEqual({
        sessionId: null,
        version: 0,
        entries: [],
        ownHand: null,
      });
      expect(
        await send(r, 'presentation:reaction', reaction, reactionIntent),
      ).toMatchObject({ ok: true, replayed: true, needsSync: true });
      expect(
        signals.filter((e) => e.event === 'event:presentation:reaction'),
      ).toHaveLength(1);
      expect(
        await send(s.page, 'phase:set', { targetPhase: 'brainstorm' }),
      ).toMatchObject({ ok: true });
      expect(
        await send(r, 'presentation:reaction', reaction, reactionIntent),
      ).toMatchObject({ ok: true, replayed: true });
      expect(
        signals.filter((e) => e.event === 'event:presentation:reaction'),
      ).toHaveLength(1);
    });

    it.each(['dislike', 'angry'] as const)(
      'delivers the %s reaction over real WS while preserving validation, fencing, cooldown and SQL state',
      async (emoji) => {
        const s = await setup(),
          reader = await f.user('github');
        await f.boards.roleSet(s.board.id, reader.sub, 'readonly', 'public');
        const r = (await join(reader, s.board.id)).page;
        expect(await start(s.page, s.root.id)).toMatchObject({ ok: true });
        const presentation = coordinator.presentation.read(s.board.id);
        const before = (
          await f.pool.query(
            'SELECT commit_revision,last_activity_at FROM boards WHERE id=$1',
            [s.board.id],
          )
        ).rows[0] as unknown;
        const reaction = {
          epoch: coordinator.epoch,
          sessionId: presentation.sessionId,
          expectedTargetGeneration: presentation.targetGeneration,
          emoji,
        };
        const signals: PresentationReactionSignal[] = [],
          observerSignals: PresentationReactionSignal[] = [],
          order: string[] = [];
        r.socket.on(
          'board:signal',
          (frame: { event: string; payload: PresentationReactionSignal }) => {
            if (frame.event === 'event:presentation:reaction') {
              signals.push(frame.payload);
              order.push('signal');
            }
          },
        );
        s.page.socket.on(
          'board:signal',
          (frame: { event: string; payload: PresentationReactionSignal }) => {
            if (frame.event === 'event:presentation:reaction')
              observerSignals.push(frame.payload);
          },
        );
        expect(
          await send(r, 'presentation:reaction', {
            ...reaction,
            emoji: 'unknown',
          }),
        ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
        expect(
          await send(r, 'presentation:reaction', {
            ...reaction,
            expectedTargetGeneration: presentation.targetGeneration! + 1,
          }),
        ).toMatchObject({ ok: false, code: 'PRESENTATION_STALE' });
        expect(
          await send(r, 'presentation:reaction', {
            ...reaction,
            sessionId: randomUUID(),
          }),
        ).toMatchObject({ ok: false, code: 'PRESENTATION_STALE' });
        expect(signals).toHaveLength(0);
        const head = coordinator.cursor(r.socket.id!)!.revision,
          intent = commandIntent();
        expect(
          await send(r, 'presentation:reaction', reaction, intent),
        ).toMatchObject({
          ok: true,
          status: 'applied',
          replayed: false,
          stream: { revision: head },
        });
        order.push('ack');
        expect(order).toEqual(['signal', 'ack']);
        await waitFor(() => observerSignals.length === 1);
        expect(signals).toHaveLength(1);
        expect(observerSignals).toEqual(signals);
        expect(signals[0]).toEqual({
          sessionId: presentation.sessionId,
          targetGeneration: presentation.targetGeneration,
          eventId: expect.any(String) as string,
          actorId: reader.sub,
          emoji,
          createdAt: expect.any(Number) as number,
          expiresAt: signals[0].createdAt + 3000,
        });
        expect(
          await send(r, 'presentation:reaction', reaction, intent),
        ).toMatchObject({ ok: true, replayed: true, needsSync: true });
        expect(
          await send(r, 'presentation:reaction', {
            ...reaction,
            emoji: emoji === 'dislike' ? 'angry' : 'dislike',
          }),
        ).toMatchObject({ ok: false, code: 'RATE_LIMITED' });
        expect(signals).toHaveLength(1);
        expect(observerSignals).toHaveLength(1);
        expect(coordinator.presentation.read(s.board.id)).toEqual(presentation);
        expect(
          (
            await f.pool.query(
              'SELECT commit_revision,last_activity_at FROM boards WHERE id=$1',
              [s.board.id],
            )
          ).rows[0],
        ).toEqual(before);
        expect(
          (
            await f.pool.query(
              "SELECT 1 FROM board_command_receipts WHERE board_id=$1 AND operation LIKE 'presentation:%'",
              [s.board.id],
            )
          ).rowCount,
        ).toBe(0);
      },
    );

    it('retains hands on short reconnect and replacement, clears explicit departure and expires only their 8s grace', async () => {
      const s = await setup(),
        participant = await f.user('github');
      let p = (await join(participant, s.board.id)).page;
      await start(s.page, s.root.id);
      const hand = {
        epoch: coordinator.epoch,
        sessionId: coordinator.presentation.read(s.board.id).sessionId,
        raised: true,
        expectedHandRevision: null,
      };
      expect(await send(p, 'presentation:hand:set', hand)).toMatchObject({
        ok: true,
      });
      const first = coordinator.presentation.readHands(
        s.board.id,
        participant.sub,
      ).ownHand;
      p.socket.io.engine.close();
      await waitFor(() => !p.socket.connected);
      p = (await join(participant, s.board.id)).page;
      expect(p.states[0].presentationHands.ownHand).toEqual(first);
      p = (await join(participant, s.board.id)).page;
      expect(p.states[0].presentationHands.ownHand).toEqual(first);
      p.socket.disconnect();
      await waitFor(
        () =>
          coordinator.presentation.readHands(s.board.id, participant.sub)
            .entries.length === 0,
      );
      p = (await join(participant, s.board.id)).page;
      expect(p.states[0].presentationHands.ownHand).toEqual({
        raised: false,
        revision: null,
      });
      expect(await send(p, 'presentation:hand:set', hand)).toMatchObject({
        ok: true,
      });
      p.socket.io.engine.close();
      await waitFor(() => !p.socket.connected);
      expect(
        coordinator.presentation.readHands(s.board.id, participant.sub).entries,
      ).toHaveLength(1);
      await waitFor(
        () =>
          coordinator.presentation.readHands(s.board.id, participant.sub)
            .entries.length === 0,
        10000,
      );
      expect(coordinator.presentation.read(s.board.id).sessionId).toBe(
        hand.sessionId,
      );
      p = (await join(participant, s.board.id)).page;
      expect(p.states[0].presentationHands.ownHand).toEqual({
        raised: false,
        revision: null,
      });
    }, 18000);

    it('never installs target/visited or hand state after ambiguous read COMMIT and rejects a queued demoted leader', async () => {
      const s = await setup(),
        moderator = await f.user('github');
      await f.boards.roleSet(s.board.id, moderator.sub, 'moderator', 'public');
      const m = (await join(moderator, s.board.id)).page;
      await start(s.page, s.root.id);
      const original = coordinator.presentation.read(s.board.id);
      const lost = loseCommitReply(
        (sql, values) =>
          sql.includes('c.id=$2') &&
          Array.isArray(values) &&
          values[1] === s.other.id,
      );
      try {
        expect(
          await send(m, 'presentation:switch', {
            epoch: coordinator.epoch,
            sessionId: original.sessionId,
            expectedTargetGeneration: 1,
            targetCardId: s.other.id,
          }),
        ).toMatchObject({ ok: false, code: 'COMMIT_UNKNOWN' });
        expect(lost.fired()).toBe(true);
        expect(coordinator.presentation.read(s.board.id)).toEqual(original);
      } finally {
        jest.restoreAllMocks();
      }
      const lostHand = loseCommitReply(
        (sql, values) =>
          /SELECT role\s+FROM board_members/.test(sql) &&
          Array.isArray(values) &&
          values[1] === moderator.sub,
      );
      try {
        expect(
          await send(m, 'presentation:hand:set', {
            epoch: coordinator.epoch,
            sessionId: original.sessionId,
            raised: true,
            expectedHandRevision: null,
          }),
        ).toMatchObject({ ok: false, code: 'COMMIT_UNKNOWN' });
        expect(lostHand.fired()).toBe(true);
        expect(
          coordinator.presentation.readHands(s.board.id, moderator.sub).entries,
        ).toEqual([]);
      } finally {
        jest.restoreAllMocks();
      }
      const holder = await f.pool.connect();
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        s.board.id,
      ]);
      const pending = send(m, 'presentation:switch', {
        epoch: coordinator.epoch,
        sessionId: original.sessionId,
        expectedTargetGeneration: 1,
        targetCardId: s.other.id,
      });
      try {
        await waitBlocked(holder);
        await holder.query(
          "UPDATE board_members SET role='readonly' WHERE board_id=$1 AND user_id=$2",
          [s.board.id, moderator.sub],
        );
        await holder.query('COMMIT');
        expect(await pending).toMatchObject({
          ok: false,
          code: 'PRESENTATION_FORBIDDEN',
        });
        expect(coordinator.presentation.read(s.board.id)).toEqual(original);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });

    it('protects every group effect while permitting unrelated leader mutations and ordinary parent/historical-child comments', async () => {
      const s = await setup(),
        participant = await f.user('github'),
        readonly = await f.user('github');
      await f.boards.roleSet(s.board.id, readonly.sub, 'readonly', 'public');
      const p = (await join(participant, s.board.id)).page,
        r = (await join(readonly, s.board.id)).page;
      const historical = await f.sessions.read(participant, (db) =>
        f.comments.createComment(
          participant,
          s.child.id,
          'Historical child comment',
          db,
        ),
      );
      const independent = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[1],
        'Another independent root',
      );
      const participantOwn = await f.cardsRepo.createCard(
        participant,
        s.board.columns[0],
        'Participant own text',
      );
      const task = await f.sessions.read(s.owner, (db) =>
        f.actionItems.repo.create(
          s.board.id,
          s.root.id,
          {
            title: 'Associated task',
            description: '',
            assigneeId: s.owner.sub,
            dueDate: null,
          },
          db,
        ),
      );
      expect(await start(p, s.root.id)).toMatchObject({
        ok: false,
        code: 'PRESENTATION_FORBIDDEN',
      });
      expect(await start(s.page, s.root.id)).toMatchObject({ ok: true });
      const before = await sqlCards(s.board.id);
      for (const id of [s.root.id, s.child.id]) {
        expect(await send(s.page, 'card:delete', { cardId: id })).toMatchObject(
          { ok: false, code: 'PRESENTATION_TARGET_LOCKED' },
        );
        expect(
          await send(s.page, 'card:move', {
            cardId: id,
            fromColumn: s.board.columns[0],
            toColumn: s.board.columns[1],
          }),
        ).toMatchObject({ ok: false, code: 'PRESENTATION_TARGET_LOCKED' });
      }
      for (const [from, to] of [
        [s.other.id, s.root.id],
        [s.child.id, s.other.id],
        [s.root.id, s.other.id],
      ])
        expect(
          await send(s.page, 'card:group', {
            cardId: from,
            toCard: to,
            fromColumn: s.board.columns[0],
            toColumn: s.board.columns[0],
          }),
        ).toMatchObject({ ok: false, code: 'PRESENTATION_TARGET_LOCKED' });
      expect(await sqlCards(s.board.id)).toEqual(before);
      expect(
        await send(s.page, 'card:move', {
          cardId: s.other.id,
          fromColumn: s.board.columns[0],
          toColumn: s.board.columns[1],
        }),
      ).toMatchObject({ ok: true });
      expect(
        await send(s.page, 'card:group', {
          cardId: s.other.id,
          toCard: independent.id,
          fromColumn: s.board.columns[1],
          toColumn: s.board.columns[1],
        }),
      ).toMatchObject({ ok: true });
      expect(
        await send(s.page, 'card:move', {
          cardId: s.other.id,
          fromColumn: s.board.columns[1],
          toColumn: s.board.columns[1],
        }),
      ).toMatchObject({ ok: true });
      expect(
        await send(s.page, 'card:delete', { cardId: s.other.id }),
      ).toMatchObject({ ok: true });
      expect(
        await send(p, 'comment:create', {
          cardId: s.root.id,
          text: 'Parent discussion',
        }),
      ).toMatchObject({ ok: true });
      expect(
        await send(p, 'comment:create', {
          cardId: s.child.id,
          text: 'Forbidden',
        }),
      ).toMatchObject({ ok: false, code: 'COMMENT_CHILD_CARD' });
      expect(
        await send(r, 'comment:create', {
          cardId: s.root.id,
          text: 'Forbidden',
        }),
      ).toMatchObject({ ok: false, code: 'COMMENT_CREATE_FORBIDDEN' });
      expect(
        await send(p, 'comment:delete', {
          cardId: s.child.id,
          commentId: historical.id,
        }),
      ).toMatchObject({ ok: true });
      expect(
        (
          await request(
            s.owner,
            `/api/boards/${s.board.id}/action-items/${task.id}`,
            {
              ...commandIntent(),
              expectedVersion: '1',
              patch: { title: 'Task metadata still permitted' },
            },
            'PATCH',
          )
        ).status,
      ).toBe(200);
      for (const [page, cardId] of [
        [s.page, s.root.id],
        [p, participantOwn.id],
      ] as const)
        expect(await send(page, 'card:edit:start', { cardId })).toMatchObject({
          ok: false,
          code: 'ACTION_NOT_ALLOWED_IN_PHASE',
        });
      expect(await stop(s.page)).toMatchObject({ ok: true });
    });

    it('serializes both start/delete orders and two competing leaders without a switch', async () => {
      const s = await setup(),
        moderator = await f.user('github');
      await f.boards.roleSet(s.board.id, moderator.sub, 'moderator', 'public');
      const m = (await join(moderator, s.board.id)).page;
      const attempts = await Promise.all([
        start(s.page, s.root.id, commandIntent(), 0),
        start(m, s.other.id, commandIntent(), 0),
      ]);
      expect(attempts.filter((ack) => ack.ok)).toHaveLength(1);
      expect(attempts.filter((ack) => !ack.ok)[0].code).toBe(
        'PRESENTATION_STALE',
      );
      const active = coordinator.presentation.read(s.board.id);
      expect(
        await send(s.page, 'card:delete', { cardId: active.targetCardId }),
      ).toMatchObject({ ok: false, code: 'PRESENTATION_TARGET_LOCKED' });
      expect(await stop(m)).toMatchObject({ ok: true });
      const blocker = await f.observer.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          s.board.id,
        ]);
        const pendingStart = start(s.page, s.root.id);
        await waitBlocked(blocker);
        const pendingDelete = send(m, 'card:delete', { cardId: s.root.id });
        await blocker.query('COMMIT');
        expect(await pendingStart).toMatchObject({ ok: true });
        expect(await pendingDelete).toMatchObject({
          ok: false,
          code: 'PRESENTATION_TARGET_LOCKED',
        });
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
      }
      await stop(s.page);
      const another = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[0],
        'Delete first',
      );
      const deletionLock = await f.observer.connect();
      try {
        await deletionLock.query('BEGIN');
        await deletionLock.query(
          'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
          [s.board.id],
        );
        const pendingDelete = send(s.page, 'card:delete', {
          cardId: another.id,
        });
        await waitBlocked(deletionLock);
        const pendingStart = start(m, another.id);
        await deletionLock.query('COMMIT');
        expect(await pendingDelete).toMatchObject({ ok: true });
        expect(await pendingStart).toMatchObject({
          ok: false,
          code: 'CARD_NOT_FOUND',
        });
      } finally {
        await deletionLock.query('ROLLBACK');
        deletionLock.release();
      }
      expect(coordinator.presentation.read(s.board.id).sessionId).toBeNull();
    });

    it('keeps another live leader and identity replacement, but stops a demoted leader during network grace', async () => {
      const s = await setup(),
        moderator = await f.user('github');
      await f.boards.roleSet(s.board.id, moderator.sub, 'moderator', 'public');
      const m = (await join(moderator, s.board.id)).page;
      expect(await start(s.page, s.root.id)).toMatchObject({ ok: true });
      const id = coordinator.presentation.read(s.board.id).sessionId;
      s.page.socket.io.engine.close();
      await waitFor(() => !s.page.socket.connected);
      expect((await sync(m)).presentation).toMatchObject({
        sessionId: id,
        leaderLostDeadline: null,
      });
      const replaced = (await join(moderator, s.board.id)).page;
      expect(replaced.states[0].presentation).toMatchObject({
        sessionId: id,
        leaderLostDeadline: null,
      });
      await waitFor(() => !m.socket.connected);
      expect((await sync(replaced)).presentation.sessionId).toBe(id);
      const spectator = (await join(await f.user('github'), s.board.id)).page;
      const repository = app.get(BoardsRepository);
      const serverSocket = replaced.socket.id
        ? gateway.server.sockets.sockets.get(replaced.socket.id)
        : undefined;
      if (!serverSocket) throw new Error('Missing replacement socket');
      const serverData = serverSocket.data as { boardBinding?: unknown };
      let disconnectReason: string | undefined;
      serverSocket.once('disconnect', (reason) => {
        disconnectReason = reason;
      });

      const eligibilityGateway = gateway as unknown as {
        presentationEligible(
          context: BoardTransaction,
          principals: readonly LostPresentationLeader[],
        ): Promise<{ roles: Set<string>; live: Set<string> }>;
      };
      const readEligibility = eligibilityGateway.presentationEligible.bind(
        eligibilityGateway,
      ) as typeof eligibilityGateway.presentationEligible;
      let heldEligibility: Awaited<ReturnType<typeof readEligibility>>;
      let releaseEligibility!: () => void;
      const holdEligibility = new Promise<void>((resolve) => {
        releaseEligibility = resolve;
      });
      const eligibility = jest
        .spyOn(eligibilityGateway, 'presentationEligible')
        .mockImplementation(async (context, principals) => {
          const result = await readEligibility(context, principals);
          if (context.board.id === s.board.id && !heldEligibility) {
            heldEligibility = result;
            await holdEligibility;
          }
          return result;
        });

      let confirmedCommit = false;
      const publicationOrder: boolean[] = [];
      const afterCommit = repository.afterCommit.bind(
        repository,
      ) as typeof repository.afterCommit;
      jest
        .spyOn(repository, 'afterCommit')
        .mockImplementation((client, key, run, failed) =>
          afterCommit(
            client,
            key,
            key === `presentation:${s.board.id}`
              ? () => {
                  confirmedCommit = true;
                  try {
                    run();
                  } finally {
                    confirmedCommit = false;
                  }
                }
              : run,
            failed,
          ),
        );
      const emit = coordinator.emit.bind(
        coordinator,
      ) as typeof coordinator.emit;
      jest
        .spyOn(coordinator, 'emit')
        .mockImplementation((boardId, event, data, socketId) => {
          if (boardId === s.board.id && event === 'state:presentation')
            publicationOrder.push(confirmedCommit);
          emit(boardId, event, data, socketId);
        });

      const checking = gateway.advanceTimers();
      let before: number;
      let detached: number;
      try {
        // SQL has seen the live moderator. Reconciliation has not yet received
        // the result, so the real disconnect changes its loss information.
        await waitFor(() => !!heldEligibility);
        expect(
          heldEligibility!.live.has(
            `${moderator.sub}:${moderator.session!.id}`,
          ),
        ).toBe(true);
        before = Date.now();
        replaced.socket.io.engine.close();
        await waitFor(() => !!disconnectReason && !serverData.boardBinding);
        detached = Date.now();
        expect(disconnectReason).toBe('transport close');
        expect(coordinator.presentation.read(s.board.id)).toMatchObject({
          sessionId: id,
          leaderLostDeadline: null,
        });
        expect(publicationOrder).toEqual([]);
        expect(presentationEvents(spectator)).toEqual([]);
      } finally {
        releaseEligibility();
        try {
          await checking;
        } finally {
          eligibility.mockRestore();
        }
      }

      await waitFor(() => presentationEvents(spectator).length > 0);
      const inGrace = coordinator.presentation.read(s.board.id);
      expect(inGrace.sessionId).toBe(id);
      const deadline = inGrace.leaderLostDeadline!;
      expect(deadline).toBeGreaterThanOrEqual(before + PRESENTATION_GRACE_MS);
      expect(deadline).toBeLessThanOrEqual(detached + PRESENTATION_GRACE_MS);
      expect(
        presentationEvents(spectator).map(({ payload }) => payload),
      ).toEqual([inGrace]);
      expect(publicationOrder).toEqual([true]);
      expect((await sync(spectator)).presentation.leaderLostDeadline).toBe(
        deadline,
      );
      await repository.withBoardTransaction(s.board.id, ({ client }) =>
        client.query(
          'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
          [s.board.id, moderator.sub],
        ),
      );
      await gateway.advanceTimers();
      await waitFor(() => presentationEvents(spectator).length > 1);
      const stopped = coordinator.presentation.read(s.board.id);
      expect(stopped).toMatchObject({
        sessionId: null,
        leaderLostDeadline: null,
      });
      expect(
        presentationEvents(spectator).map(({ payload }) => payload),
      ).toEqual([inGrace, stopped]);
      expect(publicationOrder).toEqual([true, true]);
    });

    it('stops explicit last-leader departure immediately and expires unexpected loss after an absolute 15s', async () => {
      const explicit = await setup();
      await start(explicit.page, explicit.root.id);
      explicit.page.socket.disconnect();
      await waitFor(
        () =>
          coordinator.presentation.read(explicit.board.id).sessionId === null,
      );
      const s = await setup();
      await start(s.page, s.root.id);
      const id = coordinator.presentation.read(s.board.id).sessionId;
      s.page.socket.io.engine.close();
      await waitFor(
        () =>
          coordinator.presentation.read(s.board.id).leaderLostDeadline !== null,
      );
      const deadline = coordinator.presentation.read(
        s.board.id,
      ).leaderLostDeadline!;
      await waitFor(
        () => coordinator.presentation.read(s.board.id).sessionId === null,
        18000,
      );
      expect(Date.now()).toBeGreaterThanOrEqual(deadline);
      const restored = await join(s.owner, s.board.id);
      expect(restored.page.states[0].presentation.sessionId).toBeNull();
      expect(await start(restored.page, s.root.id)).toMatchObject({ ok: true });
      expect(coordinator.presentation.read(s.board.id).sessionId).not.toBe(id);
      await stop(restored.page);
    }, 25000);

    it('honors SQL session expiry in grace and current-role checks after a queued start waits for the board lock', async () => {
      const s = await setup();
      await start(s.page, s.root.id);
      s.page.socket.io.engine.close();
      await waitFor(
        () =>
          coordinator.presentation.read(s.board.id).leaderLostDeadline !== null,
      );
      await f.pool.query(
        "UPDATE auth_sessions SET issued_at=clock_timestamp()-interval '2 seconds',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [s.owner.session!.id],
      );
      await gateway.advanceTimers();
      expect(coordinator.presentation.read(s.board.id).sessionId).toBeNull();
      const other = await setup(),
        moderator = await f.user('github');
      await f.boards.roleSet(
        other.board.id,
        moderator.sub,
        'moderator',
        'public',
      );
      const page = (await join(moderator, other.board.id)).page;
      const blocker = await f.observer.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          other.board.id,
        ]);
        const pending = start(page, other.root.id);
        await waitBlocked(blocker);
        await blocker.query(
          "UPDATE board_members SET role='readonly' WHERE board_id=$1 AND user_id=$2",
          [other.board.id, moderator.sub],
        );
        await blocker.query('COMMIT');
        expect(await pending).toMatchObject({
          ok: false,
          code: 'PRESENTATION_FORBIDDEN',
        });
        expect(
          coordinator.presentation.read(other.board.id).sessionId,
        ).toBeNull();
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
      }
    });

    it('denies discussion SAVE/heartbeat with a prior lease without changing persisted text', async () => {
      const s = await setup();
      expect(
        await send(s.page, 'phase:set', { targetPhase: 'brainstorm' }),
      ).toMatchObject({ ok: true });
      const edit = await send(s.page, 'card:edit:start', {
        cardId: s.other.id,
      });
      expect(edit.ok).toBe(true);
      expect(edit.edit?.editId).toBeDefined();
      expect(
        await send(s.page, 'phase:set', { targetPhase: 'discussion' }),
      ).toMatchObject({ ok: true });
      for (const event of ['card:edit:save', 'card:edit:heartbeat'])
        expect(
          await send(s.page, event, {
            cardId: s.other.id,
            editId: edit.edit!.editId,
            text: 'Unsaved discussion text',
          }),
        ).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED_IN_PHASE' });
      expect((await f.cards.getCardById(s.board.id, s.other.id)).text).toBe(
        'Independent',
      );
    });

    it('does not activate an unknown start COMMIT and safely retries the original intent', async () => {
      const s = await setup(),
        intent = commandIntent();
      const lost = loseCommitReply(
        (sql, values) =>
          /FROM column_cards/.test(sql) &&
          Array.isArray(values) &&
          values[1] === s.root.id,
      );
      try {
        expect(await start(s.page, s.root.id, intent, 0)).toMatchObject({
          ok: false,
          code: 'COMMIT_UNKNOWN',
        });
        expect(lost.fired()).toBe(true);
        expect(coordinator.presentation.read(s.board.id).sessionId).toBeNull();
        expect(presentationEvents(s.page)).toEqual([]);
      } finally {
        lost.spy.mockRestore();
        jest.restoreAllMocks();
      }
      expect(await start(s.page, s.root.id, intent, 0)).toMatchObject({
        ok: true,
        replayed: false,
      });
      expect(presentationEvents(s.page)).toHaveLength(1);
      await stop(s.page);
    });

    it('stops on WS/HTTP phase, timer and cron lifecycle and requires stop before manual deletion', async () => {
      const s = await setup();
      await start(s.page, s.root.id);
      const orderStart = s.page.events.length;
      expect(
        await send(s.page, 'phase:set', { targetPhase: 'brainstorm' }),
      ).toMatchObject({ ok: true });
      const ordered = s.page.events
        .slice(orderStart)
        .flatMap((batch) => batch.changes.map((change) => change.event));
      expect(ordered.indexOf('state:presentation')).toBeLessThan(
        ordered.indexOf('state:board:phase'),
      );
      expect(ordered.indexOf('state:board:phase')).toBeLessThan(
        ordered.indexOf('state:timer'),
      );
      expect(
        await send(s.page, 'phase:set', { targetPhase: 'discussion' }),
      ).toMatchObject({ ok: true });
      await start(s.page, s.root.id);
      expect(
        (
          await request(
            s.owner,
            `/api/boards/${s.board.id}/close`,
            commandIntent(),
          )
        ).status,
      ).toBe(201);
      expect(coordinator.presentation.read(s.board.id).sessionId).toBeNull();
      const timer = await setup();
      await start(timer.page, timer.root.id);
      await f.pool.query(
        "INSERT INTO board_timer(board_id,duration_minutes,started_at,is_running) VALUES($1,1,clock_timestamp()-interval '2 minutes',true) ON CONFLICT(board_id) DO UPDATE SET duration_minutes=1,started_at=clock_timestamp()-interval '2 minutes',is_running=true",
        [timer.board.id],
      );
      await gateway.advanceTimers();
      expect(
        coordinator.presentation.read(timer.board.id).sessionId,
      ).toBeNull();
      expect((await f.boards.getBoardById(timer.board.id))!.phase).toBe(
        'closed',
      );
      const inactive = await setup();
      await start(inactive.page, inactive.root.id);
      await f.pool.query(
        "UPDATE boards SET last_activity_at=clock_timestamp()-interval '13 hours' WHERE id=$1",
        [inactive.board.id],
      );
      await app.get(BoardsService).closeInactiveBoards();
      expect(
        coordinator.presentation.read(inactive.board.id).sessionId,
      ).toBeNull();
      const guest = await setup('guest');
      await start(guest.page, guest.root.id);
      await f.pool.query(
        "UPDATE boards SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1",
        [guest.board.id],
      );
      await app.get(BoardsService).cleanupExpiredBoards();
      expect(
        (
          await f.pool.query('SELECT 1 FROM boards WHERE id=$1', [
            guest.board.id,
          ])
        ).rowCount,
      ).toBe(0);
      expect(
        coordinator.presentation.read(guest.board.id).sessionId,
      ).toBeNull();
      const deletion = await setup();
      await start(deletion.page, deletion.root.id);
      const intent = commandIntent();
      const denied = await request(
        deletion.owner,
        `/api/boards/${deletion.board.id}`,
        intent,
        'DELETE',
      );
      expect(denied.status).toBe(409);
      expect(await denied.json()).toMatchObject({
        code: 'PRESENTATION_TARGET_LOCKED',
      });
      await stop(deletion.page);
      expect(
        (
          await request(
            deletion.owner,
            `/api/boards/${deletion.board.id}`,
            intent,
            'DELETE',
          )
        ).status,
      ).toBe(200);
    });

    it('discards a rolled-back phase stop and reconciles a genuinely committed unknown phase before the next snapshot', async () => {
      const s = await setup();
      await start(s.page, s.root.id);
      const original = coordinator.presentation.read(s.board.id),
        events = presentationEvents(s.page).length;
      await f.pool.query(
        "CREATE FUNCTION r9_phase_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Isolated deferred phase fault'; END $$",
      );
      await f.pool.query(
        `CREATE CONSTRAINT TRIGGER r9_phase_fault AFTER UPDATE ON boards DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(OLD.phase IS DISTINCT FROM NEW.phase) EXECUTE FUNCTION r9_phase_fault()`,
      );
      try {
        expect(
          await send(s.page, 'phase:set', { targetPhase: 'brainstorm' }),
        ).toMatchObject({ ok: false, code: 'SERVER_ERROR' });
        expect(coordinator.presentation.read(s.board.id)).toEqual(original);
        expect(presentationEvents(s.page)).toHaveLength(events);
        expect((await f.boards.getBoardById(s.board.id))!.phase).toBe(
          'discussion',
        );
      } finally {
        await f.pool.query(
          'DROP TRIGGER r9_phase_fault ON boards; DROP FUNCTION r9_phase_fault()',
        );
      }
      const lost = loseCommitReply(
        (sql, values) =>
          /SET\s+phase\s*=/i.test(sql) &&
          Array.isArray(values) &&
          values[0] === s.board.id,
      );
      try {
        expect(
          await send(s.page, 'phase:set', { targetPhase: 'brainstorm' }),
        ).toMatchObject({ ok: false, code: 'COMMIT_UNKNOWN' });
        expect(lost.fired()).toBe(true);
        expect(coordinator.presentation.read(s.board.id).sessionId).toBe(
          original.sessionId,
        );
      } finally {
        lost.spy.mockRestore();
        jest.restoreAllMocks();
      }
      expect((await f.boards.getBoardById(s.board.id))!.phase).toBe(
        'brainstorm',
      );
      expect((await sync(s.page)).presentation.sessionId).toBeNull();
      expect(presentationEvents(s.page).length).toBeGreaterThan(events);
    });
  },
);
