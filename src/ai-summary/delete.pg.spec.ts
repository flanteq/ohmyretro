import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import type { AuthUser, AuthUserExtended } from '../auth/auth.context';
import type { AppConfig } from '../config/app-config';
import { ExportRepository } from '../boards/export/export.repository';
import { exportOptions } from '../boards/export/export.types';
import { renderMarkdown } from '../boards/export/report-render';
import { captureContext } from './context';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import type { DeleteResultInput, DeleteResultReply } from './types';

type State = {
  board: { revision: string; rest: Record<string, unknown> };
  result: unknown;
  jobs: unknown;
  quota: unknown;
  receipts: unknown;
};
const summaryText = '## Synthetic result\n\n- **Stable** fixture';
r3Describe(
  'C4 physical summary deletion, immutable receipts and writer ordering',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    let owner: AuthUserExtended, board: { id: string; columns: string[] };
    let service: AiSummaryService, exports: ExportRepository;
    const config = () => testConfig({ ai: { summary: syntheticAiSummary() } });
    const createService = (cfg: AppConfig = config()) =>
      new AiSummaryService(
        new AiSummaryRepository(f.pool, new SqlClock()),
        f.sessions,
        cfg,
      );
    const input = (generationId: string = randomUUID()): DeleteResultInput => ({
      ...commandIntent(),
      generationId,
      confirmed: true,
    });
    const abortSignal = () => new AbortController().signal;
    const options = exportOptions({ format: 'markdown' });
    const state = async (): Promise<State> =>
      (
        await f.observer.query<{ value: State }>(
          `SELECT jsonb_build_object(
      'board',(SELECT jsonb_build_object('revision',commit_revision::text,'rest',to_jsonb(b)-'commit_revision') FROM boards b WHERE id=$1),
      'result',(SELECT to_jsonb(s) FROM board_ai_summaries s WHERE board_id=$1),
      'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(j) ORDER BY id),'[]'::jsonb) FROM ai_summary_jobs j),
      'quota',(SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY user_id,local_date),'[]'::jsonb) FROM ai_summary_daily_quota q),
      'receipts',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY actor_id,scope,operation,command_id),'[]'::jsonb) FROM board_command_receipts r)) AS value`,
          [board.id],
        )
      ).rows[0].value;
    const stable = (before: State, after: State) => {
      expect(after.jobs).toEqual(before.jobs);
      expect(after.quota).toEqual(before.quota);
      // Includes last_activity_at and every other board field except revision.
      expect(after.board.rest).toEqual(before.board.rest);
    };
    async function seed(
      generationId: string = randomUUID(),
      text = summaryText,
      db?: PoolClient,
    ) {
      const client = db ?? (await f.pool.connect());
      try {
        const source = await captureContext(client, board.id);
        await client.query(
          `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
         VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v3','limited-markdown-v1',$4,clock_timestamp(),'synthetic-provider','synthetic-model')
         ON CONFLICT(board_id) DO UPDATE SET generation_id=EXCLUDED.generation_id,text=EXCLUDED.text,source_digest=EXCLUDED.source_digest`,
          [board.id, generationId, source.digest, text],
        );
      } finally {
        if (!db) client.release();
      }
      return generationId;
    }
    async function enqueue(target = service) {
      const command = commandIntent();
      const preview = await target.preview(owner, board.id, command);
      return target.enqueue(owner, board.id, {
        ...command,
        previewToken: preview.previewToken,
        confirmed: true,
      });
    }
    const worker = (target = service) =>
      new AiSummaryWorker(target, {
        preflight: () => Promise.resolve(),
        execute: () => Promise.resolve({ kind: 'success', text: summaryText }),
      });
    async function generate(target = service) {
      const accepted = await enqueue(target),
        w = worker(target),
        prepared = await w.prepare();
      expect(prepared).not.toBeNull();
      const permit = await w.intent(prepared!);
      expect(permit).not.toBeNull();
      expect(
        await w.finish(permit!, { kind: 'success', text: summaryText }),
      ).toBe(true);
      return { generationId: accepted.receipt.jobId, w, permit: permit! };
    }
    async function blockedBy(pid: number) {
      const end = Date.now() + 5000;
      while (
        !(
          await f.observer.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [pid],
          )
        ).rowCount
      ) {
        if (Date.now() > end)
          throw new Error('Expected isolated PostgreSQL lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    const pid = async (db: PoolClient) =>
      (await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0].pid;
    async function holdDelete(command: DeleteResultInput) {
      const entered = gate(),
        proceed = gate();
      let blockerPid = 0;
      const native = service.repo.bump.bind(
        service.repo,
      ) as typeof service.repo.bump;
      jest
        .spyOn(service.repo, 'bump')
        .mockImplementationOnce(async (...args) => {
          const revision = await native(...args);
          blockerPid = await pid(args[0]);
          entered.release();
          await proceed.wait;
          return revision;
        });
      const pending = service.deleteResult(owner, board.id, command);
      await entered.wait;
      return { pending, blockerPid, release: () => proceed.release() };
    }
    function noMaintenance(target = service) {
      return [
        jest
          .spyOn(target, 'reconcile')
          .mockRejectedValue(new Error('Delete must not reconcile')),
        jest
          .spyOn(target.quota, 'inspect')
          .mockRejectedValue(new Error('Delete must not inspect quota')),
        jest
          .spyOn(target.repo, 'profile')
          .mockRejectedValue(new Error('Delete must not read profile')),
        jest.spyOn(target.crypto, 'open').mockImplementation(() => {
          throw new Error('Delete must not decrypt');
        }),
      ];
    }
    function minimal(reply: DeleteResultReply) {
      expect(Object.keys(reply).sort()).toEqual([
        'boardId',
        'commandId',
        'lifecycleGeneration',
        'ok',
        'operation',
        'protocol',
        'receipt',
        'replayed',
        'revision',
        'status',
      ]);
      expect(Object.keys(reply.receipt).sort()).toEqual([
        'acceptedRevision',
        'generationId',
        'status',
      ]);
      expect(reply).toMatchObject({
        protocol: 'ai-summary-v1',
        operation: 'ai:delete_result',
        ok: true,
        boardId: board.id,
      });
      expect(reply.revision).toMatch(/^\d+$/);
    }
    beforeAll(async () => {
      f = await r3Fixture();
    }, 30000);
    beforeEach(async () => {
      await f.pool.query(
        'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
      );
      owner = await f.user('google');
      board = await nonemptyAiBoard(f, owner, 'closed');
      service = createService();
      exports = new ExportRepository(f.pool, f.sessions, f.service);
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
      await f?.close();
    });

    it('deletes only the saved artifact, preserving terminal jobs, every quota row, activity and exact minimal ACK', async () => {
      const generated = await generate(),
        other = await f.user('google');
      await f.pool.query(
        `INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,job_id,proof_job_id,consumed_at)
       VALUES($1,'2000-01-01','UTC','2000-01-01T00:00:00Z','2000-01-02T00:00:00Z','reserved',NULL,$3,NULL),
             ($1,'2000-01-02','UTC','2000-01-02T00:00:00Z','2000-01-03T00:00:00Z','consumed',NULL,$4,'2000-01-02T00:00:00Z'),
             ($2,'2000-01-01','UTC','2000-01-01T00:00:00Z','2000-01-02T00:00:00Z','reserved',NULL,$5,NULL)`,
        [
          owner.sub,
          other.sub,
          randomUUID(),
          generated.generationId,
          randomUUID(),
        ],
      );
      const before = await state(),
        command = input(generated.generationId),
        spies = noMaintenance();
      const reply = await service.deleteResult(owner, board.id, command);
      minimal(reply);
      expect(reply).toMatchObject({
        status: 'applied',
        replayed: false,
        commandId: command.commandId,
        receipt: { generationId: generated.generationId, status: 'applied' },
      });
      expect(BigInt(reply.revision)).toBe(BigInt(before.board.revision) + 1n);
      const after = await state();
      stable(before, after);
      expect(after.result).toBeNull();
      expect(after.board.revision).toBe(reply.revision);
      const stored = (
        await f.observer.query<{ refs: unknown; ttl: boolean }>(
          `SELECT refs,expires_at=accepted_at+interval '24 hours' AS ttl FROM board_command_receipts WHERE command_id=$1`,
          [command.commandId],
        )
      ).rows[0];
      expect(stored).toEqual({
        refs: { boardId: board.id, generationId: generated.generationId },
        ttl: true,
      });
      expect(
        await service.lookup(owner, board.id, command.commandId),
      ).toMatchObject({
        replayed: true,
        status: 'applied',
        receipt: reply.receipt,
      });
      expect(await state()).toEqual(after);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      for (const spy of spies) spy.mockRestore();
      const view = await service.read(owner, board.id);
      expect(view).toMatchObject({
        status: null,
        savedResult: null,
        capabilities: { canDeleteResult: false },
      });
    });
    it.each(['created', 'brainstorm', 'voting', 'discussion', 'closed'])(
      'allows owner deletion in %s with AI OFF and no crypto keys',
      async (phase) => {
        const generationId = await seed();
        await f.pool.query('UPDATE boards SET phase=$2 WHERE id=$1', [
          board.id,
          phase,
        ]);
        const off = createService(testConfig()),
          before = await state();
        expect(
          (await off.read(owner, board.id)).capabilities.canDeleteResult,
        ).toBe(true);
        const reply = await off.deleteResult(
          owner,
          board.id,
          input(generationId),
        );
        expect(reply.status).toBe('applied');
        stable(before, await state());
        expect((await state()).result).toBeNull();
      },
    );
    it('freezes noop/apply receipts and replays before mutable generation/active checks without resurrecting G1', async () => {
      const missing = input(),
        noop = await service.deleteResult(owner, board.id, missing);
      minimal(noop);
      expect(noop).toMatchObject({
        status: 'noop',
        receipt: { status: 'noop' },
      });
      const g1 = await seed(),
        appliedInput = input(g1),
        applied = await service.deleteResult(owner, board.id, appliedInput);
      const g2 = await seed();
      await enqueue();
      const before = await state(),
        spies = noMaintenance();
      for (const [command, accepted] of [
        [missing, noop],
        [appliedInput, applied],
      ] as const) {
        const replay = await service.deleteResult(
          owner,
          board.id.toUpperCase(),
          { ...command, generationId: command.generationId.toUpperCase() },
        );
        minimal(replay);
        expect(replay).toMatchObject({
          status: accepted.status,
          replayed: true,
          receipt: accepted.receipt,
        });
        expect(
          await service.lookup(owner, board.id, command.commandId),
        ).toMatchObject({ receipt: accepted.receipt, replayed: true });
      }
      expect(await state()).toEqual(before);
      expect(
        (
          await f.pool.query<{ generation_id: string }>(
            'SELECT generation_id FROM board_ai_summaries WHERE board_id=$1',
            [board.id],
          )
        ).rows[0].generation_id,
      ).toBe(g2);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    });
    it('rejects changed accepted identities, validates strict input and enforces existing receipt TTL', async () => {
      const generationId = await seed(),
        command = input(generationId);
      await service.deleteResult(owner, board.id, command);
      const before = await state();
      await expect(
        service.deleteResult(owner, board.id, {
          ...command,
          generationId: randomUUID(),
        }),
      ).rejects.toThrow('COMMAND_ID_REUSED');
      await expect(
        service.enqueue(owner, board.id, {
          commandId: command.commandId,
          issuedAt: command.issuedAt,
          previewToken: 'synthetic-token',
          confirmed: true,
        }),
      ).rejects.toThrow('COMMAND_ID_REUSED');
      await expect(
        service.cancel(owner, board.id, generationId, {
          commandId: command.commandId,
          issuedAt: command.issuedAt,
        }),
      ).rejects.toThrow('COMMAND_ID_REUSED');
      for (const invalid of [
        { ...input(), confirmed: false },
        { ...input(), generationId: 'wrong' },
        { ...input(), extra: true },
      ])
        expect(() => service.deleteResult(owner, board.id, invalid)).toThrow(
          'VALIDATION_ERROR',
        );
      expect(await state()).toEqual(before);
      await f.pool.query(
        "UPDATE board_command_receipts SET expires_at=clock_timestamp()-interval '1 second' WHERE command_id=$1",
        [command.commandId],
      );
      await expect(
        service.deleteResult(owner, board.id, command),
      ).rejects.toThrow('COMMAND_EXPIRED');
      await expect(
        service.lookup(owner, board.id, command.commandId),
      ).rejects.toThrow('COMMAND_EXPIRED');
    });
    it.each(['waiting', 'running', 'retry_wait', 'expired'])(
      'rejects %s without lazy reconcile or any change to job/quota/result/activity',
      async (kind) => {
        const generationId = await seed(),
          accepted = await enqueue();
        if (kind === 'running' || kind === 'retry_wait') {
          const w = worker(),
            prepared = await w.prepare(),
            permit = await w.intent(prepared!);
          if (kind === 'retry_wait')
            await w.finish(permit!, {
              kind: 'definiteRetry',
              code: 'AI_UPSTREAM_TEMPORARY',
              notBefore: new Date().toISOString(),
            });
        }
        if (kind === 'expired')
          await f.pool.query(
            "WITH t AS (SELECT clock_timestamp()-interval '25 hours' AS v) UPDATE ai_summary_jobs SET created_at=t.v,deadline_at=t.v+interval '24 hours' FROM t WHERE id=$1",
            [accepted.receipt.jobId],
          );
        const before = await state(),
          spies = noMaintenance();
        await expect(
          service.deleteResult(owner, board.id, input(generationId)),
        ).rejects.toThrow('AI_GENERATION_ACTIVE');
        expect(await state()).toEqual(before);
        for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      },
    );
    it('serializes simultaneous same-command and distinct-command deletions with one revision bump', async () => {
      const generationId = await seed(),
        command = input(generationId),
        before = await state();
      const same = await Promise.all([
        service.deleteResult(owner, board.id, command),
        service.deleteResult(owner, board.id, command),
      ]);
      expect(same.map((r) => r.replayed).sort()).toEqual([false, true]);
      expect(same[0].receipt).toEqual(same[1].receipt);
      expect(BigInt((await state()).board.revision)).toBe(
        BigInt(before.board.revision) + 1n,
      );
      const g2 = await seed(),
        start = await state();
      const different = await Promise.all([
        service.deleteResult(owner, board.id, input(g2)),
        service.deleteResult(owner, board.id, input(g2)),
      ]);
      expect(different.map((r) => r.status).sort()).toEqual([
        'applied',
        'noop',
      ]);
      expect(BigInt((await state()).board.revision)).toBe(
        BigInt(start.board.revision) + 1n,
      );
      stable(start, await state());
    });
    it('does not delete G2 when its publication wins a real board-lock wait over delayed confirmation G1', async () => {
      const g1 = await seed(),
        blocker = await f.pool.connect(),
        command = input(g1);
      let pending: ReturnType<AiSummaryService['deleteResult']> | undefined;
      try {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          board.id,
        ]);
        const g2 = await seed(randomUUID(), '## Replacement', blocker);
        await blocker.query(
          'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1',
          [board.id],
        );
        pending = service.deleteResult(owner, board.id, command);
        const observed = pending.catch((error: unknown) => error);
        await blockedBy(await pid(blocker));
        await blocker.query('COMMIT');
        expect(await observed).toBeInstanceOf(Error);
        await expect(pending).rejects.toThrow('AI_RESULT_CHANGED');
        expect(
          (
            await f.pool.query<{ generation_id: string }>(
              'SELECT generation_id FROM board_ai_summaries WHERE board_id=$1',
              [board.id],
            )
          ).rows[0].generation_id,
        ).toBe(g2);
        expect(
          (
            await f.pool.query(
              'SELECT 1 FROM board_command_receipts WHERE command_id=$1',
              [command.commandId],
            )
          ).rowCount,
        ).toBe(0);
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
      }
    });
    it.each(['revoke', 'expire'])(
      'rechecks current ownership/session after a SQL wait: %s',
      async (kind) => {
        const generationId = await seed(),
          before = await state(),
          blocker = await f.pool.connect(),
          expires = owner.session!.expiresAt;
        try {
          await blocker.query('BEGIN');
          await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
            board.id,
          ]);
          if (kind === 'revoke')
            await blocker.query(
              "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
              [board.id, owner.sub],
            );
          const pending = service.deleteResult(
              owner,
              board.id,
              input(generationId),
            ),
            observed = pending.catch((error: unknown) => error);
          await blockedBy(await pid(blocker));
          if (kind === 'expire') owner.session!.expiresAt = Date.now() - 1;
          await blocker.query('COMMIT');
          expect(await observed).toBeInstanceOf(Error);
          await expect(pending).rejects.toThrow(
            kind === 'revoke' ? 'AI_OWNER_REQUIRED' : 'AUTH_UNAUTHORIZED',
          );
          expect(await state()).toEqual(before);
        } finally {
          owner.session!.expiresAt = expires;
          await blocker.query('ROLLBACK');
          blocker.release();
        }
      },
    );
    it('rejects nonowners and guest domain even when the saved artifact is present', async () => {
      const generationId = await seed(),
        other = await f.user('google');
      await f.boards.roleSet(board.id, other.sub, 'moderator', 'public');
      const before = await state();
      await expect(
        service.deleteResult(other, board.id, input(generationId)),
      ).rejects.toThrow('AI_OWNER_REQUIRED');
      await expect(
        service.deleteResult(
          { ...owner, type: 'guest' },
          board.id,
          input(generationId),
        ),
      ).rejects.toThrow('AI_GUEST_FORBIDDEN');
      expect(await state()).toEqual(before);
      await f.pool.query(
        "UPDATE boards SET is_guest=true,expires_at=clock_timestamp()+interval '1 hour' WHERE id=$1",
        [board.id],
      );
      await expect(
        service.deleteResult(owner, board.id, input(generationId)),
      ).rejects.toThrow('AI_GUEST_FORBIDDEN');
    });
    it.each(['demotion', 'logout'])(
      'permits the authorized delete to commit before a waiting %s and denies later replay/lookup',
      async (kind) => {
        const generationId = await seed(),
          command = input(generationId),
          held = await holdDelete(command);
        try {
          const transition =
            kind === 'logout'
              ? f.sessions.revoke(owner.session!)
              : f.sessions.transaction(async (db) => {
                  await db.query(
                    'SELECT id FROM boards WHERE id=$1 FOR UPDATE',
                    [board.id],
                  );
                  await db.query(
                    "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
                    [board.id, owner.sub],
                  );
                });
          await blockedBy(held.blockerPid);
          held.release();
          expect((await held.pending).status).toBe('applied');
          await transition;
          const after = await state();
          expect(after.result).toBeNull();
          await expect(
            service.deleteResult(owner, board.id, command),
          ).rejects.toThrow(
            kind === 'logout' ? 'AUTH_UNAUTHORIZED' : 'AI_OWNER_REQUIRED',
          );
          await expect(
            service.lookup(owner, board.id, command.commandId),
          ).rejects.toThrow(
            kind === 'logout' ? 'AUTH_UNAUTHORIZED' : 'AI_OWNER_REQUIRED',
          );
          expect(await state()).toEqual(after);
        } finally {
          held.release();
        }
      },
    );
    it.each(['reopen', 'cleanup', 'timer', 'board-delete'])(
      'preserves the existing board writer ordering and inactivity semantics: %s',
      async (kind) => {
        const generationId = await seed();
        if (kind === 'cleanup' || kind === 'timer')
          await f.pool.query(
            "UPDATE boards SET phase='brainstorm',last_activity_at=clock_timestamp()-interval '13 hours' WHERE id=$1",
            [board.id],
          );
        if (kind === 'timer')
          await f.pool.query(
            `INSERT INTO board_timer(board_id,duration_minutes,started_at,is_running) VALUES($1,1,clock_timestamp()-interval '2 minutes',true)
           ON CONFLICT(board_id) DO UPDATE SET duration_minutes=1,started_at=EXCLUDED.started_at,is_running=true`,
            [board.id],
          );
        const before = await state(),
          held = await holdDelete(input(generationId));
        try {
          if (kind === 'timer') {
            // Existing timer writer intentionally skips a board locked by delete.
            expect(await f.boards.advanceExpiredTimers(board.id)).toEqual([]);
            held.release();
            await held.pending;
            expect(await f.boards.advanceExpiredTimers(board.id)).toMatchObject(
              [{ id: board.id, phase: 'voting' }],
            );
            expect((await state()).result).toBeNull();
          } else {
            const writing =
              kind === 'reopen'
                ? f.boards.changePhase(board.id, 'created')
                : kind === 'cleanup'
                  ? f.boards.cleanupBoard(board.id, false)
                  : f.boards.deleteBoard(board.id);
            await blockedBy(held.blockerPid);
            held.release();
            await held.pending;
            await writing;
            if (kind === 'board-delete') {
              expect(
                (
                  await f.pool.query('SELECT 1 FROM boards WHERE id=$1', [
                    board.id,
                  ])
                ).rowCount,
              ).toBe(0);
              await expect(
                service.lookup(owner, board.id, commandIntent().commandId),
              ).rejects.toThrow('BOARD_NOT_FOUND');
            } else {
              const after = await state();
              expect(after.result).toBeNull();
              expect(after.board.rest.phase).toBe(
                kind === 'reopen' ? 'created' : 'closed',
              );
              if (kind === 'cleanup')
                expect(after.board.rest.last_activity_at).toBe(
                  before.board.rest.last_activity_at,
                );
            }
          }
        } finally {
          held.release();
        }
      },
    );
    it('rolls back DELETE and revision on receipt INSERT failure, and recovers an uncertain committed result by lookup', async () => {
      const generationId = await seed(),
        command = input(generationId),
        before = await state();
      await f.pool
        .query(`CREATE FUNCTION fail_delete_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.operation='ai:delete_result' THEN RAISE EXCEPTION 'isolated receipt fault'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_delete_receipt BEFORE INSERT ON board_command_receipts FOR EACH ROW EXECUTE FUNCTION fail_delete_receipt()`);
      try {
        await expect(
          service.deleteResult(owner, board.id, command),
        ).rejects.toThrow('isolated receipt fault');
        expect(await state()).toEqual(before);
      } finally {
        await f.pool.query(
          'DROP TRIGGER fail_delete_receipt ON board_command_receipts; DROP FUNCTION fail_delete_receipt()',
        );
      }
      const native = f.sessions.transaction.bind(
        f.sessions,
      ) as typeof f.sessions.transaction;
      const fault = jest
        .spyOn(f.sessions, 'transaction')
        .mockImplementationOnce(async (operation) => {
          await native(operation);
          throw Object.assign(new Error('isolated lost COMMIT confirmation'), {
            commitUnknown: true,
          });
        });
      await expect(
        service.deleteResult(owner, board.id, command),
      ).rejects.toMatchObject({ commitUnknown: true });
      fault.mockRestore();
      expect((await state()).result).toBeNull();
      const recovered = await service.lookup(
        owner,
        board.id,
        command.commandId,
      );
      minimal(recovered as DeleteResultReply);
      expect(recovered).toMatchObject({
        status: 'applied',
        replayed: true,
        receipt: { generationId },
      });
      const after = await state();
      expect(
        await service.deleteResult(owner, board.id, command),
      ).toMatchObject({ replayed: true });
      expect(await state()).toEqual(after);
    });
    it('preserves consumed system_daily proof and still denies subsequent regeneration under an explicit isolated policy', async () => {
      // Synthetic policy instance only. The production source bypass flag is untouched.
      jest.spyOn(service, 'policy').mockReturnValue('system_daily');
      const generated = await generate(),
        before = await state();
      const proof = (
        await f.pool.query<{ state: string; proof_job_id: string }>(
          'SELECT state,proof_job_id FROM ai_summary_daily_quota WHERE user_id=$1',
          [owner.sub],
        )
      ).rows[0];
      expect(proof).toEqual({
        state: 'consumed',
        proof_job_id: generated.generationId,
      });
      await service.deleteResult(
        owner,
        board.id,
        input(generated.generationId),
      );
      stable(before, await state());
      await expect(
        service.preview(owner, board.id, commandIntent()),
      ).rejects.toThrow('AI_DAILY_QUOTA_EXCEEDED');
      expect(
        (
          await f.pool.query<{ state: string; proof_job_id: string }>(
            'SELECT state,proof_job_id FROM ai_summary_daily_quota WHERE user_id=$1',
            [owner.sub],
          )
        ).rows[0],
      ).toEqual(proof);
    });
    it('keeps a terminal worker permit and old enqueue receipt from restoring a deleted result', async () => {
      const command = commandIntent(),
        preview = await service.preview(owner, board.id, command);
      const enqueueInput = {
        ...command,
        previewToken: preview.previewToken,
        confirmed: true,
      };
      const accepted = await service.enqueue(owner, board.id, enqueueInput),
        w = worker(),
        prepared = await w.prepare(),
        permit = await w.intent(prepared!);
      expect(
        await w.finish(permit!, { kind: 'success', text: summaryText }),
      ).toBe(true);
      await service.deleteResult(
        owner,
        board.id,
        input(accepted.receipt.jobId),
      );
      const after = await state();
      expect(
        await w.finish(permit!, { kind: 'success', text: 'late old output' }),
      ).toBe(false);
      expect(await state()).toEqual(after);
      const replay = await service.enqueue(owner, board.id, enqueueInput);
      expect(replay).toMatchObject({
        replayed: true,
        aiSummary: { status: null, savedResult: null },
      });
      expect(
        await service.lookup(owner, board.id, command.commandId),
      ).toMatchObject({ aiSummary: { status: null, savedResult: null } });
      expect((await state()).result).toBeNull();
    });
    it.each(['enqueue-first', 'delete-first'])(
      'serializes a new generation with deletion: %s',
      async (order) => {
        const generationId = await seed(),
          command = input(generationId),
          entered = gate(),
          proceed = gate();
        let blockerPid = 0;
        if (order === 'enqueue-first') {
          const native = service.repo.bump.bind(
            service.repo,
          ) as typeof service.repo.bump;
          jest
            .spyOn(service.repo, 'bump')
            .mockImplementationOnce(async (...args) => {
              const revision = await native(...args);
              blockerPid = await pid(args[0]);
              entered.release();
              await proceed.wait;
              return revision;
            });
          const pending = enqueue();
          await entered.wait;
          const deleting = service.deleteResult(owner, board.id, command),
            observed = deleting.catch((error: unknown) => error);
          await blockedBy(blockerPid);
          proceed.release();
          await pending;
          expect(await observed).toBeInstanceOf(Error);
          await expect(deleting).rejects.toThrow('AI_GENERATION_ACTIVE');
          expect((await state()).result).not.toBeNull();
        } else {
          const enqueueCommand = commandIntent(),
            preview = await service.preview(owner, board.id, enqueueCommand);
          const native = service.repo.bump.bind(
            service.repo,
          ) as typeof service.repo.bump;
          jest
            .spyOn(service.repo, 'bump')
            .mockImplementationOnce(async (...args) => {
              const revision = await native(...args);
              blockerPid = await pid(args[0]);
              entered.release();
              await proceed.wait;
              return revision;
            });
          const deleting = service.deleteResult(owner, board.id, command);
          await entered.wait;
          const pending = service.enqueue(owner, board.id, {
            ...enqueueCommand,
            previewToken: preview.previewToken,
            confirmed: true,
          });
          const observed = pending.catch((error: unknown) => error);
          await blockedBy(blockerPid);
          proceed.release();
          expect((await deleting).status).toBe('applied');
          expect(await observed).toMatchObject({
            message: 'AI_CONFIRMATION_CHANGED',
          });
          // A preview of the deleted artifact cannot authorize its replacement;
          // a fresh confirmation after deletion is still permitted.
          await enqueue();
          expect((await state()).result).toBeNull();
          expect(
            (
              await f.pool.query(
                'SELECT 1 FROM ai_summary_jobs WHERE board_id=$1 AND terminal_at IS NULL',
                [board.id],
              )
            ).rowCount,
          ).toBe(1);
        }
      },
    );
    it.each(['capture-first', 'delete-first', 'handoff-first'])(
      'orders deletion against actual export SHARE/UPDATE writers: %s',
      async (order) => {
        const generationId = await seed(),
          command = input(generationId),
          entered = gate(),
          proceed = gate(),
          sent = jest.fn();
        let blockerPid = 0;
        if (order === 'delete-first') {
          const native = service.repo.bump.bind(
            service.repo,
          ) as typeof service.repo.bump;
          jest
            .spyOn(service.repo, 'bump')
            .mockImplementationOnce(async (...args) => {
              const revision = await native(...args);
              blockerPid = await pid(args[0]);
              entered.release();
              await proceed.wait;
              return revision;
            });
          const deleting = service.deleteResult(owner, board.id, command);
          await entered.wait;
          const capture = exports.capture(
            board.id,
            owner,
            options,
            abortSignal(),
          );
          await blockedBy(blockerPid);
          proceed.release();
          await deleting;
          const frozen = await capture;
          expect(frozen.report.aiSummary).toBeUndefined();
          expect(
            renderMarkdown(frozen.report, options).toString(),
          ).not.toContain('ИИ-сводка');
          await exports.handoff(board.id, owner, frozen, abortSignal(), sent);
          expect(sent).toHaveBeenCalledTimes(1);
        } else {
          const native = exports.transaction.bind(
            exports,
          ) as typeof exports.transaction;
          const hold = async <T>(
            user: AuthUser,
            signal: AbortSignal,
            operation: (db: PoolClient) => Promise<T>,
          ) =>
            native(user, signal, async (db) => {
              const result = await operation(db);
              blockerPid = await pid(db);
              entered.release();
              await proceed.wait;
              return result;
            });
          if (order === 'capture-first') {
            jest.spyOn(exports, 'transaction').mockImplementationOnce(hold);
            const capture = exports.capture(
              board.id,
              owner,
              options,
              abortSignal(),
            );
            await entered.wait;
            const deleting = service.deleteResult(owner, board.id, command);
            await blockedBy(blockerPid);
            proceed.release();
            const frozen = await capture;
            await deleting;
            expect(frozen.report.aiSummary).toBeDefined();
            await expect(
              exports.handoff(board.id, owner, frozen, abortSignal(), sent),
            ).rejects.toThrow('EXPORT_STATE_CHANGED');
            expect(sent).not.toHaveBeenCalled();
          } else {
            const frozen = await exports.capture(
              board.id,
              owner,
              options,
              abortSignal(),
            );
            jest.spyOn(exports, 'transaction').mockImplementationOnce(hold);
            const handoff = exports.handoff(
              board.id,
              owner,
              frozen,
              abortSignal(),
              sent,
            );
            await entered.wait;
            expect(sent).toHaveBeenCalledTimes(1);
            const deleting = service.deleteResult(owner, board.id, command);
            await blockedBy(blockerPid);
            proceed.release();
            await handoff;
            await deleting;
            expect(
              (await exports.capture(board.id, owner, options, abortSignal()))
                .report.aiSummary,
            ).toBeUndefined();
          }
        }
      },
    );
  },
);
