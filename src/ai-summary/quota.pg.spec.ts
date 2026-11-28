import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient } from 'pg';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { registerPrincipal } from '../../test/auth-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import type { AuthUser, AuthUserExtended } from '../auth/auth.context';
import * as flags from '../development/flags';
import { SqlClock, localDay } from './clock';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import type { SummaryExecutor } from './types';

class FixtureClock extends SqlClock {
  async now(db: PoolClient) {
    return (
      await db.query<{ now: string }>(
        `SELECT to_char(instant AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now FROM quota_test_clock`,
      )
    ).rows[0].now;
  }
}

r3Describe(
  'Configurable system quota: slots, SQL races and retained proof',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    let owner: AuthUserExtended;
    const service = (limit = 3, zone = 'UTC') =>
      new AiSummaryService(
        new AiSummaryRepository(f.pool, new FixtureClock()),
        f.sessions,
        testConfig({
          app: { displayTimeZone: zone },
          ai: {
            summary: {
              ...syntheticAiSummary(),
              quotas: { systemDailyLimit: limit },
            },
          },
        }),
      );
    const intent = async (
      s: AiSummaryService,
      boardId: string,
      actor: AuthUser = owner,
    ) => {
      const command = commandIntent();
      const preview = await s.preview(actor, boardId, command);
      return {
        ...command,
        previewToken: preview.previewToken,
        confirmed: true,
      };
    };
    const enqueue = async (
      s: AiSummaryService,
      boardId: string,
      actor: AuthUser = owner,
    ) => s.enqueue(actor, boardId, await intent(s, boardId, actor));
    const ledger = async () =>
      (
        await f.pool.query(
          'SELECT * FROM ai_summary_daily_quota ORDER BY user_id,local_date,quota_slot',
        )
      ).rows;
    const inspect = (s: AiSummaryService) =>
      s.repo.transaction((db) =>
        s.quota.inspect(db, owner.sub, 'system_daily'),
      );
    const executor: SummaryExecutor = {
      preflight: () => Promise.resolve(),
      execute: () =>
        Promise.resolve({ kind: 'success', text: 'isolated fixture' }),
    };
    beforeAll(async () => {
      f = await r3Fixture();
      await f.pool.query(
        'CREATE TABLE quota_test_clock(instant timestamptz NOT NULL); INSERT INTO quota_test_clock VALUES(clock_timestamp())',
      );
    }, 30000);
    beforeEach(async () => {
      jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
      await f.pool.query(
        'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
      );
      await f.pool.query(
        'UPDATE quota_test_clock SET instant=clock_timestamp()',
      );
      owner = await f.user('google');
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
      await f?.close();
    });

    it('admits exactly N simultaneous boards from two owner sessions and keeps other owners independent', async () => {
      const s = service();
      const second = await registerPrincipal({ ...owner }, f.pool, f.sessions);
      expect(second.session).not.toEqual(owner.session);
      const boards = await Promise.all(
        Array.from({ length: 7 }, () => f.board(owner, 'closed')),
      );
      const commands = await Promise.all(
        boards.map((b, i) => intent(s, b.id, i % 2 ? second : owner)),
      );
      const attempts = await Promise.allSettled(
        boards.map((b, i) =>
          s.enqueue(i % 2 ? second : owner, b.id, commands[i]),
        ),
      );
      expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
      expect(
        attempts
          .filter((r) => r.status === 'rejected')
          .map((r) => (r as PromiseRejectedResult).reason.message),
      ).toEqual(Array(4).fill('AI_DAILY_QUOTA_EXCEEDED'));
      expect(await inspect(s)).toMatchObject({
        limit: 3,
        used: 3,
        remaining: 0,
        available: false,
      });
      expect((await ledger()).map((q) => q.quota_slot)).toEqual([1, 2, 3]);
      const accepted = attempts.findIndex((r) => r.status === 'fulfilled');
      const replay = await s.enqueue(
        owner,
        boards[accepted].id,
        commands[accepted],
      );
      expect(replay.replayed).toBe(true);
      expect(replay.receipt).toEqual(
        (attempts[accepted] as PromiseFulfilledResult<typeof replay>).value
          .receipt,
      );
      expect(await ledger()).toHaveLength(3);
      const another = await f.user('google');
      await enqueue(s, (await f.board(another, 'closed')).id, another);
      expect(await ledger()).toHaveLength(4);
      const idle = boards.find((_, i) => attempts[i].status === 'rejected')!;
      expect((await s.read(owner, idle.id)).quota).toMatchObject({
        limit: 3,
        used: 3,
        remaining: 0,
      });
      expect(await s.read(another, idle.id)).not.toHaveProperty('quota');
      expect(
        (await f.pool.query('SELECT count(*)::int AS n FROM ai_summary_jobs'))
          .rows[0].n,
      ).toBe(4);
      expect(
        (
          await f.pool.query(
            "SELECT count(*)::int AS n FROM board_command_receipts WHERE operation='ai:enqueue'",
          )
        ).rows[0].n,
      ).toBe(4);
    });

    it('reuses released holes, preserves high occupied slots after lowering, and leaves route identity/accepted jobs unchanged', async () => {
      const s = service();
      const boards = await Promise.all(
        Array.from({ length: 3 }, () => f.board(owner, 'closed')),
      );
      const jobs: Awaited<ReturnType<AiSummaryService['enqueue']>>[] = [];
      for (const board of boards) jobs.push(await enqueue(s, board.id));
      await s.cancel(
        owner,
        boards[0].id,
        jobs[0].receipt.jobId,
        commandIntent(),
      );
      await s.cancel(
        owner,
        boards[1].id,
        jobs[1].receipt.jobId,
        commandIntent(),
      );
      const lower = service(1),
        raised = service(2);
      expect(lower.routes.resolve(owner.sub, null).route.fingerprint).toBe(
        s.routes.resolve(owner.sub, null).route.fingerprint,
      );
      expect(await inspect(lower)).toMatchObject({
        limit: 1,
        used: 1,
        remaining: 0,
        available: false,
      });
      expect(await inspect(raised)).toMatchObject({
        limit: 2,
        used: 1,
        remaining: 1,
        available: true,
      });
      await enqueue(raised, boards[0].id);
      expect((await ledger()).map((q) => [q.quota_slot, q.state])).toEqual([
        [1, 'reserved'],
        [2, 'released'],
        [3, 'reserved'],
      ]);
      const worker = new AiSummaryWorker(lower, executor);
      const prepared = await worker.prepare();
      expect(prepared).not.toBeNull();
      expect(await worker.intent(prepared!)).not.toBeNull();
      expect(
        (await ledger()).filter((q) => q.state === 'consumed'),
      ).toHaveLength(1);
    });

    it('retains one charge through retries across midnight and cancellation affects only pre-intent reservations', async () => {
      const s = service(2);
      const boards = await Promise.all(
        Array.from({ length: 2 }, () => f.board(owner, 'closed')),
      );
      const first = await enqueue(s, boards[0].id);
      await enqueue(s, boards[1].id);
      await f.pool.query(
        'UPDATE ai_summary_jobs SET next_attempt_at=deadline_at WHERE id<>$1',
        [first.receipt.jobId],
      );
      const worker = new AiSummaryWorker(s, executor),
        prepared = await worker.prepare();
      expect(prepared!.job.id).toBe(first.receipt.jobId);
      const permit = await worker.intent(prepared!);
      expect(permit).not.toBeNull();
      await expect(
        s.cancel(owner, boards[0].id, first.receipt.jobId, commandIntent()),
      ).rejects.toThrow('AI_ALREADY_STARTED');
      await worker.finish(permit!, {
        kind: 'definiteRetry',
        notBefore: new Date(Date.now() + 1000).toISOString(),
        retryAfterMs: 1000,
        code: 'AI_PROVIDER_TEMPORARY',
      });
      await f.pool.query(
        "UPDATE quota_test_clock SET instant=date_trunc('day',instant)+interval '1 day 1 minute'",
      );
      await f.pool.query(
        'UPDATE ai_summary_jobs SET next_attempt_at=(SELECT instant FROM quota_test_clock) WHERE id=$1',
        [first.receipt.jobId],
      );
      const retry = await worker.prepare();
      expect(retry!.job.id).toBe(first.receipt.jobId);
      const again = await worker.intent(retry!);
      expect(again).not.toBeNull();
      expect((await ledger()).map((q) => q.state)).toEqual([
        'consumed',
        'reserved',
      ]);
      await worker.finish(again!, {
        kind: 'success',
        text: 'isolated fixture',
      });
      expect(
        (await ledger()).filter((q) => q.state === 'consumed'),
      ).toHaveLength(1);
    });

    it('rolls back reservation, job, receipt and revision together on a post-reservation rejection', async () => {
      const s = service(),
        board = await f.board(owner, 'closed');
      const input = await intent(s, board.id);
      const before = (
        await f.pool.query('SELECT commit_revision FROM boards WHERE id=$1', [
          board.id,
        ])
      ).rows[0];
      jest
        .spyOn(s.repo, 'bump')
        .mockRejectedValueOnce(new Error('isolated rollback fault'));
      await expect(s.enqueue(owner, board.id, input)).rejects.toThrow(
        'isolated rollback fault',
      );
      expect(await ledger()).toEqual([]);
      expect(
        (await f.pool.query('SELECT * FROM ai_summary_jobs')).rowCount,
      ).toBe(0);
      expect(
        (await f.pool.query('SELECT * FROM board_command_receipts')).rowCount,
      ).toBe(0);
      expect(
        (
          await f.pool.query('SELECT commit_revision FROM boards WHERE id=$1', [
            board.id,
          ])
        ).rows[0],
      ).toEqual(before);
    });

    it('releases reserved orphans after board deletion but preserves consumed proof and other slots', async () => {
      const s = service(),
        boards = await Promise.all(
          Array.from({ length: 3 }, () => f.board(owner, 'closed')),
        );
      const first = await enqueue(s, boards[0].id);
      await new AiSummaryWorker(s, executor).runOne();
      await enqueue(s, boards[1].id);
      await enqueue(s, boards[2].id);
      await f.pool.query('DELETE FROM boards WHERE id=ANY($1::uuid[])', [
        [boards[0].id, boards[1].id],
      ]);
      expect(await inspect(s)).toMatchObject({ used: 2, remaining: 1 });
      expect((await ledger()).map((q) => [q.state, q.job_id === null])).toEqual(
        [
          ['consumed', true],
          ['released', true],
          ['reserved', false],
        ],
      );
      expect((await ledger())[0].proof_job_id).toBe(first.receipt.jobId);
    });

    it('computes the kth expiry across zones, dates and equal timestamps instead of the latest expiry', async () => {
      const s = service(2, 'America/New_York');
      await f.pool.query(
        "UPDATE quota_test_clock SET instant='2026-11-26T22:00:00Z'",
      );
      for (const [date, end, slot] of [
        ['2026-11-25', '2026-11-27T01:00:00Z', 1],
        ['2026-11-25', '2026-11-27T01:00:00Z', 2],
        ['2026-11-26', '2026-11-26T21:00:00Z', 1],
        ['2026-11-27', '2026-11-28T05:00:00Z', 1],
      ] as const)
        await f.pool.query(
          `INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,proof_job_id,consumed_at,quota_slot)
        VALUES($1,$2,'UTC','2026-11-24T00:00:00Z',$3,'consumed',$4,'2026-11-25T00:00:00Z',$5)`,
          [owner.sub, date, end, randomUUID(), slot],
        );
      expect(await inspect(s)).toMatchObject({
        used: 4,
        remaining: 0,
        available: false,
        nextAvailableAt: '2026-11-27T05:00:00.000Z',
      });
      expect(await inspect(service(3, 'America/New_York'))).toMatchObject({
        nextAvailableAt: '2026-11-27T01:00:00.000Z',
      });
      await f.pool.query(
        "UPDATE quota_test_clock SET instant='2026-11-27T01:00:00Z'",
      );
      expect(await inspect(service(3, 'America/New_York'))).toMatchObject({
        used: 2,
        remaining: 1,
        available: true,
      });
    });

    it.each([
      ['2026-03-08T12:00:00Z', 23],
      ['2026-11-01T12:00:00Z', 25],
    ])('uses the actual DST day for %s', async (instant, hours) => {
      const s = service(2, 'America/New_York');
      await f.pool.query('UPDATE quota_test_clock SET instant=$1', [instant]);
      const q = await inspect(s);
      expect(q.bounds).toBeDefined();
      expect(
        (new Date(q.bounds!.end).getTime() -
          new Date(q.bounds!.start).getTime()) /
          3600000,
      ).toBe(hours);
      const check = await s.repo.transaction((db) =>
        localDay(db, instant as string, 'America/New_York'),
      );
      expect(check).toEqual(q.bounds);
    });

    it('leaves personal and debug policies exempt from configured quota and numeric metadata', async () => {
      const s = service(1),
        board = await f.board(owner, 'closed');
      await enqueue(s, board.id);
      const before = await ledger();
      const other = await f.board(owner, 'closed');
      jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', true);
      expect((await s.preview(owner, other.id, commandIntent())).quota).toEqual(
        { kind: 'dev_bypass', available: true },
      );
      await enqueue(s, other.id);
      expect(await ledger()).toEqual(before);
      await s.profilePut(owner, {
        expectedRevision: '0',
        route: {
          provider: 'openai-compatible',
          model: 'personal',
          baseUrl: 'https://llm.example.invalid/v1',
          authMode: 'none',
        },
        transportMode: 'direct',
        apiKey: { operation: 'keep' },
      });
      const personal = await f.board(owner, 'closed');
      expect(
        (await s.preview(owner, personal.id, commandIntent())).quota,
      ).toEqual({ kind: 'personal_exempt', available: true });
      await enqueue(s, personal.id);
      expect(await ledger()).toEqual(before);
    });

    it.each([false, true])(
      'preserves populated 020→21→22 and trash data before 22 (trash=%s)',
      async (trashed) => {
        const legacy = await r3Fixture(
          true,
          true,
          true,
          true,
          true,
          true,
          {},
          false,
        );
        try {
          // Build the historical 020 state in this disposable schema only.
          await legacy.pool.query(
            'ALTER TABLE ai_summary_daily_quota DROP CONSTRAINT ai_summary_daily_quota_pkey, DROP COLUMN quota_slot, ADD PRIMARY KEY(user_id,local_date)',
          );
          const actor = await legacy.user('google');
          for (const [date, state] of [
            ['2026-11-24', 'released'],
            ['2026-11-25', 'reserved'],
            ['2026-11-26', 'consumed'],
          ])
            await legacy.pool.query(
              `INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,proof_job_id,consumed_at)
          VALUES($1,$2,'UTC',$2::date::timestamptz,$2::date::timestamptz+interval '1 day',$3,$4,CASE WHEN $3='consumed' THEN $2::date::timestamptz ELSE NULL END)`,
              [actor.sub, date, state, randomUUID()],
            );
          const before = (
            await legacy.pool.query(
              'SELECT to_jsonb(q) AS value FROM ai_summary_daily_quota q ORDER BY local_date',
            )
          ).rows;
          const migration = (name: string) =>
            readFileSync(join(__dirname, '../../migrations', name), 'utf8');
          await legacy.pool.query(migration('021_board_trash.sql'));
          const board = await legacy.board(actor, 'closed');
          if (trashed)
            await legacy.pool.query(
              "UPDATE boards SET trashed_at=clock_timestamp(),trash_purge_at=clock_timestamp()+interval '14 days',trashed_by=$2,lifecycle_generation=1,commit_revision=commit_revision+1 WHERE id=$1",
              [board.id, actor.sub],
            );
          const boardBefore = (
            await legacy.pool.query(
              'SELECT to_jsonb(b) AS value FROM boards b WHERE id=$1',
              [board.id],
            )
          ).rows;
          await legacy.pool.query(
            migration('022_ai_summary_configurable_quota.sql'),
          );
          expect(
            (
              await legacy.pool.query(
                "SELECT to_jsonb(q)-'quota_slot' AS value FROM ai_summary_daily_quota q ORDER BY local_date",
              )
            ).rows,
          ).toEqual(before);
          expect(
            (
              await legacy.pool.query(
                'SELECT quota_slot FROM ai_summary_daily_quota',
              )
            ).rows,
          ).toEqual(Array(3).fill({ quota_slot: 1 }));
          expect(
            (
              await legacy.pool.query(
                'SELECT to_jsonb(b) AS value FROM boards b WHERE id=$1',
                [board.id],
              )
            ).rows,
          ).toEqual(boardBefore);
          await expect(
            legacy.pool.query('UPDATE ai_summary_daily_quota SET quota_slot=0'),
          ).rejects.toMatchObject({ code: '23514' });
        } finally {
          await legacy.close();
        }
      },
      30000,
    );
  },
);
