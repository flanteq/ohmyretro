import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { randomUUID } from 'node:crypto';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import { localProvider } from '../../test/ai-transport-fixtures';
import { registerPrincipal } from '../../test/auth-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import type { AppConfig } from '../config/app-config';
import { ExportRepository } from '../boards/export/export.repository';
import { exportOptions } from '../boards/export/export.types';
import { renderMarkdown } from '../boards/export/report-render';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import { CatalogService } from './catalog.service';
import { NativeCatalogExecutor } from './catalog.executor';
import { AiSummaryError } from './errors';
import { captureContext } from './context';
import type { CatalogExecutor } from './catalog.types';
import type { JobRow } from './types';

r3Describe(
  'C5 real PG partial profiles, zero-write catalogue and session/CAS boundaries',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>,
      owner: AuthUserExtended,
      board: { id: string; columns: string[] },
      api: Awaited<ReturnType<typeof localProvider>>,
      cfg: AppConfig,
      service: AiSummaryService,
      repo: AiSummaryRepository,
      catalog: CatalogService;
    const signal = () => new AbortController().signal;
    const model = 'manual-not-in-catalog';
    const localRoute = () => ({
      provider: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${api.port}/v1`,
      authMode: 'none',
    });
    const save = (
      expectedRevision = '0',
      route: unknown = localRoute(),
      apiKey: unknown = { operation: 'keep' },
    ) =>
      service.profilePut(owner, {
        expectedRevision,
        route,
        transportMode: 'direct',
        apiKey,
      });
    const make = (executor: CatalogExecutor, clock?: () => number) =>
      new CatalogService(repo, f.sessions, cfg, executor, clock);
    const rows = async () =>
      (
        await f.observer.query<{ state: unknown }>(`SELECT jsonb_build_object(
    'profiles',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY user_id),'[]'::jsonb) FROM user_ai_profiles t),
    'boards',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM boards t),
    'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY id),'[]'::jsonb) FROM ai_summary_jobs t),
    'quota',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY user_id,local_date),'[]'::jsonb) FROM ai_summary_daily_quota t),
    'receipts',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY actor_id,scope,operation,command_id),'[]'::jsonb) FROM board_command_receipts t),
    'saved',(SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY board_id),'[]'::jsonb) FROM board_ai_summaries t)) AS state`)
      ).rows[0].state;
    beforeAll(async () => {
      f = await r3Fixture();
    }, 30000);
    beforeEach(async () => {
      await f.pool.query(
        'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
      );
      owner = await f.user('google');
      board = await nonemptyAiBoard(f, owner, 'closed');
      api = await localProvider();
      const raw = syntheticAiSummary();
      cfg = testConfig({
        ai: {
          summary: {
            ...raw,
            egress: {
              ...raw.egress,
              rules: [
                ...raw.egress.rules,
                {
                  id: 'catalog-local',
                  endpointOrigin: `http://127.0.0.1:${api.port}`,
                  basePath: '/v1',
                  allowPublicAddresses: false,
                  allowedCidrs: ['127.0.0.1/32'],
                },
              ],
            },
          },
        },
      });
      repo = new AiSummaryRepository(f.pool, new SqlClock());
      service = new AiSummaryService(repo, f.sessions, cfg);
      catalog = make(new NativeCatalogExecutor(cfg.ai!.summary));
    });
    afterEach(async () => {
      jest.restoreAllMocks();
      await api?.close();
    });
    afterAll(async () => {
      await f?.close();
    });
    it('saves/reloads partial connection, strict CAS/manual model and rejects generation before any durable paid state', async () => {
      const partial = await save();
      expect(partial).toMatchObject({
        revision: '1',
        override: localRoute(),
        effectiveRoute: null,
        personalReadiness: {
          credentialsReady: true,
          modelSelected: false,
          generationRouteReady: false,
          canDiscoverModels: true,
          reason: 'AI_MODEL_REQUIRED',
        },
      });
      expect(await service.profileGet(owner)).toEqual(partial);
      const before = await rows(),
        command = commandIntent();
      await expect(service.preview(owner, board.id, command)).rejects.toThrow(
        'AI_MODEL_REQUIRED',
      );
      await expect(
        service.enqueue(owner, board.id, {
          ...command,
          confirmed: true,
          previewToken: 'not-a-paid-confirmation',
        }),
      ).rejects.toThrow('AI_MODEL_REQUIRED');
      expect(await rows()).toEqual(before);
      expect(api.captured).toHaveLength(0);
      await expect(save('0', { ...localRoute(), model })).rejects.toThrow(
        'AI_PROFILE_VERSION_CONFLICT',
      );
      const ready = await save('1', { ...localRoute(), model });
      expect(ready.personalReadiness).toMatchObject({
        generationRouteReady: true,
        reason: null,
      });
      expect(
        (await service.preview(owner, board.id, commandIntent())).route,
      ).toMatchObject({ source: 'user_override', model });
      expect((await save('2')).personalReadiness?.reason).toBe(
        'AI_MODEL_REQUIRED',
      );
    });
    it('native catalog success/cache has exact unchanged DB write set and never uses system model/key', async () => {
      await save();
      const before = await rows();
      api.reply({ body: { data: [{ id: 'fixture-catalog' }] } });
      expect(await catalog.list(owner, '1', signal())).toEqual({
        profileRevision: '1',
        models: [{ id: 'fixture-catalog' }],
        complete: true,
        cached: false,
      });
      expect(await catalog.list(owner, '1', signal())).toMatchObject({
        cached: true,
      });
      expect(api.captured).toHaveLength(1);
      expect(api.captured[0].authMatches).toBe(true);
      expect(await rows()).toEqual(before);
    });
    it('network is outside SQL: held actual GET permits profile CAS and board writer; old result/cache rejected', async () => {
      await save();
      const held = gate();
      api.reply({ body: { data: [{ id: 'old' }] }, gate: held.wait });
      const pending = catalog.list(owner, '1', signal());
      await api.waitFor(1);
      expect(f.pool.idleCount).toBe(f.pool.totalCount);
      expect(
        (
          await f.observer.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction' AND query LIKE '%user_ai_profiles%'",
          )
        ).rowCount,
      ).toBe(0);
      await save('1', { ...localRoute(), model });
      await f.boards.changePhase(board.id, 'created');
      held.release();
      await expect(pending).rejects.toThrow('AI_PROFILE_VERSION_CONFLICT');
      api.reply({ body: { data: [{ id: 'new' }] } });
      expect(await catalog.list(owner, '2', signal())).toMatchObject({
        models: [{ id: 'new' }],
        cached: false,
      });
      expect(api.captured).toHaveLength(2);
    });
    it.each(['logout', 'expire'] as const)(
      'final current-session %s rejects held actual GET and cannot admit cache',
      async (kind) => {
        await save();
        const held = gate();
        api.reply({ body: { data: [{ id: 'late' }] }, gate: held.wait });
        const pending = catalog.list(owner, '1', signal());
        await api.waitFor(1);
        if (kind === 'logout') await f.sessions.revoke(owner.session!);
        else
          await f.pool.query(
            "UPDATE auth_sessions SET issued_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
            [owner.session!.id],
          );
        held.release();
        await expect(pending).rejects.toThrow('AUTH_UNAUTHORIZED');
        await registerPrincipal(owner, f.pool, f.sessions);
        api.reply({ body: { data: [{ id: 'current' }] } });
        expect(await catalog.list(owner, '1', signal())).toMatchObject({
          cached: false,
          models: [{ id: 'current' }],
        });
      },
    );
    it('key removal/rotation invalidates held result, retains model and decrypt readiness; none does not send retained key', async () => {
      const route = {
        provider: 'openai-compatible',
        baseUrl: 'https://llm.example.invalid/v1',
        authMode: 'bearer',
        model,
      };
      await save('0', route, { operation: 'replace', value: 'synthetic-old' });
      const entered = gate(),
        held = gate(),
        executor: CatalogExecutor = {
          list: async (_c, credentials) => {
            expect(credentials.apiKey).toBe('synthetic-old');
            entered.release();
            await held.wait;
            return { models: [{ id: 'late' }], complete: true };
          },
        },
        c = make(executor);
      const pending = c.list(owner, '1', signal());
      await entered.wait;
      const removed = await save('1', route, { operation: 'remove' });
      expect(removed.personalReadiness).toMatchObject({
        modelSelected: true,
        credentialsReady: false,
        canDiscoverModels: false,
      });
      held.release();
      await expect(pending).rejects.toThrow('AI_PROFILE_VERSION_CONFLICT');
      await expect(c.list(owner, '2', signal())).rejects.toThrow(
        'AI_CATALOG_NOT_READY',
      );
      const replaced = await save('2', route, {
        operation: 'replace',
        value: 'synthetic-new',
      });
      expect(replaced.override?.model).toBe(model);
      expect(replaced.personalReadiness?.credentialsReady).toBe(true);
      await save('3', localRoute(), { operation: 'keep' });
      api.reply({ body: { data: [{ id: 'none' }] } });
      expect((await catalog.list(owner, '4', signal())).models).toEqual([
        { id: 'none' },
      ]);
      expect(api.captured[0].headers.authorization).toBeUndefined();
      await f.pool.query(
        "UPDATE user_ai_profiles SET secret_envelope=jsonb_set(secret_envelope,'{keyId}','\"missing-key\"') WHERE user_id=$1",
        [owner.sub],
      );
      expect(
        (await service.profileGet(owner)).personalReadiness?.credentialsReady,
      ).toBe(true);
      await save('4', route, { operation: 'keep' });
      expect(
        (await service.profileGet(owner)).personalReadiness?.credentialsReady,
      ).toBe(false);
    });
    it('cache identity ignores model-only revision while enforcing current revision and current auth on hits', async () => {
      await save();
      api.reply({ body: { data: [{ id: 'first' }] } });
      await catalog.list(owner, '1', signal());
      await save('1', { ...localRoute(), model });
      await expect(catalog.list(owner, '1', signal())).rejects.toThrow(
        'AI_PROFILE_VERSION_CONFLICT',
      );
      expect(await catalog.list(owner, '2', signal())).toMatchObject({
        profileRevision: '2',
        cached: true,
      });
      expect(api.captured).toHaveLength(1);
      await f.sessions.revoke(owner.session!);
      await expect(catalog.list(owner, '2', signal())).rejects.toThrow(
        'AUTH_UNAUTHORIZED',
      );
    });
    it('positive/negative TTLs, actor concurrency/rate and abort release are bounded without DB changes', async () => {
      await save();
      let now = 1000,
        calls = 0;
      const executor: CatalogExecutor = {
          list: () => {
            calls++;
            return Promise.resolve({
              models: [{ id: `model-${calls}` }],
              complete: true,
            });
          },
        },
        c = make(executor, () => now);
      const before = await rows();
      await c.list(owner, '1', signal());
      expect((await c.list(owner, '1', signal())).cached).toBe(true);
      now += 60001;
      expect((await c.list(owner, '1', signal())).cached).toBe(false);
      expect(calls).toBe(2);
      const fail: CatalogExecutor = {
          list: () =>
            Promise.reject(new AiSummaryError('AI_CATALOG_UNAVAILABLE')),
        },
        negative = make(fail, () => now),
        spy = jest.spyOn(fail, 'list');
      await expect(negative.list(owner, '1', signal())).rejects.toThrow(
        'AI_CATALOG_UNAVAILABLE',
      );
      await expect(negative.list(owner, '1', signal())).rejects.toThrow(
        'AI_CATALOG_UNAVAILABLE',
      );
      expect(spy).toHaveBeenCalledTimes(1);
      now += 10001;
      await expect(negative.list(owner, '1', signal())).rejects.toThrow(
        'AI_CATALOG_UNAVAILABLE',
      );
      expect(spy).toHaveBeenCalledTimes(2);
      const entered = gate(),
        held = gate(),
        blocked = make({
          list: async () => {
            entered.release();
            await held.wait;
            return { models: [], complete: true };
          },
        });
      const abort = new AbortController(),
        pending = blocked.list(owner, '1', abort.signal);
      await entered.wait;
      await expect(blocked.list(owner, '1', signal())).rejects.toThrow(
        'AI_CATALOG_RATE_LIMITED',
      );
      abort.abort();
      held.release();
      await expect(pending).rejects.toThrow('AI_CATALOG_UNAVAILABLE');
      expect((await blocked.list(owner, '1', signal())).cached).toBe(false);
      const rate = make({
        list: () => Promise.reject(new AiSummaryError('AI_ROUTE_UNAVAILABLE')),
      });
      for (let i = 0; i < 3; i++)
        await expect(rate.list(owner, '1', signal())).rejects.toThrow(
          'AI_ROUTE_UNAVAILABLE',
        );
      await expect(rate.list(owner, '1', signal())).rejects.toThrow(
        'AI_CATALOG_RATE_LIMITED',
      );
      expect(await rows()).toEqual(before);
    });
    it('registered self only, no global route, OFF, no credentials and stale/query revision fail before native call', async () => {
      await expect(catalog.list(owner, '0', signal())).rejects.toThrow(
        'AI_CATALOG_NOT_READY',
      );
      await expect(
        catalog.list({ ...owner, type: 'guest' }, '0', signal()),
      ).rejects.toThrow('GUESTS_FORBIDDEN');
      await save();
      await expect(catalog.list(owner, '0', signal())).rejects.toThrow(
        'AI_PROFILE_VERSION_CONFLICT',
      );
      const off = {
        ...cfg,
        ai: { summary: { ...cfg.ai!.summary, enabled: false } },
      };
      await expect(
        new CatalogService(
          repo,
          f.sessions,
          off,
          new NativeCatalogExecutor(off.ai.summary),
        ).list(owner, '1', signal()),
      ).rejects.toThrow('AI_DISABLED');
      for (const invalid of [
        undefined,
        [],
        1,
        '01',
        '-1',
        '9223372036854775808',
        'x'.repeat(1000),
      ])
        await expect(catalog.list(owner, invalid, signal())).rejects.toThrow();
      expect(api.captured).toHaveLength(0);
    });
    it('C4 saved artifact read/delete/export survives partial profile and catalog does not touch orphan history', async () => {
      await save();
      const db = await f.pool.connect(),
        generation = randomUUID();
      try {
        const ctx = await captureContext(db, board.id);
        await db.query(
          "INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model) VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v3','limited-markdown-v1','## Retained artifact',clock_timestamp(),'synthetic','synthetic')",
          [board.id, generation, ctx.digest],
        );
      } finally {
        db.release();
      }
      expect(
        (await service.read(owner, board.id)).savedResult?.generationId,
      ).toBe(generation);
      const exports = new ExportRepository(f.pool, f.sessions, f.service),
        options = exportOptions({ format: 'markdown' }),
        frozen = await exports.capture(board.id, owner, options, signal());
      expect(renderMarkdown(frozen.report, options).toString()).toContain(
        'Retained artifact',
      );
      const deleted = await service.deleteResult(owner, board.id, {
        ...commandIntent(),
        confirmed: true,
        generationId: generation,
      });
      expect(deleted.status).toBe('applied');
      expect((await service.read(owner, board.id)).savedResult).toBeNull();
      const after = await rows();
      api.reply({ body: { data: [] } });
      await catalog.list(owner, '1', signal());
      expect(await rows()).toEqual(after);
    });
    it.each(['read', 'prepare', 'intent'] as const)(
      'partial save fences a frozen personal job through %s with no send or loss of old result/proof',
      async (kind) => {
        await save('0', { ...localRoute(), model });
        const old = randomUUID(),
          db = await f.pool.connect();
        try {
          const ctx = await captureContext(db, board.id);
          await db.query(
            "INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model) VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v3','limited-markdown-v1','OLD KEPT',clock_timestamp(),'synthetic','synthetic')",
            [board.id, old, ctx.digest],
          );
          await db.query(
            "INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,proof_job_id,consumed_at) VALUES($1,current_date,'UTC',date_trunc('day',clock_timestamp()),date_trunc('day',clock_timestamp())+interval '1 day','consumed',$2,clock_timestamp())",
            [owner.sub, randomUUID()],
          );
        } finally {
          db.release();
        }
        const command = commandIntent(),
          preview = await service.preview(owner, board.id, command);
        const accepted = await service.enqueue(owner, board.id, {
          ...command,
          previewToken: preview.previewToken,
          confirmed: true,
        });
        const before = (
          await f.observer.query('SELECT * FROM ai_summary_daily_quota')
        ).rows;
        const execute = jest.fn(() =>
            Promise.resolve({
              kind: 'success' as const,
              text: 'MUST NOT SEND',
            }),
          ),
          preflight = jest.fn(() => Promise.resolve());
        const worker = new AiSummaryWorker(service, { execute, preflight }),
          prepared = kind === 'intent' ? await worker.prepare() : null;
        if (kind === 'intent') expect(prepared).not.toBeNull();
        await save('1');
        if (kind === 'read')
          expect(
            (await service.read(owner, board.id)).capabilities
              .unavailableReason,
          ).toBe('AI_MODEL_REQUIRED');
        else if (kind === 'prepare') expect(await worker.runOne()).toBe(false);
        else expect(await worker.intent(prepared!)).toBeNull();
        const job = (
          await f.observer.query<
            Pick<
              JobRow,
              | 'state'
              | 'outcome_code'
              | 'terminal_at'
              | 'attempt_count'
              | 'first_attempt_intent_at'
              | 'input_snapshot'
              | 'credential_envelope'
            >
          >(
            'SELECT state,outcome_code,terminal_at,attempt_count,first_attempt_intent_at,input_snapshot,credential_envelope FROM ai_summary_jobs WHERE id=$1',
            [accepted.receipt.jobId],
          )
        ).rows[0];
        expect(job).toMatchObject({
          state: 'failed',
          outcome_code: 'AI_ROUTE_CHANGED',
          attempt_count: 0,
          first_attempt_intent_at: null,
          input_snapshot: null,
          credential_envelope: null,
        });
        expect(job.terminal_at).not.toBeNull();
        expect(
          (await f.observer.query('SELECT * FROM ai_summary_daily_quota')).rows,
        ).toEqual(before);
        expect(
          (await service.read(owner, board.id)).savedResult?.generationId,
        ).toBe(old);
        expect(execute).not.toHaveBeenCalled();
        expect(preflight).not.toHaveBeenCalled();
        expect(api.captured).toHaveLength(0);
      },
    );
    it('bounded SQL wait is enforced before first session lock; catalogue never dispatches', async () => {
      await save();
      const db = await f.pool.connect();
      try {
        await db.query('BEGIN');
        await db.query('SELECT 1 FROM auth_sessions WHERE id=$1 FOR UPDATE', [
          owner.session!.id,
        ]);
        await expect(catalog.list(owner, '1', signal())).rejects.toMatchObject({
          code: '55P03',
        });
        expect(api.captured).toHaveLength(0);
      } finally {
        await db.query('ROLLBACK');
        db.release();
      }
    }, 8000);
    it('global four-slot cap and final-auth failure release slots for other actors', async () => {
      const actors: AuthUserExtended[] = [];
      for (let i = 0; i < 5; i++) {
        const actor = await f.user('google');
        actors.push(actor);
        await service.profilePut(actor, {
          expectedRevision: '0',
          route: localRoute(),
          transportMode: 'direct',
          apiKey: { operation: 'keep' },
        });
      }
      const entered = gate(),
        held = gate();
      let calls = 0;
      const c = make({
        list: async () => {
          if (++calls === 4) entered.release();
          await held.wait;
          return { models: [], complete: true };
        },
      });
      const pending = actors
        .slice(0, 4)
        .map((actor) => c.list(actor, '1', signal()));
      await entered.wait;
      await expect(c.list(actors[4], '1', signal())).rejects.toThrow(
        'AI_CATALOG_RATE_LIMITED',
      );
      await f.sessions.revoke(actors[0].session!);
      const observed = pending.map((p) =>
        p.then(
          () => true,
          () => false,
        ),
      );
      held.release();
      expect(await Promise.all(observed)).toEqual([false, true, true, true]);
      expect(await c.list(actors[4], '1', signal())).toMatchObject({
        cached: false,
      });
    });
    it('bounded entry and byte cache evicts old actors without cross-actor result reuse', async () => {
      let calls = 0;
      const c = make({
        list: () =>
          Promise.resolve({
            models: [{ id: `call-${++calls}` }],
            complete: true,
          }),
      });
      const actors: AuthUserExtended[] = [];
      for (let i = 0; i < 33; i++) {
        const actor = await f.user('google');
        actors.push(actor);
        await service.profilePut(actor, {
          expectedRevision: '0',
          route: localRoute(),
          transportMode: 'direct',
          apiKey: { operation: 'keep' },
        });
        expect((await c.list(actor, '1', signal())).models[0].id).toBe(
          `call-${i + 1}`,
        );
      }
      expect((await c.list(actors[32], '1', signal())).cached).toBe(true);
      expect((await c.list(actors[0], '1', signal())).cached).toBe(false);
      const models = Array.from({ length: 500 }, (_, i) => ({
        id: '🧪'.repeat(60) + i,
        label: '🧪'.repeat(256),
      }));
      const large = make({
        list: () => Promise.resolve({ models, complete: true }),
      });
      for (const actor of actors.slice(0, 15))
        await large.list(actor, '1', signal());
      expect((await large.list(actors[14], '1', signal())).cached).toBe(true);
      expect((await large.list(actors[0], '1', signal())).cached).toBe(false);
    }, 30000);
  },
);
