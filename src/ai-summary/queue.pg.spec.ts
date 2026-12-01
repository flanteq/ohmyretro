import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { SUMMARY_PROMPT_VERSION } from './adapters';
import { presentSummary, SUMMARY_MARKDOWN_SCHEMA_VERSION } from './document';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import {
  testConfig,
  syntheticAiSummary as syntheticSummary,
} from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { BoardsRepository } from '../boards/boards.repository';
import { AiSummaryRepository } from './repository';
import { SqlClock, localDay } from './clock';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import { captureContext } from './context';
import type { ExecutionOutcome, SummaryExecutor, JobRow } from './types';
import * as flags from '../development/flags';

const SUCCESS = 'Саммаризация прошла успешно. ВСЁ ОХУИТЕЛЬНО!';

class Executor implements SummaryExecutor {
  sends = 0;
  outcomes: ExecutionOutcome[] = [];
  preflight() {
    return Promise.resolve();
  }
  execute() {
    this.sends++;
    return Promise.resolve(
      this.outcomes.shift() ?? { kind: 'success' as const, text: SUCCESS },
    );
  }
}
class FixtureClock extends SqlClock {
  async now(db: PoolClient) {
    return (
      await db.query<{ now: string }>(
        `SELECT to_char(instant AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now FROM ai_test_clock`,
      )
    ).rows[0].now;
  }
}

