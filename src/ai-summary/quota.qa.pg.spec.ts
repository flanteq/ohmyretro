import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { registerPrincipal, registeredToken } from '../../test/auth-fixture';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import type { AuthUser, AuthUserExtended } from '../auth/auth.context';
import { AppModule } from '../app.module';
import { configureApplication } from '../bootstrap';
import { DbService } from '../db/db.service';
import { BoardsGateway } from '../boards/boards.gateway';
import { SqlClock, localDay } from './clock';
import { Quota } from './quota';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import type { SummaryExecutor } from './types';
import * as flags from '../development/flags';

// Portable independent tests: only the public isolated-PG fixture is required.
// No private control server, installation config or external provider is used.
class QaClock extends SqlClock {
  async now(db: PoolClient) {
    return (
      await db.query<{ instant: string }>(
        'SELECT to_char(instant AT TIME ZONE \'UTC\',\'YYYY-MM-DD"T"HH24:MI:SS.US"Z"\') AS instant FROM quota_qa_clock',
      )
    ).rows[0].instant;
  }
}

r3Describe('Independent configurable AI quota acceptance on PostgreSQL', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let owner: AuthUserExtended;
  const config = (limit = 3, zone = 'UTC') =>
    testConfig({
      app: { displayTimeZone: zone },
      ai: {
        summary: {
          ...syntheticAiSummary(),
          quotas: { systemDailyLimit: limit },
        },
      },
    });
  const service = (limit = 3, clock: SqlClock = new SqlClock(), zone = 'UTC') =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, clock),
      f.sessions,
      config(limit, zone),
    );
  const ledger = async (id = owner.sub) =>
    (
      await f.observer.query(
        'SELECT to_jsonb(q) AS value FROM ai_summary_daily_quota q WHERE user_id=$1 ORDER BY local_date,quota_slot',
        [id],
      )
    ).rows.map((row: { value: unknown }) => row.value);
  const snapshot = async () =>
    (
      await f.observer.query<{ value: unknown }>(`SELECT jsonb_build_object(
      'boards',(SELECT jsonb_agg(to_jsonb(b) ORDER BY id) FROM boards b),
      'jobs',(SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM ai_summary_jobs j),
      'quota',(SELECT jsonb_agg(to_jsonb(q) ORDER BY user_id,local_date,quota_slot) FROM ai_summary_daily_quota q),
      'receipts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY actor_id,scope,command_id) FROM board_command_receipts r)) AS value`)
    ).rows[0].value;
  const enqueue = async (
    target: AiSummaryService,
    id: string,
    actor = owner,
  ) => {
    const command = commandIntent();
    const preview = await target.preview(actor, id, command);
    return target.enqueue(actor, id, {
      ...command,
      previewToken: preview.previewToken,
      confirmed: true,
    });
  };
  async function tx<T>(operation: (db: PoolClient) => Promise<T>) {
    const db = await f.pool.connect();
    try {
      await db.query('BEGIN');
      const result = await operation(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }
  const inspect = (
    limit: number,
    clock: SqlClock = new SqlClock(),
    zone = 'UTC',
  ) =>
    tx((db) =>
      new Quota(new AiSummaryRepository(f.pool, clock), zone, limit).inspect(
        db,
        owner.sub,
        'system_daily',
      ),
    );

  beforeAll(async () => {
    f = await r3Fixture();
    await f.pool.query(
      'CREATE TABLE quota_qa_clock(instant timestamptz NOT NULL); INSERT INTO quota_qa_clock VALUES(clock_timestamp())',
    );
  }, 30000);
  beforeEach(async () => {
    jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
    await f.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
    );
    owner = await f.user('google');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await f?.close();
  });

  it('native HTTP serializes six owner boards across two sessions, isolates owners, and replays at full quota without charging', async () => {
    const secondSession = await registerPrincipal(
      { ...owner, session: undefined },
      f.pool,
      f.sessions,
    );
    expect(secondSession.session!.id).not.toBe(owner.session!.id);
    const moderator = await f.user('google');
    const other = await f.user('google');
    const boards = await Promise.all(
      Array.from({ length: 6 }, () => f.board(owner, 'closed')),
    );
    const otherBoard = await f.board(other, 'closed');
    const module = await Test.createTestingModule({
      imports: [AppModule.register(config(3))],
    })
      .overrideProvider('PG_POOL')
      .useValue(f.pool)
      .overrideProvider(DbService)
      .useValue({ ready: () => Promise.resolve(true) })
      .compile();
    const app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    let gateway: BoardsGateway | undefined;
    try {
      configureApplication(app, config(3));
      await app.listen(0, '127.0.0.1');
      gateway = app.get(BoardsGateway);
      const base = await app.getUrl();
      const send = (path: string, actor: AuthUser, body?: unknown) =>
        fetch(base + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            Origin: 'http://localhost:3000',
            Cookie: `token=${registeredToken(actor)}`,
            'X-Session-Id': actor.session!.id,
            'Content-Type': 'application/json',
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      const prepared = await Promise.all(
        boards.map(async (board, i) => {
          const actor = i % 2 ? secondSession : owner,
            command = commandIntent();
          const preview = await send(
            `/api/boards/${board.id}/ai-summary/preview`,
            actor,
            command,
          );
          expect(preview.status).toBe(200);
          const value = (await preview.json()) as { previewToken: string };
          return {
            board,
            actor,
            body: {
              ...command,
              previewToken: value.previewToken,
              confirmed: true,
            },
          };
        }),
      );
      const outcomes = await Promise.all(
        prepared.map(async (input) => {
          const response = await send(
            `/api/boards/${input.board.id}/ai-summary/jobs`,
            input.actor,
            input.body,
          );
          const body = (await response.json()) as {
            commandId: string;
            code?: string;
            replayed: boolean;
            receipt?: { jobId: string; acceptedRevision: string };
          };
          return { ...input, status: response.status, reply: body };
        }),
      );
      const accepted = outcomes.filter((value) => value.status === 202),
        denied = outcomes.filter((value) => value.status !== 202);
      expect(accepted).toHaveLength(3);
      expect(denied).toHaveLength(3);
      for (const value of denied) {
        expect(value.status).toBe(429);
        expect(value.reply.code).toBe('AI_DAILY_QUOTA_EXCEEDED');
        expect(value.reply.commandId).toBe(value.body.commandId);
      }
      const before = await ledger();
      expect(before).toHaveLength(3);
      const replay = await send(
        `/api/boards/${accepted[0].board.id}/ai-summary/jobs`,
        accepted[0].actor,
        accepted[0].body,
      );
      expect(replay.status).toBe(202);
      expect(await replay.json()).toMatchObject({
        replayed: true,
        commandId: accepted[0].body.commandId,
        receipt: accepted[0].reply.receipt,
      });
      const lookup = await send(
        `/api/boards/${accepted[0].board.id}/ai-summary/commands/${encodeURIComponent(accepted[0].body.commandId)}`,
        accepted[0].actor,
      );
      expect(lookup.status).toBe(200);
      expect(await lookup.json()).toMatchObject({
        commandId: accepted[0].body.commandId,
        receipt: accepted[0].reply.receipt,
      });
      expect(await ledger()).toEqual(before);
      const counterBoard = denied[0].board;
      await f.boards.roleSet(
        counterBoard.id,
        moderator.sub,
        'moderator',
        'public',
      );
      const ownRead = await send(
        `/api/boards/${counterBoard.id}/ai-summary`,
        owner,
      );
      expect(await ownRead.json()).toMatchObject({
        quota: {
          kind: 'system_daily',
          limit: 3,
          used: 3,
          remaining: 0,
          available: false,
        },
      });
      const modRead = await send(
        `/api/boards/${counterBoard.id}/ai-summary`,
        moderator,
      );
      expect(modRead.status).toBe(200);
      expect(await modRead.json()).not.toHaveProperty('quota');
      const otherAccepted = await enqueue(
        app.get(AiSummaryService),
        otherBoard.id,
        other,
      );
      expect(otherAccepted.ok).toBe(true);
      expect(await ledger(other.sub)).toHaveLength(1);
      expect(await ledger()).toEqual(before);
    } finally {
      gateway?.server.disconnectSockets(true);
      await app.close();
    }
  }, 30000);

  it('receipt SQL fault rolls back a reservation, job and revision, while personal/debug routes remain exempt', async () => {
    const target = service(2),
      board = await f.board(owner, 'closed');
    const command = commandIntent(),
      preview = await target.preview(owner, board.id, command);
    const before = await snapshot();
    await f.pool.query(
      "CREATE FUNCTION quota_qa_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation='ai:enqueue' THEN RAISE EXCEPTION 'QA_RECEIPT_FAILURE'; END IF; RETURN NEW; END $$; CREATE TRIGGER quota_qa_fail_receipt BEFORE INSERT ON board_command_receipts FOR EACH ROW EXECUTE FUNCTION quota_qa_fail_receipt()",
    );
    try {
      await expect(
        target.enqueue(owner, board.id, {
          ...command,
          previewToken: preview.previewToken,
          confirmed: true,
        }),
      ).rejects.toThrow('QA_RECEIPT_FAILURE');
      expect(await snapshot()).toEqual(before);
    } finally {
      await f.pool.query(
        'DROP TRIGGER quota_qa_fail_receipt ON board_command_receipts; DROP FUNCTION quota_qa_fail_receipt()',
      );
    }
    await target.profilePut(owner, {
      expectedRevision: '0',
      route: {
        provider: 'openai-compatible',
        model: 'qa-personal-model',
        baseUrl: 'https://llm.example.invalid/v1',
        authMode: 'none',
      },
      transportMode: 'direct',
      apiKey: { operation: 'keep' },
    });
    const personalPreview = await target.preview(
      owner,
      board.id,
      commandIntent(),
    );
    expect(personalPreview.quota).toEqual({
      kind: 'personal_exempt',
      available: true,
    });
    await enqueue(target, board.id);
    expect(await ledger()).toEqual([]);
    const debugActor = await f.user('google'),
      debugBoard = await f.board(debugActor, 'closed');
    jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', true);
    const debugPreview = await target.preview(
      debugActor,
      debugBoard.id,
      commandIntent(),
    );
    expect(debugPreview.quota).toEqual({
      kind: 'dev_bypass',
      available: true,
    });
    await enqueue(target, debugBoard.id, debugActor);
    expect(await ledger(debugActor.sub)).toEqual([]);
  });

  it('cancel-before-intent releases only its slot; committed native intent consumes one slot without refund or a second charge', async () => {
    const target = service(2),
      a = await f.board(owner, 'closed'),
      b = await f.board(owner, 'closed');
    const acceptedA = await enqueue(target, a.id),
      acceptedB = await enqueue(target, b.id);
    const executor: SummaryExecutor = {
      preflight: () => Promise.resolve(),
      execute: () => {
        throw new Error('QA_EXTERNAL_IO_FORBIDDEN');
      },
    };
    const worker = new AiSummaryWorker(target, executor),
      preparedA = await worker.prepare();
    expect(preparedA?.job.id).toBe(acceptedA.receipt.jobId);
    await target.cancel(owner, a.id, acceptedA.receipt.jobId, commandIntent());
    expect(await worker.intent(preparedA!)).toBeNull();
    const preparedB = await worker.prepare();
    expect(preparedB?.job.id).toBe(acceptedB.receipt.jobId);
    const permit = await worker.intent(preparedB!);
    expect(permit).not.toBeNull();
    await expect(
      target.cancel(owner, b.id, acceptedB.receipt.jobId, commandIntent()),
    ).rejects.toThrow('AI_ALREADY_STARTED');
    const c = await f.board(owner, 'closed'),
      acceptedC = await enqueue(target, c.id);
    const rows = (
      await f.observer.query<{
        job_id: string;
        state: string;
        quota_slot: number;
      }>(
        'SELECT job_id,state,quota_slot FROM ai_summary_daily_quota WHERE user_id=$1 ORDER BY quota_slot',
        [owner.sub],
      )
    ).rows;
    expect(rows).toEqual([
      { job_id: acceptedC.receipt.jobId, state: 'reserved', quota_slot: 1 },
      { job_id: acceptedB.receipt.jobId, state: 'consumed', quota_slot: 2 },
    ]);
    await target.cancel(owner, c.id, acceptedC.receipt.jobId, commandIntent());
    await worker.finish(permit!, {
      kind: 'success',
      text: 'QA local worker outcome',
    });
    expect(await inspect(2)).toMatchObject({ used: 1, remaining: 1 });
    expect(
      (
        await f.observer.query(
          'SELECT state,proof_job_id FROM ai_summary_daily_quota WHERE user_id=$1 AND quota_slot=2',
          [owner.sub],
        )
      ).rows[0],
    ).toEqual({ state: 'consumed', proof_job_id: acceptedB.receipt.jobId });
  });

  it('released holes and limit changes preserve accepted jobs and route fingerprints while admitting exactly the available aggregate capacity', async () => {
    const target = service(4),
      boards = await Promise.all(
        Array.from({ length: 6 }, () => f.board(owner, 'closed')),
      );
    const jobs: Awaited<ReturnType<AiSummaryService['enqueue']>>[] = [];
    for (const board of boards.slice(0, 4))
      jobs.push(await enqueue(target, board.id));
    await target.cancel(
      owner,
      boards[0].id,
      jobs[0].receipt.jobId,
      commandIntent(),
    );
    await target.cancel(
      owner,
      boards[2].id,
      jobs[2].receipt.jobId,
      commandIntent(),
    );
    const proof = await ledger(),
      jobProof = (
        await f.observer.query(
          'SELECT id,route_fingerprint,terminal_at,state FROM ai_summary_jobs ORDER BY id',
        )
      ).rows;
    expect(await inspect(1)).toMatchObject({
      limit: 1,
      used: 2,
      remaining: 0,
      available: false,
    });
    await expect(enqueue(service(1), boards[4].id)).rejects.toThrow(
      'AI_DAILY_QUOTA_EXCEEDED',
    );
    expect(await ledger()).toEqual(proof);
    expect(
      (
        await f.observer.query(
          'SELECT id,route_fingerprint,terminal_at,state FROM ai_summary_jobs ORDER BY id',
        )
      ).rows,
    ).toEqual(jobProof);
    const accepted = await enqueue(service(3), boards[4].id);
    expect(await inspect(3)).toMatchObject({
      used: 3,
      remaining: 0,
      available: false,
    });
    expect(
      (
        await f.observer.query(
          'SELECT quota_slot FROM ai_summary_daily_quota WHERE job_id=$1',
          [accepted.receipt.jobId],
        )
      ).rows[0].quota_slot,
    ).toBe(1);
    await expect(enqueue(service(3), boards[5].id)).rejects.toThrow(
      'AI_DAILY_QUOTA_EXCEEDED',
    );
    const raised = await enqueue(service(4), boards[5].id);
    expect(
      (
        await f.observer.query(
          'SELECT quota_slot FROM ai_summary_daily_quota WHERE job_id=$1',
          [raised.receipt.jobId],
        )
      ).rows[0].quota_slot,
    ).toBe(3);
    expect(
      (
        await f.observer.query(
          'SELECT DISTINCT route_fingerprint FROM ai_summary_jobs WHERE terminal_at IS NULL',
        )
      ).rows,
    ).toHaveLength(1);
  });

  async function historyRow(date: string, slot: number, end: string) {
    await f.pool.query(
      "INSERT INTO ai_summary_daily_quota(user_id,local_date,quota_slot,zone,day_start,day_end,state,job_id,proof_job_id,consumed_at) VALUES($1,$2,$3,'UTC',$4::timestamptz-interval '26 hours',$4,'consumed',NULL,$5,$4::timestamptz-interval '25 hours')",
      [owner.sub, date, slot, end, randomUUID()],
    );
  }
  it('mixed-day retained proofs use the exact threshold expiry with ties and the longer current day across DST', async () => {
    const clock = new QaClock();
    await f.pool.query(
      "UPDATE quota_qa_clock SET instant='2026-11-01T16:00:00Z'",
    );
    await historyRow('2026-10-31', 1, '2026-11-01T18:00:00Z');
    await historyRow('2026-10-31', 2, '2026-11-01T20:00:00Z');
    await historyRow('2026-10-30', 1, '2026-11-01T20:00:00Z');
    await historyRow('2026-11-01', 1, '2026-11-02T00:00:00Z');
    expect(await inspect(2, clock, 'America/New_York')).toMatchObject({
      used: 4,
      remaining: 0,
      nextAvailableAt: '2026-11-01T20:00:00.000Z',
    });
    expect(await inspect(1, clock, 'America/New_York')).toMatchObject({
      nextAvailableAt: '2026-11-02T05:00:00.000Z',
    });
    expect(await inspect(3, clock, 'America/New_York')).toMatchObject({
      nextAvailableAt: '2026-11-01T20:00:00.000Z',
    });
    await f.pool.query(
      "UPDATE quota_qa_clock SET instant='2026-11-01T20:00:00Z'",
    );
    expect(await inspect(2, clock, 'America/New_York')).toMatchObject({
      used: 1,
      remaining: 1,
      available: true,
    });
    const days = await tx(async (db) => ({
      spring: await localDay(db, '2026-03-08T12:00:00Z', 'America/New_York'),
      fall: await localDay(db, '2026-11-01T12:00:00Z', 'America/New_York'),
    }));
    expect(
      new Date(days.spring.end).getTime() -
        new Date(days.spring.start).getTime(),
    ).toBe(23 * 3600000);
    expect(
      new Date(days.fall.end).getTime() - new Date(days.fall.start).getTime(),
    ).toBe(25 * 3600000);
  });

  it('a demonstrated PostgreSQL row-lock wait recomputes usage and date only after the clock crosses midnight', async () => {
    await f.pool.query(
      "UPDATE quota_qa_clock SET instant='2026-03-08T23:59:59Z'",
    );
    await historyRow('2026-03-08', 1, '2026-03-09T00:00:00Z');
    const blocker = await f.pool.connect(),
      reader = await f.pool.connect();
    let pending: ReturnType<Quota['inspect']> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT user_id FROM ai_summary_daily_quota WHERE user_id=$1 FOR UPDATE',
        [owner.sub],
      );
      await reader.query('BEGIN');
      const pid = (
        await reader.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      pending = new Quota(
        new AiSummaryRepository(f.pool, new QaClock()),
        'UTC',
        1,
      ).inspect(reader, owner.sub, 'system_daily');
      const end = Date.now() + 5000;
      for (;;) {
        const blocked = (
          await f.observer.query<{ blocked: boolean }>(
            'SELECT cardinality(pg_blocking_pids($1))>0 AS blocked',
            [pid],
          )
        ).rows[0].blocked;
        if (blocked) break;
        if (Date.now() >= end)
          throw new Error('Expected actual isolated PostgreSQL wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await f.observer.query(
        "UPDATE quota_qa_clock SET instant='2026-03-09T00:00:00Z'",
      );
      await blocker.query('COMMIT');
      expect(await pending).toMatchObject({
        localDate: '2026-03-09',
        used: 0,
        remaining: 1,
        available: true,
      });
      await reader.query('COMMIT');
    } finally {
      await blocker.query('ROLLBACK');
      await pending?.catch(() => {});
      await reader.query('ROLLBACK');
      blocker.release();
      reader.release();
    }
  });

  it.each([20, 21])(
    'migration from schema%d preserves legacy quota rows, slot1 defaults and trash state',
    async (start) => {
      const target = new URL(process.env.R3_TEST_DATABASE_URL!);
      if (
        target.hostname !== 'db' ||
        target.port !== '5432' ||
        target.pathname !== '/retro_r3_test_20261113'
      )
        throw new Error('Explicit isolated QA destination required');
      const schema = `quota_qa_upgrade_${randomUUID().replaceAll('-', '')}`;
      const admin = new Pool({ connectionString: target.href, max: 1 });
      let pool: Pool | undefined;
      try {
        expect(
          (
            await admin.query(
              'SELECT current_database() AS name,inet_server_port() AS port',
            )
          ).rows[0],
        ).toEqual({ name: 'retro_r3_test_20261113', port: 5432 });
        await admin.query(`CREATE SCHEMA "${schema}"`);
        pool = new Pool({
          connectionString: target.href,
          options: `-c search_path=${schema},public -c TimeZone=UTC`,
          max: 1,
        });
        const directory = join(__dirname, '../../migrations');
        for (const name of readdirSync(directory)
          .filter(
            (name) =>
              /^\d{3}_.+\.sql$/.test(name) && Number(name.slice(0, 3)) <= 20,
          )
          .sort())
          await pool.query(readFileSync(join(directory, name), 'utf8'));
        const user = randomUUID(),
          board = randomUUID();
        await pool.query(
          "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,'QA upgrade owner','google',$1::text);",
          [user],
        );
        await pool.query(
          "INSERT INTO boards(id,name,is_guest,phase) VALUES($1,'QA preserved trash',false,'closed')",
          [board],
        );
        for (const [i, state] of ['reserved', 'released', 'consumed'].entries())
          await pool.query(
            "INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,job_id,proof_job_id,consumed_at) VALUES($1,date '2026-10-01'+$2::int,'UTC',timestamptz '2026-10-01T00:00Z'+$2::int*interval '1 day',timestamptz '2026-10-02T00:00Z'+$2::int*interval '1 day',$3,NULL,$4,CASE WHEN $3='consumed' THEN timestamptz '2026-10-01T01:00Z' ELSE NULL END)",
            [user, i, state, randomUUID()],
          );
        const before = (
          await pool.query(
            'SELECT to_jsonb(q) AS value FROM ai_summary_daily_quota q ORDER BY local_date',
          )
        ).rows;
        await pool.query(
          readFileSync(join(directory, '021_board_trash.sql'), 'utf8'),
        );
        if (start === 21)
          await pool.query(
            "UPDATE boards SET trashed_at=clock_timestamp(),trash_purge_at=clock_timestamp()+interval '14 days',trashed_by=$2,lifecycle_generation=1,commit_revision=commit_revision+1 WHERE id=$1",
            [board, user],
          );
        const boardBefore = (
          await pool.query(
            'SELECT to_jsonb(b) AS value FROM boards b WHERE id=$1',
            [board],
          )
        ).rows;
        await pool.query(
          readFileSync(
            join(directory, '022_ai_summary_configurable_quota.sql'),
            'utf8',
          ),
        );
        expect(
          (
            await pool.query(
              "SELECT to_jsonb(q)-'quota_slot' AS value FROM ai_summary_daily_quota q ORDER BY local_date",
            )
          ).rows,
        ).toEqual(before);
        expect(
          (
            await pool.query(
              'SELECT to_jsonb(b) AS value FROM boards b WHERE id=$1',
              [board],
            )
          ).rows,
        ).toEqual(boardBefore);
        expect(
          (
            await pool.query(
              'SELECT DISTINCT quota_slot FROM ai_summary_daily_quota',
            )
          ).rows,
        ).toEqual([{ quota_slot: 1 }]);
        await expect(
          pool.query('UPDATE ai_summary_daily_quota SET quota_slot=0'),
        ).rejects.toMatchObject({ code: '23514' });
        await pool.query(
          "INSERT INTO ai_summary_daily_quota SELECT user_id,local_date,zone,day_start,day_end,'released',NULL,$2,NULL,2 FROM ai_summary_daily_quota WHERE user_id=$1 ORDER BY local_date LIMIT 1",
          [user, randomUUID()],
        );
        expect(
          (
            await pool.query(
              'SELECT count(*)::int AS n FROM ai_summary_daily_quota',
            )
          ).rows[0].n,
        ).toBe(4);
      } finally {
        await pool?.end();
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await admin.end();
      }
    },
    30000,
  );
});
