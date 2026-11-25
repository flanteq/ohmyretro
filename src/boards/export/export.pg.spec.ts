import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient, QueryResult } from 'pg';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../../test/r3-fixture';
import { stub, FixtureSocket } from '../../../test/test-types';
import type { AuthUserExtended } from '../../auth/auth.context';
import { ExportRepository } from './export.repository';
import { EXPORT_LIMITS, exportOptions } from './export.types';
import { renderMarkdown } from './report-render';

r3Describe('R6 durable participation and export PostgreSQL barriers', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    repo: ExportRepository,
    owner: AuthUserExtended;
  const signal = () => new AbortController().signal;
  beforeEach(async () => {
    f = await r3Fixture();
    repo = new ExportRepository(f.pool, f.sessions, f.service);
    owner = await f.user();
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await f?.close();
  });
  function candidate(actor: AuthUserExtended) {
    const events = new EventEmitter();
    const socket = stub<FixtureSocket>({
      id: randomUUID(),
      connected: true,
      data: { user: actor, authSession: actor.session!.id },
      once: (event: string, listener: (...args: unknown[]) => void) =>
        events.once(event, listener),
      join: () => Promise.resolve(),
      leave: () => Promise.resolve(),
      emit: () => {},
      disconnect: () => {},
    });
    f.gateway.handleConnection(socket);
    return socket;
  }
  function enter(
    boardId: string,
    actor: AuthUserExtended,
    admissionId = randomUUID(),
    admissionMode: 'enter' | 'resume' = 'enter',
  ) {
    return f.gateway.handleJoinBoard(
      {
        boardId,
        admissionId,
        boardProtocol: 'anonymous-v3' as const,
        admissionMode,
        requestId: randomUUID(),
        joinRequestId: randomUUID(),
      },
      candidate(actor),
    );
  }
  async function eligible(boardId: string, userId: string) {
    return !!(
      await f.pool.query(
        'SELECT 1 FROM board_members WHERE board_id=$1 AND user_id=$2 AND qualified_at IS NOT NULL',
        [boardId, userId],
      )
    ).rowCount;
  }
  it('captures the qualified roster independently of online state, roles, anonymity and author signatures', async () => {
    const board = await f.board(owner, 'brainstorm', null, true);
    const moderator = await f.user();
    const silent = await f.user();
    const readonly = await f.user();
    const late = await f.user();
    const preparationOnly = await f.user();
    await f.pool.query('UPDATE users SET name=$2 WHERE id=$1', [
      owner.sub,
      'Организатор',
    ]);
    await f.pool.query('UPDATE users SET name=$2 WHERE id=$1', [
      moderator.sub,
      'Модератор',
    ]);
    await f.pool.query('UPDATE users SET name=$2 WHERE id=$1', [
      silent.sub,
      'Молчаливый участник',
    ]);
    await f.pool.query('UPDATE users SET name=$2 WHERE id=$1', [
      readonly.sub,
      'Непришедший наблюдатель',
    ]);
    // Role qualification remains a valid roster source without a personal join.
    await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    await f.boards.roleSet(board.id, moderator.sub, 'participant', 'public');
    await f.boards.roleSet(board.id, readonly.sub, 'readonly', 'public');
    expect(await enter(board.id, silent)).toMatchObject({ ok: true });
    await f.boards.changePhase(board.id, 'closed');
    expect(await enter(board.id, late)).toMatchObject({ ok: true });
    await f.pool.query(
      'INSERT INTO board_admissions(board_id,user_id,admission_id) VALUES($1,$2,$3)',
      [board.id, preparationOnly.sub, randomUUID()],
    );
    for (const includeAuthors of [false, true]) {
      const frozen = await repo.capture(
        board.id,
        owner,
        exportOptions({ format: 'markdown', includeAuthors }),
        signal(),
      );
      expect(frozen.report.participants).toEqual([
        'Организатор',
        'Модератор',
        'Молчаливый участник',
      ]);
      expect(frozen.report.participantsMayBeIncomplete).toBe(false);
      expect(Object.keys(frozen.report).sort()).toEqual([
        'actionItems',
        'captured',
        'columns',
        'created',
        'participants',
        'participantsMayBeIncomplete',
        'phase',
        'title',
      ]);
      expect(JSON.stringify(frozen.report)).not.toMatch(
        new RegExp(
          `${owner.sub}|${moderator.sub}|${silent.sub}|authorId|basis|qualified_at`,
        ),
      );
      const markdown = renderMarkdown(
        frozen.report,
        exportOptions({ format: 'markdown', includeAuthors }),
      ).toString('utf8');
      expect(markdown).toContain(
        'Участники: Организатор, Модератор, Молчаливый участник',
      );
      expect(markdown).not.toContain('Непришедший наблюдатель');
    }
  });

  it('preserves duplicate names and frozen roster, and marks known legacy qualification conservatively', async () => {
    const board = await f.board(owner, 'closed');
    const moderator = await f.user();
    await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    await f.pool.query(
      "UPDATE users SET name='Анна' WHERE id=ANY($1::uuid[])",
      [[owner.sub, moderator.sub]],
    );
    await f.pool.query(
      "UPDATE board_members SET basis='join' WHERE board_id=$1 AND user_id=$2",
      [board.id, moderator.sub],
    );
    const frozen = await repo.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown', includeAuthors: false }),
      signal(),
    );
    expect(frozen.report.participants).toEqual(['Анна', 'Анна']);
    expect(frozen.report.participantsMayBeIncomplete).toBe(true);
    const markdown = renderMarkdown(
      frozen.report,
      exportOptions({ format: 'markdown' }),
    ).toString('utf8');
    expect(markdown).toContain('Участники: Анна, Анна');
    expect(markdown).toContain('Состав участников может быть неполным');
    await f.pool.query(
      "UPDATE users SET name='Changed after capture' WHERE id=$1",
      [moderator.sub],
    );
    expect(frozen.report.participants).toEqual(['Анна', 'Анна']);
    await f.pool.query(
      "UPDATE board_members SET basis='legacy_assignment' WHERE board_id=$1 AND user_id=$2",
      [board.id, moderator.sub],
    );
    expect(
      (
        await repo.capture(
          board.id,
          owner,
          exportOptions({ format: 'pdf' }),
          signal(),
        )
      ).report.participantsMayBeIncomplete,
    ).toBe(true);
  });

  it('bounds participant UTF-8 bytes before loading the roster even when authors are OFF', async () => {
    const board = await f.board(owner, 'closed');
    await f.pool.query('UPDATE users SET name=repeat($2,$3) WHERE id=$1', [
      owner.sub,
      'Я',
      EXPORT_LIMITS.sourceBytes / 2 + 1,
    ]);
    await expect(
      repo.capture(
        board.id,
        owner,
        exportOptions({ format: 'markdown', includeAuthors: false }),
        signal(),
      ),
    ).rejects.toThrow('EXPORT_TOO_LARGE');
  });

  it('bounds participant count before loading the roster', async () => {
    const board = await f.board(owner, 'closed');
    await f.pool.query(
      `WITH added AS (
      INSERT INTO users(name,type) SELECT 'Synthetic roster member','guest' FROM generate_series(1,$2::int) RETURNING id
    ) INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
      SELECT $1,id,NULL,clock_timestamp(),'active_phase' FROM added`,
      [board.id, EXPORT_LIMITS.participants],
    );
    await expect(
      repo.capture(board.id, owner, exportOptions({ format: 'pdf' }), signal()),
    ).rejects.toThrow('EXPORT_TOO_LARGE');
  });

  it('preserves historical 010 backfill exactly in the unified 012 rows', async () => {
    const legacy = await r3Fixture(true, false);
    try {
      const first = await legacy.user(),
        moderator = await legacy.user(),
        participant = await legacy.user();
      const board = await legacy.boards.createBoard(
        'Synthetic legacy',
        false,
        null,
        null,
      );
      await legacy.pool.query(
        `INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'moderator'),($1,$4,'participant')`,
        [board.id, first.sub, moderator.sub, participant.sub],
      );
      const column = (
        await legacy.pool.query<{ id: string }>(
          'INSERT INTO board_columns(board_id,name) VALUES($1,$2) RETURNING id',
          [board.id, 'Legacy'],
        )
      ).rows[0];
      await legacy.cardsRepo.createCard(
        participant,
        column.id,
        'Legacy content',
      );
      await legacy.pool.query(
        'INSERT INTO board_admissions(board_id,user_id,admission_id) VALUES($1,$2,$3)',
        [board.id, participant.sub, randomUUID()],
      );
      await legacy.pool.query('DROP TABLE board_participation');
      await legacy.pool.query(
        readFileSync(
          join(__dirname, '../../../migrations/010_board_participation.sql'),
          'utf8',
        ),
      );
      const before = (
        await legacy.pool.query(
          'SELECT board_id,user_id,qualified_at,basis FROM board_participation ORDER BY user_id',
        )
      ).rows;
      expect(before).toHaveLength(2);
      const db = await legacy.pool.connect();
      try {
        await db.query('BEGIN');
        await db.query(
          readFileSync(
            join(
              __dirname,
              '../../../migrations/012_board_member_qualification.sql',
            ),
            'utf8',
          ),
        );
        await db.query('COMMIT');
      } finally {
        db.release();
      }
      expect(
        (
          await legacy.pool.query(
            'SELECT board_id,user_id,qualified_at,basis FROM board_members WHERE qualified_at IS NOT NULL ORDER BY user_id',
          )
        ).rows,
      ).toEqual(before);
      expect(
        (
          await legacy.pool.query(
            'SELECT qualified_at FROM board_members WHERE board_id=$1 AND user_id=$2',
            [board.id, participant.sub],
          )
        ).rows[0],
      ).toEqual({ qualified_at: null });
    } finally {
      await legacy.close();
    }
  });
  it('records silent readonly joins, preserves demotion and denies late successful joins', async () => {
    const board = await f.board(owner),
      silent = await f.user(),
      late = await f.user(),
      mod = await f.user();
    await f.boards.roleSet(board.id, silent.sub, 'readonly', 'public');
    expect(await enter(board.id, silent)).toMatchObject({ ok: true });
    await f.boards.roleSet(board.id, mod.sub, 'moderator', 'public');
    await f.boards.roleSet(board.id, mod.sub, 'participant', 'public');
    await f.boards.changePhase(board.id, 'closed');
    expect(await enter(board.id, late)).toMatchObject({ ok: true });
    expect(await repo.status(board.id, silent, signal())).toMatchObject({
      canExport: true,
    });
    expect(await repo.status(board.id, mod, signal())).toMatchObject({
      canExport: true,
    });
    expect(await repo.status(board.id, late, signal())).toMatchObject({
      canExport: false,
    });
    await expect(
      repo.capture(board.id, late, exportOptions({ format: 'pdf' }), signal()),
    ).rejects.toThrow('EXPORT_FORBIDDEN');
  });
  it('serializes a close that wins before join without late eligibility', async () => {
    const board = await f.board(owner),
      actor = await f.user();
    const lock = await f.observer.connect();
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        board.id,
      ]);
      const joining = enter(board.id, actor);
      await lock.query(
        "UPDATE boards SET phase='closed',commit_revision=commit_revision+1 WHERE id=$1",
        [board.id],
      );
      await lock.query('COMMIT');
      expect(await joining).toMatchObject({ ok: true });
      expect(await eligible(board.id, actor.sub)).toBe(false);
    } finally {
      lock.release();
    }
  });
  it('lets an authorized preclosed join commit before concurrent HTTP close', async () => {
    const board = await f.board(owner),
      actor = await f.user(),
      written = gate(),
      release = gate();
    const original = stub<typeof f.boards.recordParticipation>(
      f.boards.recordParticipation.bind(f.boards),
    );
    jest
      .spyOn(f.boards, 'recordParticipation')
      .mockImplementation(async (...args) => {
        await original(...args);
        if (args[1] === actor.sub) {
          written.release();
          await release.wait;
        }
      });
    const joining = enter(board.id, actor);
    await written.wait;
    const closing = f.gateway.httpPhase(
      board.id,
      owner,
      'closed',
      'board:state:close',
      commandIntent(),
    );
    release.release();
    expect(await joining).toMatchObject({ ok: true });
    expect(await closing).toMatchObject({ ok: true });
    expect(await eligible(board.id, actor.sub)).toBe(true);
  });
  it('does not accept preexisting admission as proof of a rolled-back participation insert', async () => {
    const board = await f.board(owner),
      actor = await f.user(),
      admissionId = randomUUID();
    await f.pool.query(
      'INSERT INTO board_admissions(board_id,user_id,admission_id) VALUES($1,$2,$3)',
      [board.id, actor.sub, admissionId],
    );
    await f.boards.roleSet(board.id, actor.sub, 'readonly', 'public');
    expect(await eligible(board.id, actor.sub)).toBe(false);
    const transaction = stub<typeof f.boards.transaction>(
      f.boards.transaction.bind(f.boards),
    );
    let fired = false;
    const fault: typeof f.boards.transaction = async (operation) => {
      let restore: (() => void) | undefined;
      try {
        return await transaction(async (db) => {
          const descriptor = Object.getOwnPropertyDescriptor(db, 'query');
          const query = stub<
            (
              text: string,
              values?: unknown[],
            ) => Promise<QueryResult<Record<string, unknown>>>
          >(db.query.bind(db));
          let participation = false;
          db.query = stub<typeof db.query>(
            async (text: string, values?: unknown[]) => {
              if (text.includes('INSERT INTO board_members'))
                participation = true;
              if (text === 'COMMIT' && participation && !fired) {
                fired = true;
                await query('ROLLBACK');
                throw new Error('R6_LOST_COMMIT_WITH_ROLLBACK');
              }
              return query(text, values);
            },
          );
          restore = () => {
            if (descriptor) Object.defineProperty(db, 'query', descriptor);
            else Reflect.deleteProperty(db, 'query');
          };
          return operation(db);
        });
      } finally {
        restore?.();
      }
    };
    jest.spyOn(f.boards, 'transaction').mockImplementation(fault);
    expect(await enter(board.id, actor, admissionId, 'resume')).toMatchObject({
      ok: false,
      code: 'COMMIT_UNKNOWN',
    });
    expect(await eligible(board.id, actor.sub)).toBe(false);
  });
  it('captures complete hierarchy without author IDs and forbids changed state or revoked ACL at handoff', async () => {
    const board = await f.board(owner, 'brainstorm', 'fixture-pass'),
      actor = await f.user();
    await f.boards.roleSet(board.id, actor.sub, 'moderator', 'protected');
    const parent = await f.cardsRepo.createCard(
        owner,
        board.columns[0],
        'Родитель',
      ),
      child = await f.cardsRepo.createCard(actor, board.columns[0], 'Дочерняя');
    await f.pool.query('UPDATE column_cards SET parent_id=$1 WHERE id=$2', [
      parent.id,
      child.id,
    ]);
    await f.pool.query(
      'INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$2,$3)',
      [child.id, actor.sub, 'Явный комментарий'],
    );
    await f.boards.changePhase(board.id, 'closed');
    const frozen = await repo.capture(
      board.id,
      actor,
      exportOptions({ format: 'markdown', includeAuthors: false }),
      signal(),
    );
    expect(frozen.report.columns[0].cards[0].children[0].comments[0].text).toBe(
      'Явный комментарий',
    );
    expect(JSON.stringify(frozen.report)).not.toMatch(
      new RegExp(`${actor.sub}|${owner.sub}|author|password|session`),
    );
    const send = jest.fn();
    await repo.handoff(board.id, actor, frozen, signal(), send);
    expect(send).toHaveBeenCalledTimes(1);
    await f.pool.query(
      'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1',
      [board.id],
    );
    await expect(
      repo.handoff(board.id, actor, frozen, signal(), send),
    ).rejects.toThrow('EXPORT_STATE_CHANGED');
    await f.pool.query(
      'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
      [board.id, actor.sub],
    );
    await expect(
      repo.handoff(board.id, actor, frozen, signal(), send),
    ).rejects.toThrow('ACCESS_DENIED');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('rejects oversized scalar budgets before materializing content', async () => {
    const board = await f.board(owner, 'closed');
    await f.pool.query(
      'INSERT INTO column_cards(column_id,author_id,text) VALUES($1,$2,repeat($3,2100000))',
      [board.columns[0], owner.sub, 'x'],
    );
    await expect(
      repo.capture(board.id, owner, exportOptions({ format: 'pdf' }), signal()),
    ).rejects.toThrow('EXPORT_TOO_LARGE');
  });
  it('denies elapsed guest expiry and aborts an active SQL checkout without a pool leak', async () => {
    const board = await f.board(owner, 'closed');
    await f.pool.query(
      "UPDATE boards SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
      [board.id],
    );
    await expect(repo.status(board.id, owner, signal())).rejects.toThrow(
      'BOARD_NOT_FOUND',
    );
    const abort = new AbortController(),
      started = gate();
    let backendPid: number | undefined;
    const operation = repo.transaction(
      owner,
      abort.signal,
      async (db: PoolClient) => {
        backendPid = (
          await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
        started.release();
        await db.query('SELECT pg_sleep(15)');
      },
    );
    // Observe any early failure while the independent connection confirms that
    // the server is actually running SQL, rather than merely a queued Promise.
    void operation.catch(() => {});
    await started.wait;
    try {
      let sleeping = false;
      const startDeadline = Date.now() + 1000;
      while (Date.now() < startDeadline) {
        const row = (
          await f.observer.query<{ state: string; wait_event: string | null }>(
            'SELECT state,wait_event FROM pg_stat_activity WHERE pid=$1',
            [backendPid],
          )
        ).rows[0];
        if (row?.state === 'active' && row.wait_event === 'PgSleep') {
          sleeping = true;
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 10));
      }
      expect(sleeping).toBe(true);
      const abortedAt = Date.now();
      abort.abort(new Error('EXPORT_TIMEOUT'));
      await expect(operation).rejects.toThrow('EXPORT_TIMEOUT');
      expect(f.pool.waitingCount).toBe(0);
      let backendGone = false;
      while (Date.now() - abortedAt < 1000) {
        const { rowCount } = await f.observer.query(
          'SELECT 1 FROM pg_stat_activity WHERE pid=$1',
          [backendPid],
        );
        if (!rowCount) {
          backendGone = true;
          break;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
      expect(backendGone).toBe(true);
      expect(Date.now() - abortedAt).toBeLessThan(1000);
      expect((await f.pool.query('SELECT 1 AS ok')).rows).toEqual([{ ok: 1 }]);
    } finally {
      abort.abort(new Error('EXPORT_TIMEOUT'));
      await operation.catch(() => {});
    }
  });
});