r3Describe('R16b2 queue atomicity, frozen policy and worker lifecycle', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    service: AiSummaryService,
    repo: AiSummaryRepository,
    owner: AuthUserExtended;
  let board: { id: string; columns: string[] };
  const config = () => testConfig({ ai: { summary: syntheticSummary() } });
  const createService = (clock: SqlClock = new SqlClock(), cfg = config()) =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, clock),
      f.sessions,
      cfg,
    );
  const worker = (
    executor: SummaryExecutor = new Executor(),
    target = service,
  ) => new AiSummaryWorker(target, executor);
  const personal = () =>
    service.profilePut(owner, {
      expectedRevision: '0',
      route: {
        provider: 'openai-compatible',
        model: 'personal-model',
        baseUrl: 'https://llm.example.invalid/v1',
        authMode: 'none',
      },
      transportMode: 'direct',
      apiKey: { operation: 'keep' },
    });
  const preview = async (id = board.id, actor = owner, target = service) => {
    const input = commandIntent();
    const p = await target.preview(actor, id, input);
    return { ...input, previewToken: p.previewToken, confirmed: true };
  };
  const enqueue = async (id = board.id, actor = owner, target = service) =>
    target.enqueue(actor, id, await preview(id, actor, target));
  const job = async (id: string) =>
    (
      await f.observer.query<JobRow>(
        'SELECT * FROM ai_summary_jobs WHERE id=$1',
        [id],
      )
    ).rows[0];
  const result = async () =>
    (
      await f.observer.query<{ value: unknown }>(
        'SELECT to_jsonb(s) AS value FROM board_ai_summaries s WHERE board_id=$1',
        [board.id],
      )
    ).rows[0]?.value;
  const state = async () =>
    (
      await f.observer.query<{ value: unknown }>(
        `SELECT jsonb_build_object(
    'board',(SELECT to_jsonb(b) FROM boards b WHERE b.id=$1),
    'jobs',(SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM ai_summary_jobs j WHERE board_id=$1),
    'result',(SELECT to_jsonb(s) FROM board_ai_summaries s WHERE board_id=$1),
    'quota',(SELECT jsonb_agg(to_jsonb(q) ORDER BY local_date) FROM ai_summary_daily_quota q WHERE user_id=$2),
    'receipts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY command_id) FROM board_command_receipts r WHERE scope=$1::text)) AS value`,
        [board.id, owner.sub],
      )
    ).rows[0].value;
  async function seededResult(text = 'OLD RESULT') {
    const db = await f.pool.connect();
    try {
      const c = await captureContext(db, board.id);
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
    VALUES($1,$2,$3,'cards-counts-v2','summary-sections-v1','text-sections-v1',$4,clock_timestamp(),'fixture','old-model')`,
        [board.id, randomUUID(), c.digest, text],
      );
    } finally {
      db.release();
    }
    return result();
  }
  async function due() {
    await f.pool.query(
      "UPDATE ai_summary_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE terminal_at IS NULL",
    );
  }
  async function expire(id: string) {
    await f.pool.query(
      `WITH t AS (SELECT clock_timestamp()-interval '25 hours' AS v)
    UPDATE ai_summary_jobs SET created_at=t.v,deadline_at=t.v+interval '24 hours' FROM t WHERE id=$1`,
      [id],
    );
  }
  beforeAll(async () => {
    f = await r3Fixture();
    await f.pool.query(
      'CREATE TABLE ai_test_clock(instant timestamptz NOT NULL); INSERT INTO ai_test_clock VALUES(clock_timestamp())',
    );
  }, 30000);
  beforeEach(async () => {
    // Production may use the source-only development bypass. These tests prove
    // system_daily invariants; the dedicated bypass case toggles it explicitly.
    jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
    await f.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
    );
    await f.pool.query('UPDATE ai_test_clock SET instant=clock_timestamp()');
    service = createService();
    repo = service.repo;
    owner = await f.user('google');
    board = await nonemptyAiBoard(f, owner, 'closed');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await f?.close();
  });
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
        throw new Error('Expected PostgreSQL row-lock wait');
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  it('checks owner rights again after a real SQL wait before accepting or replaying a command', async () => {
    const input = await preview(),
      blocker = await f.pool.connect();
    let waiting: ReturnType<AiSummaryService['enqueue']> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        board.id,
      ]);
      await blocker.query(
        "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
        [board.id, owner.sub],
      );
      const pid = (
        await blocker.query<{ pid: number }>('SELECT pg_backend_pid() pid')
      ).rows[0].pid;
      waiting = service.enqueue(owner, board.id, input);
      const observed = waiting.catch((e: unknown) => e);
      await blockedBy(pid);
      await blocker.query('COMMIT');
      expect(await observed).toBeInstanceOf(Error);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    await expect(waiting).rejects.toThrow('AI_OWNER_REQUIRED');
    expect(
      (await f.observer.query('SELECT id FROM ai_summary_jobs')).rowCount,
    ).toBe(0);
  });
  it('rolls back an accepted-looking response when the final interactive session expires', async () => {
    const input = await preview(),
      before = await state(),
      entered = gate(),
      proceed = gate(),
      original = repo.quotaLock.bind(repo) as typeof repo.quotaLock;
    const expires = owner.session!.expiresAt;
    jest.spyOn(repo, 'quotaLock').mockImplementationOnce(async (...args) => {
      entered.release();
      await proceed.wait;
      await original(...args);
    });
    const pending = service.enqueue(owner, board.id, input);
    const observed = pending.catch((e: unknown) => e);
    await entered.wait;
    owner.session!.expiresAt = Date.now() - 1;
    proceed.release();
    expect(await observed).toBeInstanceOf(Error);
    owner.session!.expiresAt = expires;
    await expect(pending).rejects.toThrow('AUTH_UNAUTHORIZED');
    expect(await state()).toEqual(before);
  });
  it('invalidates old prompt consent, keeps saved v1 freshness and persists Markdown job/result metadata with replay', async () => {
    await seededResult();
    const prior = createService(),
      original = prior.crypto.privateHmac.bind(
        prior.crypto,
      ) as typeof prior.crypto.privateHmac;
    jest
      .spyOn(prior.crypto, 'privateHmac')
      .mockImplementation((value, purpose) =>
        original(
          purpose === 'config' &&
            value &&
            typeof value === 'object' &&
            !Array.isArray(value)
            ? { ...value, prompt: 'summary-markdown-v5' }
            : value,
          purpose,
        ),
      );
    const oldInput = await preview(board.id, owner, prior),
      before = await state();
    await expect(service.enqueue(owner, board.id, oldInput)).rejects.toThrow(
      'AI_CONFIRMATION_CHANGED',
    );
    expect(await state()).toEqual(before);
    expect(await service.read(owner, board.id)).toMatchObject({
      savedResult: {
        state: 'complete',
        text: 'OLD RESULT',
        contentFormat: 'plain_text',
        document: null,
      },
    });
    const input = await preview(),
      accepted = await service.enqueue(owner, board.id, input),
      executor = new Executor();
    expect((await job(accepted.receipt.jobId)).prompt_version).toBe(
      SUMMARY_PROMPT_VERSION,
    );
    expect(await result()).toMatchObject({
      prompt_version: 'summary-sections-v1',
    });
    expect(await worker(executor).runOne()).toBe(true);
    expect(await result()).toMatchObject({
      prompt_version: SUMMARY_PROMPT_VERSION,
      result_schema_version: SUMMARY_MARKDOWN_SCHEMA_VERSION,
      digest_version: 'cards-counts-v2',
      text: SUCCESS,
    });
    const replay = await service.enqueue(owner, board.id, input);
    expect(replay.replayed).toBe(true);
    expect(replay.receipt).toEqual(accepted.receipt);
    expect(BigInt(replay.aiSummary.revision)).toBeGreaterThan(
      BigInt(accepted.receipt.acceptedRevision),
    );
    expect(executor.sends).toBe(1);
    expect(
      (
        await f.pool.query('SELECT id FROM ai_summary_jobs WHERE board_id=$1', [
          board.id,
        ])
      ).rowCount,
    ).toBe(1);
  });
  it('stores the exact Markdown source while all readers receive the normalized document and plain fallback', async () => {
    const source = '## Outcome\r\n\r\n- **Stable** result\r\n- Next question';
    await seededResult('## Literal old\n**literal**');
    expect((await service.read(owner, board.id)).savedResult).toMatchObject({
      text: '## Literal old\n**literal**',
      contentFormat: 'plain_text',
      document: null,
      state: 'complete',
    });
    const accepted = await enqueue();
    const executor = new Executor();
    executor.outcomes.push({ kind: 'success', text: source });
    expect(await worker(executor).runOne()).toBe(true);
    expect(await result()).toMatchObject({
      text: source,
      prompt_version: SUMMARY_PROMPT_VERSION,
      result_schema_version: SUMMARY_MARKDOWN_SCHEMA_VERSION,
      generation_id: accepted.receipt.jobId,
    });
    const expected = presentSummary(source, SUMMARY_MARKDOWN_SCHEMA_VERSION);
    expect((await service.read(owner, board.id)).savedResult).toMatchObject({
      ...expected,
      state: 'complete',
    });
    expect(expected.text).toBe('Outcome\n\n- Stable result\n- Next question');
    const participant = await f.user('google');
    const publicView = await service.read(participant, board.id);
    expect(publicView.savedResult).toMatchObject(expected);
    expect(publicView.savedResult).not.toHaveProperty('provider');
    expect(executor.sends).toBe(1);
  });
  it.each(['waiting', 'retry_wait', 'running'] as const)(
    'rejects old v5 %s work before further sending and retains the saved result across v6 rollout',
    async (state) => {
      const before = await seededResult('## Legacy source\n**literal**');
      const prior = createService();
      const original = prior.crypto.privateHmac.bind(
        prior.crypto,
      ) as typeof prior.crypto.privateHmac;
      jest
        .spyOn(prior.crypto, 'privateHmac')
        .mockImplementation((value, purpose) =>
          original(
            purpose === 'config' &&
              value &&
              typeof value === 'object' &&
              !Array.isArray(value)
              ? { ...value, prompt: 'summary-markdown-v5' }
              : value,
            purpose,
          ),
        );
      const accepted = await enqueue(board.id, owner, prior);
      // Simulate a persisted v5 job under the old semantic route identity.
      await f.pool.query(
        'UPDATE ai_summary_jobs SET prompt_version=$2 WHERE id=$1',
        [accepted.receipt.jobId, 'summary-markdown-v5'],
      );
      if (state === 'retry_wait') {
        const oldExecutor = new Executor();
        oldExecutor.outcomes.push({
          kind: 'definiteRetry',
          code: 'AI_UPSTREAM_TEMPORARY',
          notBefore: '1970-01-01T00:00:00.000Z',
        });
        expect(await worker(oldExecutor, prior).runOne()).toBe(true);
        expect(oldExecutor.sends).toBe(1);
      } else if (state === 'running') {
        const oldWorker = worker(new Executor(), prior);
        const prepared = await oldWorker.prepare();
        expect(await oldWorker.intent(prepared!)).not.toBeNull();
      }
      const oldJob = await job(accepted.receipt.jobId);
      expect(oldJob.state).toBe(state);
      // Future retries and live running leases are not worker candidates.
      // Their existing read/heartbeat/finish/sweep paths reconcile lazily.
      if (state === 'retry_wait')
        await f.pool.query(
          'UPDATE ai_summary_jobs SET next_attempt_at=clock_timestamp() WHERE id=$1',
          [accepted.receipt.jobId],
        );
      else if (state === 'running') await service.read(owner, board.id);
      const executor = new Executor();
      const nativePreflight = jest.spyOn(executor, 'preflight');
      expect(await worker(executor).runOne()).toBe(false);
      expect(await job(accepted.receipt.jobId)).toMatchObject({
        state: 'failed',
        outcome_code: 'AI_ROUTE_CHANGED',
        input_snapshot: null,
        credential_envelope: null,
      });
      expect(nativePreflight).not.toHaveBeenCalled();
      expect(executor.sends).toBe(0);
      expect(
        (
          await f.observer.query(
            'SELECT state FROM ai_summary_daily_quota WHERE job_id=$1',
            [accepted.receipt.jobId],
          )
        ).rows,
      ).toEqual([{ state: state === 'waiting' ? 'released' : 'consumed' }]);
      expect(await worker(executor).runOne()).toBe(false);
      expect(executor.sends).toBe(0);
      expect(await result()).toEqual(before);
      expect((await service.read(owner, board.id)).savedResult).toMatchObject({
        text: '## Legacy source\n**literal**',
        contentFormat: 'plain_text',
        document: null,
        state: 'complete',
      });
    },
  );
  it('continues accepted background work after owner logout while rejecting later interactive access', async () => {
    const accepted = await enqueue();
    await f.sessions.revoke(owner.session!);
    expect(await worker().runOne()).toBe(true);
    expect((await job(accepted.receipt.jobId)).state).toBe('succeeded');
    await expect(service.read(owner, board.id)).rejects.toThrow(
      'AUTH_UNAUTHORIZED',
    );
    const participant = await f.user('google');
    const view = await service.read(participant, board.id);
    expect(view).toMatchObject({
      status: 'complete',
      savedResult: { text: SUCCESS },
    });
    expect(view.savedResult).not.toHaveProperty('provider');
    expect(view).not.toHaveProperty('lastJobOutcome');
  });
  it('orders cancel before a genuinely waiting SQL intent and leaves no send permit', async () => {
    const accepted = await enqueue(),
      w = worker(),
      prepared = await w.prepare(),
      entered = gate(),
      proceed = gate();
    let pid = 0;
    const original = repo.terminal.bind(repo) as typeof repo.terminal;
    jest.spyOn(repo, 'terminal').mockImplementationOnce(async (...args) => {
      pid = (
        await args[0].query<{ pid: number }>('SELECT pg_backend_pid() pid')
      ).rows[0].pid;
      entered.release();
      await proceed.wait;
      return original(...args);
    });
    const cancelling = service.cancel(
      owner,
      board.id,
      accepted.receipt.jobId,
      commandIntent(),
    );
    await entered.wait;
    const claiming = w.intent(prepared!);
    try {
      await blockedBy(pid);
    } finally {
      proceed.release();
    }
    expect(await cancelling).toMatchObject({ status: 'applied' });
    expect(await claiming).toBeNull();
    expect(
      (await job(accepted.receipt.jobId)).first_attempt_intent_at,
    ).toBeNull();
  });
  it('orders intent before a genuinely waiting SQL cancel and preserves consumed proof', async () => {
    const accepted = await enqueue(),
      w = worker(),
      prepared = await w.prepare(),
      entered = gate(),
      proceed = gate();
    let pid = 0;
    const original = repo.quotaLock.bind(repo) as typeof repo.quotaLock;
    jest.spyOn(repo, 'quotaLock').mockImplementationOnce(async (...args) => {
      pid = (
        await args[0].query<{ pid: number }>('SELECT pg_backend_pid() pid')
      ).rows[0].pid;
      entered.release();
      await proceed.wait;
      await original(...args);
    });
    const claiming = w.intent(prepared!);
    await entered.wait;
    const cancelling = service.cancel(
      owner,
      board.id,
      accepted.receipt.jobId,
      commandIntent(),
    );
    const observed = cancelling.catch((e: unknown) => e);
    try {
      await blockedBy(pid);
    } finally {
      proceed.release();
    }
    expect(await claiming).not.toBeNull();
    expect(await observed).toBeInstanceOf(Error);
    await expect(cancelling).rejects.toThrow('AI_ALREADY_STARTED');
    expect(
      (await f.observer.query('SELECT state FROM ai_summary_daily_quota')).rows,
    ).toEqual([{ state: 'consumed' }]);
  });
  it('uses the new SQL local day after waiting for the old-day quota row', async () => {
    await f.pool.query(
      "UPDATE ai_test_clock SET instant=date_trunc('day',clock_timestamp())+interval '23 hours 59 minutes 59 seconds'",
    );
    const clock = new FixtureClock();
    service = createService(clock);
    repo = service.repo;
    const now = await repo.transaction((db) => clock.now(db)),
      inputId = commandIntent(new Date(now).getTime());
    const p = await service.preview(owner, board.id, inputId),
      input = { ...inputId, previewToken: p.previewToken, confirmed: true };
    const bounds = await repo.transaction((db) => localDay(db, now, 'UTC'));
    await f.pool.query(
      `INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,proof_job_id) VALUES($1,$2,'UTC',$3,$4,'released',$5)`,
      [owner.sub, bounds.localDate, bounds.start, bounds.end, randomUUID()],
    );
    const blocker = await f.pool.connect();
    let pending: ReturnType<AiSummaryService['enqueue']> | undefined;
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        'SELECT * FROM ai_summary_daily_quota WHERE user_id=$1 FOR UPDATE',
        [owner.sub],
      );
      const pid = (
        await blocker.query<{ pid: number }>('SELECT pg_backend_pid() pid')
      ).rows[0].pid;
      pending = service.enqueue(owner, board.id, input);
      await blockedBy(pid);
      await f.observer.query(
        "UPDATE ai_test_clock SET instant=instant+interval '2 seconds'",
      );
      await blocker.query('COMMIT');
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    const accepted = await pending;
    const stored = (
      await f.observer.query<{ day: string; created: string }>(
        'SELECT quota_date::text AS day,created_at::text AS created FROM ai_summary_jobs WHERE id=$1',
        [accepted.receipt.jobId],
      )
    ).rows[0];
    expect(stored.day).toBe(bounds.end.slice(0, 10));
    expect(
      (
        await f.observer.query(
          "SELECT local_date::text AS day FROM ai_summary_daily_quota WHERE state='reserved'",
        )
      ).rows,
    ).toEqual([{ day: stored.day }]);
  });
  it('rechecks deadline after a SQL-clock advance during an intent lock wait', async () => {
    service = createService(new FixtureClock());
    repo = service.repo;
    const accepted = await enqueue(),
      w = worker(),
      prepared = await w.prepare(),
      entered = gate(),
      proceed = gate();
    const original = repo.quotaLock.bind(repo) as typeof repo.quotaLock;
    jest.spyOn(repo, 'quotaLock').mockImplementationOnce(async (...args) => {
      entered.release();
      await proceed.wait;
      await original(...args);
    });
    const claiming = w.intent(prepared!);
    await entered.wait;
    await f.observer.query(
      "UPDATE ai_test_clock SET instant=instant+interval '25 hours'",
    );
    proceed.release();
    expect(await claiming).toBeNull();
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'expired',
      first_attempt_intent_at: null,
    });
    expect(
      (await f.observer.query('SELECT state FROM ai_summary_daily_quota')).rows,
    ).toEqual([{ state: 'released' }]);
  });
  it('reclaims a lost preparation lease and never renews the stale worker or extends the deadline', async () => {
    const accepted = await enqueue(),
      a = worker(),
      old = await a.prepare();
    const deadline = (await job(accepted.receipt.jobId)).deadline_at;
    await f.pool.query(
      "UPDATE ai_summary_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [accepted.receipt.jobId],
    );
    const b = worker(),
      fresh = await b.prepare();
    expect(fresh).not.toBeNull();
    expect(await a.heartbeat(old!)).toBe(false);
    expect(await a.intent(old!)).toBeNull();
    expect(await b.heartbeat(fresh!)).toBe(true);
    const permit = await b.intent(fresh!);
    expect(permit).not.toBeNull();
    const rev = (await f.boards.getBoardById(board.id))!.commit_revision;
    expect(await b.heartbeat(permit!)).toBe(true);
    expect((await job(accepted.receipt.jobId)).deadline_at).toEqual(deadline);
    expect((await f.boards.getBoardById(board.id))!.commit_revision).toBe(rev);
  });
  it('recovers a missing old wrapping key through replace and invalidates the old job without reading its secret', async () => {
    const request = {
      expectedRevision: '0',
      route: {
        provider: 'openai-compatible',
        model: 'personal',
        baseUrl: 'https://llm.example.invalid/v1',
        authMode: 'bearer',
      },
      transportMode: 'direct',
      apiKey: { operation: 'replace', value: 'synthetic-old-key' },
    };
    await service.profilePut(owner, request);
    const accepted = await enqueue(),
      raw = syntheticSummary();
    const recovered = createService(
      new SqlClock(),
      testConfig({
        ai: {
          summary: {
            ...raw,
            encryption: {
              ...raw.encryption,
              activeKeyId: 'new',
              keys: { new: Buffer.alloc(32, 3).toString('base64') },
            },
          },
        },
      }),
    );
    expect(
      await recovered.profilePut(owner, {
        ...request,
        expectedRevision: '1',
        apiKey: { operation: 'replace', value: 'synthetic-new-key' },
      }),
    ).toMatchObject({ revision: '2', credentialGeneration: '2' });
    expect(await recovered.read(owner, board.id)).toMatchObject({
      status: null,
    });
    expect((await job(accepted.receipt.jobId)).terminal_at).not.toBeNull();
    expect(await enqueue(board.id, owner, recovered)).toMatchObject({
      ok: true,
    });
  });
  it('binds the selected API trust profile even when the trust-profile map itself is unchanged', async () => {
    const raw = syntheticSummary(),
      trustProfiles = {
        public: { systemRoots: true },
        corporate: { systemRoots: true },
      };
    const first = createService(
      new SqlClock(),
      testConfig({ ai: { summary: { ...raw, trustProfiles } } }),
    );
    const second = createService(
      new SqlClock(),
      testConfig({
        ai: {
          summary: {
            ...raw,
            trustProfiles,
            default: {
              ...raw.default,
              transport: { mode: 'direct', apiTrustProfile: 'corporate' },
            },
          },
        },
      }),
    );
    const unaccepted = await preview(board.id, owner, first),
      accepted = await enqueue(board.id, owner, first);
    expect(await second.read(owner, board.id)).toMatchObject({
      lastJobOutcome: { errorCode: 'AI_ROUTE_CHANGED' },
    });
    await expect(second.enqueue(owner, board.id, unaccepted)).rejects.toThrow(
      'AI_CONFIRMATION_CHANGED',
    );
    expect((await job(accepted.receipt.jobId)).state).toBe('failed');
  });
  it('keeps retained data readable and reconciles cancelled quota without decrypting when global AI is off', async () => {
    const old = await seededResult(),
      accepted = await enqueue(),
      off = createService(new SqlClock(), testConfig());
    const decrypt = jest.spyOn(off.crypto, 'open').mockImplementation(() => {
      throw new Error('must not decrypt');
    });
    expect(await off.read(owner, board.id)).toMatchObject({
      status: 'complete',
      savedResult: { text: 'OLD RESULT' },
    });
    expect(decrypt).not.toHaveBeenCalled();
    expect(await result()).toEqual(old);
    expect((await job(accepted.receipt.jobId)).credential_envelope).toBeNull();
  });
  it('rejects ASCII control characters in profile credentials as validation errors', async () => {
    for (const value of [
      'synthetic\r\nsecret',
      'synthetic\tsecret',
      'synthetic\u007fsecret',
    ])
      await expect(
        service.profilePut(owner, {
          expectedRevision: '0',
          route: {
            provider: 'openai-compatible',
            model: 'personal',
            baseUrl: 'https://llm.example.invalid/v1',
            authMode: 'bearer',
          },
          transportMode: 'direct',
          apiKey: { operation: 'replace', value },
        }),
      ).rejects.toThrow('VALIDATION_ERROR');
  });
  it('enforces explicit active digest and quota-boundary NOT NULL checks in PostgreSQL', async () => {
    const accepted = await enqueue();
    await expect(
      f.pool.query('UPDATE ai_summary_jobs SET input_digest=NULL WHERE id=$1', [
        accepted.receipt.jobId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      f.pool.query(
        'UPDATE ai_summary_jobs SET quota_day_end=NULL WHERE id=$1',
        [accepted.receipt.jobId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('accepts one job/reservation/receipt, replays its identity before mutable checks and rejects changed payload', async () => {
    const input = await preview();
    const first = await service.enqueue(owner, board.id, input);
    expect(first).toMatchObject({
      ok: true,
      status: 'applied',
      replayed: false,
      aiSummary: { status: 'queued' },
    });
    const before = await state();
    expect(await service.enqueue(owner, board.id, input)).toMatchObject({
      replayed: true,
      receipt: first.receipt,
    });
    expect(await state()).toEqual(before);
    await expect(
      service.enqueue(owner, board.id, { ...input, confirmed: false }),
    ).rejects.toThrow('COMMAND_ID_REUSED');
    const off = createService(new SqlClock(), testConfig());
    expect(await off.enqueue(owner, board.id, input)).toMatchObject({
      replayed: true,
      receipt: first.receipt,
      aiSummary: { status: null },
    });
    expect((await job(first.receipt.jobId)).state).toBe('failed');
    await f.boards.changePhase(board.id, 'created');
    expect(await off.enqueue(owner, board.id, input)).toMatchObject({
      replayed: true,
      receipt: first.receipt,
    });
    expect(await off.lookup(owner, board.id, input.commandId)).toMatchObject({
      receipt: first.receipt,
    });
    await f.pool.query(
      "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
      [board.id, owner.sub],
    );
    await expect(off.enqueue(owner, board.id, input)).rejects.toThrow(
      'AI_OWNER_REQUIRED',
    );
  });
  it('serializes simultaneous same-command retries and distinct commands on the same board', async () => {
    const input = await preview();
    const replies = await Promise.all([
      service.enqueue(owner, board.id, input),
      createService().enqueue(owner, board.id, input),
    ]);
    expect(new Set(replies.map((r) => r.receipt.jobId)).size).toBe(1);
    expect(replies.filter((r) => r.replayed)).toHaveLength(1);
    const count = (
      await f.observer.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM ai_summary_jobs',
      )
    ).rows[0].n;
    expect(count).toBe(1);
  });
  it('atomically enforces the shared-owner day across different boards and permits independent owners', async () => {
    const second = await nonemptyAiBoard(f, owner, 'closed'),
      a = await preview(),
      b = await preview(second.id);
    const settled = await Promise.allSettled([
      service.enqueue(owner, board.id, a),
      createService().enqueue(owner, second.id, b),
    ]);
    expect(settled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const totals = (
      await f.observer.query<{ jobs: number; quota: number; receipts: number }>(
        `SELECT (SELECT count(*)::int FROM ai_summary_jobs) jobs,(SELECT count(*)::int FROM ai_summary_daily_quota) quota,(SELECT count(*)::int FROM board_command_receipts WHERE operation='ai:enqueue') receipts`,
      )
    ).rows[0];
    expect(totals).toEqual({ jobs: 1, quota: 1, receipts: 1 });
    const other = await f.user('google'),
      otherBoard = await nonemptyAiBoard(f, other, 'closed');
    expect(await enqueue(otherBoard.id, other)).toMatchObject({ ok: true });
  });
  it('denies stale confirmation without job, quota, receipt or revision and binds each new command', async () => {
    const input = await preview();
    await f.cards.createCard(
      owner,
      board.columns[0],
      'changed under isolated fixture',
    );
    const before = await state();
    await expect(service.enqueue(owner, board.id, input)).rejects.toThrow(
      'AI_CONFIRMATION_CHANGED',
    );
    expect(await state()).toEqual(before);
    await expect(
      service.enqueue(owner, board.id, { ...input, ...commandIntent() }),
    ).rejects.toThrow('AI_CONFIRMATION_CHANGED');
    const malformed = service.crypto.encryptPreview(null);
    await expect(
      service.enqueue(owner, board.id, {
        ...commandIntent(),
        previewToken: malformed,
        confirmed: true,
      }),
    ).rejects.toThrow('AI_CONFIRMATION_CHANGED');
  });
  it('rolls back every enqueue component on SQL receipt failure and admits the same immutable intent afterwards', async () => {
    const input = await preview(),
      before = await state();
    await f.pool
      .query(`CREATE FUNCTION fail_ai_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated receipt fault'; END $$;
      CREATE TRIGGER fail_ai_receipt BEFORE INSERT ON board_command_receipts FOR EACH ROW EXECUTE FUNCTION fail_ai_receipt()`);
    await expect(service.enqueue(owner, board.id, input)).rejects.toThrow();
    expect(await state()).toEqual(before);
    await f.pool.query(
      'DROP TRIGGER fail_ai_receipt ON board_command_receipts; DROP FUNCTION fail_ai_receipt()',
    );
    expect(await service.enqueue(owner, board.id, input)).toMatchObject({
      ok: true,
      replayed: false,
    });
  });
  it('keeps preparation queued/cancellable, refunds once, fences the old worker and supports cancel lookup', async () => {
    const accepted = await enqueue(),
      w = worker(),
      prepared = await w.prepare();
    expect(prepared).not.toBeNull();
    expect(await service.read(owner, board.id)).toMatchObject({
      status: 'queued',
      capabilities: { canCancel: true, reopenBlocked: true },
    });
    const input = commandIntent(),
      cancelled = await service.cancel(
        owner,
        board.id,
        accepted.receipt.jobId,
        input,
      );
    expect(cancelled).toMatchObject({
      ok: true,
      status: 'applied',
      aiSummary: { status: null },
    });
    expect(
      await service.cancel(owner, board.id, accepted.receipt.jobId, input),
    ).toMatchObject({ replayed: true });
    expect(
      await service.lookup(owner, board.id, input.commandId),
    ).toMatchObject({ receipt: cancelled.receipt });
    expect(await w.intent(prepared!)).toBeNull();
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'cancelled',
      input_snapshot: null,
      input_digest: null,
      credential_envelope: null,
      lease_owner: null,
    });
    expect(
      (await f.observer.query('SELECT state FROM ai_summary_daily_quota')).rows,
    ).toEqual([{ state: 'released' }]);
    expect(await enqueue()).toMatchObject({ ok: true });
  });
  it('commits intent and consumed quota before dispatch, forbids cancel and never resends a lost attempt', async () => {
    const accepted = await enqueue(),
      executor = new Executor(),
      w = worker(executor),
      prepared = await w.prepare(),
      permit = await w.intent(prepared!);
    expect(permit).not.toBeNull();
    expect(executor.sends).toBe(0);
    await expect(
      service.cancel(owner, board.id, accepted.receipt.jobId, commandIntent()),
    ).rejects.toThrow('AI_ALREADY_STARTED');
    expect(
      (await f.observer.query('SELECT state FROM ai_summary_daily_quota')).rows,
    ).toEqual([{ state: 'consumed' }]);
    await f.pool.query(
      "UPDATE ai_summary_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
      [accepted.receipt.jobId],
    );
    expect(await service.read(owner, board.id)).toMatchObject({
      status: null,
      lastJobOutcome: { errorCode: 'AI_DELIVERY_UNKNOWN' },
    });
    expect(await worker(executor).runOne()).toBe(false);
    expect(executor.sends).toBe(0);
    expect(await w.finish(permit!, { kind: 'success', text: SUCCESS })).toBe(
      false,
    );
  });
  it('publishes one result, preserves it through all subsequent failure paths and permits same-input regeneration', async () => {
    await personal();
    const first = await enqueue(),
      exec = new Executor();
    expect(await worker(exec).runOne()).toBe(true);
    expect(await service.read(owner, board.id)).toMatchObject({
      status: 'complete',
      savedResult: { text: SUCCESS },
    });
    const old = await result(),
      second = await enqueue();
    expect(second.receipt.jobId).not.toBe(first.receipt.jobId);
    expect(await result()).toEqual(old);
    const fail = new Executor();
    fail.outcomes = [{ kind: 'permanent', code: 'AI_GENERATION_FAILED' }];
    await worker(fail).runOne();
    expect(await result()).toEqual(old);
    const third = await enqueue();
    await service.cancel(owner, board.id, third.receipt.jobId, commandIntent());
    expect(await result()).toEqual(old);
    const fourth = await enqueue();
    await expire(fourth.receipt.jobId);
    await service.read(owner, board.id);
    expect(await result()).toEqual(old);
    const fifth = await enqueue();
    await worker().runOne();
    expect((await job(fifth.receipt.jobId)).state).toBe('succeeded');
    const terminals = (
      await f.observer.query<
        Pick<JobRow, 'input_snapshot' | 'input_digest' | 'credential_envelope'>
      >(
        'SELECT input_snapshot,input_digest,credential_envelope FROM ai_summary_jobs WHERE terminal_at IS NOT NULL',
      )
    ).rows;
    expect(
      terminals.every(
        (r) =>
          r.input_snapshot === null &&
          r.input_digest === null &&
          r.credential_envelope === null,
      ),
    ).toBe(true);
    const receipts = JSON.stringify(
      (
        await f.observer.query(
          'SELECT refs,cleanup FROM board_command_receipts',
        )
      ).rows,
    );
    expect(receipts).not.toContain('previewToken');
    expect(receipts).not.toContain('digest');
    expect(receipts).not.toContain(SUCCESS);
  });
  it('survives complete worker absence and API restart, expires independently and permits guarded reopen', async () => {
    const accepted = await enqueue(),
      guarded = new BoardsRepository(f.pool, config(), service);
    await expect(guarded.changePhase(board.id, 'created')).rejects.toThrow(
      'AI_GENERATION_ACTIVE',
    );
    await expire(accepted.receipt.jobId);
    const restarted = createService();
    await restarted.onApplicationBootstrap();
    expect((await job(accepted.receipt.jobId)).state).toBe('expired');
    expect(
      (await f.observer.query('SELECT state FROM ai_summary_daily_quota')).rows,
    ).toEqual([{ state: 'released' }]);
    expect(
      await new BoardsRepository(f.pool, config(), restarted).changePhase(
        board.id,
        'created',
      ),
    ).toMatchObject({ phase: 'created' });
  });
  it('deletes queued and pending boards while retaining consumed proof and fencing a late result', async () => {
    const first = await enqueue(),
      guarded = new BoardsRepository(f.pool, config(), service);
    await guarded.deleteBoard(board.id);
    expect(await job(first.receipt.jobId)).toBeUndefined();
    expect(
      (
        await f.observer.query(
          'SELECT state,job_id FROM ai_summary_daily_quota',
        )
      ).rows,
    ).toEqual([{ state: 'released', job_id: null }]);
    board = await nonemptyAiBoard(f, owner, 'closed');
    const second = await enqueue(),
      w = worker(),
      prepared = await w.prepare(),
      permit = await w.intent(prepared!);
    await guarded.deleteBoard(board.id);
    expect(
      (
        await f.observer.query(
          'SELECT state,job_id,proof_job_id FROM ai_summary_daily_quota',
        )
      ).rows,
    ).toEqual([
      { state: 'consumed', job_id: null, proof_job_id: second.receipt.jobId },
    ]);
    expect(await w.finish(permit!, { kind: 'success', text: SUCCESS })).toBe(
      false,
    );
  });
  it('handles definite retries with exactly three total attempts and no fourth dispatch/refund', async () => {
    const accepted = await enqueue(),
      exec = new Executor();
    exec.outcomes = Array.from({ length: 3 }, () => ({
      kind: 'definiteRetry' as const,
      notBefore: new Date().toISOString(),
      code: 'AI_UPSTREAM_TEMPORARY',
    }));
    const w = worker(exec);
    for (let i = 0; i < 3; i++) {
      expect(await w.runOne()).toBe(true);
      if (i < 2) {
        expect(await service.read(owner, board.id)).toMatchObject({
          status: 'pending',
          capabilities: { canCancel: false },
        });
        await due();
      }
    }
    expect(exec.sends).toBe(3);
    expect(await w.runOne()).toBe(false);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      attempt_count: 3,
      outcome_code: 'AI_ATTEMPT_LIMIT_REACHED',
    });
    expect(
      (await f.observer.query('SELECT state FROM ai_summary_daily_quota')).rows,
    ).toEqual([{ state: 'consumed' }]);
  });
  it('keeps a committed successful publication after its COMMIT confirmation is lost', async () => {
    const accepted = await enqueue(),
      w = worker(),
      prepared = await w.prepare(),
      permit = await w.intent(prepared!);
    const original = repo.transaction.bind(repo) as typeof repo.transaction;
    const fault = jest
      .spyOn(repo, 'transaction')
      .mockImplementationOnce(async (operation) => {
        await original(operation);
        throw Object.assign(new Error('lost commit confirmation'), {
          commitUnknown: true,
        });
      });
    expect(await w.finish(permit!, { kind: 'success', text: SUCCESS })).toBe(
      true,
    );
    fault.mockRestore();
    expect((await job(accepted.receipt.jobId)).state).toBe('succeeded');
    expect(await service.read(owner, board.id)).toMatchObject({
      status: 'complete',
    });
  });
  it('rolls back failed publication without replacing an old result or clearing the active job', async () => {
    await personal();
    const old = await seededResult(),
      accepted = await enqueue(),
      w = worker(),
      prepared = await w.prepare(),
      permit = await w.intent(prepared!);
    await f.pool
      .query(`CREATE FUNCTION fail_ai_result() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated result fault'; END $$;
      CREATE TRIGGER fail_ai_result BEFORE INSERT OR UPDATE ON board_ai_summaries FOR EACH ROW EXECUTE FUNCTION fail_ai_result()`);
    await expect(
      w.finish(permit!, { kind: 'success', text: SUCCESS }),
    ).rejects.toThrow();
    expect(await result()).toEqual(old);
    expect((await job(accepted.receipt.jobId)).state).toBe('running');
    await f.pool.query(
      'DROP TRIGGER fail_ai_result ON board_ai_summaries; DROP FUNCTION fail_ai_result()',
    );
    expect(await w.finish(permit!, { kind: 'success', text: SUCCESS })).toBe(
      true,
    );
  });
  it('freezes a development bypass per accepted job without rewriting an existing consumed ledger', async () => {
    expect(flags.DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA).toBe(false);
    await enqueue();
    await worker().runOne();
    const proof = (
      await f.observer.query<{ value: unknown }>(
        'SELECT to_jsonb(q) AS value FROM ai_summary_daily_quota q',
      )
    ).rows[0].value;
    jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', true);
    const accepted = await enqueue();
    jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      route_source: 'server_default',
      quota_policy: 'dev_bypass',
    });
    await worker().runOne();
    expect(
      (
        await f.observer.query<{ value: unknown }>(
          'SELECT to_jsonb(q) AS value FROM ai_summary_daily_quota q',
        )
      ).rows[0].value,
    ).toEqual(proof);
  });
  it('treats unchanged profile saves as no-ops, invalidates changed secrets and never discloses them', async () => {
    const request = {
      expectedRevision: '0',
      route: {
        provider: 'openai-compatible',
        model: 'personal-model',
        baseUrl: 'https://llm.example.invalid/v1',
        authMode: 'bearer',
      },
      transportMode: 'direct',
      apiKey: { operation: 'replace', value: 'synthetic-personal-secret' },
    };
    const saved = await service.profilePut(owner, request);
    expect(saved).toMatchObject({
      revision: '1',
      credentialGeneration: '1',
      keyConfigured: true,
    });
    const accepted = await enqueue();
    const kept = await service.profilePut(owner, {
      ...request,
      expectedRevision: '1',
      apiKey: { operation: 'keep' },
    });
    expect(kept.revision).toBe('1');
    const equal = await service.profilePut(owner, {
      ...request,
      expectedRevision: '1',
    });
    expect(equal.revision).toBe('1');
    const changed = await service.profilePut(owner, {
      ...request,
      expectedRevision: '1',
      apiKey: { operation: 'replace', value: 'synthetic-replacement' },
    });
    expect(changed).toMatchObject({ revision: '2', credentialGeneration: '2' });
    expect(JSON.stringify(await service.profileGet(owner))).not.toContain(
      'synthetic-',
    );
    expect(JSON.stringify(changed)).not.toContain('ciphertext');
    expect(await service.read(owner, board.id)).toMatchObject({
      status: null,
      lastJobOutcome: { errorCode: 'AI_ROUTE_CHANGED' },
    });
    expect((await job(accepted.receipt.jobId)).credential_envelope).toBeNull();
    await expect(
      service.profilePut(owner, { ...request, expectedRevision: '1' }),
    ).rejects.toThrow('AI_PROFILE_VERSION_CONFLICT');
  });
  it('limits global intents to two and a shared lane to one across independent worker instances', async () => {
    const first = await enqueue(),
      other = await f.user('google'),
      otherBoard = await nonemptyAiBoard(f, other, 'closed');
    await enqueue(otherBoard.id, other);
    const personalOwner = await f.user('google'),
      personalBoard = await nonemptyAiBoard(f, personalOwner, 'closed');
    await service.profilePut(personalOwner, {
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
    await enqueue(personalBoard.id, personalOwner);
    const workers = [
      worker(new Executor(), createService()),
      worker(new Executor(), createService()),
      worker(new Executor(), createService()),
    ];
    const prepared = await Promise.all(workers.map((w) => w.prepare()));
    const permits = await Promise.all(
      workers.map((w, i) =>
        prepared[i] ? w.intent(prepared[i]) : Promise.resolve(null),
      ),
    );
    expect(permits.filter(Boolean).length).toBe(2);
    const running = (
      await f.observer.query<{ n: number; lanes: number }>(
        `SELECT count(*)::int AS n,count(DISTINCT route_snapshot->>'budgetScope')::int AS lanes FROM ai_summary_jobs WHERE state='running'`,
      )
    ).rows[0];
    expect(running.n).toBeLessThanOrEqual(2);
    expect(running.lanes).toBe(running.n);
    expect((await job(first.receipt.jobId)).terminal_at).toBeNull();
  });
  it.each([
    ['UTC', '2026-11-26T12:00:00Z', 24],
    ['Asia/Kathmandu', '2026-11-26T12:00:00Z', 24],
    ['America/New_York', '2026-03-08T12:00:00Z', 23],
    ['America/New_York', '2026-11-01T12:00:00Z', 25],
    ['America/Havana', '2025-11-02T12:00:00Z', 25],
    ['America/Sao_Paulo', '2018-11-04T12:00:00Z', 23],
  ])(
    'computes actual local-day boundaries for %s at %s',
    async (zone, instant, hours) => {
      const db = await f.pool.connect();
      try {
        const day = await localDay(db, String(instant), String(zone));
        expect(
          (new Date(day.end).getTime() - new Date(day.start).getTime()) /
            3600000,
        ).toBe(hours);
        const boundary = (
          await db.query<{ before: string; after: string }>(
            "SELECT (($1::timestamptz-interval '1 microsecond') AT TIME ZONE $2)::date::text AS before,($1::timestamptz AT TIME ZONE $2)::date::text AS after",
            [day.end, zone],
          )
        ).rows[0];
        expect(boundary.before).toBe(day.localDate);
        expect(boundary.after).not.toBe(day.localDate);
      } finally {
        db.release();
      }
    },
  );
});
