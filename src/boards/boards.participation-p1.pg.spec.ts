import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { stub, FixtureSocket, gatewayInternals } from '../../test/test-types';
import type { AuthUserExtended } from '../auth/auth.context';
import { ExportRepository } from './export/export.repository';
import { exportOptions } from './export/export.types';

r3Describe('P1 unified qualification and admitted active presence', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  beforeAll(async () => {
    const previous = process.env.MAX_USERS_PER_BOARD;
    process.env.MAX_USERS_PER_BOARD = '60';
    try {
      f = await r3Fixture();
    } finally {
      if (previous === undefined) delete process.env.MAX_USERS_PER_BOARD;
      else process.env.MAX_USERS_PER_BOARD = previous;
    }
  });
  afterAll(async () => {
    await f?.close();
  });
  function socket(user: AuthUserExtended, boardId: string) {
    const events = new EventEmitter();
    const client = stub<FixtureSocket>({
      id: randomUUID(),
      connected: true,
      data: { user, authSession: user.session!.id },
      once: (name: string, listener: (...args: unknown[]) => void) =>
        events.once(name, listener),
      join: () => Promise.resolve(),
      leave: () => Promise.resolve(),
      emit: (event: string, payload: unknown) =>
        f.events.push({ boardId, event, payload }),
      disconnect: () => {
        client.connected = false;
        f.gateway.handleDisconnect(client);
      },
    });
    f.gateway.handleConnection(client);
    return client;
  }
  async function enter(boardId: string, user: AuthUserExtended) {
    const client = socket(user, boardId),
      admissionId = randomUUID();
    const input = {
      boardId,
      admissionId,
      boardProtocol: 'presentation-v2' as const,
      admissionMode: 'enter' as const,
      joinRequestId: randomUUID(),
      requestId: randomUUID(),
    };
    const ack = await f.gateway.handleJoinBoard(input, client);
    expect(ack).toMatchObject({ ok: true });
    return { client, input };
  }
  async function setup(
    phase: 'created' | 'brainstorm' | 'discussion' | 'closed' = 'created',
    password: string | null = null,
  ) {
    const owner = await f.user('google'),
      board = await f.board(owner, phase, password),
      joined = await enter(board.id, owner);
    return { owner, board, ...joined };
  }
  async function row(boardId: string, userId: string) {
    return (
      await f.pool.query<{
        role: string | null;
        qualified_at: Date | null;
        basis: string | null;
        xmin: string;
      }>(
        'SELECT role,qualified_at,basis,xmin::text FROM board_members WHERE board_id=$1 AND user_id=$2',
        [boardId, userId],
      )
    ).rows[0];
  }
  async function mine(user: AuthUserExtended) {
    const result = await f.sessions.read(user, (db) =>
      f.service.getBoardsByUser(user, '1', '1', db, 'all'),
    );
    return result.columns
      .flatMap((column) => column.boards)
      .map((board) => board!.id);
  }
  function phase(
    s: Awaited<ReturnType<typeof setup>>,
    targetPhase: 'brainstorm' | 'voting' | 'discussion' | 'closed',
  ) {
    return f.gateway.handlePhaseSet(
      {
        ...commandIntent(),
        boardId: s.board.id,
        joinRequestId: s.client.data.boardBinding!.joinRequestId,
        targetPhase,
      },
      s.client,
    );
  }
  async function waitBlocked(holder: PoolClient) {
    const pid = (
        await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid,
      deadline = Date.now() + 5000;
    while (
      !(
        await f.observer.query(
          'SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
          [pid],
        )
      ).rowCount
    ) {
      if (Date.now() > deadline)
        throw new Error('Expected PostgreSQL lock wait');
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  it('qualifies only connected created→active cohort, excluding grace/pending and preserving readonly/current qualified rows', async () => {
    const s = await setup(),
      online = await f.user('github'),
      gone = await f.user('github'),
      readonly = await f.user('github'),
      pending = await f.user('github');
    await enter(s.board.id, online);
    const leaving = await enter(s.board.id, gone);
    leaving.client.connected = false;
    f.gateway.handleDisconnect(leaving.client);
    await f.boards.roleSet(s.board.id, readonly.sub, 'readonly', 'public');
    await enter(s.board.id, readonly);
    const pendingSocket = socket(pending, s.board.id),
      capacity = gatewayInternals(f.gateway).capacity;
    const token = capacity.reserve({
      boardId: s.board.id,
      userId: pending.sub,
      socketId: pendingSocket.id,
      sessionId: pending.session!.id,
      sessionExpiresAt: pending.session!.expiresAt,
      admissionId: randomUUID(),
      generation: 1,
    });
    const ownerBefore = await row(s.board.id, s.owner.sub);
    expect(await mine(online)).not.toContain(s.board.id);
    expect((await row(s.board.id, readonly.sub)).qualified_at).toBeNull();
    try {
      expect(await phase(s, 'brainstorm')).toMatchObject({ ok: true });
    } finally {
      capacity.abort(token);
    }
    expect(await row(s.board.id, online.sub)).toMatchObject({
      role: null,
      basis: 'active_phase',
    });
    expect(await row(s.board.id, readonly.sub)).toMatchObject({
      role: 'readonly',
      basis: 'active_phase',
    });
    expect(await row(s.board.id, gone.sub)).toBeUndefined();
    expect(await row(s.board.id, pending.sub)).toBeUndefined();
    expect(await row(s.board.id, s.owner.sub)).toEqual(ownerBefore);
    expect(await mine(online)).toContain(s.board.id);
    expect(await f.boards.countBoardsByUser(online)).toMatchObject({
      participant: 1,
    });
    expect(
      (await f.boards.getBoardsByUser(online, 'participant', 10, 0)).map(
        (b) => b.id,
      ),
    ).toContain(s.board.id);
    await phase(s, 'closed');
    const exports = new ExportRepository(f.pool, f.sessions, f.service);
    expect(
      await exports.status(s.board.id, online, new AbortController().signal),
    ).toMatchObject({ canExport: true });
  });
  it('does not qualify created-only, closed-only, authorship or AI assignment/status; active resume qualifies once', async () => {
    const s = await setup(),
      actor = await f.user('github'),
      joined = await enter(s.board.id, actor);
    await f.cardsRepo.createCard(
      actor,
      s.board.columns[0],
      'Synthetic historical authored trace',
    );
    joined.client.connected = false;
    f.gateway.handleDisconnect(joined.client);
    await phase(s, 'brainstorm');
    await phase(s, 'closed');
    expect(await row(s.board.id, actor.sub)).toBeUndefined();
    expect(await mine(actor)).not.toContain(s.board.id);
    const closed = await enter(s.board.id, actor);
    expect(await row(s.board.id, actor.sub)).toBeUndefined();
    await f.gateway.httpPhase(
      s.board.id,
      s.owner,
      'created',
      'board:state:reopen',
      commandIntent(),
    );
    await phase(s, 'brainstorm');
    expect(await row(s.board.id, actor.sub)).toMatchObject({
      basis: 'active_phase',
    });
    const before = await row(s.board.id, actor.sub);
    closed.client.connected = false;
    f.gateway.handleDisconnect(closed.client);
    const resumed = socket(actor, s.board.id);
    expect(
      await f.gateway.handleJoinBoard(
        {
          ...closed.input,
          boardProtocol: 'presentation-v2' as const,
          admissionMode: 'resume',
          joinRequestId: randomUUID(),
          requestId: randomUUID(),
        },
        resumed,
      ),
    ).toMatchObject({ ok: true });
    expect(await row(s.board.id, actor.sub)).toEqual(before);

    const assigned = await f.user('github');
    await f.boards.roleSet(s.board.id, assigned.sub, 'readonly', 'public');
    await phase(s, 'discussion');
    const created = await f.gateway.handleActionItemCreate(
      {
        ...commandIntent(),
        boardId: s.board.id,
        joinRequestId: s.client.data.boardBinding!.joinRequestId,
        title: 'Assigned decision',
        description: '',
        assigneeId: assigned.sub,
      },
      s.client,
    );
    if (!created.ok) throw new Error(created.code);
    const id = created.result.refs.actionItemId!;
    expect(
      await f.gateway.httpActionItemStatus(s.board.id, id, assigned, {
        ...commandIntent(),
        expectedVersion: '1',
        status: 'done',
      }),
    ).toMatchObject({ ok: true });
    expect((await row(s.board.id, assigned.sub)).qualified_at).toBeNull();
    expect(await mine(assigned)).not.toContain(s.board.id);
    expect(
      (
        await f.pool.query(
          'SELECT 1 FROM board_admissions WHERE board_id=$1 AND user_id=$2',
          [s.board.id, assigned.sub],
        )
      ).rowCount,
    ).toBe(0);
    expect(await f.actionItems.personal(assigned)).toMatchObject({
      items: [{ id }],
    });
  });
  it('preserves former moderator qualification and denies private history-only access across readers and report handoff', async () => {
    const s = await setup('discussion', 'isolated-only'),
      mod = await f.user('github');
    await f.boards.roleSet(s.board.id, mod.sub, 'moderator', 'protected');
    const before = await row(s.board.id, mod.sub);
    await f.boards.roleSet(s.board.id, mod.sub, 'participant', 'protected');
    expect(await row(s.board.id, mod.sub)).toMatchObject({
      role: 'participant',
      qualified_at: before.qualified_at,
      basis: 'moderator',
    });
    expect(await mine(mod)).toContain(s.board.id);
    await phase(s, 'closed');
    const exports = new ExportRepository(f.pool, f.sessions, f.service),
      signal = new AbortController().signal;
    const frozen = await exports.capture(
      s.board.id,
      mod,
      exportOptions({ format: 'markdown' }),
      signal,
    );
    await f.boards.withBoardTransaction(s.board.id, async ({ client }) => {
      await client.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [s.board.id, mod.sub],
      );
    });
    expect(await row(s.board.id, mod.sub)).toMatchObject({
      role: null,
      qualified_at: before.qualified_at,
      basis: 'moderator',
    });
    expect(await mine(mod)).not.toContain(s.board.id);
    await expect(
      exports.handoff(s.board.id, mod, frozen, signal, () => {
        throw new Error('Forbidden send');
      }),
    ).rejects.toThrow('ACCESS_DENIED');
    expect(await f.actionItems.personal(mod)).toMatchObject({ items: [] });
    expect(
      (await f.actionItems.candidates(s.board.id, s.owner)).candidates.map(
        (c) => c.id,
      ),
    ).not.toContain(mod.sub);
    expect(
      (await f.service.getUsersByBoard(s.board.id)).map((u) => u.id),
    ).not.toContain(mod.sub);
    expect(await f.service.roleGet(s.board.id, mod.sub)).toBeNull();
    await f.boards.roleSet(s.board.id, mod.sub, 'readonly', 'protected');
    expect(await exports.status(s.board.id, mod, signal)).toMatchObject({
      canExport: true,
    });
    const pub = await setup();
    await f.boards.roleSet(pub.board.id, mod.sub, 'moderator', 'public');
    const publicBefore = await row(pub.board.id, mod.sub);
    await f.boards.roleSet(pub.board.id, mod.sub, 'participant', 'public');
    expect(await row(pub.board.id, mod.sub)).toMatchObject({
      role: null,
      qualified_at: publicBefore.qualified_at,
      basis: 'moderator',
    });
    expect(await f.service.roleGet(pub.board.id, mod.sub)).toBe('participant');
  });
  it('excludes a disconnected cohort member after the real board lock wait and rolls back fatal SQL errors', async () => {
    const s = await setup(),
      actor = await f.user('github'),
      joined = await enter(s.board.id, actor),
      holder = await f.observer.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
      s.board.id,
    ]);
    const pending = phase(s, 'brainstorm');
    try {
      await waitBlocked(holder);
      joined.client.connected = false;
      f.gateway.handleDisconnect(joined.client);
      await holder.query('COMMIT');
      expect(await pending).toMatchObject({ ok: true });
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await row(s.board.id, actor.sub)).toBeUndefined();

    const failing = await setup(),
      witness = await f.user('github');
    await enter(failing.board.id, witness);
    await f.pool.query(
      `CREATE FUNCTION p1_fail_qualification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.basis='active_phase' THEN RAISE EXCEPTION 'P1_SYNTHETIC_SQL_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER p1_fail_qualification BEFORE INSERT OR UPDATE ON board_members FOR EACH ROW EXECUTE FUNCTION p1_fail_qualification()`,
    );
    const before = await f.boards.getBoardById(failing.board.id),
      eventStart = f.events.length;
    try {
      expect(await phase(failing, 'brainstorm')).toMatchObject({
        ok: false,
        code: 'SERVER_ERROR',
      });
    } finally {
      await f.pool.query(
        'DROP TRIGGER p1_fail_qualification ON board_members; DROP FUNCTION p1_fail_qualification()',
      );
    }
    expect((await f.boards.getBoardById(failing.board.id))!.phase).toBe(
      'created',
    );
    expect(
      (await f.boards.getBoardById(failing.board.id))!.commit_revision,
    ).toBe(before!.commit_revision);
    expect(await row(failing.board.id, witness.sub)).toBeUndefined();
    expect(
      f.events.slice(eventStart).filter((e) => e.event === 'board:event'),
    ).toEqual([]);
  });
  it('uses canonical session guards to skip logically revoked nonactors without failing the legitimate phase', async () => {
    const s = await setup(),
      actor = await f.user('github'),
      mismatched = await f.user('github'),
      foreignSession = await f.user('github');
    await enter(s.board.id, actor);
    const mismatchSocket = await enter(s.board.id, mismatched);
    mismatchSocket.client.data.user = {
      ...mismatched,
      session: foreignSession.session,
    };
    await f.pool.query(
      'UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1',
      [actor.session!.id],
    );
    expect(await phase(s, 'brainstorm')).toMatchObject({ ok: true });
    expect(await row(s.board.id, actor.sub)).toBeUndefined();
    expect(actor.session!.revoked).toBe(true);
    expect(await row(s.board.id, mismatched.sub)).toBeUndefined();
  });
  it('excludes a SQL-expired session after board wait without cancelling the authorized phase', async () => {
    const s = await setup(),
      actor = await f.user('github');
    await enter(s.board.id, actor);
    await f.pool.query(
      "UPDATE auth_sessions SET issued_at=clock_timestamp()-interval '1 day',expires_at=clock_timestamp()+interval '500 milliseconds' WHERE id=$1",
      [actor.session!.id],
    );
    const holder = await f.observer.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
      s.board.id,
    ]);
    const pending = phase(s, 'brainstorm');
    try {
      await waitBlocked(holder);
      const deadline = Date.now() + 5000;
      while (
        !(
          await f.observer.query<{ expired: boolean }>(
            'SELECT expires_at<=clock_timestamp() AS expired FROM auth_sessions WHERE id=$1',
            [actor.session!.id],
          )
        ).rows[0].expired
      ) {
        if (Date.now() > deadline) throw new Error('Missing SQL expiry');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await holder.query('COMMIT');
      expect(await pending).toMatchObject({ ok: true });
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect(await row(s.board.id, actor.sub)).toBeUndefined();
  });
  it('rolls back fatal canonical cohort-session SQL instead of treating it as an invalid participant', async () => {
    const s = await setup(),
      actor = await f.user('github');
    await enter(s.board.id, actor);
    const original = f.sessions.lock.bind(f.sessions) as typeof f.sessions.lock;
    const fault = jest
      .spyOn(f.sessions, 'lock')
      .mockImplementation(async (db, user) => {
        await original(db, user);
        if (user.sub === actor.sub) await db.query('SELECT 1/0');
      });
    try {
      expect(await phase(s, 'brainstorm')).toMatchObject({
        ok: false,
        code: 'SERVER_ERROR',
      });
    } finally {
      fault.mockRestore();
    }
    expect((await f.boards.getBoardById(s.board.id))!.phase).toBe('created');
    expect(await row(s.board.id, actor.sub)).toBeUndefined();
  });
  it('covers configured cohorts above fifty without truncation or changing an existing qualification', async () => {
    const s = await setup(),
      users: AuthUserExtended[] = [];
    for (let i = 0; i < 51; i++) {
      const actor = await f.user('github');
      users.push(actor);
      await enter(s.board.id, actor);
    }
    expect(await phase(s, 'brainstorm')).toMatchObject({ ok: true });
    for (const user of users)
      expect(await row(s.board.id, user.sub)).toMatchObject({
        basis: 'active_phase',
      });
    expect(
      (
        await f.pool.query(
          "SELECT count(*)::int AS n FROM board_members WHERE board_id=$1 AND basis='active_phase'",
          [s.board.id],
        )
      ).rows[0],
    ).toEqual({ n: 51 });
  }, 30000);
});

