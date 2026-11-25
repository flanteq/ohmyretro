import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { Global, Module, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { io, Socket } from 'socket.io-client';
import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { registeredToken } from '../../test/auth-fixture';
import { BoardsModule } from './boards.module';
import { BoardsGateway } from './boards.gateway';
import type { DurableSuccess } from './boards.gateway';
import { AuthModule } from '../auth/auth.module';
import { AuthContextMiddleware } from '../auth/auth.middleware';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { RateLimiter } from '../auth/rate-limiter';
import type { AuthUser } from '../auth/auth.context';
type StreamEvent = {
  changes: { event: string; payload: Record<string, unknown> }[];
  revision: number;
};

r3Describe('R7 real HTTP and WS contract', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    app: INestApplication,
    base: string;
  const sockets: Socket[] = [];
  const origin = 'http://localhost:3000';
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
  });
  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    app?.get(BoardsGateway).server.disconnectSockets(true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await app?.close();
    await f?.close();
  });
  async function request(
    path: string,
    user: AuthUser,
    body?: unknown,
    method?: string,
  ) {
    return fetch(base + path, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        Cookie: `token=${registeredToken(user)}`,
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Session-Id': user.session!.id,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function connect(user: AuthUser) {
    const socket = io(base, {
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId: user.session!.id },
      extraHeaders: {
        Cookie: `token=${registeredToken(user)}`,
        Origin: origin,
      },
    });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    return socket;
  }
  it('delivers HTTP effects to existing subscriptions, preserves cached snapshots and personal no-join reads', async () => {
    const owner = await f.user('google'),
      assignee = await f.user('github'),
      board = await f.board(owner, 'discussion', 'isolated-password');
    await f.boards.roleSet(board.id, assignee.sub, 'readonly', 'protected');
    const ownerSocket = await connect(owner),
      joinRequestId = randomUUID(),
      admissionId = randomUUID();
    expect(
      await ownerSocket.timeout(5000).emitWithAck('board:join', {
        boardId: board.id,
        joinRequestId,
        requestId: randomUUID(),
        admissionId,
        boardProtocol: 'anonymous-v3' as const,
        admissionMode: 'enter',
      }),
    ).toMatchObject({ ok: true });
    const initialState = new Promise<unknown>((resolve) =>
      ownerSocket.once('board:state', resolve),
    );
    expect(
      await ownerSocket.timeout(5000).emitWithAck('board:sync', {
        boardId: board.id,
        joinRequestId,
        requestId: randomUUID(),
      }),
    ).toMatchObject({ ok: true });
    expect(await initialState).toMatchObject({
      actionItems: [],
      board: { actionItemCapabilities: { canCreate: true } },
    });
    const creation = {
      ...commandIntent(),
      boardId: board.id,
      joinRequestId,
      title: 'Manual decision <img>',
      description: 'Body',
      assigneeId: assignee.sub,
      dueDate: '9999-12-31',
    };
    const firstEvent = new Promise<StreamEvent>((resolve) =>
      ownerSocket.once('board:event', resolve),
    );
    const created = (await ownerSocket
      .timeout(5000)
      .emitWithAck('action-item:create', creation)) as DurableSuccess;
    expect(created).toMatchObject({ ok: true });
    const id = created.result.refs.actionItemId as string;
    const event = await firstEvent;
    expect(event.changes).toMatchObject([
      {
        event: 'event:action-item:upsert',
        payload: { id, version: '1', assignee: { id: assignee.sub } },
      },
    ]);
    expect(event.changes[0].payload.capabilities).toBeUndefined();
    expect(event.revision).toBe(created.stream!.revision);
    const beforeAdmissions = (
      await f.pool.query(
        'SELECT * FROM board_admissions WHERE board_id=$1 AND user_id=$2',
        [board.id, assignee.sub],
      )
    ).rowCount;
    const personal = await request('/api/action-items/my', assignee);
    expect(personal.status).toBe(200);
    expect(personal.headers.get('cache-control')).toBe('no-store');
    expect(await personal.json()).toMatchObject({
      items: [
        {
          id,
          version: '1',
          board: { id: board.id },
          capabilities: { allowedStatuses: ['open', 'in_progress', 'done'] },
        },
      ],
    });
    expect(
      (
        await f.pool.query(
          'SELECT * FROM board_admissions WHERE board_id=$1 AND user_id=$2',
          [board.id, assignee.sub],
        )
      ).rowCount,
    ).toBe(beforeAdmissions);
    expect(
      (
        await f.pool.query(
          'SELECT * FROM board_members WHERE board_id=$1 AND user_id=$2 AND qualified_at IS NOT NULL',
          [board.id, assignee.sub],
        )
      ).rowCount,
    ).toBe(0);
    const intent = { ...commandIntent(), expectedVersion: '1', status: 'done' };
    const delta = new Promise<StreamEvent>((resolve) =>
      ownerSocket.once('board:event', resolve),
    );
    const response = await request(
      `/api/boards/${board.id}/action-items/${id}/status`,
      assignee,
      intent,
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      ok: true,
      stream: null,
      value: { version: '2', status: 'done' },
    });
    expect((await delta).changes).toMatchObject([
      {
        event: 'event:action-item:upsert',
        payload: { id, version: '2', status: 'done' },
      },
    ]);
    const assigneeSocket = await connect(assignee),
      assigneeJoin = randomUUID();
    expect(
      await assigneeSocket.timeout(5000).emitWithAck('board:join', {
        boardId: board.id,
        joinRequestId: assigneeJoin,
        requestId: randomUUID(),
        admissionId: randomUUID(),
        boardProtocol: 'anonymous-v3' as const,
        admissionMode: 'enter',
      }),
    ).toMatchObject({ ok: true });
    expect(
      await assigneeSocket.timeout(5000).emitWithAck('action-item:status:set', {
        ...intent,
        boardId: board.id,
        joinRequestId: assigneeJoin,
        actionItemId: id,
      }),
    ).toMatchObject({
      ok: true,
      replayed: true,
      result: { refs: { actionItemId: id } },
    });
    const state = new Promise<unknown>((resolve) =>
      ownerSocket.once('board:state', resolve),
    );
    await ownerSocket.timeout(5000).emitWithAck('board:sync', {
      boardId: board.id,
      joinRequestId,
      requestId: randomUUID(),
    });
    expect(await state).toMatchObject({
      actionItems: [
        {
          id,
          version: '2',
          status: 'done',
          capabilities: { canEditMetadata: true },
        },
      ],
    });
    const candidates = await request(
      `/api/boards/${board.id}/action-items/assignee-candidates`,
      owner,
    );
    expect(candidates.status).toBe(200);
    expect(await candidates.json()).toMatchObject({
      candidates: expect.arrayContaining([
        { id: assignee.sub, name: assignee.name, discriminator: assignee.sub },
      ]) as unknown,
    });
    const update = (await ownerSocket
      .timeout(5000)
      .emitWithAck('action-item:update', {
        ...commandIntent(),
        boardId: board.id,
        joinRequestId,
        actionItemId: id,
        expectedVersion: '2',
        patch: { assigneeId: null },
      })) as DurableSuccess;
    expect(update).toMatchObject({ ok: true });
    const strict = await request(`/api/action-items/my/${id}`, assignee);
    expect(strict.status).toBe(404);
    expect(await strict.json()).toMatchObject({
      code: 'ACTION_ITEM_NOT_FOUND',
    });
    const generic = await request(
      `/api/boards/${board.id}/action-items/${id}`,
      owner,
    );
    expect(generic.status).toBe(200);
    expect(await generic.json()).toMatchObject({
      actionItem: { id, version: '3', assignee: null },
    });
    const bad = await request(
      `/api/boards/${board.id}/action-items/${id}/status`,
      owner,
      { ...commandIntent(), expectedVersion: '1', status: 'done' },
    );
    expect(bad.status).toBe(409);
    expect(await bad.json()).toMatchObject({
      code: 'ACTION_ITEM_VERSION_CONFLICT',
    });
    const preview = await request(
      `/api/boards/${board.id}/delete-confirmation`,
      owner,
    );
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      boardId: board.id,
      commitRevision: expect.any(String) as unknown,
      actionItemsTotal: 1,
      actionItemsOpen: 0,
    });
  });
  it('shares confirmed HTTP/WS delete receipts, publishes ID-only removal, exposes fresh UTC/caps and replays old writes as resourceGone', async () => {
    const owner = await f.user('google'),
      assignee = await f.user('github'),
      board = await f.board(owner, 'discussion', 'isolated-password');
    await f.boards.roleSet(board.id, assignee.sub, 'readonly', 'protected');
    const item = await f.sessions.read(owner, (db) =>
      f.actionItems.repo.create(
        board.id,
        null,
        {
          title: 'To delete',
          description: 'Private',
          assigneeId: assignee.sub,
          dueDate: null,
        },
        db,
      ),
    );
    const socket = await connect(owner),
      joinRequestId = randomUUID();
    expect(
      await socket.timeout(5000).emitWithAck('board:join', {
        boardId: board.id,
        joinRequestId,
        requestId: randomUUID(),
        admissionId: randomUUID(),
        boardProtocol: 'anonymous-v3' as const,
        admissionMode: 'enter',
      }),
    ).toMatchObject({ ok: true });
    const state = new Promise<unknown>((resolve) =>
      socket.once('board:state', resolve),
    );
    await socket.timeout(5000).emitWithAck('board:sync', {
      boardId: board.id,
      joinRequestId,
      requestId: randomUUID(),
    });
    expect(await state).toMatchObject({
      todayUtc: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown,
      actionItems: [{ id: item.id, capabilities: { canDelete: true } }],
    });
    const path = `/api/boards/${board.id}/action-items/${item.id}`;
    const admissions = (
      await f.pool.query(
        'SELECT * FROM board_admissions WHERE board_id=$1 AND user_id=$2',
        [board.id, assignee.sub],
      )
    ).rowCount;
    expect(
      await (await request(`/api/action-items/my/${item.id}`, assignee)).json(),
    ).toMatchObject({
      todayUtc: expect.any(String) as unknown,
      actionItem: { capabilities: { canDelete: false } },
    });
    const update = {
      ...commandIntent(),
      expectedVersion: '1',
      patch: { title: 'Before deletion' },
    };
    expect(
      await socket.timeout(5000).emitWithAck('action-item:update', {
        ...update,
        boardId: board.id,
        actionItemId: item.id,
        joinRequestId,
      }),
    ).toMatchObject({ ok: true });
    const input = { ...commandIntent(), expectedVersion: '2', confirmed: true };
    expect(
      (await request(path, owner, { ...input, confirmed: false }, 'DELETE'))
        .status,
    ).toBe(400);
    expect((await request(path, assignee, input, 'DELETE')).status).toBe(403);
    const delta = new Promise<StreamEvent>((resolve) =>
      socket.once('board:event', resolve),
    );
    const response = await request(path, owner, input, 'DELETE');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      value: null,
      result: {
        refs: { boardId: board.id, actionItemId: item.id },
        resourceGone: true,
      },
    });
    expect((await delta).changes).toEqual([
      {
        event: 'event:action-item:delete',
        payload: { id: item.id, boardId: board.id },
      },
    ]);
    expect(
      await socket.timeout(5000).emitWithAck('action-item:delete', {
        ...input,
        boardId: board.id,
        actionItemId: item.id,
        joinRequestId,
      }),
    ).toMatchObject({
      ok: true,
      replayed: true,
      result: { resourceGone: true },
    });
    expect(
      await (await request(path, owner, update, 'PATCH')).json(),
    ).toMatchObject({
      ok: true,
      replayed: true,
      value: null,
      result: { resourceGone: true },
    });
    expect((await request(path, owner)).status).toBe(404);
    expect(
      await (
        await request(`/api/boards/${board.id}/action-items`, owner)
      ).json(),
    ).toMatchObject({ items: [], todayUtc: expect.any(String) as unknown });
    expect(
      (
        await f.pool.query(
          'SELECT * FROM board_admissions WHERE board_id=$1 AND user_id=$2',
          [board.id, assignee.sub],
        )
      ).rowCount,
    ).toBe(admissions);
  });
});
