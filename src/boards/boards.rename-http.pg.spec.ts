import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import type { PoolClient } from 'pg';
import { io, type Socket } from 'socket.io-client';
import { registeredToken } from '../../test/auth-fixture';
import { testConfig } from '../../test/config-fixture';
import { commandIntent, r3Describe, r3Fixture } from '../../test/r3-fixture';
import { stub } from '../../test/test-types';
import type { TestCommandAck, TestSnapshot } from '../../test/wire-types';
import {
  buildAnalyticsSourceSnapshot,
  listAnalyticsScope,
} from '../ai-analytics/source';
import { captureContext } from '../ai-summary/context';
import { readSavedSummary } from '../ai-summary/read-model';
import type { AuthUser } from '../auth/auth.context';
import { AuthContextMiddleware } from '../auth/auth.middleware';
import { RateLimiter } from '../auth/rate-limiter';
import { SecuritySettings } from '../auth/security.settings';
import { SessionService } from '../auth/session.service';
import { AppConfigModule } from '../config/app-config';
import { BoardsGateway } from './boards.gateway';
import { BoardsModule } from './boards.module';
import { BoardsRepository } from './boards.repository';
import { SeriesRepository } from './series/repository';
import { BoardTrashRepository } from './trash/board-trash.repository';

r3Describe('Board and series rename HTTP on PostgreSQL', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    f = await r3Fixture();
    @Global()
    @Module({
      providers: [{ provide: 'PG_POOL', useValue: f.pool }],
      exports: ['PG_POOL'],
    })
    class Database {}
    const module = await Test.createTestingModule({
      imports: [AppConfigModule.register(testConfig()), Database, BoardsModule],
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
  }, 30000);

  afterAll(async () => {
    app?.get(BoardsGateway).server.disconnectSockets(true);
    await app?.close();
    await f?.close();
  });

  function request(
    path: string,
    user?: AuthUser,
    method = 'GET',
    body?: unknown,
  ) {
    return fetch(`${base}/api/boards${path}`, {
      method,
      headers: {
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
        ...(user
          ? {
              Cookie: `token=${registeredToken(user)}`,
              'X-Session-Id': user.session!.id,
            }
          : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(8000),
    });
  }

  const rename = (path: string, user: AuthUser | undefined, name: string) =>
    request(`${path}/name`, user, 'PATCH', { name });

  async function responseBody(response: Response, status = 200) {
    const body: unknown = await response.json();
    expect({ status: response.status, body }).toMatchObject({ status });
    return body;
  }

  async function createSeries(owner: AuthUser) {
    const root = await f.board(owner, 'closed');
    const response = await request(`/${root.id}/continue`, owner, 'POST', {
      ...commandIntent(),
      expectedContinuationVersion: '0',
      seriesName: 'Original series',
      board: {
        name: 'Original next meeting',
        columns: [
          { name: 'Good', color: 'mint' },
          { name: 'Improve', color: 'violet' },
        ],
        access: { mode: 'public' },
      },
    });
    const body = (await responseBody(response, 201)) as {
      result: { refs: { boardId: string; seriesId: string } };
    };
    const { boardId: nextId, seriesId } = body.result.refs;
    await f.boards.changePhase(nextId, 'closed');
    return { root, nextId, seriesId };
  }

  async function whileBlocked(
    lock: (db: PoolClient) => Promise<unknown>,
    action: () => Promise<Response>,
  ) {
    const blocker = await f.pool.connect();
    let response: Promise<Response> | undefined;
    try {
      await blocker.query('BEGIN');
      const { pid } = (
        await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0];
      await lock(blocker);
      let completed: number | undefined;
      response = action().then((result) => {
        completed = result.status;
        return result;
      });
      const deadline = Date.now() + 3000;
      for (;;) {
        const { blocked } = (
          await f.observer.query<{ blocked: boolean }>(
            `SELECT EXISTS(SELECT 1 FROM pg_stat_activity
             WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked`,
            [pid],
          )
        ).rows[0];
        if (blocked) break;
        if (completed !== undefined || Date.now() > deadline)
          throw new Error(`Expected PostgreSQL lock wait, HTTP ${completed}`);
        await delay(20);
      }
      await blocker.query('COMMIT');
      return await response;
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
      await response?.catch(() => undefined);
    }
  }

  function interceptCommit(db: PoolClient, outcome: 'rollback' | 'unknown') {
    const query = db.query.bind(db) as (...args: unknown[]) => unknown;
    const interception = jest.spyOn(db, 'query');
    interception.mockImplementation(
      stub((...args: unknown[]) => {
        if (args[0] !== 'COMMIT') return query(...args);
        interception.mockRestore();
        if (outcome === 'rollback') return db.query('ROLLBACK');
        return db.query('COMMIT').then(() => {
          throw new Error('Simulated lost COMMIT confirmation');
        });
      }),
    );
    return () => interception.mockRestore();
  }

  it('updates current projections and preserves lineage, task state and AI inputs on closed meetings', async () => {
    const owner = await f.user('google');
    const { root, nextId, seriesId } = await createSeries(owner);
    const card = await f.cards.createCard(owner, root.columns[0], 'Input card');
    await f.pool.query(
      `INSERT INTO action_items(source_board_id,source_card_id,title,status,version)
       VALUES($1,$2,'Finish follow-up','done',3)`,
      [root.id, card.id],
    );
    const initial = await f.sessions.read(owner, async (db) => {
      const summary = await captureContext(db, root.id);
      return {
        summary,
        analytics: await buildAnalyticsSourceSnapshot(db, seriesId, owner.sub),
      };
    });
    await f.pool.query(
      `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,
       prompt_version,result_schema_version,text,generated_at,provider,model)
       VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v6','limited-markdown-v1',
       '## Saved result',clock_timestamp(),'synthetic','synthetic')`,
      [root.id, randomUUID(), initial.summary.digest],
    );
    const records = async () =>
      (
        await f.observer.query<{ data: unknown }>(
          `SELECT jsonb_build_object(
            'boards',(SELECT jsonb_agg(to_jsonb(b)-'name' ORDER BY id)
              FROM boards b WHERE series_id=$1),
            'series',(SELECT to_jsonb(s)-'name' FROM retro_series s WHERE id=$1),
            'lineage',(SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM retro_series_nodes n WHERE series_id=$1),
            'task',(SELECT to_jsonb(t) FROM action_items t WHERE source_board_id=$2),
            'summary',(SELECT to_jsonb(r) FROM board_ai_summaries r WHERE board_id=$2)
          ) AS data`,
          [seriesId, root.id],
        )
      ).rows[0].data;
    const before = await records();
    const boardName = 'Обновлённая встреча';
    const seriesName = 'Обновлённая серия';
    expect(
      await responseBody(
        await rename(`/${root.id}`, owner, `  ${boardName}  `),
      ),
    ).toEqual({ id: root.id, name: boardName });
    expect(
      await responseBody(
        await rename(`/series/${seriesId}`, owner, seriesName),
      ),
    ).toEqual({ id: seriesId, name: seriesName });

    const series = { id: seriesId, name: seriesName };
    expect(await responseBody(await request('/series/mine', owner))).toEqual({
      series: [
        {
          ...series,
          boardId: nextId,
          accessibleMeetingCount: 2,
          isOwner: true,
        },
      ],
    });
    expect(
      await responseBody(await request(`/${nextId}/series/history`, owner)),
    ).toMatchObject({
      series,
      items: [
        { id: nextId, name: 'Original next meeting', phase: 'closed' },
        { id: root.id, name: boardName, phase: 'closed' },
      ],
    });
    expect(
      await responseBody(await request(`/${root.id}/continuation`, owner)),
    ).toMatchObject({ boardId: root.id, phase: 'closed', series });
    const overview = (await responseBody(await request('/my', owner))) as {
      seriesOptions: unknown[];
      columns: { boards: { id: string }[] }[];
    };
    expect(overview.seriesOptions).toContainEqual(series);
    const renamedBoard = overview.columns
      .flatMap(({ boards }) => boards)
      .find(({ id }) => id === root.id);
    expect(renamedBoard).toMatchObject({
      id: root.id,
      name: boardName,
      series,
      aiSummary: { savedResultState: 'complete' },
    });
    expect(await records()).toEqual(before);
    await f.sessions.read(owner, async (db) => {
      expect(await readSavedSummary(db, root.id)).toEqual({
        state: 'complete',
      });
      expect(await captureContext(db, root.id)).toEqual(initial.summary);
      expect(
        await buildAnalyticsSourceSnapshot(db, seriesId, owner.sub),
      ).toEqual(initial.analytics);
      expect(await listAnalyticsScope(db, seriesId, owner.sub)).toMatchObject({
        meetings: [
          { id: root.id, name: boardName },
          { id: nextId, name: 'Original next meeting' },
        ],
      });
    });
  });

  it('rejects invalid input and non-owner writes on both routes', async () => {
    const owner = await f.user('google');
    const moderator = await f.user('github');
    const participant = await f.user('google');
    const guest = await f.user('guest');
    const { root, seriesId } = await createSeries(owner);
    await f.boards.roleSet(root.id, moderator.sub, 'moderator', 'public');
    await f.boards.withBoardTransaction(root.id, ({ client }) =>
      f.boards.recordParticipation(
        root.id,
        participant.sub,
        'active_phase',
        client,
      ),
    );
    for (const [prefix, id] of [
      ['', root.id],
      ['/series', seriesId],
    ]) {
      const path = `${prefix}/${id}`;
      await responseBody(await rename(path, undefined, 'Unauthenticated'), 401);
      for (const user of [moderator, participant, guest])
        await responseBody(await rename(path, user, 'Denied'), 403);
      for (const body of [
        [],
        {},
        { name: 7 },
        { name: ' \t\n ' },
        { name: 'x'.repeat(151) },
        { name: 'nul\u0000byte' },
      ])
        await responseBody(
          await request(`${path}/name`, owner, 'PATCH', body),
          400,
        );
      await responseBody(
        await rename(`${prefix}/not-a-uuid`, owner, 'New'),
        400,
      );
      await responseBody(
        await rename(`${prefix}/${randomUUID()}`, owner, 'New'),
        404,
      );
    }
    expect((await f.boards.getBoardById(root.id))?.name).toBe('R1 fixture');
    expect(
      await responseBody(await request('/series/mine', owner)),
    ).toMatchObject({
      series: [{ id: seriesId, name: 'Original series', isOwner: true }],
    });
  });

  it('permits a live guest owner and rejects expired, trashed and physically deleted boards', async () => {
    const guest = await f.user('guest');
    const guestBoard = await f.board(guest);
    const guestPath = `/${guestBoard.id}`;
    expect(
      await responseBody(await rename(guestPath, guest, 'Guest meeting')),
    ).toEqual({
      id: guestBoard.id,
      name: 'Guest meeting',
    });
    await f.pool.query(
      'UPDATE boards SET expires_at=clock_timestamp() WHERE id=$1',
      [guestBoard.id],
    );
    await responseBody(await rename(guestPath, guest, 'Too late'), 404);
    const owner = await f.user('google');
    const { id } = await f.board(owner, 'closed');
    const confirmation = (await responseBody(
      await request(`/${id}/delete-confirmation`, owner),
    )) as {
      commitRevision: string;
      lifecycleGeneration: string;
      actionItemsTotal: number;
    };
    await responseBody(
      await request(`/${id}`, owner, 'DELETE', {
        ...commandIntent(),
        expectedRevision: confirmation.commitRevision,
        expectedLifecycleGeneration: confirmation.lifecycleGeneration,
        confirmedActionItemsTotal: confirmation.actionItemsTotal,
      }),
    );
    await responseBody(await rename(`/${id}`, owner, 'In trash'), 404);
    await f.pool.query('DELETE FROM boards WHERE id=$1', [id]);
    await responseBody(await rename(`/${id}`, owner, 'After purge'), 404);
  });

  it('returns each committed concurrent rename and accepts a later edit', async () => {
    const owner = await f.user('google');
    const { root, seriesId } = await createSeries(owner);
    const competing = [
      { id: root.id, path: `/${root.id}`, name: 'Meeting A' },
      { id: root.id, path: `/${root.id}`, name: 'Meeting B' },
      { id: seriesId, path: `/series/${seriesId}`, name: 'Series A' },
      { id: seriesId, path: `/series/${seriesId}`, name: 'Series B' },
    ];
    await Promise.all(
      competing.map(async ({ id, path, name }) => {
        expect(await responseBody(await rename(path, owner, name))).toEqual({
          id,
          name,
        });
      }),
    );
    expect(['Meeting A', 'Meeting B']).toContain(
      (await f.boards.getBoardById(root.id))?.name,
    );
    const { rows } = await f.observer.query<{ name: string }>(
      'SELECT name FROM retro_series WHERE id=$1',
      [seriesId],
    );
    expect(['Series A', 'Series B']).toContain(rows[0].name);
    const name = 'x'.repeat(150);
    expect(
      await responseBody(await rename(`/${root.id}`, owner, name)),
    ).toEqual({ id: root.id, name });
    expect(
      await responseBody(await rename(`/series/${seriesId}`, owner, name)),
    ).toEqual({ id: seriesId, name });
  });

  it('rechecks board ownership and existence after a concurrent SQL writer', async () => {
    const owner = await f.user('google');
    const board = await f.board(owner);
    const revoked = await whileBlocked(
      async (db) => {
        await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          board.id,
        ]);
        await db.query(
          "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
          [board.id, owner.sub],
        );
      },
      () => rename(`/${board.id}`, owner, 'Stale ownership'),
    );
    await responseBody(revoked, 403);
    expect((await f.boards.getBoardById(board.id))?.name).toBe('R1 fixture');

    const other = await f.board(owner);
    const deleted = await whileBlocked(
      (db) => db.query('DELETE FROM boards WHERE id=$1', [other.id]),
      () => rename(`/${other.id}`, owner, 'Racing removal'),
    );
    await responseBody(deleted, 404);
  });

  it('rechecks every active meeting owner when a concurrent membership changes', async () => {
    const owner = await f.user('google');
    const { nextId, seriesId } = await createSeries(owner);
    const response = await whileBlocked(
      (db) =>
        db.query(
          "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
          [nextId, owner.sub],
        ),
      () => rename(`/series/${seriesId}`, owner, 'Stale series ownership'),
    );
    await responseBody(response, 403);
    expect(
      await responseBody(await request('/series/mine', owner)),
    ).toMatchObject({
      series: [{ id: seriesId, name: 'Original series', isOwner: false }],
    });
  });

  it('uses the active set after a concurrent restore changes who owns the series', async () => {
    const owner = await f.user('google');
    const otherOwner = await f.user('github');
    const { nextId, seriesId } = await createSeries(owner);
    const trash = app.get(BoardTrashRepository);
    await f.boards.transaction(async (db) => {
      const board = (await trash.lock(db, nextId))!;
      await trash.lockSeries(db, board);
      await db.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [nextId, owner.sub],
      );
      await f.boards.addOwner(nextId, otherOwner, db);
      await trash.markTrashed(db, board, otherOwner.sub);
    });

    const name = 'One active owner';
    expect(
      await responseBody(await rename(`/series/${seriesId}`, owner, name)),
    ).toEqual({
      id: seriesId,
      name,
    });
    const response = await whileBlocked(
      async (db) => {
        const board = (await trash.lock(db, nextId))!;
        await trash.lockSeries(db, board);
        await trash.restore(db, board);
      },
      () => rename(`/series/${seriesId}`, owner, 'Stale active set'),
    );
    await responseBody(response, 403);
    expect(
      await responseBody(await request('/series/mine', owner)),
    ).toMatchObject({
      series: [{ id: seriesId, name, isOwner: false }],
    });
  });

  it('resynchronizes equal-cursor clients and sends current names on reconnect', async () => {
    const owner = await f.user('google');
    const guest = await f.user('guest');
    const { root, nextId, seriesId } = await createSeries(owner);
    const sockets: Socket[] = [];

    function snapshot(socket: Socket) {
      return new Promise<TestSnapshot>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Missing board:state')),
          4000,
        );
        socket.once('board:state', (state: TestSnapshot) => {
          clearTimeout(timer);
          resolve(state);
        });
      });
    }

    async function connect(user: AuthUser, boardId: string) {
      const socket = io(base, {
        autoConnect: false,
        forceNew: true,
        reconnection: false,
        timeout: 4000,
        transports: ['websocket'],
        auth: { sessionId: user.session!.id },
        extraHeaders: {
          Cookie: `token=${registeredToken(user)}`,
          'X-Session-Id': user.session!.id,
          Origin: 'http://localhost:3000',
        },
      });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
        socket.connect();
      });
      const joinRequestId = randomUUID();
      const send = async (event: string, data = {}) =>
        (await socket.timeout(4000).emitWithAck(event, {
          boardId,
          joinRequestId,
          requestId: randomUUID(),
          ...commandIntent(),
          ...data,
        })) as TestCommandAck;
      const [state, ack] = await Promise.all([
        snapshot(socket),
        send('board:join', {
          boardProtocol: 'anonymous-v3',
          admissionId: randomUUID(),
          admissionMode: 'enter',
        }),
      ]);
      expect(ack.ok).toBe(true);
      return { socket, state, send };
    }

    function progress({ send, state }: Awaited<ReturnType<typeof connect>>) {
      return send('board:progress', {
        subscriptionId: state.subscriptionId,
        known: { epoch: state.epoch, revision: state.revision },
      });
    }

    async function sync(client: Awaited<ReturnType<typeof connect>>) {
      const [state, ack] = await Promise.all([
        snapshot(client.socket),
        client.send('board:sync'),
      ]);
      expect(ack.ok).toBe(true);
      return state;
    }

    try {
      const host = await connect(owner, root.id);
      const viewer = await connect(guest, root.id);
      const sibling = await connect(owner, nextId);
      host.state = await sync(host);
      viewer.state = await sync(viewer);
      sibling.state = await sync(sibling);
      await responseBody(await rename(`/${root.id}`, guest, 'Denied'), 403);
      expect(await progress(viewer)).toMatchObject({
        ok: true,
        needsSync: false,
      });

      const boardName = 'Live meeting name';
      const series = { id: seriesId, name: 'Live series name' };
      await responseBody(await rename(`/${root.id}`, owner, boardName));
      expect(await progress(viewer)).toMatchObject({
        ok: true,
        epoch: viewer.state.epoch,
        revision: viewer.state.revision,
        needsSync: true,
      });
      expect(await progress(sibling)).toMatchObject({
        ok: true,
        needsSync: false,
      });
      viewer.state = await sync(viewer);
      expect(viewer.state).toMatchObject({
        board: {
          name: boardName,
          series: { id: seriesId, name: 'Original series' },
        },
      });
      await responseBody(
        await rename(`/series/${seriesId}`, owner, series.name),
      );

      for (const [client, name] of [
        [host, boardName],
        [viewer, boardName],
        [sibling, 'Original next meeting'],
      ] as const) {
        expect(await progress(client)).toMatchObject({
          ok: true,
          epoch: client.state.epoch,
          revision: client.state.revision,
          needsSync: true,
        });
        client.state = await sync(client);
        expect(client.state).toMatchObject({
          board: { name, series, phase: 'closed' },
        });
        expect(await progress(client)).toMatchObject({
          ok: true,
          needsSync: false,
        });
      }

      viewer.socket.disconnect();
      const reconnected = await connect(guest, root.id);
      expect(reconnected.state).toMatchObject({
        board: { name: boardName, series },
      });
      reconnected.state = await sync(reconnected);

      const boards = app.get<BoardsRepository>(BoardsRepository);
      const renameBoard = boards.renameBoard.bind(
        boards,
      ) as BoardsRepository['renameBoard'];
      for (const outcome of ['rollback', 'unknown'] as const) {
        const name = `Board after ${outcome}`;
        let restore: (() => void) | undefined;
        const mutation = jest
          .spyOn(boards, 'renameBoard')
          .mockImplementationOnce(async (db, id, label) => {
            const result = await renameBoard(db, id, label);
            restore = interceptCommit(db, outcome);
            return result;
          });
        try {
          const response = await rename(`/${root.id}`, owner, name);
          const unknown = outcome === 'unknown';
          expect(
            await responseBody(response, unknown ? 503 : 500),
          ).toMatchObject({
            code: unknown ? 'COMMIT_UNKNOWN' : 'SERVER_ERROR',
          });
          expect(await progress(reconnected)).toMatchObject({
            ok: true,
            revision: reconnected.state.revision,
            needsSync: unknown,
          });
          expect((await f.boards.getBoardById(root.id))?.name).toBe(
            unknown ? name : boardName,
          );
          if (unknown) {
            reconnected.state = await sync(reconnected);
            expect(reconnected.state).toMatchObject({
              board: { name, series },
            });
            expect(
              await responseBody(await rename(`/${root.id}`, owner, name)),
            ).toEqual({ id: root.id, name });
            expect(await progress(reconnected)).toMatchObject({
              ok: true,
              needsSync: false,
            });
          }
        } finally {
          restore?.();
          mutation.mockRestore();
        }
      }

      const seriesRepository = app.get<SeriesRepository>(SeriesRepository);
      const renameSeries = seriesRepository.rename.bind(
        seriesRepository,
      ) as SeriesRepository['rename'];
      let restore: (() => void) | undefined;
      const mutation = jest
        .spyOn(seriesRepository, 'rename')
        .mockImplementationOnce(async (db, id, label) => {
          const result = await renameSeries(db, id, label);
          restore = interceptCommit(db, 'unknown');
          return result;
        });
      try {
        const name = 'Series after unknown';
        expect(
          await responseBody(
            await rename(`/series/${seriesId}`, owner, name),
            503,
          ),
        ).toMatchObject({
          code: 'COMMIT_UNKNOWN',
        });
        for (const client of [reconnected, sibling]) {
          expect(await progress(client)).toMatchObject({
            ok: true,
            revision: client.state.revision,
            needsSync: true,
          });
          client.state = await sync(client);
          expect(client.state).toMatchObject({
            board: { series: { id: seriesId, name } },
          });
        }
        expect(
          await responseBody(await rename(`/series/${seriesId}`, owner, name)),
        ).toEqual({ id: seriesId, name });
        expect(await progress(sibling)).toMatchObject({
          ok: true,
          needsSync: false,
        });
      } finally {
        restore?.();
        mutation.mockRestore();
      }
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  }, 12000);
});
