import { testSettings } from '../../test/auth-fixture';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import { testRates } from '../../test/auth-fixture';
import type { AuthUser } from '../auth/auth.context';
import { SeriesService, SeriesConflict } from './series/service';
import { SeriesRepository } from './series/repository';
import { BoardCoordinator } from './board-coordinator';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { ColumnsRepository } from '../columns/columns.repository';
import type { ContinueInput } from './series/types';
import { BoardsRepository } from './boards.repository';

r3Describe('R8 linear series PostgreSQL invariants and canonical reads', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    s: SeriesService,
    repo: SeriesRepository;
  beforeAll(async () => {
    f = await r3Fixture();
    repo = new SeriesRepository();
    s = make();
  });
  afterAll(async () => {
    await f?.close();
  });
  function rejectedError(results: PromiseSettledResult<unknown>[]): Error {
    const rejected = results.find((result) => result.status === 'rejected');
    if (!rejected || rejected.status !== 'rejected')
      throw new Error('Expected rejected contender');
    const reason: unknown = rejected.reason;
    if (!(reason instanceof Error)) throw new Error('Expected Error rejection');
    return reason;
  }
  function make(repository = repo, coordinator = f.coordinator) {
    return new SeriesService(
      f.boards,
      repository,
      f.sessions,
      coordinator,
      new CommandReceiptsRepository(f.boards),
      new ColumnsRepository(f.pool),
      testRates(),
    );
  }
  function input(version = '0', name?: string): ContinueInput {
    return {
      ...commandIntent(),
      expectedContinuationVersion: version,
      board: {
        name: 'Next meeting',
        columns: [
          { name: 'Good', color: 'blue' },
          { name: 'Improve', color: 'coral' },
        ],
        access: { mode: 'public' },
      },
      ...(name !== undefined ? { seriesName: name } : {}),
    };
  }
  async function setup(password: string | null = null) {
    const owner = await f.user('google');
    const board = await f.board(owner, 'closed', password);
    return { owner, id: board.id };
  }
  async function next(user: AuthUser, parent: string, name?: string) {
    const context = await s.context(user, parent);
    const body = input(context.continuation.version, name);
    const result = await s.continue(user, parent, body);
    const id = result.result.refs.boardId!;
    return { id, result, body };
  }
  async function close(id: string) {
    await f.boards.changePhase(id, 'closed');
  }
  async function waitBlocked(pid: number) {
    for (let i = 0; i < 100; i++) {
      const r = await f.observer.query<{ blocked: boolean }>(
        'SELECT cardinality(pg_blocking_pids($1))>0 AS blocked',
        [pid],
      );
      if (r.rows[0].blocked) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('Expected real SQL lock wait');
  }

  it('first continue creates fresh owner/all mods, guest actor does not determine retention, explicit access, clean board, canonical dirty event', async () => {
    const p = await setup('old-password'),
      mod = await f.user('guest'),
      second = await f.user('ldap'),
      participant = await f.user('google');
    await f.boards.roleSet(p.id, mod.sub, 'moderator', 'protected');
    await f.boards.roleSet(p.id, second.sub, 'moderator', 'protected');
    await f.boards.roleSet(p.id, participant.sub, 'participant', 'protected');
    const socket = f.socket(p.owner, p.id),
      ctx = await s.context(mod, p.id);
    expect(ctx.seed.accessMode).toBe('protected');
    expect(JSON.stringify(ctx)).not.toContain('old-password');
    const request = input('0', '  Team  ');
    request.board.access = { mode: 'protected', password: 'new-password' };
    const made = await s.continue(mod, p.id, request),
      id = made.result.refs.boardId!;
    expect(made).not.toHaveProperty('board');
    expect(made.url).toBe(`/board/${id}`);
    const b = await f.boards.getBoardById(id);
    expect(b).toMatchObject({
      is_guest: false,
      expires_at: null,
      phase: 'created',
      series: { name: 'Team' },
    });
    expect(b!.password_hash).not.toEqual(
      (await f.boards.getBoardById(p.id))!.password_hash,
    );
    const members = (
      await f.pool.query<{
        user_id: string;
        role: string;
        basis: string | null;
        qualified_at: Date | null;
      }>(
        'SELECT user_id,role,basis,qualified_at FROM board_members WHERE board_id=$1 ORDER BY user_id',
        [id],
      )
    ).rows;
    expect(members).toHaveLength(3);
    expect(members.find((m) => m.user_id === p.owner.sub)).toMatchObject({
      role: 'owner',
      basis: 'owner',
    });
    expect(members.filter((m) => m.role === 'moderator')).toHaveLength(2);
    expect(members.every((m) => m.qualified_at)).toBe(true);
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM action_items WHERE source_board_id=$1',
          [id],
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      f.events.some(
        (e) =>
          e.event === 'board:event' &&
          (e.payload as { needsSync?: boolean }).needsSync,
      ),
    ).toBe(true);
    const wire = f.events
      .filter((e) => e.boardId === p.id && e.event === 'board:event')
      .at(-1)!.payload;
    expect(wire).toMatchObject({ changes: [], needsSync: true });
    expect(JSON.stringify(wire)).not.toContain(id);
    expect(socket.connected).toBe(true);
    const listed = await f.sessions.read(mod, (db) =>
      f.service.getBoardsByUser(mod, undefined, undefined, db),
    );
    const ownChild = listed.columns
      .flatMap((c) => c.boards)
      .find((x) => x?.id === id);
    expect(ownChild).toMatchObject({
      isGuest: false,
      series: { name: 'Team' },
    });
  });
  it('receipt before conditional rename/CAS; concurrent separate actors create one child and stale loser, occupied conflict after refresh', async () => {
    const p = await setup(),
      mod = await f.user('google');
    await f.boards.roleSet(p.id, mod.sub, 'moderator', 'public');
    const a = input('0', 'Series'),
      b = input('0', 'Series');
    const results = await Promise.allSettled([
      s.continue(p.owner, p.id, a),
      make(repo, new BoardCoordinator(testSettings())).continue(mod, p.id, b),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rejectedError(results).message).toBe('SERIES_CONTINUATION_STALE');
    const winnerIndex = results.findIndex((r) => r.status === 'fulfilled'),
      who = winnerIndex === 0 ? p.owner : mod,
      key = winnerIndex === 0 ? a : b;
    const replay = await s.continue(who, p.id, key);
    expect(replay.replayed).toBe(true);
    const context = await s.context(mod, p.id);
    await expect(
      s.continue(
        mod,
        p.id,
        input(context.continuation.version, 'stale-form-name'),
      ),
    ).rejects.toBeInstanceOf(SeriesConflict);
    const changed = { ...key, board: { ...key.board, name: 'different' } };
    await expect(s.continue(who, p.id, changed)).rejects.toThrow(
      'COMMAND_ID_REUSED',
    );
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM retro_series_nodes WHERE previous_node_id=$1',
          [p.id],
        )
      ).rows[0].n,
    ).toBe(1);
  });
  it('intermediate deletion bypasses visible history, deletes its AI, keeps older inherited items and live descendants; replacement only after entire subtree gone', async () => {
    const p = await setup(),
      b = await next(p.owner, p.id, 'Chain');
    await close(b.id);
    const c = await next(p.owner, b.id);
    await close(c.id);
    const d = await next(p.owner, c.id);
    await close(d.id);
    const e = await next(p.owner, d.id);
    const makeItem = async (id: string, title: string) =>
      f.sessions.read(p.owner, (db) =>
        f.actionItems.repo.create(
          id,
          null,
          { title, description: '', assigneeId: null, dueDate: null },
          db,
        ),
      );
    const old = await makeItem(p.id, 'root obligation');
    await makeItem(c.id, 'deleted obligation');
    await makeItem(b.id, 'second obligation');
    await f.boards.deleteBoard(c.id);
    const history = await s.history(p.owner, e.id, 1);
    expect(history.items.map((x) => x.id)).toEqual(
      expect.arrayContaining([p.id, b.id, d.id, e.id]),
    );
    expect(history.items).toHaveLength(4);
    expect(
      history.items.every(
        (x) =>
          Object.keys(x).sort().join(',') ===
          'anonymous,createdAt,id,lifecycleGeneration,name,phase',
      ),
    ).toBe(true);
    const inherited = await s.inherited(p.owner, e.id, 1);
    expect(inherited.items).toHaveLength(2);
    expect(inherited.items.some((x) => x.id === old.id)).toBe(true);
    expect(inherited.items.every((x) => x.boardId === x.board.id)).toBe(true);
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM action_items WHERE source_board_id=$1',
          [c.id],
        )
      ).rows[0].n,
    ).toBe(0);
    const context = await s.context(p.owner, b.id);
    await expect(
      s.continue(p.owner, b.id, input(context.continuation.version)),
    ).rejects.toThrow('SERIES_CONTINUATION_CONFLICT');
    await close(e.id);
    const future = await next(p.owner, e.id);
    expect(future.id).toBeTruthy();
    for (const id of [e.id, future.id, d.id]) await f.boards.deleteBoard(id);
    const staleVersion = context.continuation.version;
    await expect(
      s.continue(p.owner, b.id, input(staleVersion)),
    ).rejects.toThrow('SERIES_CONTINUATION_STALE');
    const replacement = await next(p.owner, b.id);
    expect(replacement.id).not.toBe(c.id);
    const gone = await s.continue(p.owner, b.id, c.body);
    expect(gone).toMatchObject({
      ok: true,
      replayed: true,
      result: { refs: {}, resourceGone: true },
    });
    expect(gone).not.toHaveProperty('url');
    const tombstone = (
      await f.pool.query<{ superseded: boolean; deleted_at: Date | null }>(
        'SELECT superseded,deleted_at FROM retro_series_nodes WHERE id=$1',
        [c.id],
      )
    ).rows[0];
    expect(tombstone.superseded).toBe(false);
    expect(tombstone.deleted_at).toBeInstanceOf(Date);
    expect(
      (
        await f.pool.query<{ previous_node_id: string }>(
          'SELECT previous_node_id FROM retro_series_nodes WHERE id=$1',
          [replacement.id],
        )
      ).rows[0].previous_node_id,
    ).toBe(future.id);
  });
  it('same key duplicates, parent gone recovery, child denied/gone masking and parent read gate never return raw refs', async () => {
    const p = await setup('protected'),
      mod = await f.user('google');
    await f.boards.roleSet(p.id, mod.sub, 'moderator', 'protected');
    const request = input('0', 'Masks');
    request.board.access = { mode: 'protected', password: 'new-password' };
    const [a, b] = await Promise.all([
      s.continue(mod, p.id, request),
      s.continue(mod, p.id, request),
    ]);
    expect(a.result.refs).toEqual(b.result.refs);
    expect([a.replayed, b.replayed]).toContain(true);
    const id = a.result.refs.boardId!;
    await f.boards.roleSet(p.id, mod.sub, 'readonly', 'protected');
    expect((await s.continue(mod, p.id, request)).url).toContain(id);
    await f.pool.query(
      'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
      [p.id, mod.sub],
    );
    expect((await s.continue(mod, p.id, request)).result).toEqual({
      refs: {},
      resourceGone: true,
    });
    await f.boards.deleteBoard(p.id);
    expect((await s.continue(mod, p.id, request)).result).toEqual({
      refs: {},
      resourceGone: true,
    });
    await f.pool.query(
      'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
      [id, mod.sub],
    );
    const hidden = await s.continue(mod, p.id, request);
    expect(hidden.result).toEqual({ refs: {}, resourceGone: true });
    expect(hidden).not.toHaveProperty('url');
    await f.boards.deleteBoard(id);
    expect((await s.continue(mod, p.id, request)).result).toEqual({
      refs: {},
      resourceGone: true,
    });
    await expect(s.continue(mod, p.id, input())).rejects.toThrow(
      'BOARD_NOT_FOUND',
    );
  });
  it('guest parent blocked for permanent moderator; nonleader cannot inspect slot details; source protected ACL before history/AI totals', async () => {
    const guest = await f.user(),
      gb = await f.board(guest, 'closed'),
      actor = await f.user('google');
    await f.boards.roleSet(gb.id, actor.sub, 'moderator', 'public');
    await expect(
      s.continue(actor, gb.id, input('0', 'No guest')),
    ).rejects.toThrow('SERIES_GUEST_FORBIDDEN');
    const p = await setup('secret'),
      child = await next(p.owner, p.id, 'Private history');
    const outsider = await f.user('google');
    const ctx = await s.context(outsider, child.id);
    expect(ctx.continuation).not.toHaveProperty('version');
    expect(ctx.continuation).not.toHaveProperty('mode');
    await f.sessions.read(p.owner, (db) =>
      f.actionItems.repo.create(
        p.id,
        null,
        { title: 'private', description: '', assigneeId: null, dueDate: null },
        db,
      ),
    );
    const inherited = await s.inherited(outsider, child.id, 1);
    expect(inherited.items).toEqual([]);
    expect(inherited.pagination.total).toBe(0);
    const history = await s.history(outsider, child.id, 1);
    expect(history.items.map((x) => x.id)).toEqual([child.id]);
    await f.boards.roleSet(p.id, outsider.sub, 'readonly', 'protected');
    expect((await s.inherited(outsider, child.id, 1)).pagination.total).toBe(1);
  });
  it('database rejects self/same-series edge changes, nonroot live supersede, guest attachment, resurrection and empty series', async () => {
    const p = await setup(),
      child = await next(p.owner, p.id, 'Constraints'),
      other = await setup(),
      otherChild = await next(other.owner, other.id, 'Constraints');
    await expect(
      f.pool.query(
        'UPDATE retro_series_nodes SET previous_node_id=id WHERE id=$1',
        [child.id],
      ),
    ).rejects.toThrow('SERIES_LINEAGE_IMMUTABLE');
    await expect(
      f.pool.query('UPDATE retro_series_nodes SET series_id=$2 WHERE id=$1', [
        child.id,
        otherChild.result.result.refs.seriesId,
      ]),
    ).rejects.toThrow('SERIES_LINEAGE_IMMUTABLE');
    await expect(
      f.pool.query(
        'UPDATE retro_series_nodes SET superseded=true WHERE id=$1',
        [child.id],
      ),
    ).rejects.toThrow('SERIES_BRANCH_LIVE');
    await expect(
      f.pool.query('UPDATE boards SET is_guest=true WHERE id=$1', [child.id]),
    ).rejects.toThrow('SERIES_INVALID_BOARD');
    await expect(
      f.pool.query("INSERT INTO retro_series(name) VALUES('orphan')"),
    ).rejects.toThrow('SERIES_INCONSISTENT');
    await f.boards.deleteBoard(child.id);
    await expect(
      f.pool.query(
        "INSERT INTO boards(id,name,is_guest,series_id) VALUES($1,'resurrect',false,$2)",
        [child.id, child.result.result.refs.seriesId],
      ),
    ).rejects.toThrow('SERIES_INVALID_BOARD');
    await expect(
      f.pool.query(
        "INSERT INTO boards(id,name,is_guest) VALUES($1,'standalone resurrection',false)",
        [child.id],
      ),
    ).rejects.toThrow('SERIES_INVALID_BOARD');
    const standalone = await setup();
    await expect(
      f.pool.query('UPDATE boards SET id=$2 WHERE id=$1', [
        standalone.id,
        child.id,
      ]),
    ).rejects.toThrow('SERIES_INVALID_BOARD');
    const cols = (
      await f.pool.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema=$1 AND table_name='retro_series_nodes'",
        [f.schema],
      )
    ).rows.map((r) => r.column_name);
    expect(cols.sort()).toEqual(
      [
        'id',
        'series_id',
        'previous_node_id',
        'superseded',
        'deleted_at',
        'continuation_version',
      ].sort(),
    );
  });
  it('SQL fault rolls back child/columns/membership/generation/receipt and emits no series mutation', async () => {
    const p = await setup(),
      columns = new ColumnsRepository(f.pool);
    const originalColumns = new ColumnsRepository(f.pool);
    let n = 0;
    jest.spyOn(columns, 'createColumn').mockImplementation(async (...args) => {
      const made = await originalColumns.createColumn(...args);
      if (++n === 2) throw new Error('synthetic column failure');
      return made;
    });
    const failing = new SeriesService(
      f.boards,
      repo,
      f.sessions,
      f.coordinator,
      new CommandReceiptsRepository(f.boards),
      columns,
      testRates(),
    );
    const before = f.events.length;
    await expect(
      failing.continue(p.owner, p.id, input('0', 'Rollback')),
    ).rejects.toThrow('synthetic column failure');
    expect((await f.boards.getBoardById(p.id))!.series_id).toBeNull();
    expect(f.events.slice(before)).toEqual([]);
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM board_command_receipts WHERE scope=$1',
          [p.id],
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it('unknown commit and postcommit disclosure failures recover with same command, without duplicate allocation', async () => {
    const p = await setup(),
      request = input('0', 'Unknown'),
      original = new BoardsRepository(f.pool);
    let once = true;
    const hook = jest
      .spyOn(f.boards, 'transaction')
      .mockImplementation(async (operation) => {
        const result = await original.transaction(operation);
        if (once) {
          once = false;
          throw Object.assign(new Error('wire commit unknown'), {
            commitUnknown: true,
          });
        }
        return result;
      });
    await expect(s.continue(p.owner, p.id, request)).rejects.toMatchObject({
      commitUnknown: true,
    });
    hook.mockRestore();
    expect((await s.continue(p.owner, p.id, request)).replayed).toBe(true);
    const second = await setup(),
      body = input('0', 'Read failure'),
      spy = jest
        .spyOn(repo, 'disclosure')
        .mockRejectedValueOnce(new Error('temporary DB read failure'));
    await expect(
      s.continue(second.owner, second.id, body),
    ).rejects.toMatchObject({ commitUnknown: true });
    spy.mockRestore();
    expect((await s.continue(second.owner, second.id, body)).replayed).toBe(
      true,
    );
  });

  it('direct DELETE waiting on series sees committed append, tombstones no content, blocks ancestor replacement until new descendant gone', async () => {
    const p = await setup(),
      b = await next(p.owner, p.id, 'Wait delete');
    await close(b.id);
    const holder = await f.pool.connect(),
      deleter = await f.pool.connect();
    try {
      const sid = b.result.result.refs.seriesId!,
        pid = (
          await deleter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
      const before = (
        await f.pool.query<{ v: string }>(
          'SELECT continuation_version::text AS v FROM retro_series_nodes WHERE id=$1',
          [p.id],
        )
      ).rows[0].v;
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM retro_series WHERE id=$1 FOR UPDATE', [
        sid,
      ]);
      const deleting = deleter.query('DELETE FROM boards WHERE id=$1', [b.id]);
      await waitBlocked(pid);
      const c = randomUUID();
      await holder.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [c, sid, b.id],
      );
      await holder.query(
        "INSERT INTO boards(id,name,is_guest,series_id) VALUES($1,'new live descendant',false,$2)",
        [c, sid],
      );
      await holder.query('COMMIT');
      await deleting;
      expect(await f.boards.getBoardById(b.id)).toBeNull();
      expect(await f.boards.getBoardById(c)).not.toBeNull();
      const version = (
        await f.pool.query<{ v: string }>(
          'SELECT continuation_version::text AS v FROM retro_series_nodes WHERE id=$1',
          [p.id],
        )
      ).rows[0].v;
      expect(BigInt(version)).toBe(BigInt(before) + 2n);
      await expect(s.continue(p.owner, p.id, input(version))).rejects.toThrow(
        'SERIES_CONTINUATION_CONFLICT',
      );
      await f.boards.deleteBoard(c);
      expect((await next(p.owner, p.id)).id).toBeTruthy();
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
      deleter.release();
    }
  });
  it('fresh slot statements after series wait reject stale old command after concurrent child delete', async () => {
    const p = await setup(),
      b = await next(p.owner, p.id, 'Fresh CAS'),
      context = await s.context(p.owner, p.id);
    const holder = await f.pool.connect(),
      waiting = gate();
    let pid = 0;
    const locking = jest
      .spyOn(repo, 'lock')
      .mockImplementationOnce(async (db, id) => {
        pid = (
          await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
        waiting.release();
        await new SeriesRepository().lock(db, id);
      });
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM retro_series WHERE id=$1 FOR UPDATE', [
        b.result.result.refs.seriesId,
      ]);
      const attempt = s.continue(
        p.owner,
        p.id,
        input(context.continuation.version),
      );
      const settled = attempt.then(
        () => new Error('unexpected success'),
        (e: Error) => e,
      );
      await waiting.wait;
      await waitBlocked(pid);
      await holder.query('DELETE FROM boards WHERE id=$1', [b.id]);
      await holder.query('COMMIT');
      expect((await settled).message).toBe('SERIES_CONTINUATION_STALE');
      expect((await next(p.owner, p.id)).id).toBeTruthy();
    } finally {
      locking.mockRestore();
      await holder.query('ROLLBACK');
      holder.release();
    }
  });
  it('no parent-to-child lock inversion: conflict releases series while child DELETE owns its board and waits', async () => {
    const p = await setup(),
      b = await next(p.owner, p.id, 'No deadlock'),
      context = await s.context(p.owner, p.id);
    const entered = gate(),
      resume = gate(),
      deleter = await f.pool.connect();
    const hook = jest
      .spyOn(repo, 'slot')
      .mockImplementationOnce(async (db, id) => {
        const result = await new SeriesRepository().slot(db, id);
        entered.release();
        await resume.wait;
        return result;
      });
    try {
      const attempting = s
        .continue(p.owner, p.id, input(context.continuation.version))
        .then(
          () => new Error('unexpected success'),
          (e: Error) => e,
        );
      await entered.wait;
      const pid = (
        await deleter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      const deleting = deleter.query('DELETE FROM boards WHERE id=$1', [b.id]);
      await waitBlocked(pid);
      resume.release();
      expect((await attempting).message).toBe('SERIES_CONTINUATION_CONFLICT');
      await deleting;
    } finally {
      resume.release();
      hook.mockRestore();
      deleter.release();
    }
  });
  it('supersede guard uses fresh SPI snapshot even when outer UPDATE began before a live descendant committed', async () => {
    const p = await setup(),
      b = await next(p.owner, p.id, 'SPI snapshot');
    await f.boards.deleteBoard(b.id);
    // A deleted direct child cannot gain a new descendant through the public API.
    // Instead block the outer supersede on its technical row while a previously
    // valid live descendant transaction finishes; this reproduces statement staleness.
    const replacement = await next(p.owner, p.id);
    await close(replacement.id);
    const holder = await f.pool.connect(),
      updater = await f.pool.connect();
    try {
      const sid = replacement.result.result.refs.seriesId!,
        pid = (
          await updater.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid,
        c = randomUUID();
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM retro_series WHERE id=$1 FOR UPDATE', [
        sid,
      ]);
      await holder.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [c, sid, replacement.id],
      );
      await holder.query(
        "INSERT INTO boards(id,name,is_guest,series_id) VALUES($1,'committing descendant',false,$2)",
        [c, sid],
      );
      const mutation = updater
        .query('UPDATE retro_series_nodes SET superseded=true WHERE id=$1', [
          replacement.id,
        ])
        .then(
          () => new Error('unexpected success'),
          (e: Error) => e,
        );
      await waitBlocked(pid);
      await holder.query('COMMIT');
      expect((await mutation).message).toContain('SERIES_BRANCH_LIVE');
      expect(
        (
          await f.pool.query<{ superseded: boolean }>(
            'SELECT superseded FROM retro_series_nodes WHERE id=$1',
            [replacement.id],
          )
        ).rows[0].superseded,
      ).toBe(false);
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
      updater.release();
    }
  });
  it('role revoke wins before continue; commit before demotion keeps inherited child moderator', async () => {
    const p = await setup(),
      mod = await f.user('google');
    await f.boards.roleSet(p.id, mod.sub, 'moderator', 'public');
    const holder = await f.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        p.id,
      ]);
      const run = s.continue(mod, p.id, input('0', 'Revoked')).then(
        () => new Error('unexpected success'),
        (e: Error) => e,
      );
      // Parent row is explicitly held before the call; demotion is committed first.
      await holder.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [p.id, mod.sub],
      );
      await holder.query('COMMIT');
      expect((await run).message).toBe('SERIES_CONTINUE_FORBIDDEN');
      await f.boards.roleSet(p.id, mod.sub, 'moderator', 'public');
      const child = await next(mod, p.id, 'Committed');
      await f.boards.roleSet(p.id, mod.sub, 'readonly', 'public');
      expect(await f.service.roleGet(child.id, mod.sub)).toBe('moderator');
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
  });
  it('session expiry during real series wait rolls back the attempted replacement and emits no mutation', async () => {
    const p = await setup(),
      b = await next(p.owner, p.id, 'Expiry');
    await f.boards.deleteBoard(b.id);
    const context = await s.context(p.owner, p.id);
    const holder = await f.pool.connect(),
      entered = gate();
    let pid = 0;
    const hook = jest
      .spyOn(repo, 'lock')
      .mockImplementationOnce(async (db, id) => {
        pid = (
          await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
        entered.release();
        await new SeriesRepository().lock(db, id);
      });
    const before = f.events.length;
    try {
      await f.pool.query(
        "UPDATE auth_sessions SET expires_at=clock_timestamp()+interval '300 milliseconds' WHERE id=$1",
        [p.owner.session!.id],
      );
      p.owner.session!.expiresAt = Date.now() + 300;
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM retro_series WHERE id=$1 FOR UPDATE', [
        b.result.result.refs.seriesId,
      ]);
      const run = s
        .continue(p.owner, p.id, input(context.continuation.version))
        .then(
          () => new Error('unexpected success'),
          (e: Error) => e,
        );
      await entered.wait;
      await waitBlocked(pid);
      await new Promise((r) => setTimeout(r, 400));
      await holder.query('COMMIT');
      expect((await run).message).toBe('AUTH_UNAUTHORIZED');
      expect(f.events.slice(before)).toEqual([]);
      expect(
        (
          await f.pool.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM retro_series_nodes WHERE previous_node_id=$1',
            [p.id],
          )
        ).rows[0].n,
      ).toBe(1);
    } finally {
      hook.mockRestore();
      await holder.query('ROLLBACK');
      holder.release();
    }
  });
  it('ordinary board revision updates do not wait for series and delete faults rollback tombstone/generation/content', async () => {
    const p = await setup(),
      child = await next(p.owner, p.id, 'Hot path'),
      holder = await f.pool.connect(),
      writer = await f.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM retro_series WHERE id=$1 FOR UPDATE', [
        child.result.result.refs.seriesId,
      ]);
      await writer.query("SET lock_timeout='200ms'");
      await writer.query(
        'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1',
        [child.id],
      );
      await holder.query('COMMIT');
      await f.pool.query(
        "CREATE FUNCTION r8_delete_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'diagnostic delete rollback'; END $$",
      );
      await f.pool.query(
        'CREATE TRIGGER r8_delete_fault AFTER DELETE ON boards FOR EACH ROW EXECUTE FUNCTION r8_delete_fault()',
      );
      const version = (await s.context(p.owner, p.id)).continuation.version;
      await expect(f.boards.deleteBoard(child.id)).rejects.toThrow(
        'diagnostic delete rollback',
      );
      expect(
        (
          await f.pool.query<{ deleted_at: Date | null }>(
            'SELECT deleted_at FROM retro_series_nodes WHERE id=$1',
            [child.id],
          )
        ).rows[0].deleted_at,
      ).toBeNull();
      expect((await s.context(p.owner, p.id)).continuation.version).toBe(
        version,
      );
      await f.pool.query('DROP TRIGGER r8_delete_fault ON boards');
      await f.pool.query('DROP FUNCTION r8_delete_fault()');
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
      writer.release();
    }
  });
  it('schema13 upgrades atomically to14 and rollback leaves schema13 data intact on an injected installation failure', async () => {
    const old = await r3Fixture(true, true, true, false);
    try {
      const owner = await old.user('google'),
        board = await old.board(owner, 'closed');
      const sql = readFileSync(
        join(__dirname, '../../migrations/014_retro_series.sql'),
        'utf8',
      );
      const db = await old.pool.connect();
      try {
        await db.query('BEGIN');
        await db.query(sql);
        await db
          .query("DO $$BEGIN RAISE EXCEPTION 'install fault'; END$$")
          .catch(() => {});
        await db.query('ROLLBACK');
      } finally {
        db.release();
      }
      expect(
        (
          await old.pool.query<{ name: string | null }>(
            "SELECT to_regclass('retro_series') AS name",
          )
        ).rows[0].name,
      ).toBeNull();
      await old.pool.query(sql);
      // This fixture intentionally ends at historical schema14. Current runtime
      // readers require schema21; verify the migration's preserved row directly.
      expect(
        (
          await old.pool.query<{ id: string; series_id: string | null }>(
            'SELECT id,series_id FROM boards WHERE id=$1',
            [board.id],
          )
        ).rows[0],
      ).toMatchObject({
        id: board.id,
        series_id: null,
      });
    } finally {
      await old.close();
    }
  });

  it('two independent named series with same display name remain separated; inherited pagination does not bound ancestor depth', async () => {
    const p = await setup(),
      first = await next(p.owner, p.id, 'Same name');
    let tail = first.id;
    for (let i = 0; i < 21; i++) {
      await close(tail);
      tail = (await next(p.owner, tail)).id;
    }
    await f.sessions.read(p.owner, async (db) => {
      for (let i = 0; i < 21; i++)
        await f.actionItems.repo.create(
          p.id,
          null,
          {
            title: `root ${i}`,
            description: '',
            assigneeId: null,
            dueDate: null,
          },
          db,
        );
    });
    const page1 = await s.inherited(p.owner, tail, 1),
      page2 = await s.inherited(p.owner, tail, 2);
    expect(page1.items).toHaveLength(20);
    expect(page2.items).toHaveLength(1);
    expect(page2.pagination.total).toBe(21);
    const other = await f.board(p.owner, 'closed'),
      second = await next(p.owner, other.id, 'Same name');
    expect(second.result.result.refs.seriesId).not.toBe(
      first.result.result.refs.seriesId,
    );
    expect((await s.inherited(p.owner, second.id, 1)).items).toEqual([]);
    const listed = await f.sessions.read(p.owner, (db) =>
      f.service.getBoardsByUser(p.owner, '1', '1', db, 'all', {
        series: second.result.result.refs.seriesId,
      }),
    );
    expect(listed.columns[0].pagination.total).toBe(2);
    expect(
      listed.seriesOptions.filter((x) => x.name === 'Same name'),
    ).toHaveLength(2);
  });
  it('independent contenders replace a deleted child only once; old command remains gone, not the new result', async () => {
    const p = await setup(),
      mod = await f.user('google');
    await f.boards.roleSet(p.id, mod.sub, 'moderator', 'public');
    const old = await next(p.owner, p.id, 'Replacement');
    await f.boards.deleteBoard(old.id);
    const context = await s.context(p.owner, p.id),
      a = input(context.continuation.version),
      b = input(context.continuation.version);
    const results = await Promise.allSettled([
      s.continue(p.owner, p.id, a),
      make(repo, new BoardCoordinator(testSettings())).continue(mod, p.id, b),
    ]);
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(rejectedError(results).message).toBe('SERIES_CONTINUATION_STALE');
    expect((await s.continue(p.owner, p.id, old.body)).result).toEqual({
      refs: {},
      resourceGone: true,
    });
    expect(
      (
        await f.pool.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM boards WHERE series_id=$1',
          [old.result.result.refs.seriesId],
        )
      ).rows[0].n,
    ).toBe(2);
  });

  it('deferred fresh tombstone check defeats NULL-series resurrection after a physical PK wait', async () => {
    const holder = await f.pool.connect(),
      inserter = await f.pool.connect();
    try {
      const id = randomUUID(),
        seriesId = randomUUID(),
        pid = (
          await inserter.query<{ pid: number }>(
            'SELECT pg_backend_pid() AS pid',
          )
        ).rows[0].pid;
      await holder.query('BEGIN');
      await holder.query(
        "INSERT INTO retro_series(id,name) VALUES($1,'Uncommitted tombstone')",
        [seriesId],
      );
      await holder.query(
        'INSERT INTO retro_series_nodes(id,series_id) VALUES($1,$2)',
        [id, seriesId],
      );
      await holder.query(
        "INSERT INTO boards(id,name,is_guest,series_id) VALUES($1,'private create then delete',false,$2)",
        [id, seriesId],
      );
      await holder.query('DELETE FROM boards WHERE id=$1', [id]);
      // Contender's BEFORE trigger sees no committed node, then waits for the
      // in-progress physical PK tuple. At commit its fresh check MUST see node.
      const attempt = inserter
        .query(
          "INSERT INTO boards(id,name,is_guest) VALUES($1,'forbidden resurrection',false)",
          [id],
        )
        .then(
          () => new Error('unexpected success'),
          (e: Error) => e,
        );
      await waitBlocked(pid);
      await holder.query('COMMIT');
      expect((await attempt).message).toBe('SERIES_INVALID_BOARD');
      expect(
        (
          await f.pool.query<{ n: number }>(
            'SELECT count(*)::int AS n FROM boards WHERE id=$1',
            [id],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await f.pool.query<{ deleted_at: Date | null }>(
            'SELECT deleted_at FROM retro_series_nodes WHERE id=$1',
            [id],
          )
        ).rows[0].deleted_at,
      ).not.toBeNull();
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
      inserter.release();
    }
  });

  it('continuation context selects nearest live successor before ACL, bypassing deleted nodes but never a denied live board', async () => {
    const p = await setup(),
      mod = await f.user('google');
    await f.boards.roleSet(p.id, mod.sub, 'moderator', 'public');
    const two = await next(p.owner, p.id, 'Logical next');
    await close(two.id);
    const three = await next(p.owner, two.id);
    await close(three.id);
    const four = await next(p.owner, three.id);
    await close(four.id);
    const five = await next(p.owner, four.id);
    await f.boards.deleteBoard(three.id);
    expect((await s.context(mod, two.id)).continuation.existingBoard?.id).toBe(
      four.id,
    );
    await f.boards.withBoardTransaction(four.id, async ({ client }) => {
      await client.query(
        "UPDATE boards SET password_hash='protected' WHERE id=$1",
        [four.id],
      );
      await client.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [four.id, mod.sub],
      );
    });
    const hidden = await s.context(mod, two.id);
    expect(hidden.continuation.unavailableReason).toBe('occupied');
    expect(hidden.continuation).not.toHaveProperty('existingBoard');
    expect(JSON.stringify(hidden)).not.toContain(five.id);
    await f.boards.deleteBoard(four.id);
    expect((await s.context(mod, two.id)).continuation.existingBoard?.id).toBe(
      five.id,
    );
  });
});
