import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { Global, Module, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { io, Socket } from 'socket.io-client';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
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
import { errorStatus } from './board-command.types';
import type {
  ActionItemCore,
  ActionItemStatus,
  PersonalActionItemCounts,
} from '../action-items/types';

r3Describe(
  'C7 action items browsing and canonical HTTP metadata writes',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    let app: INestApplication, base: string;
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
    function request(
      path: string,
      user: AuthUser,
      body?: unknown,
      method = body === undefined ? 'GET' : 'PATCH',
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
    async function setup(password: string | null = null) {
      const owner = await f.user('google'),
        board = await f.board(owner, 'discussion', password);
      return { owner, board, path: `/api/boards/${board.id}/action-items` };
    }
    async function seed(
      s: Awaited<ReturnType<typeof setup>>,
      extra: Partial<ActionItemCore> = {},
    ) {
      const item = await f.sessions.read(s.owner, (db) =>
        f.actionItems.repo.create(
          s.board.id,
          extra.sourceCardId ?? null,
          {
            title: extra.title ?? 'Decision',
            description: 'Body',
            assigneeId: extra.assigneeId ?? null,
            dueDate: extra.dueDate ?? null,
          },
          db,
        ),
      );
      if (extra.status)
        await f.pool.query(
          "UPDATE action_items SET status=$2,cancelled_at=CASE WHEN $2='cancelled' THEN clock_timestamp() ELSE NULL END WHERE id=$1",
          [item.id, extra.status],
        );
      return item;
    }
    async function join(user: AuthUser, boardId: string) {
      const socket = io(base, {
        transports: ['websocket'],
        reconnection: false,
        auth: { sessionId: user.session!.id },
        extraHeaders: {
          Cookie: `token=${registeredToken(user)}`,
          Origin: 'http://localhost:3000',
        },
      });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      });
      const joinRequestId = randomUUID();
      expect(
        await socket.timeout(5000).emitWithAck('board:join', {
          boardId,
          joinRequestId,
          requestId: randomUUID(),
          admissionId: randomUUID(),
          boardProtocol: 'anonymous-v3' as const,
          admissionMode: 'enter',
        }),
      ).toMatchObject({ ok: true });
      return { socket, joinRequestId };
    }
    async function waitBlocked(holder: PoolClient) {
      const pid = (
        await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      const end = Date.now() + 5000;
      while (
        !(
          await f.observer.query(
            'SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [pid],
          )
        ).rowCount
      ) {
        if (Date.now() >= end) throw new Error('Expected real board-lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    async function effects(boardId: string, userId: string) {
      return (
        await f.pool.query<{ admissions: number; members: unknown }>(
          `SELECT (SELECT count(*)::int FROM board_admissions WHERE board_id=$1 AND user_id=$2) AS admissions,
      (SELECT json_agg(m ORDER BY user_id) FROM board_members m WHERE board_id=$1) AS members`,
          [boardId, userId],
        )
      ).rows;
    }

    it('filters and orders personal pages in one SQL snapshot with UTC date, stable ties, NULL deadlines and fresh ACL', async () => {
      const s = await setup(),
        other = await setup('isolated-password'),
        hidden = await setup('isolated-password');
      const user = await f.user('github');
      await f.boards.roleSet(other.board.id, user.sub, 'readonly', 'protected');
      await f.pool.query(
        "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,NULL,clock_timestamp(),'legacy_assignment')",
        [hidden.board.id, user.sub],
      );
      await f.pool.query(
        "UPDATE boards SET created_at=CASE WHEN id=$1 THEN timestamp '2020-01-01' ELSE timestamp '2026-01-01' END WHERE id=ANY($2::uuid[])",
        [s.board.id, [s.board.id, other.board.id]],
      );
      const day = (
        await f.pool.query<{ today: string; past: string; future: string }>(
          "SELECT (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS today,((clock_timestamp() AT TIME ZONE 'UTC')::date-1)::text AS past,((clock_timestamp() AT TIME ZONE 'UTC')::date+1)::text AS future",
        )
      ).rows[0];
      const expected: {
        id: string;
        board: string;
        retro: string;
        due: string | null;
        status: ActionItemStatus;
      }[] = [];
      for (let i = 0; i < 26; i++) {
        const group = i % 2 ? s : other;
        const status: ActionItemStatus = (
          ['open', 'in_progress', 'done', 'cancelled'] as const
        )[i % 4];
        const due = [null, day.past, day.today, day.future][
          Math.floor(i / 4) % 4
        ];
        const item = await seed(group, {
          assigneeId: user.sub,
          dueDate: due,
          status,
        });
        expected.push({
          id: item.id,
          board: group.board.id,
          retro: group === s ? '2020' : '2026',
          due,
          status,
        });
      }
      await seed(hidden, { assigneeId: user.sub, dueDate: day.past });
      await f.pool.query(
        "UPDATE action_items SET created_at='2026-01-01T00:00:00Z' WHERE assignee_id=$1",
        [user.sub],
      );
      const overdue = (i: (typeof expected)[number]) =>
        ['open', 'in_progress'].includes(i.status) &&
        !!i.due &&
        i.due < day.today;
      for (const sort of ['retro_date', 'deadline'] as const)
        for (const filter of ['all', 'overdue', 'unfinished'] as const) {
          const sorted = expected
            .filter(
              (i) =>
                filter === 'all' ||
                (filter === 'overdue'
                  ? overdue(i)
                  : ['open', 'in_progress'].includes(i.status)),
            )
            .sort(
              (a, b) =>
                Number(overdue(b)) - Number(overdue(a)) ||
                (sort === 'deadline'
                  ? (a.due ?? '99999').localeCompare(b.due ?? '99999')
                  : 0) ||
                b.retro.localeCompare(a.retro) ||
                b.board.localeCompare(a.board) ||
                b.id.localeCompare(a.id),
            );
          const ids: string[] = [];
          for (
            let page = 1;
            page <= Math.max(1, Math.ceil(sorted.length / 20));
            page++
          ) {
            const response = await request(
              `/api/action-items/my?filter=${filter}&sort=${sort}&page=${page}`,
              user,
            );
            expect(response.status).toBe(200);
            const value = (await response.json()) as Extract<
              Awaited<ReturnType<typeof f.actionItems.personal>>,
              { items: unknown }
            >;
            expect(value).toMatchObject({
              todayUtc: day.today,
              pagination: {
                total: sorted.length,
                page,
                pages: Math.max(1, Math.ceil(sorted.length / 20)),
              },
            });
            expect(
              value.items.every(
                (i) => i.board.createdAt.endsWith('Z') && !('sourceCard' in i),
              ),
            ).toBe(true);
            ids.push(...value.items.map((i) => i.id));
          }
          expect(ids).toEqual(sorted.map((i) => i.id));
        }
      expect(
        await (
          await request(
            '/api/action-items/my?filter=overdue&page=2147483647',
            user,
          )
        ).json(),
      ).toMatchObject({ pagination: { page: 1 } });
      const timezone = await f.sessions.read(user, async (db) => {
        await db.query("SET LOCAL TIME ZONE 'Pacific/Kiritimati'");
        return f.actionItems.repo.personal(
          user.sub,
          { page: 1, filter: 'overdue', sort: 'deadline' },
          db,
        );
      });
      expect(timezone.today_utc).toBe(day.today);
      expect(timezone.total).toBe(expected.filter(overdue).length);
    });

    it('counts overdue across active statuses and orders the dashboard by deadline', async () => {
      const visible = await setup();
      const blocked = await setup('locked');
      const assigneeId = visible.owner.sub;
      const completed = await seed(visible, {
        assigneeId,
        status: 'done',
        dueDate: '2000-01-01',
      });
      const open = await seed(visible, { assigneeId, dueDate: '2000-01-02' });
      const inProgress = await seed(visible, {
        assigneeId,
        status: 'in_progress',
        dueDate: '2000-01-03',
      });
      const cancelled = await seed(visible, {
        assigneeId,
        status: 'cancelled',
        dueDate: '2000-01-04',
      });
      const todayResponse = await request(
        '/api/action-items/my?view=dashboard',
        visible.owner,
      );
      expect(todayResponse.status).toBe(200);
      const { today } = (await todayResponse.json()) as { today: string };
      const dueToday = await seed(visible, { assigneeId, dueDate: today });
      const undated = await seed(visible, { assigneeId });
      await seed(blocked, { assigneeId, dueDate: '2000-01-01' });
      await seed(visible, { assigneeId: blocked.owner.sub });

      const counts = {
        all: 6,
        open: 3,
        in_progress: 1,
        done: 1,
        overdue: 2,
        cancelled: 1,
      };
      for (const [filter, expected] of Object.entries({
        all: [completed, open, inProgress, cancelled, dueToday, undated],
        open: [open, dueToday, undated],
        in_progress: [inProgress],
        overdue: [open, inProgress],
        done: [completed],
        cancelled: [cancelled],
      })) {
        const response = await request(
          `/api/action-items/my?view=dashboard&filter=${filter}&page=999`,
          visible.owner,
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          counts: PersonalActionItemCounts;
          pagination: { total: number; page: number; pages: number };
          items: ActionItemCore[];
        };
        expect(body.counts).toEqual(counts);
        expect(body.pagination).toEqual({
          total: expected.length,
          page: 1,
          pages: 1,
        });
        expect(body.items.map(({ id }) => id)).toEqual(
          expected.map(({ id }) => id),
        );
      }
      const invalid = await request(
        '/api/action-items/my?view=dashboard&filter=open&filter=overdue',
        visible.owner,
      );
      expect(invalid.status).toBe(400);
    });

    it('rejects malformed/duplicate query enums and normalizes empty pages without source bodies', async () => {
      const user = await f.user('google');
      for (const query of [
        'filter=bad',
        'sort=desc',
        'filter=all&filter=overdue',
        'sort=retro_date&sort=deadline',
        'page=0',
        'page=1&page=2',
      ]) {
        const response = await request('/api/action-items/my?' + query, user);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          code: 'VALIDATION_ERROR',
        });
      }
      expect(
        await (await request('/api/action-items/my?page=999', user)).json(),
      ).toMatchObject({
        items: [],
        pagination: { total: 0, page: 1, pages: 1 },
        todayUtc: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown,
      });
    });

    it('keeps source text detail-only, fresh and same-board; strict personal reassignment does not narrow generic reads', async () => {
      const s = await setup(),
        foreign = await setup('isolated-password'),
        user = await f.user('github'),
        other = await f.user('google');
      const card = await f.cardsRepo.createCard(
        s.owner,
        s.board.columns[0],
        '<b>Actual</b>\nsecond line',
      );
      await f.pool.query(
        "UPDATE board_columns SET name='First source column', style='bg-success-subtle' WHERE id=$1",
        [s.board.columns[0]],
      );
      const item = await seed(s, {
        assigneeId: user.sub,
        sourceCardId: card.id,
      });
      const url = s.path + '/' + item.id;
      const before = await effects(s.board.id, user.sub);
      const list = await request(s.path, user);
      expect(list.headers.get('cache-control')).toBe('no-store');
      const value = (await list.json()) as {
        board: Record<string, unknown>;
        items: Record<string, unknown>[];
      };
      expect(value.board).toEqual({
        lifecycleGeneration: '0',
        id: s.board.id,
        name: 'R1 fixture',
        phase: 'discussion',
        anonymous: false,
      });
      expect(value.items).toHaveLength(1);
      expect(value.items[0]).not.toHaveProperty('sourceCard');
      for (const path of [url, '/api/action-items/my/' + item.id]) {
        const detail = (await (await request(path, user)).json()) as {
          actionItem: { sourceCard: unknown };
        };
        expect(detail.actionItem.sourceCard).toEqual({
          id: card.id,
          text: '<b>Actual</b>\nsecond line',
          columnName: 'First source column',
          columnColor: 'mint',
        });
      }
      await f.boards.withBoardTransaction(s.board.id, async ({ client }) => {
        await client.query(
          "UPDATE board_columns SET name='New source column', style='violet' WHERE id=$1",
          [s.board.columns[1]],
        );
        await f.cardsRepo.moveCard(
          s.board.columns[0],
          s.board.columns[1],
          card.id,
          client,
        );
        await f.cardsRepo.editCard(s.board.id, card.id, 'Fresh text', client);
      });
      for (const path of [url, '/api/action-items/my/' + item.id]) {
        expect(await (await request(path, user)).json()).toMatchObject({
          actionItem: {
            version: '1',
            sourceCard: {
              id: card.id,
              text: 'Fresh text',
              columnName: 'New source column',
              columnColor: 'violet',
            },
          },
        });
      }
      const privateCard = await f.cardsRepo.createCard(
        foreign.owner,
        foreign.board.columns[0],
        'PRIVATE SOURCE',
      );
      await f.pool.query(
        'UPDATE action_items SET source_card_id=$2 WHERE id=$1',
        [item.id, privateCard.id],
      );
      expect(await (await request(url, user)).json()).toMatchObject({
        actionItem: { sourceCard: null },
      });
      await f.pool.query(
        'UPDATE action_items SET source_card_id=$2,assignee_id=$3 WHERE id=$1',
        [item.id, card.id, other.sub],
      );
      expect(
        (await request('/api/action-items/my/' + item.id, user)).status,
      ).toBe(404);
      expect((await request(url, user)).status).toBe(200);
      await f.boards.withBoardTransaction(s.board.id, ({ client }) =>
        f.cardsRepo.deleteCard(s.board.id, card.id, client),
      );
      expect(await (await request(url, user)).json()).toMatchObject({
        actionItem: { sourceCardId: null, sourceCard: null },
      });
      expect(await effects(s.board.id, user.sub)).toEqual(before);
    });

    it('checks absolute guest TTL after a real board-lock wait only in the new list path', async () => {
      const owner = await f.user(),
        board = await f.board(owner, 'discussion');
      const path = `/api/boards/${board.id}/action-items`;
      expect((await request(path, owner)).status).toBe(200);
      const blocker = await f.observer.connect();
      await blocker.query('BEGIN');
      try {
        await blocker.query(
          "UPDATE boards SET expires_at=clock_timestamp()+interval '150 milliseconds' WHERE id=$1",
          [board.id],
        );
        const pending = request(path, owner);
        await waitBlocked(blocker);
        while (
          !(
            await blocker.query<{ expired: boolean }>(
              'SELECT expires_at<=clock_timestamp() AS expired FROM boards WHERE id=$1',
              [board.id],
            )
          ).rows[0].expired
        )
          await new Promise<void>((resolve) => setImmediate(resolve));
        await blocker.query('COMMIT');
        const response = await pending;
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({
          code: 'BOARD_NOT_FOUND',
        });
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
      }
      await f.pool.query('UPDATE boards SET expires_at=NULL WHERE id=$1', [
        board.id,
      ]);
      expect((await request(path, owner)).status).toBe(200);
    });

    it('uses bounded board lists, preserves readonly status without joins or qualification and rejects private history-only access', async () => {
      const s = await setup('isolated-password'),
        user = await f.user('github');
      await f.boards.roleSet(s.board.id, user.sub, 'readonly', 'protected');
      const item = await seed(s, { assigneeId: user.sub });
      const before = await effects(s.board.id, user.sub);
      expect((await request(s.path, user)).status).toBe(200);
      const status = await request(
        s.path + '/' + item.id + '/status',
        user,
        { ...commandIntent(), expectedVersion: '1', status: 'done' },
        'POST',
      );
      expect(status.status).toBe(201);
      expect(await effects(s.board.id, user.sub)).toEqual(before);
      await f.pool.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [s.board.id, user.sub],
      );
      expect((await request(s.path, user)).status).toBe(403);
      await f.pool.query(
        "INSERT INTO action_items(source_board_id,title) SELECT $1,'Synthetic' FROM generate_series(1,200)",
        [s.board.id],
      );
      const budget = await request(s.path, s.owner);
      expect(budget.status).toBe(409);
      expect(await budget.json()).toMatchObject({ code: 'ACTION_ITEM_LIMIT' });
    });

    it('shares PATCH/WS receipt fingerprints in both directions, publishes final values once and preserves CAS/noop semantics', async () => {
      const s = await setup(),
        item = await seed(s);
      const { socket, joinRequestId } = await join(s.owner, s.board.id);
      const events: unknown[] = [];
      socket.on('board:event', (event: unknown) => events.push(event));
      const input = {
        ...commandIntent(),
        expectedVersion: '1',
        patch: { description: 'HTTP first' },
      };
      const firstEvent = new Promise<unknown>((resolve) =>
        socket.once('board:event', resolve),
      );
      const first = await request(s.path + '/' + item.id, s.owner, input);
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({
        ok: true,
        replayed: false,
        stream: null,
        value: { version: '2', description: 'HTTP first' },
      });
      expect(await firstEvent).toMatchObject({
        changes: [
          {
            event: 'event:action-item:upsert',
            payload: { id: item.id, version: '2', description: 'HTTP first' },
          },
        ],
      });
      expect(
        await socket.timeout(5000).emitWithAck('action-item:update', {
          ...input,
          boardId: s.board.id.toUpperCase(),
          actionItemId: item.id.toUpperCase(),
          joinRequestId,
        }),
      ).toMatchObject({ ok: true, replayed: true });
      const second = {
        ...commandIntent(),
        expectedVersion: '2',
        patch: { title: 'WS first' },
      };
      expect(
        await socket.timeout(5000).emitWithAck('action-item:update', {
          ...second,
          boardId: s.board.id,
          actionItemId: item.id,
          joinRequestId,
        }),
      ).toMatchObject({ ok: true, replayed: false });
      expect(
        await (await request(s.path + '/' + item.id, s.owner, second)).json(),
      ).toMatchObject({
        ok: true,
        replayed: true,
        value: { version: '3', title: 'WS first' },
      });
      const noop = await request(s.path + '/' + item.id, s.owner, {
        ...commandIntent(),
        expectedVersion: '3',
        patch: { title: 'WS first' },
      });
      expect(await noop.json()).toMatchObject({
        ok: true,
        status: 'noop',
        value: { version: '3' },
      });
      const cas = await Promise.all([
        request(s.path + '/' + item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '3',
          patch: { title: 'HTTP CAS' },
        }).then(
          async (r) => (await r.json()) as { ok: boolean; code?: string },
        ),
        socket.timeout(5000).emitWithAck('action-item:update', {
          ...commandIntent(),
          boardId: s.board.id,
          actionItemId: item.id,
          joinRequestId,
          expectedVersion: '3',
          patch: { title: 'WS CAS' },
        }) as Promise<{ ok: boolean; code?: string }>,
      ]);
      expect(cas.filter((v) => v.ok)).toHaveLength(1);
      expect(cas.find((v) => !v.ok)?.code).toBe('ACTION_ITEM_VERSION_CONFLICT');
      expect(events).toHaveLength(3);
      for (const event of events)
        expect(JSON.stringify(event)).not.toContain('sourceCard"');
    });

    it.each(['phase', 'demotion', 'ACL'] as const)(
      'checks fresh %s after PATCH waits, retaining read access for policy-only denial',
      async (change) => {
        const s = await setup('isolated-password'),
          user = await f.user('github'),
          item = await seed(s);
        await f.boards.roleSet(s.board.id, user.sub, 'moderator', 'protected');
        const before = await effects(s.board.id, user.sub);
        const blocker = await f.observer.connect();
        await blocker.query('BEGIN');
        try {
          await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
            s.board.id,
          ]);
          const pending = request(s.path + '/' + item.id, user, {
            ...commandIntent(),
            expectedVersion: '1',
            patch: { title: 'Forbidden after wait' },
          });
          await waitBlocked(blocker);
          if (change === 'phase')
            await blocker.query(
              "UPDATE boards SET phase='brainstorm' WHERE id=$1",
              [s.board.id],
            );
          else
            await blocker.query(
              'UPDATE board_members SET role=$3 WHERE board_id=$1 AND user_id=$2',
              [s.board.id, user.sub, change === 'demotion' ? 'readonly' : null],
            );
          await blocker.query('COMMIT');
          const result = await pending;
          const code =
            change === 'phase'
              ? 'ACTION_NOT_ALLOWED_IN_PHASE'
              : change === 'demotion'
                ? 'ACTION_ITEM_UPDATE_FORBIDDEN'
                : 'ACCESS_DENIED';
          expect(result.status).toBe(errorStatus(code));
          expect(await result.json()).toMatchObject({ code });
          expect((await request(s.path + '/' + item.id, user)).status).toBe(
            change === 'ACL' ? 403 : 200,
          );
          expect(
            (await f.actionItems.detail(s.board.id, item.id, s.owner))
              .actionItem.version,
          ).toBe('1');
          expect((await effects(s.board.id, user.sub))[0].admissions).toEqual(
            before[0].admissions,
          );
        } finally {
          await blocker.query('ROLLBACK');
          blocker.release();
        }
      },
    );

    it('rejects update-only wire violations and has no HTTP create adapter', async () => {
      const s = await setup(),
        item = await seed(s),
        base = {
          ...commandIntent(),
          expectedVersion: '1',
          patch: { title: 'New' },
        };
      for (const input of [
        { ...base, boardId: s.board.id },
        { ...base, joinRequestId: randomUUID() },
        { ...base, patch: {} },
        { ...base, patch: { sourceCardId: null } },
        { ...base, patch: { status: 'done' } },
        { ...base, expectedVersion: 1 },
      ]) {
        const result = await request(s.path + '/' + item.id, s.owner, input);
        expect(result.status).toBe(400);
        expect(await result.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      }
      expect(
        (
          await request(
            s.path,
            s.owner,
            { ...commandIntent(), title: 'No create' },
            'POST',
          )
        ).status,
      ).toBe(404);
    });

    it('rolls back actual PATCH SQL failures without publication and resolves an unknown committed PATCH via its original receipt', async () => {
      const s = await setup(),
        item = await seed(s),
        { socket, joinRequestId } = await join(s.owner, s.board.id);
      const events: unknown[] = [];
      socket.on('board:event', (event: unknown) => events.push(event));
      await f.pool.query(
        "CREATE FUNCTION c7_fail_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'C7 injected SQL failure'; END $$",
      );
      await f.pool.query(
        'CREATE TRIGGER c7_failure BEFORE UPDATE ON action_items FOR EACH ROW EXECUTE FUNCTION c7_fail_update()',
      );
      const revision = (await f.boards.getBoardById(s.board.id))!
        .commit_revision;
      try {
        const result = await request(s.path + '/' + item.id, s.owner, {
          ...commandIntent(),
          expectedVersion: '1',
          patch: { title: 'Rollback' },
        });
        expect(result.status).toBe(500);
        expect((await f.boards.getBoardById(s.board.id))!.commit_revision).toBe(
          revision,
        );
        expect(events).toHaveLength(0);
      } finally {
        await f.pool.query(
          'DROP TRIGGER c7_failure ON action_items; DROP FUNCTION c7_fail_update()',
        );
      }
      const repo = app.get(BoardsRepository);
      const transaction = repo.transaction.bind(
        repo,
      ) as BoardsRepository['transaction'];
      let once = true;
      const failure = jest
        .spyOn(repo, 'transaction')
        .mockImplementation(async <T>(work: (db: PoolClient) => Promise<T>) => {
          const result = await transaction(work);
          if (once) {
            once = false;
            throw Object.assign(
              new Error('Isolated lost COMMIT acknowledgement'),
              { commitUnknown: true },
            );
          }
          return result;
        });
      const intent = {
        ...commandIntent(),
        expectedVersion: '1',
        patch: { title: 'Committed unknown' },
      };
      try {
        const uncertain = await request(
          s.path + '/' + item.id,
          s.owner,
          intent,
        );
        expect(uncertain.status).toBe(503);
        expect(await uncertain.json()).toMatchObject({
          code: 'COMMIT_UNKNOWN',
          retryable: true,
        });
      } finally {
        failure.mockRestore();
      }
      expect(events).toHaveLength(0);
      expect(
        await socket.timeout(5000).emitWithAck('action-item:update', {
          ...intent,
          boardId: s.board.id,
          actionItemId: item.id,
          joinRequestId,
        }),
      ).toMatchObject({ ok: true, replayed: true, needsSync: true });
      expect(
        (await f.actionItems.detail(s.board.id, item.id, s.owner)).actionItem,
      ).toMatchObject({ title: 'Committed unknown', version: '2' });
      expect(events).toHaveLength(0);
    });
  },
);
