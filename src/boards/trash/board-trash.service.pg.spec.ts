import { r3Describe, r3Fixture, commandIntent } from '../../../test/r3-fixture';
import { BoardTrashRepository } from './board-trash.repository';
import { BoardTrashService } from './board-trash.service';
import { CommandReceiptsRepository } from '../command-receipts.repository';
import { testConfig } from '../../../test/config-fixture';

r3Describe('trash C2 durable lifecycle commands and generation replay', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let trash: BoardTrashService;
  beforeAll(async () => {
    f = await r3Fixture();
    trash = new BoardTrashService(
      new BoardTrashRepository(f.pool, testConfig()),
      f.boards,
      f.sessions,
      f.coordinator,
      new CommandReceiptsRepository(f.boards),
    );
  }, 30000);
  afterAll(async () => {
    await f?.close();
  });
  it('soft deletes ordinary boards, preserves ACL, replays exactly and fences unseen/replayed pre-trash intents after restore', async () => {
    const owner = await f.user('google'),
      outsider = await f.user('google');
    const b = await f.board(owner, 'closed');
    f.coordinator.rememberBoard({ id: b.id, anonymous: false });
    f.socket(owner, b.id);
    const old = commandIntent(),
      input = commandIntent();
    const before = f.events.length;
    const deleted = await trash.trash(owner, b.id, input);
    expect(deleted).toMatchObject({
      ok: true,
      replayed: false,
      lifecycleGeneration: '1',
      lifecycle: { state: 'trashed' },
    });
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM boards WHERE id=$1',
          [b.id],
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      f.events.slice(before).filter((e) => e.event === 'event:board:delete'),
    ).toHaveLength(1);
    const eventCount = f.events.length;
    expect(await trash.trash(owner, b.id, input)).toMatchObject({
      replayed: true,
      lifecycleGeneration: '1',
    });
    expect(f.events.length).toBe(eventCount);
    expect((await trash.list(outsider)).items).toEqual([]);
    await expect(
      trash.restore(outsider, b.id, {
        ...commandIntent(),
        expectedLifecycleGeneration: '1',
        expectedRevision:
          deleted.lifecycle.state === 'purged'
            ? ''
            : deleted.lifecycle.revision,
        confirmed: true,
      }),
    ).rejects.toThrow('BOARD_TRASH_NOT_FOUND');
    const item = (await trash.list(owner)).items[0];
    const restored = await trash.restore(owner, b.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: item.lifecycleGeneration,
      expectedRevision: item.revision,
      confirmed: true,
    });
    expect(restored).toMatchObject({
      lifecycleGeneration: '2',
      lifecycle: { state: 'active' },
    });
    expect(
      await f.gateway.httpPhase(
        b.id,
        owner,
        'created',
        'board:state:reopen',
        old,
      ),
    ).toMatchObject({ ok: false, code: 'BOARD_LIFECYCLE_STALE' });
    await expect(trash.trash(owner, b.id, input)).rejects.toThrow(
      'BOARD_LIFECYCLE_STALE',
    );
    expect(
      (
        await f.pool.query<{ role: string }>(
          'SELECT role FROM board_members WHERE board_id=$1 AND user_id=$2',
          [b.id, owner.sub],
        )
      ).rows[0].role,
    ).toBe('owner');
    const again = await trash.trash(owner, b.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: '2',
    });
    expect(again.lifecycleGeneration).toBe('3');
    const latest = (await trash.list(owner)).items[0];
    const purgeInput = {
      ...commandIntent(),
      expectedLifecycleGeneration: latest.lifecycleGeneration,
      expectedRevision: latest.revision,
      confirmed: true,
    };
    await expect(
      trash.purge(owner, b.id, { ...purgeInput, confirmed: false }),
    ).rejects.toThrow('BOARD_TRASH_CONFIRMATION_REQUIRED');
    expect(await trash.purge(owner, b.id, purgeInput)).toMatchObject({
      lifecycle: { state: 'purged' },
      result: { refs: {}, resourceGone: true },
    });
    expect(await trash.purge(owner, b.id, purgeInput)).toMatchObject({
      replayed: true,
      result: { refs: {}, resourceGone: true },
    });
  });
  it('never re-creates or discloses the restored incarnation through an old global create receipt', async () => {
    const owner = await f.user('google'),
      intent = commandIntent();
    const data = {
      name: 'Synthetic create',
      columns: ['0', '1'],
      column_names: ['A', 'B'],
    };
    const created = await f.service.createBoard(owner, data, intent);
    if (!created.boardId) throw new Error('Missing synthetic board');
    await trash.trash(owner, created.boardId, commandIntent());
    const item = (await trash.list(owner)).items[0];
    await trash.restore(owner, item.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: item.lifecycleGeneration,
      expectedRevision: item.revision,
      confirmed: true,
    });
    const replay = await f.service.createBoard(owner, data, intent);
    expect(replay).toMatchObject({
      replayed: true,
      result: { refs: {}, resourceGone: true },
    });
    expect(replay.boardId).toBeUndefined();
    expect(replay.url).toBeUndefined();
    expect(
      (
        await f.pool.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM board_members WHERE user_id=$1 AND role='owner'",
          [owner.sub],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it('forbids guest trash UI while keeping manual guest deletion physical and denies expired restore before bounded purge', async () => {
    const guest = await f.user('guest'),
      g = await f.board(guest, 'closed');
    expect(() => trash.list(guest)).toThrow('BOARD_TRASH_FORBIDDEN');
    expect(await trash.trash(guest, g.id, commandIntent())).toMatchObject({
      lifecycle: { state: 'purged' },
      result: { resourceGone: true },
    });
    const owner = await f.user('google'),
      b = await f.board(owner, 'closed');
    await f.pool.query(
      `UPDATE boards SET trashed_at=clock_timestamp()-interval '15 days',trash_purge_at=clock_timestamp()-interval '1 day',trashed_by=$2,lifecycle_generation=1,commit_revision=commit_revision+1 WHERE id=$1`,
      [b.id, owner.sub],
    );
    const item = (await trash.list(owner)).items[0];
    expect(item.canRestore).toBe(false);
    await expect(
      trash.restore(owner, b.id, {
        ...commandIntent(),
        expectedLifecycleGeneration: '1',
        expectedRevision: item.revision,
        confirmed: true,
      }),
    ).rejects.toThrow('BOARD_TRASH_EXPIRED');
    expect(await trash.purgeExpired()).toBe(1);
    expect((await trash.list(owner)).items).toEqual([]);
  });
});
