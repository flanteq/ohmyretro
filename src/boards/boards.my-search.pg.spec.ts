import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture } from '../../test/r3-fixture';
import { captureContext } from '../ai-summary/context';
import { myBoardsQuery } from './my-boards-query';
import type { AuthUser } from '../auth/auth.context';
import type { BoardRole } from './boards.policy';
r3Describe('R8 MyBoards combined snapshot search', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  beforeAll(async () => {
    f = await r3Fixture();
  });
  afterAll(async () => {
    await f?.close();
  });
  const listBoards = (
    who: AuthUser,
    query: Record<string, unknown> = { view: 'all' },
    actionItems = 'all',
    ownerPage = '1',
    participantPage = '1',
  ) =>
    f.sessions.read(who, (db) =>
      f.service.getBoardsByUser(
        who,
        ownerPage,
        participantPage,
        db,
        actionItems,
        myBoardsQuery(query),
      ),
    );

  it('counts persisted members across roles and qualifications without admissions, strangers or presence', async () => {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    const moderator = await f.user('google');
    const readonly = await f.user('google');
    const ordinary = await f.user('google');
    const unqualified = await f.user('google');
    const admissionOnly = await f.user('google');
    const stranger = await f.user('google');
    await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    await f.boards.roleSet(board.id, readonly.sub, 'readonly', 'public');
    await f.sessions.read(ordinary, (db) =>
      f.boards.recordParticipation(board.id, ordinary.sub, 'active_phase', db),
    );
    await f.boards.roleSet(board.id, unqualified.sub, 'readonly', 'public');
    await f.boards.roleSet(board.id, unqualified.sub, 'participant', 'public');
    await f.pool.query(
      'INSERT INTO board_admissions(board_id,user_id,admission_id) VALUES($1,$2,gen_random_uuid())',
      [board.id, admissionOnly.sub],
    );
    await f.board(stranger, 'closed');
    expect(
      (
        await f.pool.query<{ role: BoardRole | null; qualified: boolean }>(
          'SELECT role,qualified_at IS NOT NULL AS qualified FROM board_members WHERE board_id=$1',
          [board.id],
        )
      ).rows,
    ).toEqual(
      expect.arrayContaining([
        { role: 'owner', qualified: true },
        { role: 'moderator', qualified: true },
        { role: 'readonly', qualified: false },
        { role: null, qualified: true },
        { role: null, qualified: false },
      ]),
    );
    const unified = await listBoards(owner);
    const legacy = await listBoards(owner, {});
    const fallback = await f.sessions.read(owner, (db) =>
      f.boards.getBoardsByUser(owner, 'owner', 8, 0, db),
    );
    for (const summary of [
      unified.columns[0].boards[0],
      legacy.columns[0].boards[0],
      fallback[0],
    ]) {
      expect(summary).toMatchObject({ id: board.id, members_count: '5' });
      expect(summary).not.toHaveProperty('members');
      expect(summary).not.toHaveProperty('memberIds');
    }
    expect((await listBoards(admissionOnly)).columns[0].boards).toEqual([]);
    expect(
      (await listBoards(stranger)).columns[0].boards.map((entry) => entry!.id),
    ).not.toContain(board.id);
    const added = await f.user('google');
    const writer = await f.observer.connect();
    try {
      await writer.query('BEGIN');
      await f.boards.roleSet(board.id, added.sub, 'readonly', 'public', writer);
      const beforeCommit = await listBoards(owner);
      expect(beforeCommit.columns[0].pagination.total).toBe(1);
      expect(beforeCommit.columns[0].boards).toHaveLength(1);
      expect(beforeCommit.columns[0].boards[0]).toMatchObject({
        id: board.id,
        members_count: '5',
      });
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    expect((await listBoards(owner)).columns[0].boards[0]).toMatchObject({
      id: board.id,
      members_count: '6',
    });
  });

  it.each([25, 37])(
    'paginates %i mixed-role boards in both stable orders and preserves legacy groups',
    async (total) => {
      const viewer = await f.user('google'),
        otherOwner = await f.user('google');
      const expected: { id: string; role: BoardRole; createdAt: string }[] = [];
      for (let i = 0; i < total; i++) {
        const role: BoardRole =
          i < Math.floor(total / 2)
            ? 'owner'
            : (['moderator', 'participant', 'readonly'] as const)[i % 3];
        const board = await f.board(
          role === 'owner' ? viewer : otherOwner,
          'closed',
        );
        const createdAt = i % 2 ? '2026-11-19 12:00:00' : '2026-11-18 12:00:00';
        await f.pool.query(
          'UPDATE boards SET name=$2,created_at=$3 WHERE id=$1',
          [board.id, `Unified roster ${i}`, createdAt],
        );
        if (role === 'participant')
          await f.sessions.read(viewer, (db) =>
            f.boards.recordParticipation(
              board.id,
              viewer.sub,
              'active_phase',
              db,
            ),
          );
        else if (role !== 'owner') {
          await f.boards.roleSet(board.id, viewer.sub, 'moderator', 'public');
          if (role === 'readonly')
            await f.boards.roleSet(board.id, viewer.sub, 'readonly', 'public');
        }
        expected.push({ id: board.id, role, createdAt });
      }
      expected.sort((a, b) =>
        a.createdAt === b.createdAt
          ? a.id < b.id
            ? 1
            : -1
          : a.createdAt < b.createdAt
            ? 1
            : -1,
      );
      for (const sort of ['newest', 'oldest'] as const) {
        const ordered = sort === 'newest' ? expected : [...expected].reverse();
        const ids: string[] = [];
        const pages = Math.ceil(total / 12);
        for (let page = 1; page <= pages; page++) {
          const result = await listBoards(viewer, {
            view: 'all',
            page: String(page),
            sort,
          });
          expect(result.columns).toHaveLength(1);
          expect(result.columns[0].id).toBe('all');
          expect(result.columns[0].pagination).toEqual({ total, pages, page });
          expect(
            result.columns[0].boards.map((board) => ({
              id: board!.id,
              role: board!.role,
            })),
          ).toEqual(
            ordered
              .slice((page - 1) * 12, page * 12)
              .map(({ id, role }) => ({ id, role })),
          );
          ids.push(...result.columns[0].boards.map((board) => board!.id));
        }
        expect(ids).toEqual(ordered.map(({ id }) => id));
        expect(new Set(ids).size).toBe(total);
        // Direct navigation reuses the same filters and order, including 4 -> 2.
        for (const page of [pages, 2]) {
          const jumped = await listBoards(viewer, {
            view: 'all',
            page: String(page),
            sort,
            q: 'Unified roster',
            phase: 'closed',
            series: 'none',
            createdFrom: '2026-11-18',
            createdTo: '2026-11-19',
          });
          expect(jumped.columns[0].pagination).toEqual({ total, pages, page });
          expect(jumped.columns[0].boards.map((board) => board!.id)).toEqual(
            ordered.slice((page - 1) * 12, page * 12).map(({ id }) => id),
          );
        }
      }
      expect(
        (await listBoards(viewer)).columns[0].boards.map((board) => board!.id),
      ).toEqual(expected.slice(0, 12).map(({ id }) => id));
      for (const role of [
        'owner',
        'moderator',
        'participant',
        'readonly',
      ] as const) {
        const matching = expected.filter((board) => board.role === role);
        const result = await listBoards(viewer, {
          view: 'all',
          role,
          page: '9007199254740991',
        });
        const pages = Math.ceil(matching.length / 12);
        expect(result.columns[0].pagination).toEqual({
          total: matching.length,
          pages,
          page: pages,
        });
        expect(result.columns[0].boards.map((board) => board!.id)).toEqual(
          matching.slice((pages - 1) * 12).map(({ id }) => id),
        );
      }
      const legacy = await listBoards(viewer, {}, 'all', '2', '2');
      expect(legacy.columns.map((column) => column.id)).toEqual([
        'owner',
        'participant',
      ]);
      for (const [index, owned] of [true, false].entries()) {
        const matching = expected.filter(
          (board) => (board.role === 'owner') === owned,
        );
        expect(legacy.columns[index].pagination).toEqual({
          total: matching.length,
          pages: Math.ceil(matching.length / 8),
          page: 2,
        });
        expect(legacy.columns[index].boards.map((board) => board!.id)).toEqual(
          matching.slice(8, 16).map(({ id }) => id),
        );
        const oldest = await listBoards(
          viewer,
          { sort: 'oldest' },
          'all',
          '1',
          '1',
        );
        expect(oldest.columns[index].boards.map((board) => board!.id)).toEqual(
          [...matching]
            .reverse()
            .slice(0, 8)
            .map(({ id }) => id),
        );
        expect(oldest.columns[index].boards).toHaveLength(8);
      }
      // Every filter applies to the same SQL relation before totals and clamping.
      const one = expected.find((board) => board.role === 'participant')!;
      await f.sessions.read(otherOwner, (db) =>
        f.actionItems.repo.create(
          one.id,
          null,
          { title: 'Open', description: '', assigneeId: null, dueDate: null },
          db,
        ),
      );
      const filters = {
        view: 'all',
        page: '999',
        role: 'participant',
        q: 'Unified roster',
        phase: 'closed',
        series: 'none',
        createdFrom: one.createdAt.slice(0, 10),
        createdTo: one.createdAt.slice(0, 10),
        sort: 'oldest',
      };
      const filtered = await listBoards(viewer, filters, 'open');
      expect(filtered.columns[0].pagination).toEqual({
        total: 1,
        pages: 1,
        page: 1,
      });
      expect(filtered.columns[0].boards.map((board) => board!.id)).toEqual([
        one.id,
      ]);
      for (const mismatch of [
        { role: 'readonly' },
        { q: 'missing' },
        { phase: 'voting' },
        { series: '00000000-0000-4000-8000-000000000000' },
        { createdFrom: '2026-11-20', createdTo: '2026-11-20' },
      ]) {
        const result = await listBoards(
          viewer,
          { ...filters, ...mismatch },
          'open',
        );
        expect(result.columns[0].boards).toEqual([]);
        expect(result.columns[0].pagination).toEqual({
          total: 0,
          pages: 1,
          page: 1,
        });
      }
    },
  );

  it('includes created in open phases, excludes closed and combines open with all other filters', async () => {
    const viewer = await f.user('google');
    const phases = [
      'created',
      'brainstorm',
      'voting',
      'discussion',
      'closed',
    ] as const;
    const ids: string[] = [];
    for (const phase of phases) {
      const board = await f.board(viewer, phase);
      await f.pool.query(
        "UPDATE boards SET name='Open aggregate match',created_at='2026-11-19 12:00:00' WHERE id=$1",
        [board.id],
      );
      ids.push(board.id);
    }
    expect((await listBoards(viewer)).columns[0].pagination.total).toBe(5);
    const open = await listBoards(viewer, {
      view: 'all',
      phase: 'open',
      page: '999',
    });
    expect(open.columns[0].pagination).toEqual({ total: 4, pages: 1, page: 1 });
    expect(open.columns[0].boards.map((board) => board!.id).sort()).toEqual(
      ids.slice(0, 4).sort(),
    );
    for (const [index, phase] of phases.entries()) {
      const exact = await listBoards(viewer, { view: 'all', phase });
      expect(exact.columns[0].pagination.total).toBe(1);
      expect(exact.columns[0].boards.map((board) => board!.id)).toEqual([
        ids[index],
      ]);
    }
    await f.sessions.read(viewer, (db) =>
      f.actionItems.repo.create(
        ids[0],
        null,
        { title: 'Open', description: '', assigneeId: null, dueDate: null },
        db,
      ),
    );
    const query = {
      view: 'all',
      phase: 'open',
      role: 'owner',
      q: 'Open aggregate',
      series: 'none',
      createdFrom: '2026-11-19',
      createdTo: '2026-11-19',
      page: '999',
      sort: 'oldest',
    };
    const combined = await listBoards(viewer, query, 'open');
    expect(combined.columns[0].pagination).toEqual({
      total: 1,
      pages: 1,
      page: 1,
    });
    expect(combined.columns[0].boards.map((board) => board!.id)).toEqual([
      ids[0],
    ]);
    for (const mismatch of [
      { phase: 'closed' },
      { role: 'readonly' },
      { q: 'missing' },
      { series: '00000000-0000-4000-8000-000000000000' },
      { createdFrom: '2026-11-20', createdTo: '2026-11-20' },
    ]) {
      const empty = await listBoards(viewer, { ...query, ...mismatch }, 'open');
      expect(empty.columns[0].boards).toEqual([]);
      expect(empty.columns[0].pagination).toEqual({
        total: 0,
        pages: 1,
        page: 1,
      });
    }
  });

  it('clamps a fresh role-filtered page after deleting its thirteenth matching board', async () => {
    const viewer = await f.user('google'),
      otherOwner = await f.user('google');
    const matching: string[] = [];
    for (let i = 0; i < 13; i++) {
      const board = await f.board(viewer, 'closed');
      await f.pool.query(
        "UPDATE boards SET name='Delete clamp match',created_at='2026-11-19 12:00:00' WHERE id=$1",
        [board.id],
      );
      matching.push(board.id);
    }
    const otherRole = await f.board(otherOwner, 'closed');
    await f.pool.query(
      "UPDATE boards SET name='Delete clamp match' WHERE id=$1",
      [otherRole.id],
    );
    await f.sessions.read(viewer, (db) =>
      f.boards.recordParticipation(
        otherRole.id,
        viewer.sub,
        'active_phase',
        db,
      ),
    );
    await f.board(viewer, 'closed');
    matching.sort().reverse();
    const query = {
      view: 'all',
      page: '2',
      role: 'owner',
      q: 'Delete clamp match',
      phase: 'closed',
    };
    const beforeDelete = await listBoards(viewer, query);
    expect(beforeDelete.columns[0].pagination).toEqual({
      total: 13,
      pages: 2,
      page: 2,
    });
    expect(beforeDelete.columns[0].boards.map((board) => board!.id)).toEqual(
      matching.slice(12),
    );
    await f.boards.withBoardTransaction(matching[12], ({ client }) =>
      f.boards.deleteBoard(matching[12], client),
    );
    const afterDelete = await listBoards(viewer, query);
    expect(afterDelete.columns).toHaveLength(1);
    expect(afterDelete.columns[0].id).toBe('all');
    expect(afterDelete.columns[0].pagination).toEqual({
      total: 12,
      pages: 1,
      page: 1,
    });
    expect(afterDelete.columns[0].boards).toHaveLength(12);
    expect(afterDelete.columns[0].boards.map((board) => board!.id)).toEqual(
      matching.slice(0, 12),
    );
  });

  it('does not qualify known ordinary or readonly task assignees for the unified list or series options', async () => {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed');
    await f.boards.withBoardTransaction(board.id, async ({ client }) => {
      const series = (
        await client.query<{ id: string }>(
          "INSERT INTO retro_series(name) VALUES('Assignment-only series') RETURNING id",
        )
      ).rows[0];
      await client.query(
        'INSERT INTO retro_series_nodes(id,series_id) VALUES($1,$2)',
        [board.id, series.id],
      );
      await client.query('UPDATE boards SET series_id=$2 WHERE id=$1', [
        board.id,
        series.id,
      ]);
    });
    for (const role of ['participant', 'readonly'] as const) {
      const viewer = await f.user('google');
      await f.boards.roleSet(board.id, viewer.sub, 'readonly', 'public');
      if (role === 'participant') {
        await f.boards.roleSet(board.id, viewer.sub, role, 'public');
        await f.pool.query(
          'INSERT INTO board_admissions(board_id,user_id,admission_id) VALUES($1,$2,gen_random_uuid())',
          [board.id, viewer.sub],
        );
      }
      const item = await f.sessions.read(owner, async (db) => {
        expect(await f.actionItems.repo.candidates(board.id, db)).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: viewer.sub })]),
        );
        return f.actionItems.repo.create(
          board.id,
          null,
          {
            title: 'Assigned without participation',
            description: '',
            assigneeId: viewer.sub,
            dueDate: null,
          },
          db,
        );
      });
      expect(await f.actionItems.personal(viewer)).toMatchObject({
        items: [{ id: item.id }],
      });
      expect(
        (
          await f.pool.query<{ qualified_at: Date | null }>(
            'SELECT qualified_at FROM board_members WHERE board_id=$1 AND user_id=$2',
            [board.id, viewer.sub],
          )
        ).rows,
      ).toEqual([{ qualified_at: null }]);
      for (const actionItems of ['all', 'any', 'open']) {
        const result = await listBoards(viewer, { view: 'all' }, actionItems);
        expect(result.columns[0].boards).toEqual([]);
        expect(result.columns[0].pagination).toEqual({
          total: 0,
          pages: 1,
          page: 1,
        });
        expect(result.seriesOptions).toEqual([]);
      }
    }
  });

  it('uses current roles after demotion and preserves qualification and protected-board ACL', async () => {
    const owner = await f.user('google'),
      viewer = await f.user('google');
    const publicBoard = await f.board(owner, 'closed');
    const protectedBoard = await f.board(owner, 'closed', 'isolated-only');
    const unqualified = await f.board(owner, 'closed');
    const unrelated = await f.board(owner, 'closed');
    const seriesOptions: { id: string; name: string }[] = [];
    for (const [board, name] of [
      [publicBoard, 'A public'],
      [protectedBoard, 'B protected'],
    ] as const) {
      const series = await f.boards.withBoardTransaction(
        board.id,
        async ({ client }) => {
          const series = (
            await client.query<{ id: string; name: string }>(
              'INSERT INTO retro_series(name) VALUES($1) RETURNING id,name',
              [name],
            )
          ).rows[0];
          await client.query(
            'INSERT INTO retro_series_nodes(id,series_id) VALUES($1,$2)',
            [board.id, series.id],
          );
          await client.query('UPDATE boards SET series_id=$2 WHERE id=$1', [
            board.id,
            series.id,
          ]);
          return series;
        },
      );
      seriesOptions.push(series);
    }
    await f.boards.roleSet(unqualified.id, viewer.sub, 'readonly', 'public');
    for (const [board, type] of [
      [publicBoard, 'public'],
      [protectedBoard, 'protected'],
    ] as const)
      await f.boards.roleSet(board.id, viewer.sub, 'moderator', type);
    expect(
      (await listBoards(viewer, { view: 'all', role: 'moderator' })).columns[0]
        .pagination.total,
    ).toBe(2);
    const emptyRole = await listBoards(viewer, { view: 'all', role: 'owner' });
    expect(emptyRole.columns[0].boards).toEqual([]);
    expect(emptyRole.seriesOptions).toEqual(seriesOptions);
    const writer = await f.observer.connect();
    try {
      await writer.query('BEGIN');
      await f.boards.roleSet(
        publicBoard.id,
        viewer.sub,
        'participant',
        'public',
        writer,
      );
      // An uncommitted role change cannot split page rows and totals.
      const beforeCommit = await listBoards(viewer, {
        view: 'all',
        role: 'moderator',
      });
      expect(beforeCommit.columns[0].pagination.total).toBe(2);
      expect(beforeCommit.columns[0].boards).toHaveLength(2);
      expect(
        beforeCommit.columns[0].boards.every(
          (board) => board!.role === 'moderator',
        ),
      ).toBe(true);
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    await f.boards.roleSet(
      protectedBoard.id,
      viewer.sub,
      'readonly',
      'protected',
    );
    expect(
      (await listBoards(viewer, { view: 'all', role: 'moderator' })).columns[0]
        .boards,
    ).toEqual([]);
    expect(
      (await listBoards(viewer, { view: 'all', role: 'participant' }))
        .columns[0].boards,
    ).toEqual([
      expect.objectContaining({ id: publicBoard.id, role: 'participant' }),
    ]);
    expect(
      (await listBoards(viewer, { view: 'all', role: 'readonly' })).columns[0]
        .boards,
    ).toEqual([
      expect.objectContaining({ id: protectedBoard.id, role: 'readonly' }),
    ]);
    expect(
      (
        await f.pool.query<{ role: BoardRole | null; basis: string }>(
          'SELECT role,basis FROM board_members WHERE board_id=$1 AND user_id=$2',
          [publicBoard.id, viewer.sub],
        )
      ).rows,
    ).toEqual([{ role: null, basis: 'moderator' }]);
    const revoker = await f.observer.connect();
    try {
      await revoker.query('BEGIN');
      await revoker.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [protectedBoard.id, viewer.sub],
      );
      const beforeRevokeCommit = await listBoards(viewer, {
        view: 'all',
        sort: 'oldest',
      });
      expect(beforeRevokeCommit.columns[0].pagination).toEqual({
        total: 2,
        pages: 1,
        page: 1,
      });
      expect(beforeRevokeCommit.columns[0].boards).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: publicBoard.id, role: 'participant' }),
          expect.objectContaining({ id: protectedBoard.id, role: 'readonly' }),
        ]),
      );
      expect(beforeRevokeCommit.columns[0].boards).toHaveLength(2);
      expect(beforeRevokeCommit.seriesOptions).toEqual(seriesOptions);
      await revoker.query('COMMIT');
    } finally {
      await revoker.query('ROLLBACK');
      revoker.release();
    }
    const visible = await listBoards(viewer);
    expect(visible.columns[0].pagination.total).toBe(1);
    expect(visible.columns[0].boards[0]!.role).toBe('participant');
    expect(visible.columns[0].boards.map((board) => board!.id)).toEqual([
      publicBoard.id,
    ]);
    expect(visible.seriesOptions).toEqual(seriesOptions.slice(0, 1));
    expect(visible.columns[0].boards.map((board) => board!.id)).not.toContain(
      unqualified.id,
    );
    expect(visible.columns[0].boards.map((board) => board!.id)).not.toContain(
      unrelated.id,
    );
    await f.boards.roleSet(
      protectedBoard.id,
      viewer.sub,
      'participant',
      'protected',
    );
    expect(
      (await listBoards(viewer, { view: 'all', role: 'participant' }))
        .columns[0].pagination.total,
    ).toBe(2);
    const inSeries = await listBoards(viewer, {
      view: 'all',
      role: 'participant',
      series: seriesOptions[1].id,
    });
    expect(inSeries.columns[0].boards).toEqual([
      expect.objectContaining({ id: protectedBoard.id, role: 'participant' }),
    ]);
  });

  it('combines literal title/date/phase/ActionItems, preserves both8-item groups and clamps filtered pages', async () => {
    const owner = await f.user('google'),
      viewer = await f.user('google');
    const all: string[] = [];
    for (let i = 0; i < 11; i++) {
      const b = await f.board(owner, 'closed');
      all.push(b.id);
      await f.pool.query(
        'UPDATE boards SET name=$2,created_at=$3 WHERE id=$1',
        [
          b.id,
          i === 0 ? 'Contains %_\\ literal' : `Meeting ${i}`,
          '2026-11-19T23:59:59Z',
        ],
      );
      await f.sessions.read(viewer, (db) =>
        f.boards.recordParticipation(b.id, viewer.sub, 'active_phase', db),
      );
    }
    const list = async (
      query: Record<string, unknown> = {},
      who = owner,
      ownerPage = '1',
      participantPage = '1',
      actionItems = 'all',
    ) =>
      f.sessions.read(who, (db) =>
        f.service.getBoardsByUser(
          who,
          ownerPage,
          participantPage,
          db,
          actionItems,
          myBoardsQuery(query),
        ),
      );
    const full = await list();
    expect(full.columns[0].boards).toHaveLength(8);
    expect(full.columns[0].pagination).toEqual({
      total: 11,
      pages: 2,
      page: 1,
    });
    const participant = await list({}, viewer);
    expect(participant.columns[1].pagination.total).toBe(11);
    expect(participant.columns[1].boards).toHaveLength(8);
    const literal = await list(
      {
        q: '%_\\',
        createdFrom: '2026-11-19',
        createdTo: '2026-11-19',
        phase: 'closed',
      },
      owner,
      '999',
      '999',
    );
    expect(literal.columns[0].boards.map((x) => x!.id)).toEqual([all[0]]);
    expect(literal.columns[0].pagination).toEqual({
      total: 1,
      pages: 1,
      page: 1,
    });
    expect(literal.columns[1].pagination).toEqual({
      total: 0,
      pages: 1,
      page: 1,
    });
    expect(
      (await list({ createdFrom: '2026-11-20' })).columns[0].pagination.total,
    ).toBe(0);
    await f.sessions.read(owner, (db) =>
      f.actionItems.repo.create(
        all[0],
        null,
        { title: 'Open', description: '', assigneeId: null, dueDate: null },
        db,
      ),
    );
    expect(
      (await list({ q: 'literal' }, owner, '1', '1', 'open')).columns[0]
        .pagination.total,
    ).toBe(1);
    expect(
      (await list({ q: 'Meeting' }, owner, '1', '1', 'any')).columns[0]
        .pagination.total,
    ).toBe(0);
    // Qualification survives a protected-board role revoke but never grants ACL.
    await f.pool.query(
      "UPDATE boards SET password_hash='protected' WHERE id=$1",
      [all[0]],
    );
    expect(
      (await list({ q: 'literal' }, viewer, '1', '1', 'any')).columns[1]
        .pagination.total,
    ).toBe(0);
    expect((await list({ series: 'none' })).columns[0].pagination.total).toBe(
      11,
    );
    expect(
      (await list({ series: '00000000-0000-4000-8000-000000000000' }))
        .columns[0].pagination.total,
    ).toBe(0);
    expect(full.seriesOptions).toEqual([]);
  });

  it('uses UTC instant day boundaries independent of SQL session timezone', async () => {
    const owner = await f.user('google');
    const ids: string[] = [];
    for (const at of [
      '2026-11-19T00:00:00Z',
      '2026-11-19T23:59:59.999999Z',
      '2026-11-18T23:59:59.999999Z',
      '2026-11-20T00:00:00Z',
    ]) {
      const b = await f.board(owner, 'closed');
      ids.push(b.id);
      await f.pool.query('UPDATE boards SET created_at=$2 WHERE id=$1', [
        b.id,
        at,
      ]);
    }
    for (const tz of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
      await f.sessions.read(owner, async (db) => {
        await db.query("SELECT set_config('TimeZone',$1,true)", [tz]);
        const both = await f.service.getBoardsByUser(
          owner,
          '1',
          '1',
          db,
          'all',
          myBoardsQuery({ createdFrom: '2026-11-19', createdTo: '2026-11-19' }),
        );
        expect(both.columns[0].pagination.total).toBe(2);
        expect(both.columns[0].boards.map((b) => b!.id).sort()).toEqual(
          ids.slice(0, 2).sort(),
        );
        const inclusiveTo = await f.service.getBoardsByUser(
          owner,
          '1',
          '1',
          db,
          'all',
          myBoardsQuery({ createdTo: '2026-11-19' }),
        );
        expect(inclusiveTo.columns[0].pagination.total).toBe(3);
        expect(inclusiveTo.columns[0].boards.map((b) => b!.id)).toContain(
          ids[1],
        );
        expect(inclusiveTo.columns[0].boards.map((b) => b!.id)).not.toContain(
          ids[3],
        );
      });
    }
  });

  it('filters saved AI results before totals and both page sizes, including stale and previous results during work or failure', async () => {
    const owner = await f.user('google'),
      viewer = await f.user('google');
    const ready: string[] = [],
      without: string[] = [];
    for (let i = 0; i < 17; i++) {
      const board = await f.board(owner, 'closed');
      await f.pool.query(
        'UPDATE boards SET name=$2,created_at=$3 WHERE id=$1',
        [
          board.id,
          `AI filter ${i}`,
          `2026-11-${String(i + 1).padStart(2, '0')}T12:00:00Z`,
        ],
      );
      await f.sessions.read(viewer, (db) =>
        f.boards.recordParticipation(board.id, viewer.sub, 'active_phase', db),
      );
      if (i < 14) {
        ready.push(board.id);
        const db = await f.pool.connect();
        try {
          const context = await captureContext(db, board.id);
          await db.query(
            `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
             VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v3','limited-markdown-v1','Synthetic saved result',clock_timestamp(),'synthetic','synthetic')`,
            [board.id, randomUUID(), context.digest],
          );
        } finally {
          db.release();
        }
      } else without.push(board.id);
    }
    await f.pool.query(
      "UPDATE board_ai_summaries SET source_digest=repeat('0',64) WHERE board_id=$1",
      [ready[1]],
    );
    // An active retry or a terminal failure is independent of a stored result.
    for (const [boardId, active] of [
      [ready[2], true],
      [ready[3], false],
      [without[0], true],
      [without[1], false],
    ] as const)
      await f.pool.query(
        `INSERT INTO ai_summary_jobs(board_id,owner_id,command_id,enqueue_revision,route_source,quota_policy,route_fingerprint,profile_revision,route_snapshot,
          input_snapshot,input_digest,prompt_version,state,created_at,deadline_at,attempt_count,first_attempt_intent_at,terminal_at)
         VALUES($1,$2,$3,1,'server_default','dev_bypass',repeat('a',64),0,'{}',
          CASE WHEN $4 THEN 'Synthetic input' ELSE NULL END,CASE WHEN $4 THEN repeat('b',64) ELSE NULL END,'summary-markdown-v3',
          CASE WHEN $4 THEN 'retry_wait' ELSE 'failed' END,statement_timestamp(),statement_timestamp()+interval '24 hours',
          CASE WHEN $4 THEN 1 ELSE 0 END,CASE WHEN $4 THEN clock_timestamp() ELSE NULL END,CASE WHEN $4 THEN NULL ELSE clock_timestamp() END)`,
        [boardId, owner.sub, randomUUID(), active],
      );
    const page = await listBoards(owner, {
      view: 'all',
      aiSummary: 'any',
      sort: 'oldest',
    });
    expect(page.columns[0].pagination).toEqual({
      total: 14,
      pages: 2,
      page: 1,
    });
    expect(page.columns[0].boards.map((b) => b!.id)).toEqual(
      ready.slice(0, 12),
    );
    expect(page.columns[0].boards[0]).toMatchObject({
      aiSummary: { savedResultState: 'complete', status: 'complete' },
    });
    expect(page.columns[0].boards[1]).toMatchObject({
      aiSummary: { savedResultState: 'stale', status: 'stale' },
    });
    expect(page.columns[0].boards[2]).toMatchObject({
      aiSummary: { savedResultState: 'complete', status: 'pending' },
    });
    expect(page.columns[0].boards[3]).toMatchObject({
      aiSummary: { savedResultState: 'complete', ownerOutcome: 'failed' },
    });
    const last = await listBoards(owner, {
      view: 'all',
      aiSummary: 'any',
      sort: 'oldest',
      page: '999',
    });
    expect(last.columns[0].pagination).toEqual({
      total: 14,
      pages: 2,
      page: 2,
    });
    expect(last.columns[0].boards.map((b) => b!.id)).toEqual(ready.slice(12));
    const none = await listBoards(owner, { view: 'all', aiSummary: 'none' });
    expect(none.columns[0].pagination).toEqual({ total: 3, pages: 1, page: 1 });
    expect(none.columns[0].boards.map((b) => b!.id).sort()).toEqual(
      without.toSorted(),
    );
    expect((await listBoards(owner)).columns[0].pagination.total).toBe(17);
    const legacy = await listBoards(owner, { aiSummary: 'any' });
    expect(legacy.columns[0].pagination).toEqual({
      total: 14,
      pages: 2,
      page: 1,
    });
    expect(legacy.columns[0].boards).toHaveLength(8);
    const participant = await listBoards(viewer, { aiSummary: 'any' });
    expect(participant.columns[1].pagination.total).toBe(14);
    expect(participant.columns[1].boards).toHaveLength(8);
    await f.sessions.read(owner, (db) =>
      f.actionItems.repo.create(
        ready[0],
        null,
        { title: 'Open', description: '', assigneeId: null, dueDate: null },
        db,
      ),
    );
    const combined = await listBoards(
      owner,
      {
        view: 'all',
        aiSummary: 'any',
        q: 'AI filter 0',
        phase: 'closed',
        role: 'owner',
      },
      'open',
    );
    expect(combined.columns[0].pagination.total).toBe(1);
    expect(combined.columns[0].boards.map((b) => b!.id)).toEqual([ready[0]]);
    expect(
      (
        await listBoards(viewer, {
          view: 'all',
          aiSummary: 'any',
          role: 'owner',
        })
      ).columns[0].pagination.total,
    ).toBe(0);

    const writer = await f.observer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('DELETE FROM board_ai_summaries WHERE board_id=$1', [
        ready[0],
      ]);
      expect(
        (await listBoards(owner, { view: 'all', aiSummary: 'any' })).columns[0]
          .pagination.total,
      ).toBe(14);
      await writer.query('ROLLBACK');
      expect(
        (await listBoards(owner, { view: 'all', aiSummary: 'none' })).columns[0]
          .pagination.total,
      ).toBe(3);
      await writer.query('BEGIN');
      await writer.query('DELETE FROM board_ai_summaries WHERE board_id=$1', [
        ready[0],
      ]);
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    expect(
      (await listBoards(owner, { view: 'all', aiSummary: 'any' })).columns[0]
        .pagination.total,
    ).toBe(13);
    expect(
      (
        await listBoards(owner, { view: 'all', aiSummary: 'none' })
      ).columns[0].boards.map((b) => b!.id),
    ).toContain(ready[0]);
    expect(f.events).toEqual([]);
  });

  it('keeps saved-result search behind qualification and protected-board access after role revocation', async () => {
    const owner = await f.user('google'),
      moderator = await f.user('google'),
      unqualified = await f.user('google'),
      stranger = await f.user('google'),
      board = await f.board(owner, 'closed');
    await f.pool.query(
      `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
       VALUES($1,$2,repeat('0',64),'cards-counts-v2','summary-markdown-v3','limited-markdown-v1','Synthetic stale result',clock_timestamp(),'synthetic','synthetic')`,
      [board.id, randomUUID()],
    );
    await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    await f.boards.roleSet(board.id, unqualified.sub, 'readonly', 'public');
    expect(
      (
        await listBoards(moderator, {
          view: 'all',
          aiSummary: 'any',
          role: 'moderator',
        })
      ).columns[0].boards.map((b) => b!.id),
    ).toEqual([board.id]);
    for (const user of [unqualified, stranger])
      for (const aiSummary of ['any', 'none'])
        expect(
          (await listBoards(user, { view: 'all', aiSummary })).columns[0]
            .pagination.total,
        ).toBe(0);
    await f.pool.query(
      "UPDATE boards SET password_hash='protected' WHERE id=$1",
      [board.id],
    );
    await f.boards.roleSet(board.id, moderator.sub, 'participant', 'public');
    for (const aiSummary of ['any', 'none'])
      expect(
        (await listBoards(moderator, { view: 'all', aiSummary })).columns[0]
          .pagination.total,
      ).toBe(0);
    expect(
      (await listBoards(owner, { view: 'all', aiSummary: 'any' })).columns[0]
        .pagination.total,
    ).toBe(1);
  });
});
