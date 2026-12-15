import { randomUUID } from 'node:crypto';
import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { Global, Module, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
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
import { SeriesRepository } from './series/repository';
import type { ContinueInput } from './series/types';
import type { SeriesService } from './series/service';
import type { BoardsService } from './boards.service';
import type { commandError } from './board-command.types';

type Context = Awaited<ReturnType<SeriesService['context']>>;
type MineResult = Awaited<ReturnType<SeriesService['mine']>>;
type ContinueResult = Awaited<ReturnType<SeriesService['continue']>>;
type HistoryResult = Awaited<ReturnType<SeriesService['history']>>;
type InheritedResult = Awaited<ReturnType<SeriesService['inherited']>>;
type MyBoardsResult = Awaited<ReturnType<BoardsService['getBoardsByUser']>>;
async function decode<T>(response: Response): Promise<T> {
  const value: unknown = await response.json();
  return value as T;
}
function readableRefs(result: ContinueResult) {
  const { boardId, previousBoardId, seriesId } = result.result.refs;
  if (!boardId || !previousBoardId || !seriesId)
    throw new Error('Expected readable continuation references');
  return { boardId, previousBoardId, seriesId };
}
function slotVersion(context: Context) {
  const version = context.continuation.version;
  if (typeof version !== 'string')
    throw new Error('Expected leader slot version');
  return version;
}

r3Describe('R8 HTTP contract with real auth/session/SQL/projections', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    app: INestApplication,
    base: string;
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
      app.get<SessionService>(SessionService),
      app.get<SecuritySettings>(SecuritySettings),
      app.get<RateLimiter>(RateLimiter),
    );
    app.use(middleware.use.bind(middleware));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(async () => {
    app?.get<BoardsGateway>(BoardsGateway).server.disconnectSockets(true);
    await app?.close();
    await f?.close();
  });
  function request(
    path: string,
    user: AuthUser,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
  ) {
    return fetch(base + path, {
      method,
      headers: {
        Cookie: `token=${registeredToken(user)}`,
        Origin: 'http://localhost:3000',
        'Content-Type': 'application/json',
        'X-Session-Id': user.session!.id,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function context(id: string, user: AuthUser) {
    const response = await request(`/api/boards/${id}/continuation`, user);
    expect(response.status).toBe(200);
    return decode<Context>(response);
  }
  function body(version = '0', seriesName?: string): ContinueInput {
    return {
      ...commandIntent(),
      expectedContinuationVersion: version,
      board: {
        name: 'HTTP child',
        columns: [
          { name: 'First', color: 'mint' },
          { name: 'Second', color: 'violet' },
        ],
        access: { mode: 'public' },
      },
      ...(seriesName ? { seriesName } : {}),
    };
  }
  it('lists series by qualified accessible meetings and counts the accessible history', async () => {
    const owner = await f.user('google');
    const member = await f.user('google');
    const visitor = await f.user('google');
    const guest = await f.user('guest');
    const root = await f.board(owner, 'closed');
    const personalRoot = await f.board(member, 'closed');
    const append = async (id: string, user: AuthUser, input: ContinueInput) => {
      const response = await request(`/api/boards/${id}/continue`, user, input);
      expect(response.status).toBe(201);
      return readableRefs(await decode<ContinueResult>(response));
    };
    const publicMeeting = await append(root.id, owner, body('0', 'Team'));
    await f.boards.changePhase(publicMeeting.boardId, 'closed');
    const protectedInput = body();
    protectedInput.board.access = { mode: 'protected', password: 'team-pass' };
    const privateMeeting = await append(
      publicMeeting.boardId,
      owner,
      protectedInput,
    );
    const personal = await append(
      personalRoot.id,
      member,
      body('0', 'Personal'),
    );
    await f.pool.query(
      `UPDATE boards SET created_at=CASE id WHEN $1 THEN '2026-01-03'::timestamptz
         WHEN $2 THEN '2026-01-02'::timestamptz WHEN $3 THEN '2026-01-01'::timestamptz
         ELSE '2025-12-31'::timestamptz END
       WHERE id IN ($1,$2,$3,$4,$5)`,
      [
        personal.boardId,
        privateMeeting.boardId,
        publicMeeting.boardId,
        root.id,
        personalRoot.id,
      ],
    );
    for (const user of [member, guest])
      await f.boards.withBoardTransaction(publicMeeting.boardId, ({ client }) =>
        f.boards.recordParticipation(
          publicMeeting.boardId,
          user.sub,
          'active_phase',
          client,
        ),
      );
    await f.boards.roleSet(
      privateMeeting.boardId,
      member.sub,
      'moderator',
      'protected',
    );
    await f.boards.roleSet(
      privateMeeting.boardId,
      visitor.sub,
      'participant',
      'protected',
    );

    const path = '/api/boards/series/mine';
    const read = async (user: AuthUser) => {
      const response = await request(path, user);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      return (await decode<MineResult>(response)).series;
    };
    const unauthenticated = await fetch(base + path);
    expect(unauthenticated.status).toBe(401);
    const personalEntry = {
      id: personal.seriesId,
      name: 'Personal',
      boardId: personal.boardId,
      accessibleMeetingCount: 2,
      isOwner: true,
    };
    const teamEntry = {
      id: publicMeeting.seriesId,
      name: 'Team',
      boardId: privateMeeting.boardId,
      accessibleMeetingCount: 3,
      isOwner: false,
    };
    expect(await read(member)).toEqual([teamEntry, personalEntry]);
    expect(await read(owner)).toEqual([{ ...teamEntry, isOwner: true }]);
    expect(await read(visitor)).toEqual([]);
    expect(await read(guest)).toEqual([]);

    // Both the chosen board and count see the same ACL snapshot during a revoke.
    await f.boards.withBoardTransaction(
      privateMeeting.boardId,
      async ({ client }) => {
        await client.query(
          'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
          [privateMeeting.boardId, member.sub],
        );
        expect(await read(member)).toEqual([teamEntry, personalEntry]);
      },
    );
    expect(await read(member)).toEqual([
      {
        ...teamEntry,
        boardId: publicMeeting.boardId,
        accessibleMeetingCount: 2,
      },
      personalEntry,
    ]);
    const history = await decode<HistoryResult>(
      await request(
        `/api/boards/${publicMeeting.boardId}/series/history`,
        member,
      ),
    );
    expect(history.items.map((item) => item.id)).toEqual([
      publicMeeting.boardId,
      root.id,
    ]);

    const boardPath = `/api/boards/${publicMeeting.boardId}`;
    const confirmation = await request(
      boardPath + '/delete-confirmation',
      owner,
    );
    expect(confirmation.status).toBe(200);
    const { commitRevision, lifecycleGeneration, actionItemsTotal } =
      await decode<{
        commitRevision: string;
        lifecycleGeneration: string;
        actionItemsTotal: number;
      }>(confirmation);
    const trashed = await request(
      boardPath,
      owner,
      {
        ...commandIntent(),
        expectedRevision: commitRevision,
        expectedLifecycleGeneration: lifecycleGeneration,
        confirmedActionItemsTotal: actionItemsTotal,
      },
      'DELETE',
    );
    expect(trashed.status).toBe(200);
    expect(await trashed.json()).toMatchObject({
      lifecycle: { state: 'trashed' },
    });
    expect(await read(member)).toEqual([personalEntry]);
    expect(await read(owner)).toEqual([
      { ...teamEntry, accessibleMeetingCount: 2, isOwner: true },
    ]);
    await f.boards.deleteBoard(privateMeeting.boardId);
    expect(await read(owner)).toEqual([
      {
        ...teamEntry,
        boardId: root.id,
        accessibleMeetingCount: 1,
        isOwner: true,
      },
    ]);
    await f.sessions.revoke(member.session!);
    expect((await request(path, member)).status).toBe(401);
  });
  it('orders my series by the latest accessible closed meeting and places unfinished series last', async () => {
    const reader = await f.user('google');
    const catalog = await f.boards.transaction(async (db) => {
      async function seed(
        name: string,
        meetings: {
          date: string;
          phase: 'closed' | 'discussion';
          access: 'qualified' | 'public' | 'protected' | 'trashed';
        }[],
      ) {
        const seriesId = randomUUID();
        await db.query('INSERT INTO retro_series(id,name) VALUES($1,$2)', [
          seriesId,
          name,
        ]);
        const boardIds: string[] = [];
        for (const { date, phase, access } of meetings) {
          const boardId = randomUUID();
          await db.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [boardId, seriesId, boardIds.at(-1) ?? null],
          );
          await db.query(
            `INSERT INTO boards(id,name,series_id,created_at,phase,password_hash,lifecycle_generation,
                  commit_revision,trashed_at,trash_purge_at)
             VALUES($1,$2,$3,$4,$5,CASE WHEN $6='protected' THEN 'fixture-only' END,
                  CASE WHEN $6='trashed' THEN 1 ELSE 0 END,CASE WHEN $6='trashed' THEN 1 ELSE 0 END,
                  CASE WHEN $6='trashed' THEN now() END,CASE WHEN $6='trashed' THEN now()+interval '1 day' END)`,
            [boardId, name, seriesId, date, phase, access],
          );
          if (access !== 'public')
            await db.query(
              `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
               VALUES($1,$2,CASE WHEN $3<>'protected' THEN 'participant'::board_role END,now(),'active_phase')`,
              [boardId, reader.sub, access],
            );
          boardIds.push(boardId);
        }
        return { seriesId, boardIds };
      }

      const early = await seed('Older closing date', [
        { date: '2026-01-01', phase: 'closed', access: 'qualified' },
        { date: '2026-05-01', phase: 'discussion', access: 'qualified' },
        { date: '2026-05-02', phase: 'closed', access: 'protected' },
        { date: '2026-05-03', phase: 'closed', access: 'trashed' },
      ]);
      const latest = await seed('Latest accessible closing date', [
        { date: '2025-12-01', phase: 'closed', access: 'qualified' },
        { date: '2026-02-01', phase: 'closed', access: 'public' },
      ]);
      const newestUnfinished = await seed('Latest unfinished meeting', [
        { date: '2026-06-01', phase: 'discussion', access: 'qualified' },
        { date: '2026-07-02', phase: 'discussion', access: 'public' },
      ]);
      const otherUnfinished = await seed('Other unfinished meeting', [
        { date: '2026-07-01', phase: 'discussion', access: 'qualified' },
      ]);
      return { early, latest, newestUnfinished, otherUnfinished };
    });

    const response = await request('/api/boards/series/mine', reader);
    expect(response.status).toBe(200);
    const { series } = await decode<MineResult>(response);
    const { early, latest, newestUnfinished, otherUnfinished } = catalog;
    expect(
      series.map(({ id, boardId, accessibleMeetingCount }) => [
        id,
        boardId,
        accessibleMeetingCount,
      ]),
    ).toEqual([
      [latest.seriesId, latest.boardIds[0], 2],
      [early.seriesId, early.boardIds[1], 2],
      [newestUnfinished.seriesId, newestUnfinished.boardIds[0], 2],
      [otherUnfinished.seriesId, otherUnfinished.boardIds[0], 1],
    ]);
  });
  it('C1 response fields, no hidden board DTO, replay precedence, generic409, history exact keys, inherited source identities', async () => {
    const owner = await f.user('google'),
      parent = await f.board(owner, 'closed'),
      path = `/api/boards/${parent.id}`;
    const ctx = await request(path + '/continuation', owner);
    expect(ctx.status).toBe(200);
    expect(ctx.headers.get('cache-control')).toBe('no-store');
    expect(await decode<Context>(ctx)).toMatchObject({
      isGuest: false,
      series: null,
      continuation: { version: '0', canContinue: true },
    });
    const input = body('0', 'HTTP Team'),
      made = await request(path + '/continue', owner, input);
    expect(made.status).toBe(201);
    const data = await decode<ContinueResult>(made),
      refs = readableRefs(data);
    expect(data).not.toHaveProperty('board');
    expect(data).not.toHaveProperty('createdAt');
    expect(data).toMatchObject({
      ok: true,
      replayed: false,
      status: 'applied',
      url: `/board/${refs.boardId}`,
    });
    expect(
      (
        await decode<ContinueResult>(
          await request(path + '/continue', owner, input),
        )
      ).replayed,
    ).toBe(true);
    const loser = await request(
      path + '/continue',
      owner,
      body('0', 'old name'),
    );
    expect(loser.status).toBe(409);
    expect(await decode<ReturnType<typeof commandError>>(loser)).toMatchObject({
      code: 'SERIES_CONTINUATION_STALE',
    });
    const latest = await context(parent.id, owner),
      occupied = await request(
        path + '/continue',
        owner,
        body(slotVersion(latest)),
      );
    expect(occupied.status).toBe(409);
    const conflict = await decode<ReturnType<typeof commandError>>(occupied);
    expect(conflict.code).toBe('SERIES_CONTINUATION_CONFLICT');
    expect(conflict).not.toHaveProperty('existingBoard');
    const history = await decode<HistoryResult>(
      await request(path + '/series/history', owner),
    );
    expect(history.items).toHaveLength(2);
    expect(Object.keys(history.items[0]).sort()).toEqual([
      'anonymous',
      'createdAt',
      'id',
      'lifecycleGeneration',
      'name',
      'phase',
    ]);
    for (const item of history.items) {
      expect(item.anonymous).toBe(false);
    }
    const item = await f.sessions.read(owner, (db) =>
      f.actionItems.repo.create(
        parent.id,
        null,
        {
          title: 'Still unfinished',
          description: '',
          assigneeId: null,
          dueDate: null,
        },
        db,
      ),
    );
    const inherited = await decode<InheritedResult>(
      await request(`/api/boards/${refs.boardId}/series/action-items`, owner),
    );
    expect(inherited.items).toHaveLength(1);
    expect(inherited.items[0]).toMatchObject({
      id: item.id,
      boardId: parent.id,
      board: { id: parent.id },
      capabilities: { canEditMetadata: true },
    });
    const list = await decode<MyBoardsResult>(
      await request('/api/boards/my?series=' + refs.seriesId, owner),
    );
    expect(list.seriesOptions).toEqual([
      { id: refs.seriesId, name: 'HTTP Team' },
    ]);
    expect(list.columns[0].boards).toHaveLength(2);
    expect(
      list.columns[0].boards.find((b) => b?.id === parent.id),
    ).toMatchObject({
      isGuest: false,
      series: { name: 'HTTP Team' },
      continuation: { canContinue: true },
    });
  });
  it('malformed date/phase/strict privilege fields reject400; source denied leaves anchor readable; no parent password in context', async () => {
    const owner = await f.user('google'),
      parent = await f.board(owner, 'closed', 'secret');
    for (const query of [
      'phase=all',
      'createdFrom=2026-02-31',
      'q=a&q=b',
      'createdFrom=2026-02-02&createdTo=2026-01-01',
    ])
      expect((await request('/api/boards/my?' + query, owner)).status).toBe(
        400,
      );
    const input = body('0', 'Strict'),
      bad = await request(`/api/boards/${parent.id}/continue`, owner, {
        ...input,
        owner: 'override',
      });
    expect(bad.status).toBe(400);
    const ctx = await context(parent.id, owner);
    expect(JSON.stringify(ctx)).not.toContain('password_hash');
    expect(ctx.seed.accessMode).toBe('protected');
  });
  it('postcommit child role revoke masks applied false replay flag, then masks replay without leaking cached URL/refs', async () => {
    const owner = await f.user('google'),
      mod = await f.user('google'),
      parent = await f.board(owner, 'closed', 'old');
    await f.boards.roleSet(parent.id, mod.sub, 'moderator', 'protected');
    const input = body('0', 'Masked applied');
    input.board.access = { mode: 'protected', password: 'fresh' };
    const repo = app.get<SeriesRepository>(SeriesRepository),
      original = new SeriesRepository();
    const hook = jest
      .spyOn(repo, 'disclosure')
      .mockImplementationOnce(async (db, sub, p, c) => {
        await f.boards.withBoardTransaction(c, async ({ client }) => {
          await client.query(
            'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
            [c, sub],
          );
        });
        return original.disclosure(db, sub, p, c);
      });
    try {
      const response = await request(
        `/api/boards/${parent.id}/continue`,
        mod,
        input,
      );
      expect(response.status).toBe(201);
      const data = await decode<ContinueResult>(response);
      expect(data).toMatchObject({
        replayed: false,
        result: { refs: {}, resourceGone: true },
      });
      expect(data).not.toHaveProperty('url');
      const replay = await decode<ContinueResult>(
        await request(`/api/boards/${parent.id}/continue`, mod, input),
      );
      expect(replay).toMatchObject({
        replayed: true,
        result: { refs: {}, resourceGone: true },
      });
      expect(replay).not.toHaveProperty('url');
    } finally {
      hook.mockRestore();
    }
  });
  it('HTTP context skips deleted successors, chooses first live before ACL and never returns a farther accessible board instead', async () => {
    const owner = await f.user('google'),
      mod = await f.user('google'),
      one = await f.board(owner, 'closed');
    await f.boards.roleSet(one.id, mod.sub, 'moderator', 'public');
    const append = async (id: string, name?: string) => {
      const ctx = await context(id, owner),
        made = await request(
          `/api/boards/${id}/continue`,
          owner,
          body(slotVersion(ctx), name),
        );
      expect(made.status).toBe(201);
      return readableRefs(await decode<ContinueResult>(made)).boardId;
    };
    const two = await append(one.id, 'HTTP logical');
    await f.boards.changePhase(two, 'closed');
    const three = await append(two);
    await f.boards.changePhase(three, 'closed');
    const four = await append(three);
    await f.boards.changePhase(four, 'closed');
    const five = await append(four);
    await f.boards.deleteBoard(three);
    const read = async () => (await context(two, mod)).continuation;
    expect((await read()).existingBoard?.id).toBe(four);
    await f.boards.withBoardTransaction(four, async ({ client }) => {
      await client.query(
        "UPDATE boards SET password_hash='protected' WHERE id=$1",
        [four],
      );
      await client.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [four, mod.sub],
      );
    });
    const denied = await read();
    expect(denied.unavailableReason).toBe('occupied');
    expect(denied).not.toHaveProperty('existingBoard');
    expect(JSON.stringify(denied)).not.toContain(five);
    await f.boards.deleteBoard(four);
    expect((await read()).existingBoard?.id).toBe(five);
  });
});
