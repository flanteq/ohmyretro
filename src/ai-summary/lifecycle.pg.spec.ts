import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { SqlClock } from './clock';
import { captureContext } from './context';
import { providerInput } from './provider-input';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import { Quota } from './quota';
import { BoardsRepository } from '../boards/boards.repository';
import type { JobRow, SummaryExecutor } from './types';
import * as flags from '../development/flags';

class FixtureClock extends SqlClock {
  async now(db: PoolClient) {
    return (
      await db.query<{ now: string }>(
        `SELECT to_char(instant AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS now FROM ai_lifecycle_clock`,
      )
    ).rows[0].now;
  }
}
r3Describe('R16b2 context, recovery, migration and offline boundaries', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    service: AiSummaryService,
    owner: AuthUserExtended,
    board: { id: string; columns: string[] };
  const executor: SummaryExecutor = {
    preflight: () => Promise.resolve(),
    execute: () =>
      Promise.resolve({ kind: 'success', text: 'one current result' }),
  };
  const create = (
    clock: SqlClock = new SqlClock(),
    raw: unknown = syntheticAiSummary(),
  ) =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, clock),
      f.sessions,
      testConfig({ ai: { summary: raw } }),
    );
  const preview = async () => {
    const c = commandIntent(),
      p = await service.preview(owner, board.id, c);
    return { ...c, previewToken: p.previewToken, confirmed: true };
  };
  const enqueue = async () => service.enqueue(owner, board.id, await preview());
  const job = async (id: string) =>
    (
      await f.observer.query<JobRow>(
        'SELECT * FROM ai_summary_jobs WHERE id=$1',
        [id],
      )
    ).rows[0];
  const context = async () => {
    const db = await f.pool.connect();
    try {
      return await captureContext(db, board.id);
    } finally {
      db.release();
    }
  };
  beforeAll(async () => {
    f = await r3Fixture();
    await f.pool.query(
      'CREATE TABLE ai_lifecycle_clock(instant timestamptz NOT NULL); INSERT INTO ai_lifecycle_clock VALUES(clock_timestamp())',
    );
  }, 30000);
  beforeEach(async () => {
    jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
    await f.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
    );
    await f.pool.query(
      'UPDATE ai_lifecycle_clock SET instant=clock_timestamp()',
    );
    service = create();
    owner = await f.user('google');
    board = await nonemptyAiBoard(f, owner, 'closed');
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await f?.close();
  });
  it('keeps unrelated cleanup nonwriters from stopping a nonguest active job', async () => {
    const accepted = await enqueue(),
      before = await job(accepted.receipt.jobId);
    const boards = new BoardsRepository(f.pool, testConfig(), service);
    expect(await boards.cleanupBoard(board.id, true)).toBeNull();
    expect(await boards.cleanupBoard(board.id, false)).toBeNull();
    expect(await job(accepted.receipt.jobId)).toEqual(before);
    expect(
      (
        await f.observer.query<{ state: string }>(
          'SELECT state FROM ai_summary_daily_quota',
        )
      ).rows,
    ).toEqual([{ state: 'reserved' }]);
  });
  it('retains exact microseconds and family counts, excludes people/comment text, and restores freshness after exact source reversion', async () => {
    await f.pool.query(
      'DELETE FROM column_cards WHERE column_id=ANY($1::uuid[])',
      [board.columns],
    );
    const root = await f.cards.createCard(owner, board.columns[0], 'root'),
      child = await f.cards.createCard(owner, board.columns[0], 'child'),
      other = await f.user('google');
    await f.pool.query(
      "UPDATE column_cards SET created_at='2026-01-02 03:04:05.123456+00' WHERE id=$1",
      [root.id],
    );
    await f.pool.query('UPDATE column_cards SET parent_id=$1 WHERE id=$2', [
      root.id,
      child.id,
    ]);
    await f.pool.query(
      'INSERT INTO card_likes(card_id,author_id) VALUES($1,$3),($2,$3),($2,$4)',
      [root.id, child.id, owner.sub, other.sub],
    );
    await f.pool.query(
      "INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$2,'private comment never sent')",
      [root.id, owner.sub],
    );
    const initial = await context();
    expect(initial.input).toContain('2026-01-02T03:04:05.123456Z');
    const parsed = JSON.parse(initial.input) as [
      string,
      unknown[],
      unknown[],
      [string, number, number][],
    ];
    expect(parsed[3]).toEqual([[root.id, 2, 1]]);
    const projected = JSON.parse(providerInput(initial.input)) as {
      engagement: unknown[];
      columns: { id: string; cardCount: number }[];
      cards: unknown[];
    };
    expect(projected.engagement).toEqual([
      { cardId: root.id, voteCount: 2, commentCount: 1 },
    ]);
    expect(
      projected.columns.find(
        (column: { id: string }) => column.id === board.columns[0],
      )?.cardCount,
    ).toBe(2);
    expect(projected.cards).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: root.id,
          createdAt: '2026-01-02T03:04:05.123456Z',
          text: 'root',
          parentId: null,
        }),
        expect.objectContaining({
          id: child.id,
          text: 'child',
          parentId: root.id,
        }),
      ]),
    );
    for (const privateValue of [
      owner.sub,
      other.sub,
      'private comment never sent',
    ])
      expect(initial.input).not.toContain(privateValue);
    for (const privateValue of [
      owner.sub,
      other.sub,
      'private comment never sent',
    ])
      expect(JSON.stringify(projected)).not.toContain(privateValue);
    await enqueue();
    await new AiSummaryWorker(service, executor).runOne();
    await f.pool.query("UPDATE column_cards SET text='changed' WHERE id=$1", [
      child.id,
    ]);
    expect((await service.read(owner, board.id)).savedResult?.state).toBe(
      'stale',
    );
    await f.pool.query("UPDATE column_cards SET text='child' WHERE id=$1", [
      child.id,
    ]);
    expect((await context()).digest).toBe(initial.digest);
    expect((await service.read(owner, board.id)).savedResult?.state).toBe(
      'complete',
    );
    await f.pool.query(
      "UPDATE card_comments SET text='different private comment' WHERE card_id=$1",
      [root.id],
    );
    expect((await context()).digest).toBe(initial.digest);
    await f.pool.query('DELETE FROM card_likes WHERE author_id=$1', [
      other.sub,
    ]);
    expect((await context()).digest).not.toBe(initial.digest);
  });
  it('exposes denied quota only to the owner and bounds a same-date past old-zone proof by the current day end', async () => {
    await f.pool.query(
      "UPDATE ai_lifecycle_clock SET instant='2026-11-26T22:00:00Z'",
    );
    const repo = new AiSummaryRepository(f.pool, new FixtureClock());
    await f.pool.query(
      `INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,proof_job_id,consumed_at) VALUES($1,'2026-11-26','Europe/Moscow','2026-11-25T21:00:00Z','2026-11-26T21:00:00Z','consumed',$2,'2026-11-26T12:00:00Z')`,
      [owner.sub, randomUUID()],
    );
    const q = await repo.transaction((db) =>
      new Quota(repo, 'America/New_York').inspect(
        db,
        owner.sub,
        'system_daily',
      ),
    );
    expect(q).toMatchObject({
      available: false,
      localDate: '2026-11-26',
      nextAvailableAt: '2026-11-27T05:00:00.000Z',
    });
    service = new AiSummaryService(
      repo,
      f.sessions,
      testConfig({
        app: { displayTimeZone: 'America/New_York' },
        ai: { summary: syntheticAiSummary() },
      }),
    );
    expect(await service.read(owner, board.id)).toMatchObject({
      capabilities: {
        canGenerate: false,
        unavailableReason: 'AI_DAILY_QUOTA_EXCEEDED',
      },
      quota: {
        kind: 'system_daily',
        available: false,
        nextAvailableAt: '2026-11-27T05:00:00.000Z',
      },
    });
    expect(
      await service.read(await f.user('google'), board.id),
    ).not.toHaveProperty('quota');
  });
  it('replays accepted expired consent with SQL-clock lookup parity and expires both command paths after24h', async () => {
    service = create(new FixtureClock());
    const input = await preview(),
      accepted = await service.enqueue(owner, board.id, input);
    await f.pool.query(
      "UPDATE ai_lifecycle_clock SET instant=instant+interval '6 minutes'",
    );
    expect((await service.enqueue(owner, board.id, input)).receipt).toEqual(
      accepted.receipt,
    );
    expect(
      (await service.lookup(owner, board.id, input.commandId)).receipt,
    ).toEqual(accepted.receipt);
    await f.pool.query(
      "UPDATE ai_lifecycle_clock SET instant=instant+interval '24 hours'",
    );
    await expect(
      service.lookup(owner, board.id, input.commandId),
    ).rejects.toThrow('COMMAND_EXPIRED');
    await expect(service.enqueue(owner, board.id, input)).rejects.toThrow(
      'COMMAND_EXPIRED',
    );
  });
  it('never dispatches after an uncertain committed intent and preserves consumed quota', async () => {
    const accepted = await enqueue(),
      w = new AiSummaryWorker(service, executor),
      execute = jest.spyOn(executor, 'execute');
    const original = w.intent.bind(w) as typeof w.intent;
    jest.spyOn(w, 'intent').mockImplementationOnce(async (prepared) => {
      await original(prepared);
      throw Object.assign(new Error('lost intent confirmation'), {
        commitUnknown: true,
      });
    });
    expect(await w.runOne()).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      outcome_code: 'AI_DELIVERY_UNKNOWN',
      credential_envelope: null,
    });
    expect(
      (
        await f.observer.query<{ state: string }>(
          'SELECT state FROM ai_summary_daily_quota',
        )
      ).rows,
    ).toEqual([{ state: 'consumed' }]);
  });
  it('bounds a stalled preflight, refunds without intent, and ignores its late completion', async () => {
    const raw = syntheticAiSummary();
    service = create(new SqlClock(), {
      ...raw,
      worker: { attemptTimeoutSeconds: 1 },
    });
    const accepted = await enqueue(),
      barrier = gate(),
      execute = jest.fn<
        ReturnType<SummaryExecutor['execute']>,
        Parameters<SummaryExecutor['execute']>
      >(() => Promise.resolve({ kind: 'success', text: 'must not send' }));
    const w = new AiSummaryWorker(service, {
      preflight: () => barrier.wait,
      execute,
    });
    expect(await w.runOne()).toBe(true);
    barrier.release();
    expect(execute).not.toHaveBeenCalled();
    expect(await job(accepted.receipt.jobId)).toMatchObject({
      state: 'failed',
      first_attempt_intent_at: null,
    });
    expect(
      (
        await f.observer.query<{ state: string }>(
          'SELECT state FROM ai_summary_daily_quota',
        )
      ).rows,
    ).toEqual([{ state: 'released' }]);
  });
  it('fences a successful late executor after committed profile revocation without replacing the old result', async () => {
    const first = await enqueue();
    await new AiSummaryWorker(service, executor).runOne();
    const old = (await service.read(owner, board.id)).savedResult;
    // A personal route avoids a second default daily reservation.
    await service.profilePut(owner, {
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
    const second = await enqueue(),
      entered = gate(),
      released = gate();
    const w = new AiSummaryWorker(service, {
      preflight: () => Promise.resolve(),
      execute: async () => {
        entered.release();
        await released.wait;
        return { kind: 'success', text: 'late result' };
      },
    });
    const running = w.runOne();
    await entered.wait;
    await service.profilePut(owner, {
      expectedRevision: '1',
      route: null,
      transportMode: 'direct',
      apiKey: { operation: 'remove' },
    });
    released.release();
    await running;
    expect((await job(second.receipt.jobId)).state).toBe('failed');
    expect((await service.read(owner, board.id)).savedResult).toEqual(old);
    expect((await job(first.receipt.jobId)).state).toBe('succeeded');
  });
  it('starts AI tables empty without altering existing board content', async () => {
    const board = await f.board(owner, 'closed');
    await f.cards.createCard(owner, board.columns[0], 'existing idea');
    const before = (
      await f.pool.query('SELECT * FROM boards WHERE id=$1', [board.id])
    ).rows;
    expect(
      (
        await f.pool.query('SELECT * FROM ai_summary_jobs WHERE board_id=$1', [
          board.id,
        ])
      ).rows,
    ).toEqual([]);
    expect(
      (
        await f.pool.query(
          'SELECT * FROM board_ai_summaries WHERE board_id=$1',
          [board.id],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (await f.pool.query('SELECT * FROM boards WHERE id=$1', [board.id])).rows,
    ).toEqual(before);
  });
});