r3Describe('P1 migration source preservation and rollback', () => {
  const migration = readFileSync(
    join(__dirname, '../../migrations/012_board_member_qualification.sql'),
    'utf8',
  );
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  beforeEach(async () => {
    f = await r3Fixture(true, false);
  });
  afterEach(async () => {
    await f?.close();
  });
  async function fixture(qualifiedLeader = true) {
    const owner = await f.user(),
      readonly = await f.user(),
      legacy = await f.user();
    const board = await f.boards.createBoard(
      'Synthetic migration',
      false,
      null,
      null,
    );
    await f.pool.query(
      "INSERT INTO board_members(board_id,user_id,role,created_at) VALUES($1,$2,'owner','2024-01-01'),($1,$3,'readonly','2024-02-02')",
      [board.id, owner.sub, readonly.sub],
    );
    if (qualifiedLeader)
      await f.pool.query(
        "INSERT INTO board_participation(board_id,user_id,qualified_at,basis) VALUES($1,$2,'2024-03-03T00:00:00Z','owner')",
        [board.id, owner.sub],
      );
    await f.pool.query(
      "INSERT INTO board_participation(board_id,user_id,qualified_at,basis) VALUES($1,$2,'2024-04-04T00:00:00Z','legacy_assignment')",
      [board.id, legacy.sub],
    );
    return { owner, readonly, legacy, board };
  }
  async function migrate() {
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query(migration);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }
  async function originalSchema() {
    expect(
      (
        await f.pool.query(
          "SELECT is_nullable FROM information_schema.columns WHERE table_schema=$1 AND table_name='board_members' AND column_name='role'",
          [f.schema],
        )
      ).rows[0],
    ).toEqual({ is_nullable: 'NO' });
    expect(
      (
        await f.pool.query(
          "SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND table_name='board_members' AND column_name='qualified_at'",
          [f.schema],
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (await f.pool.query('SELECT count(*) FROM board_participation')).rows[0],
    ).toBeDefined();
  }
  it('merges M-only/P-only/overlap with exact timestamps, keys, indexes and without qualification by role/author trace', async () => {
    const s = await fixture();
    const members = (
      await f.pool.query(
        'SELECT board_id,user_id,role,created_at FROM board_members ORDER BY user_id',
      )
    ).rows;
    const facts = (
      await f.pool.query(
        'SELECT board_id,user_id,qualified_at,basis FROM board_participation ORDER BY user_id',
      )
    ).rows;
    const indexes = (
      await f.pool.query(
        'SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2 ORDER BY indexname',
        [f.schema, 'board_members'],
      )
    ).rows;
    await migrate();
    expect(
      (
        await f.pool.query(
          'SELECT board_id,user_id,role,created_at FROM board_members WHERE role IS NOT NULL ORDER BY user_id',
        )
      ).rows,
    ).toEqual(members);
    expect(
      (
        await f.pool.query(
          'SELECT board_id,user_id,qualified_at,basis FROM board_members WHERE qualified_at IS NOT NULL ORDER BY user_id',
        )
      ).rows,
    ).toEqual(facts);
    expect(
      (
        await f.pool.query('SELECT role FROM board_members WHERE user_id=$1', [
          s.legacy.sub,
        ])
      ).rows[0],
    ).toEqual({ role: null });
    expect(
      (
        await f.pool.query(
          'SELECT qualified_at,basis FROM board_members WHERE user_id=$1',
          [s.readonly.sub],
        )
      ).rows[0],
    ).toEqual({ qualified_at: null, basis: null });
    expect(
      (
        await f.pool.query(
          'SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2 ORDER BY indexname',
          [f.schema, 'board_members'],
        )
      ).rows,
    ).toEqual(indexes);
    expect(
      (
        await f.pool.query('SELECT to_regclass($1) AS name', [
          f.schema + '.board_participation',
        ])
      ).rows[0],
    ).toEqual({ name: null });
  });
  it('aborts an unqualified leader source without changing either table', async () => {
    await fixture(false);
    await expect(migrate()).rejects.toThrow(
      'PARTICIPATION_SOURCE_LEADER_UNQUALIFIED',
    );
    await originalSchema();
  });
  it('rejects dependent views and rolls back an injected merge failure without partial nullable roles or dropped data', async () => {
    await fixture();
    await f.pool.query(
      'CREATE VIEW p1_dependency AS SELECT * FROM board_participation',
    );
    await expect(migrate()).rejects.toThrow('PARTICIPATION_SOURCE_DEPENDENCY');
    await originalSchema();
    await f.pool.query('DROP VIEW p1_dependency');
    await f.pool.query(
      "CREATE FUNCTION p1_fail_merge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'P1_SYNTHETIC_MERGE'; END $$; CREATE TRIGGER p1_fail_merge BEFORE INSERT OR UPDATE ON board_members FOR EACH ROW EXECUTE FUNCTION p1_fail_merge()",
    );
    await expect(migrate()).rejects.toThrow('P1_SYNTHETIC_MERGE');
    await originalSchema();
  });
});
