import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import type { AppConfig } from '../config/app-config';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import {
  AI_FIXTURE_TEXT,
  localProvider,
  generateTransportTls,
} from '../../test/ai-transport-fixtures';
import type { AuthUserExtended } from '../auth/auth.context';
import { SqlClock } from './clock';
import { captureContext } from './context';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import { NativeSummaryExecutor } from './executor';
import {
  presentSummary,
  SUMMARY_MARKDOWN_SCHEMA_VERSION,
  SUMMARY_MARKDOWN_PROMPT_VERSION,
} from './document';
import type { ExecutorPreparation, JobRow } from './types';

class TransportClock extends SqlClock {
  async now(db: PoolClient) {
    return (
      await db.query<{ now: string }>(
        `SELECT to_char(instant AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now FROM transport_clock`,
      )
    ).rows[0].now;
  }
}
r3Describe('R16b3 actual transport with durable SQL lifecycle', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    api: Awaited<ReturnType<typeof localProvider>>,
    service: AiSummaryService,
    owner: AuthUserExtended,
    board: { id: string; columns: string[] };
  const rawConfig = (seconds = 5) => {
    const raw = syntheticAiSummary(),
      base = `http://127.0.0.1:${api.port}/v1`;
    return testConfig({
      ai: {
        summary: {
          ...raw,
          default: { ...raw.default, baseUrl: base, auth: { mode: 'none' } },
          egress: {
            requireProxy: false,
            rules: [
              {
                id: 'local-fixture',
                endpointOrigin: new URL(base).origin,
                basePath: '/v1',
                allowPublicAddresses: false,
                allowedCidrs: ['127.0.0.1/32'],
              },
            ],
          },
          worker: { attemptTimeoutSeconds: seconds },
        },
      },
    });
  };
  const create = (seconds = 5) =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, new TransportClock()),
      f.sessions,
      rawConfig(seconds),
    );
  const native = () => new NativeSummaryExecutor(service.config.ai!.summary);
  const clock = async () => {
    const db = await f.pool.connect();
    try {
      return await new TransportClock().now(db);
    } finally {
      db.release();
    }
  };
  const enqueue = async () => {
    const command = commandIntent(new Date(await clock()).getTime()),
      preview = await service.preview(owner, board.id, command);
    return service.enqueue(owner, board.id, {
      ...command,
      previewToken: preview.previewToken,
      confirmed: true,
    });
  };
  const job = async (id: string) =>
    (
      await f.observer.query<JobRow>(
        'SELECT * FROM ai_summary_jobs WHERE id=$1',
        [id],
      )
    ).rows[0];
  const quota = async () =>
    (
      await f.observer.query<{
        day: string;
        state: string;
        proof_job_id: string;
        job_id: string | null;
      }>(
        'SELECT local_date::text AS day,state,proof_job_id,job_id FROM ai_summary_daily_quota ORDER BY local_date',
      )
    ).rows;
  const saved = async () =>
    (
      await f.observer.query<{ value: unknown }>(
        'SELECT to_jsonb(s) AS value FROM board_ai_summaries s WHERE board_id=$1',
        [board.id],
      )
    ).rows[0]?.value;
  async function seedResult() {
    const db = await f.pool.connect();
    try {
      const source = await captureContext(db, board.id);
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model) VALUES($1,$2,$3,'cards-counts-v2','summary-sections-v1','text-sections-v1','RETAINED OLD RESULT',clock_timestamp(),'fixture','old-model')`,
        [board.id, randomUUID(), source.digest],
      );
    } finally {
      db.release();
    }
    return saved();
  }
  async function blockedBy(pid: number) {
    const deadline = Date.now() + 5000;
    while (
      !(
        await f.observer.query(
          'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
          [pid],
        )
      ).rowCount
    ) {
      if (Date.now() > deadline)
        throw new Error('Expected isolated SQL lock wait');
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  beforeAll(async () => {
    f = await r3Fixture();
    await f.pool.query(
      "CREATE TABLE transport_clock(instant timestamptz NOT NULL); INSERT INTO transport_clock VALUES('2026-11-26T23:59:30Z')",
    );
  }, 30000);
  beforeEach(async () => {
    await f.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
    );
    await f.pool.query(
      "UPDATE transport_clock SET instant='2026-11-26T23:59:30Z'",
    );
    api = await localProvider();
    service = create();
    owner = await f.user('google');
    board = await nonemptyAiBoard(f, owner, 'closed');
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await api?.close();
  });
  afterAll(async () => {
    await f?.close();
  });
  it.each([
    '## Outcome\n\n- **Stable** result\n\n1. Next question',
    '```html\n<img src="https://example.invalid/pixel">\n```',
  ])(
    'persists a local provider response losslessly with one versioned interpretation and no formatting retry: %s',
    async (source) => {
      await seedResult();
      api.reply({
        status: 200,
        body: {
          choices: [
            {
              message: { role: 'assistant', content: source },
              finish_reason: 'stop',
            },
          ],
        },
      });
      const accepted = await enqueue();
      expect(await new AiSummaryWorker(service, native()).runOne()).toBe(true);
      expect(await saved()).toMatchObject({
        text: source,
        prompt_version: SUMMARY_MARKDOWN_PROMPT_VERSION,
        result_schema_version: SUMMARY_MARKDOWN_SCHEMA_VERSION,
        generation_id: accepted.receipt.jobId,
      });
      expect((await service.read(owner, board.id)).savedResult).toMatchObject(
        presentSummary(source, SUMMARY_MARKDOWN_SCHEMA_VERSION),
      );
      expect(await job(accepted.receipt.jobId)).toMatchObject({
        state: 'succeeded',
        attempt_count: 1,
      });
      expect(api.captured).toHaveLength(1);
    },
  );
  it.each([
    { format: 'legacy', recorded: true },
    { format: 'legacy', recorded: false },
    { format: 'choices', recorded: true },
    { format: 'dual_equal', recorded: true },
  ])(
    'C4/C5/C6 native CF $format persists=$recorded with private-safe diagnostics and no idle logs',
    async ({ format, recorded }) => {
      const certs = await generateTransportTls(),
        secret = 'SYNTHETIC_PRIVATE_CF_RESPONSE_API_KEY_INPUT';
      await api.close();
      api = await localProvider({
        tls: certs.api,
        provider: 'cloudflare-workers-ai',
        expectedApiKey: secret,
      });
      const base = `https://provider.test:${api.port}/client/v4/accounts/account/ai/run`,
        initial = rawConfig();
      const config: AppConfig = {
        ...initial,
        ai: {
          summary: {
            ...initial.ai!.summary,
            default: {
              ...initial.ai!.summary.default!,
              provider: 'cloudflare-workers-ai',
              model:
                format === 'choices'
                  ? '@cf/google/gemma-4-26b-a4b-it'
                  : format === 'dual_equal'
                    ? '@cf/meta/llama-4-scout-17b-16e-instruct'
                    : '@cf/test/model',
              baseUrl: base,
              auth: { mode: 'bearer', apiKey: secret },
            },
            trustProfiles: {
              ...initial.ai!.summary.trustProfiles,
              public: { systemRoots: false, ca: [String(certs.apiCa)] },
            },
            egress: {
              requireProxy: false,
              rules: [
                {
                  ...initial.ai!.summary.egress.rules[0],
                  endpointOrigin: new URL(base).origin,
                  basePath: new URL(base).pathname,
                },
              ],
            },
          },
        },
      };
      service = new AiSummaryService(
        new AiSummaryRepository(f.pool, new TransportClock()),
        f.sessions,
        config,
      );
      await f.cardsRepo.createCard(owner, board.columns[0], secret);
      api.reply({
        body: {
          success: true,
          errors: [],
          result:
            format !== 'legacy'
              ? {
                  ...(format === 'dual_equal'
                    ? { response: secret, tool_calls: [] }
                    : {}),
                  choices: [
                    {
                      index: 0,
                      message: {
                        role: 'assistant',
                        content: secret,
                        refusal: null,
                        ...(format === 'dual_equal'
                          ? { function_call: null }
                          : {}),
                        reasoning: secret,
                      },
                      finish_reason: 'stop',
                    },
                  ],
                  usage: {
                    prompt_tokens: format === 'dual_equal' ? 14 : 6656,
                    completion_tokens: format === 'dual_equal' ? 2 : 2014,
                    total_tokens: format === 'dual_equal' ? 16 : 8670,
                  },
                }
              : {
                  response: secret,
                  tool_calls: [],
                  finish_reason: 'stop',
                  usage: {
                    prompt_tokens: 20,
                    completion_tokens: 100,
                    total_tokens: 120,
                  },
                },
          error: { message: secret },
          headers: { Authorization: secret },
          account: secret,
        },
      });
      const accepted = await enqueue(),
        executor = new NativeSummaryExecutor(config.ai!.summary, () =>
          Promise.resolve(['127.0.0.1']),
        ),
        w = new AiSummaryWorker(service, executor);
      if (!recorded) jest.spyOn(w, 'finish').mockResolvedValue(false);
      const info = jest.spyOn(console, 'info').mockImplementation(() => {}),
        queries = jest.spyOn(f.pool, 'query');
      expect(await w.runOne()).toBe(true);
      expect(api.captured).toHaveLength(1);
      expect(api.captured[0].authMatches).toBe(true);
      const lines = info.mock.calls
        .map((call) => call[0] as unknown)
        .map((value) => (typeof value === 'string' ? value : 'invalid'));
      expect(lines.join('\n')).not.toContain(secret);
      const logs = lines.map(
        (line) => JSON.parse(line) as Record<string, unknown>,
      );
      expect(logs.map((log) => log.event)).toEqual([
        'ai_attempt_started',
        'ai_provider_response',
        'ai_attempt_finished',
      ]);
      expect(logs[0]).toMatchObject({
        jobId: accepted.receipt.jobId,
        stage: 'intent',
        code: 'AI_SEND_INTENT_COMMITTED',
      });
      expect(logs[1]).toMatchObject({
        httpStatus: 200,
        response: {
          projectionReason: 'none',
          toolCalls: format !== 'legacy' ? 'absent' : 'empty_array',
          finishReason: 'stop',
          text: 'nonempty',
          promptTokens:
            format === 'dual_equal' ? 14 : format === 'choices' ? 6656 : 20,
          completionTokens:
            format === 'dual_equal' ? 2 : format === 'choices' ? 2014 : 100,
          totalTokens:
            format === 'dual_equal' ? 16 : format === 'choices' ? 8670 : 120,
        },
      });
      expect(logs[2]).toMatchObject({
        code: recorded ? 'AI_JOB_SUCCEEDED_OBSERVED' : 'AI_FINISH_NOT_RECORDED',
      });
      expect(
        queries.mock.calls.filter(
          ([query]) =>
            typeof query === 'string' &&
            query.includes('SELECT state,outcome_code FROM ai_summary_jobs'),
        ),
      ).toHaveLength(recorded ? 1 : 0);
      if (recorded) {
        expect((await job(accepted.receipt.jobId)).state).toBe('succeeded');
        expect(await saved()).toMatchObject({ text: secret });
        expect(await w.runOne()).toBe(false);
        expect(info).toHaveBeenCalledTimes(3);
      }
    },
  );
  it('runs HTTP429→503→200 with SQL-relative Retry-After across midnight and consumes only the original bucket', async () => {
    api.reply({
      status: 429,
      headers: { 'Retry-After': '30' },
      body: {
        error: {
          type: 'rate_limit_error',
          message: 'Synthetic explicit rejection',
        },
      },
    });
    api.reply({
      status: 503,
      headers: {
        Date: 'Fri, 27 Nov 2026 00:00:00 GMT',
        'Retry-After': 'Fri, 27 Nov 2026 00:01:00 GMT',
      },
      body: {
        error: {
          type: 'server_error',
          message: 'Synthetic explicit rejection',
        },
      },
    });
    const accepted = await enqueue(),
      worker = new AiSummaryWorker(service, native());
    expect(await worker.runOne()).toBe(true);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'retry_wait',
      attempt_count: 1,
      lease_owner: null,
    });
    const first = await quota();
    expect(first).toEqual([
      {
        day: '2026-11-26',
        state: 'consumed',
        proof_job_id: accepted.receipt.jobId,
        job_id: accepted.receipt.jobId,
      },
    ]);
    expect(
      (await job(accepted.receipt.jobId)).next_attempt_at.toISOString(),
    ).toBe('2026-11-27T00:00:00.000Z');
    await f.pool.query(
      "UPDATE transport_clock SET instant='2026-11-27T00:00:30Z'",
    );
    expect(await worker.runOne()).toBe(true);
    expect(
      (await job(accepted.receipt.jobId)).next_attempt_at.toISOString(),
    ).toBe('2026-11-27T00:01:30.000Z');
    await f.pool.query(
      "UPDATE transport_clock SET instant='2026-11-27T00:01:31Z'",
    );
    expect(await worker.runOne()).toBe(true);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'succeeded',
      attempt_count: 3,
      input_snapshot: null,
      input_digest: null,
      credential_envelope: null,
    });
    expect(await quota()).toEqual(first);
    expect(api.captured).toHaveLength(3);
    expect((await service.read(owner, board.id)).savedResult?.text).toBe(
      AI_FIXTURE_TEXT,
    );
    expect(await worker.runOne()).toBe(false);
  });
  it('fences two retry_wait preparations so only one real request follows the first rate rejection', async () => {
    api.reply({
      status: 429,
      headers: { 'Retry-After': '10' },
      body: {
        error: {
          code: 'rate_limit_exceeded',
          message: 'Synthetic explicit rejection',
        },
      },
    });
    const accepted = await enqueue();
    await new AiSummaryWorker(service, native()).runOne();
    await f.pool.query(
      "UPDATE transport_clock SET instant='2026-11-27T00:00:00Z'",
    );
    const entered = [gate(), gate()],
      proceed = gate();
    const workers = entered.map((entry) => {
      const executor = native(),
        original = executor.preflight.bind(
          executor,
        ) as typeof executor.preflight;
      jest.spyOn(executor, 'preflight').mockImplementation(async (...args) => {
        const prepared = await original(...args);
        entry.release();
        await proceed.wait;
        return prepared;
      });
      return new AiSummaryWorker(service, executor);
    });
    // Exercise two legitimate retry preparations without requiring both
    // SKIP LOCKED discovery transactions to win at the same instant.
    for (const w of workers) {
      const ready = await w.prepare();
      expect(ready?.job.state).toBe('retry_wait');
      jest.spyOn(w, 'prepare').mockResolvedValueOnce(ready);
    }
    const results = workers.map((w) => w.runOne());
    await Promise.all(entered.map((e) => e.wait));
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'retry_wait',
      lease_owner: null,
    });
    proceed.release();
    expect((await Promise.all(results)).sort()).toEqual([false, true]);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'succeeded',
      attempt_count: 2,
    });
    expect(api.captured).toHaveLength(2);
  });
  it('never retries an opaque actualHTTP500 or replaces the old successful result', async () => {
    const old = await seedResult();
    api.reply({ status: 500, body: { error: {} } });
    const accepted = await enqueue(),
      worker = new AiSummaryWorker(service, native());
    expect(await worker.runOne()).toBe(true);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      outcome_code: 'AI_DELIVERY_UNKNOWN',
      attempt_count: 1,
    });
    expect((await quota())[0].state).toBe('consumed');
    expect(await saved()).toEqual(old);
    expect(await worker.runOne()).toBe(false);
    expect(api.captured).toHaveLength(1);
  });
  it('keeps preflight cancellable, refunds before intent and disposes the exact native preparation', async () => {
    const entered = gate(),
      proceed = gate(),
      executor = native(),
      original = executor.preflight.bind(executor) as typeof executor.preflight;
    let disposed = 0;
    jest.spyOn(executor, 'preflight').mockImplementation(async (...args) => {
      const p = await original(...args);
      const resource: ExecutorPreparation = {
        dispose: () => {
          disposed++;
          p.dispose();
        },
      };
      entered.release();
      await proceed.wait;
      return resource;
    });
    const accepted = await enqueue(),
      worker = new AiSummaryWorker(service, executor),
      pending = worker.runOne();
    await entered.wait;
    const command = commandIntent(new Date(await clock()).getTime());
    await service.cancel(owner, board.id, accepted.receipt.jobId, command);
    proceed.release();
    expect(await pending).toBe(false);
    expect(disposed).toBe(1);
    expect(api.captured).toHaveLength(0);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'cancelled',
      attempt_count: 0,
      first_attempt_intent_at: null,
    });
    expect((await quota())[0].state).toBe('released');
  });
  it('never automatically resends an ambiguous HTTP abort and retains the old result and consumed proof', async () => {
    const old = await seedResult(),
      response = gate();
    api.reply({ gate: response.wait });
    const accepted = await enqueue(),
      worker = new AiSummaryWorker(service, native()),
      abort = new AbortController();
    const running = worker.runOne(abort.signal);
    await api.waitFor(1);
    await expect(
      service.cancel(
        owner,
        board.id,
        accepted.receipt.jobId,
        commandIntent(new Date(await clock()).getTime()),
      ),
    ).rejects.toThrow('AI_ALREADY_STARTED');
    abort.abort();
    expect(await running).toBe(true);
    response.release();
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      outcome_code: 'AI_DELIVERY_UNKNOWN',
      attempt_count: 1,
      credential_envelope: null,
    });
    expect(await saved()).toEqual(old);
    expect((await quota())[0].state).toBe('consumed');
    expect(await worker.runOne()).toBe(false);
    expect(api.captured).toHaveLength(1);
  });
  it('preserves accepted background delivery after logout while rejecting later interactive access', async () => {
    const response = gate();
    api.reply({ gate: response.wait });
    const accepted = await enqueue(),
      worker = new AiSummaryWorker(service, native()),
      running = worker.runOne();
    await api.waitFor(1);
    await f.sessions.revoke(owner.session!);
    response.release();
    expect(await running).toBe(true);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'succeeded',
    });
    await expect(service.read(owner, board.id)).rejects.toThrow(
      'AUTH_UNAUTHORIZED',
    );
    expect(api.captured).toHaveLength(1);
  });
  it('does not dispatch when the single attempt budget expires during a real SQL intent wait', async () => {
    service = create(1);
    const accepted = await enqueue(),
      blocker = await f.observer.connect(),
      aborted = gate(),
      worker = new AiSummaryWorker(service, native()),
      intent = worker.intent.bind(worker) as typeof worker.intent;
    jest.spyOn(worker, 'intent').mockImplementation((prepared, signal) => {
      signal!.addEventListener('abort', () => aborted.release(), {
        once: true,
      });
      return intent(prepared, signal);
    });
    let pending: Promise<boolean> | undefined;
    try {
      await blocker.query('BEGIN');
      const pid = (
        await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await blocker.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('ai-summary-capacity:v1',0))",
      );
      pending = worker.runOne();
      await blockedBy(pid);
      await aborted.wait;
      await blocker.query('COMMIT');
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    expect(await pending).toBe(false);
    expect(api.captured).toHaveLength(0);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      attempt_count: 0,
      first_attempt_intent_at: null,
    });
    expect((await quota())[0].state).toBe('released');
  });
  it('anchors relative Retry-After to fresh SQL time after a publication lock wait rather than host clock', async () => {
    const response = gate();
    api.reply({
      gate: response.wait,
      status: 429,
      headers: { 'Retry-After': '120' },
      body: {
        error: {
          type: 'rate_limit_error',
          message: 'Synthetic explicit rejection',
        },
      },
    });
    const accepted = await enqueue(),
      worker = new AiSummaryWorker(service, native()),
      running = worker.runOne();
    await api.waitFor(1);
    const blocker = await f.observer.connect();
    try {
      await blocker.query('BEGIN');
      const pid = (
        await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await blocker.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`ai-quota:${owner.sub}`],
      );
      response.release();
      await blockedBy(pid);
      await f.pool.query(
        "UPDATE transport_clock SET instant='2026-11-27T00:00:30Z'",
      );
      await blocker.query('COMMIT');
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    expect(await running).toBe(true);
    expect(
      (await job(accepted.receipt.jobId)).next_attempt_at.toISOString(),
    ).toBe('2026-11-27T00:02:30.000Z');
    expect(api.captured).toHaveLength(1);
  });
  it('refuses a success received after committed profile revocation without replacing retained data', async () => {
    const old = await seedResult(),
      response = gate();
    api.reply({ gate: response.wait });
    const accepted = await enqueue(),
      worker = new AiSummaryWorker(service, native()),
      running = worker.runOne();
    await api.waitFor(1);
    const base = `http://127.0.0.1:${api.port}/v1`;
    await service.profilePut(owner, {
      expectedRevision: '0',
      route: {
        provider: 'openai-compatible',
        model: 'new-personal',
        baseUrl: base,
        authMode: 'none',
      },
      transportMode: 'direct',
      apiKey: { operation: 'keep' },
    });
    response.release();
    expect(await running).toBe(true);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      outcome_code: 'AI_ROUTE_CHANGED',
    });
    expect(await saved()).toEqual(old);
    expect(api.captured).toHaveLength(1);
  });
});
