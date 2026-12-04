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
import { ActionItemsService } from '../action-items/service';
import { personalActionItemSectionsQuery } from '../action-items/validation';
import type { ActionItemStatus } from '../action-items/types';
import { BoardsModule } from './boards.module';

type Sections = Awaited<ReturnType<ActionItemsService['personalSections']>>;
type ExpectedItem = {
  id: string;
  boardId: string;
  boardDate: string;
  due: string | null;
  status: ActionItemStatus;
};

r3Describe('R8 independent personal task sections', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let app: INestApplication, base: string;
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
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });
  const request = (user: AuthUser, query: string) =>
    fetch(`${base}/api/action-items/my?${query}`, {
      headers: {
        Cookie: `token=${registeredToken(user)}`,
        'X-Session-Id': user.session!.id,
      },
    });
  async function sections(user: AuthUser, query: Record<string, string> = {}) {
    const response = await request(
      user,
      new URLSearchParams({ view: 'sections', ...query }).toString(),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    return (await response.json()) as Sections;
  }
  async function source(
    password: string | null = null,
    boardDate = '2026-01-01',
  ) {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed', password);
    await f.pool.query('UPDATE boards SET created_at=$2 WHERE id=$1', [
      board.id,
      boardDate,
    ]);
    return { owner, board, boardDate };
  }
  async function seed(
    s: Awaited<ReturnType<typeof source>>,
    assignee: AuthUser,
    due: string | null,
    status: ActionItemStatus = 'open',
  ): Promise<ExpectedItem> {
    const item = await f.sessions.read(s.owner, (db) =>
      f.actionItems.repo.create(
        s.board.id,
        null,
        {
          title: 'Section fixture',
          description: 'Existing task description',
          assigneeId: assignee.sub,
          dueDate: due,
        },
        db,
      ),
    );
    await f.pool.query(
      "UPDATE action_items SET status=$2,cancelled_at=CASE WHEN $2='cancelled' THEN clock_timestamp() ELSE NULL END,created_at='2026-01-01T00:00:00Z' WHERE id=$1",
      [item.id, status],
    );
    return {
      id: item.id,
      boardId: s.board.id,
      boardDate: s.boardDate,
      due,
      status,
    };
  }
  const days = async () =>
    (
      await f.pool.query<{
        today: string;
        past: string;
        earlier: string;
        future: string;
      }>(
        "SELECT (statement_timestamp() AT TIME ZONE 'UTC')::date::text AS today,((statement_timestamp() AT TIME ZONE 'UTC')::date-1)::text AS past,((statement_timestamp() AT TIME ZONE 'UTC')::date-2)::text AS earlier,((statement_timestamp() AT TIME ZONE 'UTC')::date+1)::text AS future",
      )
    ).rows[0];
  const sorted = (items: ExpectedItem[], sort: 'retro_date' | 'deadline') =>
    [...items].sort(
      (a, b) =>
        (sort === 'deadline'
          ? (a.due ?? '99999').localeCompare(b.due ?? '99999')
          : 0) ||
        b.boardDate.localeCompare(a.boardDate) ||
        b.boardId.localeCompare(a.boardId) ||
        b.id.localeCompare(a.id),
    );
  const ids = (section: Sections['sections']['tasks']) =>
    section.items.map((item) => item.id);

  it('paginates 21 overdue and 41 other tasks independently with stable ties, lower filters and bounded DTOs', async () => {
    const older = await source(null, '2020-01-01'),
      newer = await source();
    const user = await f.user('github'),
      day = await days();
    const overdue: ExpectedItem[] = [],
      tasks: ExpectedItem[] = [];
    for (let i = 0; i < 21; i++)
      overdue.push(
        await seed(
          i % 2 ? older : newer,
          user,
          i === 0 ? day.earlier : day.past,
          i % 2 ? 'in_progress' : 'open',
        ),
      );
    for (let i = 0; i < 41; i++) {
      const status = (['open', 'in_progress', 'done', 'cancelled'] as const)[
        i % 4
      ];
      const due =
        status === 'done' || status === 'cancelled'
          ? day.past
          : i % 3 === 0
            ? null
            : i % 3 === 1
              ? day.today
              : day.future;
      tasks.push(await seed(i % 2 ? older : newer, user, due, status));
    }
    const first = await sections(user);
    expect(Object.keys(first).sort()).toEqual([
      'activeTotal',
      'sections',
      'timeZone',
      'today',
      'todayUtc',
    ]);
    expect(first.activeTotal).toBe(42);
    expect(first.todayUtc).toBe(day.today);
    expect(first.sections.overdue.pagination).toEqual({
      total: 21,
      page: 1,
      pages: 2,
    });
    expect(first.sections.overdue.items).toHaveLength(20);
    expect(first.sections.tasks.pagination).toEqual({
      total: 21,
      page: 1,
      pages: 2,
    });
    expect(ids(first.sections.tasks)).toEqual(
      sorted(
        tasks.filter((item) => ['open', 'in_progress'].includes(item.status)),
        'retro_date',
      )
        .slice(0, 20)
        .map((item) => item.id),
    );
    for (const sort of ['retro_date', 'deadline'] as const) {
      const jumped = await sections(user, {
        tasksFilter: 'all',
        sort,
        overduePage: '2',
        tasksPage: '3',
      });
      expect(jumped.activeTotal).toBe(42);
      expect(jumped.sections.overdue.pagination).toEqual({
        total: 21,
        page: 2,
        pages: 2,
      });
      expect(jumped.sections.tasks.pagination).toEqual({
        total: 41,
        page: 3,
        pages: 3,
      });
      expect(ids(jumped.sections.overdue)).toEqual(
        sorted(overdue, 'deadline')
          .slice(20)
          .map((item) => item.id),
      );
      expect(ids(jumped.sections.tasks)).toEqual(
        sorted(tasks, sort)
          .slice(40)
          .map((item) => item.id),
      );
      const overdueIds: string[] = [],
        taskIds: string[] = [];
      for (let page = 1; page <= 3; page++) {
        const value = await sections(user, {
          tasksFilter: 'all',
          sort,
          overduePage: String(Math.min(page, 2)),
          tasksPage: String(page),
        });
        expect(value.activeTotal).toBe(42);
        expect(value.sections.overdue.items.length).toBeLessThanOrEqual(20);
        expect(value.sections.tasks.items.length).toBeLessThanOrEqual(20);
        if (page <= 2) overdueIds.push(...ids(value.sections.overdue));
        taskIds.push(...ids(value.sections.tasks));
        for (const item of [
          ...value.sections.overdue.items,
          ...value.sections.tasks.items,
        ]) {
          expect(item.board.createdAt.endsWith('Z')).toBe(true);
          expect(item.version).toBe('1');
          expect(item.capabilities.canEditMetadata).toBe(false);
          for (const field of [
            'sourceCard',
            'password_hash',
            'viewer_role',
            'section',
            'overdue',
          ])
            expect(item).not.toHaveProperty(field);
        }
      }
      expect(overdueIds).toEqual(
        sorted(overdue, 'deadline').map((item) => item.id),
      );
      expect(taskIds).toEqual(sorted(tasks, sort).map((item) => item.id));
      expect(new Set([...overdueIds, ...taskIds]).size).toBe(62);
    }
    for (const tasksFilter of [
      'unfinished',
      'all',
      'open',
      'in_progress',
      'done',
      'cancelled',
    ]) {
      const matching = tasks.filter(
        (item) =>
          tasksFilter === 'all' ||
          (tasksFilter === 'unfinished'
            ? ['open', 'in_progress'].includes(item.status)
            : item.status === tasksFilter),
      );
      const value = await sections(user, {
        tasksFilter,
        tasksPage: '9007199254740991',
      });
      expect(value.activeTotal).toBe(42);
      const pages = Math.max(1, Math.ceil(matching.length / 20));
      expect(value.sections.overdue.pagination).toEqual({
        total: 21,
        page: 1,
        pages: 2,
      });
      expect(ids(value.sections.overdue)).toEqual(
        sorted(overdue, 'deadline')
          .slice(0, 20)
          .map((item) => item.id),
      );
      expect(value.sections.tasks.pagination).toEqual({
        total: matching.length,
        pages,
        page: pages,
      });
      expect(ids(value.sections.tasks)).toEqual(
        sorted(matching, 'retro_date')
          .slice((pages - 1) * 20)
          .map((item) => item.id),
      );
    }
    const legacyResponse = await request(
      user,
      'page=1&filter=all&sort=retro_date',
    );
    const legacy = (await legacyResponse.json()) as {
      items: Sections['sections']['tasks']['items'];
      pagination: { total: number; pages: number; page: number };
      todayUtc: string;
    };
    expect(Object.keys(legacy).sort()).toEqual([
      'items',
      'pagination',
      'timeZone',
      'today',
      'todayUtc',
    ]);
    expect(legacy.pagination).toEqual({ total: 62, pages: 4, page: 1 });
    expect(legacy.items).toHaveLength(20);
    const fromSections = new Map(
      [
        ...first.sections.overdue.items,
        ...(await sections(user, { overduePage: '2' })).sections.overdue.items,
      ].map((item) => [item.id, item]),
    );
    for (const item of legacy.items)
      expect(item).toEqual(fromSections.get(item.id));
  }, 20000);

  it('keeps UTC boundaries, NULL dates and past done/cancelled outside overdue and normalizes empty sections', async () => {
    const s = await source(),
      user = await f.user('github'),
      day = await days();
    const normal = [
      await seed(s, user, day.today),
      await seed(s, user, null),
      await seed(s, user, day.past, 'done'),
      await seed(s, user, day.past, 'cancelled'),
    ];
    for (const timezone of [
      'UTC',
      'Pacific/Kiritimati',
      'America/Los_Angeles',
    ]) {
      const rows = await f.sessions.read(user, async (db) => {
        await db.query("SELECT set_config('TimeZone',$1,true)", [timezone]);
        return f.actionItems.repo.personalSections(
          user.sub,
          personalActionItemSectionsQuery({
            view: 'sections',
            tasksFilter: 'all',
            overduePage: '999',
            tasksPage: '999',
          }),
          db,
        );
      });
      expect(rows.map((row) => row.today_utc)).toEqual([day.today, day.today]);
      expect(rows.map((row) => row.active_total)).toEqual([2, 2]);
      expect(rows.find((row) => row.section === 'overdue')).toMatchObject({
        total: 0,
        page: 1,
        pages: 1,
        items: [],
      });
      expect(rows.find((row) => row.section === 'tasks')).toMatchObject({
        total: 4,
        page: 1,
        pages: 1,
      });
    }
    const value = await sections(user, {
      tasksFilter: 'all',
      overduePage: '999',
      tasksPage: '999',
    });
    expect(value.sections.overdue).toEqual({
      items: [],
      pagination: { total: 0, page: 1, pages: 1 },
    });
    expect(ids(value.sections.tasks).sort()).toEqual(
      normal.map((item) => item.id).sort(),
    );
    const filteredEmpty = await sections(user, { tasksFilter: 'in_progress' });
    expect(filteredEmpty.activeTotal).toBe(2);
    expect(filteredEmpty.sections.overdue.pagination.total).toBe(0);
    expect(filteredEmpty.sections.tasks.pagination.total).toBe(0);
    const emptyUser = await f.user('google');
    const empty = await sections(emptyUser, {
      tasksFilter: 'cancelled',
      overduePage: '999',
      tasksPage: '999',
    });
    expect(empty.activeTotal).toBe(0);
    expect(empty.sections.overdue).toEqual(empty.sections.tasks);
    expect(empty.sections.tasks.pagination).toEqual({
      total: 0,
      page: 1,
      pages: 1,
    });
    const activeOnly = await f.user('github');
    const overdue = await seed(s, activeOnly, day.past);
    const emptyLower = await sections(activeOnly, { tasksFilter: 'done' });
    expect(emptyLower.activeTotal).toBe(1);
    expect(ids(emptyLower.sections.overdue)).toEqual([overdue.id]);
    expect(emptyLower.sections.tasks).toEqual({
      items: [],
      pagination: { total: 0, page: 1, pages: 1 },
    });
  });

  it('rejects mixed, duplicate and invalid new queries while leaving legacy query behavior intact', async () => {
    const user = await f.user('google');
    for (const query of [
      'view=bad',
      'view=sections&view=sections',
      'view=sections&page=1',
      'view=sections&filter=all',
      'view=sections&tasksFilter=overdue',
      'view=sections&tasksFilter=done&tasksFilter=all',
      'view=sections&sort=deadline&sort=retro_date',
      'view=sections&sort=asc',
      'view=sections&overduePage=0',
      'view=sections&overduePage=01',
      'view=sections&overduePage=1&overduePage=2',
      'view=sections&tasksPage=-1',
      'view=sections&tasksPage=9007199254740992',
      'view=sections&tasksPage=1&tasksPage=2',
    ]) {
      const response = await request(user, query);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        ok: false,
        code: 'VALIDATION_ERROR',
      });
    }
    const legacy = await request(
      user,
      'page=999&filter=unfinished&sort=deadline',
    );
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toMatchObject({
      items: [],
      pagination: { total: 0, page: 1, pages: 1 },
    });
  });

  it('keeps rows, totals and capabilities consistent before and after committed reassignment, demotion and protected revoke', async () => {
    const user = await f.user('github'),
      other = await f.user('google'),
      day = await days();
    const protectedSource = await source('isolated-only'),
      publicSource = await source(),
      hidden = await source('isolated-only'),
      trashed = await source();
    await f.boards.roleSet(
      protectedSource.board.id,
      user.sub,
      'moderator',
      'protected',
    );
    await f.pool.query(
      "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,NULL,clock_timestamp(),'active_phase')",
      [hidden.board.id, user.sub],
    );
    const overdue = await seed(protectedSource, user, day.past);
    const done = await seed(protectedSource, user, day.past, 'done');
    const reassigned = await seed(publicSource, user, null);
    await seed(hidden, user, day.past);
    await seed(publicSource, other, day.past);
    await seed(trashed, user, day.past);
    await f.pool.query(
      `UPDATE boards SET trashed_at=statement_timestamp(),trash_purge_at=statement_timestamp()+interval '7 days',
        trashed_by=$2,lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1 WHERE id=$1`,
      [trashed.board.id, trashed.owner.sub],
    );
    const read = () => sections(user, { tasksFilter: 'all' });
    const assertVisible = (
      value: Sections,
      taskIds: string[],
      leader: boolean,
      activeTotal: number,
    ) => {
      expect(value.activeTotal).toBe(activeTotal);
      expect(value.sections.overdue.pagination.total).toBe(1);
      expect(ids(value.sections.overdue)).toEqual([overdue.id]);
      expect(value.sections.tasks.pagination.total).toBe(taskIds.length);
      expect(ids(value.sections.tasks).sort()).toEqual([...taskIds].sort());
      for (const item of [
        value.sections.overdue.items[0],
        value.sections.tasks.items.find((entry) => entry.id === done.id)!,
      ]) {
        expect(item.capabilities.canEditMetadata).toBe(leader);
        expect(item.capabilities.canDelete).toBe(leader);
        expect(item.capabilities.allowedStatuses).toEqual(
          leader
            ? ['open', 'in_progress', 'done', 'cancelled']
            : ['open', 'in_progress', 'done'],
        );
      }
    };
    assertVisible(await read(), [done.id, reassigned.id], true, 2);
    const writer = await f.observer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        "UPDATE board_members SET role='readonly' WHERE board_id=$1 AND user_id=$2",
        [protectedSource.board.id, user.sub],
      );
      await writer.query(
        'UPDATE action_items SET assignee_id=$2,version=version+1 WHERE id=$1',
        [reassigned.id, other.sub],
      );
      assertVisible(await read(), [done.id, reassigned.id], true, 2);
      await writer.query('COMMIT');
      assertVisible(await read(), [done.id], false, 1);
      const detail = await fetch(
        `${base}/api/action-items/my/${reassigned.id}`,
        {
          headers: {
            Cookie: `token=${registeredToken(user)}`,
            'X-Session-Id': user.session!.id,
          },
        },
      );
      expect(detail.status).toBe(404);
      await writer.query('BEGIN');
      await writer.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [protectedSource.board.id, user.sub],
      );
      assertVisible(await read(), [done.id], false, 1);
      await writer.query('COMMIT');
      const revoked = await read();
      expect(revoked.activeTotal).toBe(0);
      for (const section of Object.values(revoked.sections))
        expect(section).toEqual({
          items: [],
          pagination: { total: 0, page: 1, pages: 1 },
        });
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    const readonly = await f.user('github');
    await f.boards.roleSet(
      protectedSource.board.id,
      readonly.sub,
      'readonly',
      'protected',
    );
    const unqualified = await seed(protectedSource, readonly, day.past);
    const allowed = await sections(readonly);
    expect(allowed.activeTotal).toBe(1);
    expect(ids(allowed.sections.overdue)).toEqual([unqualified.id]);
    expect(
      allowed.sections.overdue.items[0].capabilities.allowedStatuses,
    ).toEqual(['open', 'in_progress', 'done']);
    expect(
      (
        await f.pool.query(
          'SELECT qualified_at FROM board_members WHERE board_id=$1 AND user_id=$2',
          [protectedSource.board.id, readonly.sub],
        )
      ).rows,
    ).toEqual([{ qualified_at: null }]);
  });

  it('moves a task between sections after status or due-date writes and clamps an emptied last page without duplication', async () => {
    const s = await source(),
      day = await days();
    const matching: ExpectedItem[] = [];
    for (let index = 0; index < 21; index++)
      matching.push(await seed(s, s.owner, day.past));
    const before = await sections(s.owner, {
      tasksFilter: 'all',
      overduePage: '2',
      tasksPage: '999',
    });
    const id = before.sections.overdue.items[0].id;
    expect(before.activeTotal).toBe(21);
    expect(before.sections.overdue.pagination).toEqual({
      total: 21,
      page: 2,
      pages: 2,
    });
    expect(
      await f.gateway.httpActionItemStatus(s.board.id, id, s.owner, {
        ...commandIntent(),
        expectedVersion: '1',
        status: 'done',
      }),
    ).toMatchObject({ ok: true });
    const completed = await sections(s.owner, {
      tasksFilter: 'all',
      overduePage: '2',
      tasksPage: '999',
    });
    expect(completed.activeTotal).toBe(20);
    expect(completed.sections.overdue.pagination).toEqual({
      total: 20,
      page: 1,
      pages: 1,
    });
    expect(ids(completed.sections.overdue)).not.toContain(id);
    expect(ids(completed.sections.tasks)).toEqual([id]);
    expect(
      await f.gateway.httpActionItemStatus(s.board.id, id, s.owner, {
        ...commandIntent(),
        expectedVersion: '2',
        status: 'open',
      }),
    ).toMatchObject({ ok: true });
    expect(
      await f.gateway.httpActionItemUpdate(s.board.id, id, s.owner, {
        ...commandIntent(),
        expectedVersion: '3',
        patch: { dueDate: day.future },
      }),
    ).toMatchObject({ ok: true });
    const moved = await sections(s.owner, {
      overduePage: '2',
      tasksPage: '999',
    });
    expect(moved.activeTotal).toBe(21);
    expect(moved.sections.overdue.pagination).toEqual({
      total: 20,
      page: 1,
      pages: 1,
    });
    expect(moved.sections.tasks.pagination).toEqual({
      total: 1,
      page: 1,
      pages: 1,
    });
    expect(ids(moved.sections.tasks)).toEqual([id]);
    expect(
      new Set([...ids(moved.sections.overdue), ...ids(moved.sections.tasks)])
        .size,
    ).toBe(matching.length);
  });

  it('checks session expiry after the section SQL read before returning either section', async () => {
    const s = await source(),
      day = await days();
    await seed(s, s.owner, day.past);
    const original = f.actionItems.repo.personalSections.bind(
      f.actionItems.repo,
    ) as ActionItemsService['repo']['personalSections'];
    const read = jest
      .spyOn(f.actionItems.repo, 'personalSections')
      .mockImplementation(async (sub, query, db) => {
        const result = await original(sub, query, db);
        await db.query(
          "UPDATE auth_sessions SET issued_at=clock_timestamp()-interval '2 seconds',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
          [s.owner.session!.id],
        );
        return result;
      });
    try {
      await expect(
        f.actionItems.personalSections(
          s.owner,
          personalActionItemSectionsQuery({ view: 'sections' }),
        ),
      ).rejects.toThrow('AUTH_UNAUTHORIZED');
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
    expect(
      (
        await f.pool.query<{ active: boolean }>(
          'SELECT expires_at>clock_timestamp() AS active FROM auth_sessions WHERE id=$1',
          [s.owner.session!.id],
        )
      ).rows,
    ).toEqual([{ active: true }]);
    expect((await sections(s.owner)).sections.overdue.pagination.total).toBe(1);
  });
});
