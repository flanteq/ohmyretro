import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { ExportRepository } from '../boards/export/export.repository';
import { exportOptions } from '../boards/export/export.types';
import { AiSummaryService } from './service';
import { AiSummaryRepository } from './repository';
import { AiSummaryWorker } from './worker-engine';
import { SqlClock } from './clock';
import { captureContext } from './context';
import { readSavedSummary } from './read-model';
import type { ResultRow } from './types';

r3Describe('Snapshot-bound manual summary freshness', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let service: AiSummaryService, owner: AuthUserExtended;
  let board: { id: string; columns: string[] },
    card: string,
    generation: string;
  const make = (enabled = false) =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, new SqlClock()),
      f.sessions,
      enabled
        ? testConfig({
            ai: {
              summary: {
                ...syntheticAiSummary(),
                quotas: { systemDailyLimit: 2 },
              },
            },
          })
        : testConfig(),
    );
  const row = async () =>
    (
      await f.observer.query<ResultRow>(
        'SELECT * FROM board_ai_summaries WHERE board_id=$1',
        [board.id],
      )
    ).rows[0];
  const state = async () =>
    (
      await f.observer.query<{ value: unknown }>(
        `SELECT jsonb_build_object(
    'saved',(SELECT to_jsonb(s) FROM board_ai_summaries s WHERE board_id=$1),
    'board',(SELECT to_jsonb(b) FROM boards b WHERE id=$1),
    'receipts',(SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]') FROM board_command_receipts r WHERE scope=$1::text),
    'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(j)),'[]') FROM ai_summary_jobs j WHERE board_id=$1),
    'quota',(SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') FROM ai_summary_daily_quota q WHERE user_id=$2)) AS value`,
        [board.id, owner.sub],
      )
    ).rows[0].value;
  async function intent() {
    const source = await service.source(owner, board.id);
    return {
      ...commandIntent(),
      expectedLifecycleGeneration: source.lifecycleGeneration,
      generationId: source.generationId,
      expectedContentRevision: source.contentRevision,
      expectedSourceDigest: source.currentSourceDigest!,
    };
  }
  const confirm = async () =>
    service.confirmFreshness(owner, board.id, {
      ...(await intent()),
      confirmed: true,
    });
  const edit = async (sourceText = 'Manual text') => {
    const source = await service.source(owner, board.id);
    return service.editResult(owner, board.id, {
      ...(await intent()),
      sourceText,
      sourceFormat: source.sourceFormat,
    });
  };
  const revert = async () => {
    const source = await service.source(owner, board.id);
    return service.revertResult(owner, board.id, {
      ...commandIntent(),
      generationId: source.generationId,
      expectedContentRevision: source.contentRevision,
      expectedLifecycleGeneration: source.lifecycleGeneration,
      confirmed: true,
    });
  };
  const enqueue = async () => {
    const c = commandIntent(),
      p = await service.preview(owner, board.id, c);
    return service.enqueue(owner, board.id, {
      ...c,
      previewToken: p.previewToken,
      confirmed: true,
    });
  };
  async function assertSharedState(expected: 'complete' | 'stale') {
    expect((await service.read(owner, board.id)).savedResult?.state).toBe(
      expected,
    );
    expect(
      await f.sessions.read(owner, async (db) => {
        await service.repo.board(db, board.id);
        return readSavedSummary(db, board.id);
      }),
    ).toEqual({ state: expected });
    const listed = await f.sessions.read(owner, (db) =>
      f.service.getBoardsByUser(owner, '1', '1', db, 'all', {
        view: 'all',
        aiSummary: 'any',
      }),
    );
    const item = listed.columns
      .flatMap((column) => column.boards)
      .find((item) => item?.id === board.id);
    expect(item?.aiSummary?.savedResultState).toBe(expected);
    const exports = new ExportRepository(f.pool, f.sessions, f.service);
    expect(
      (await exports.status(board.id, owner, new AbortController().signal))
        .aiSummary,
    ).toEqual({
      savedResultState: expected,
      included: expected === 'complete',
    });
    const report = await exports.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown' }),
      new AbortController().signal,
    );
    expect(!!report.report.aiSummary).toBe(expected === 'complete');
  }
  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  afterAll(async () => {
    await f?.close();
  });
  beforeEach(async () => {
    owner = await f.user('google');
    board = await f.board(owner, 'closed');
    service = make();
    generation = randomUUID();
    card = (
      await f.cards.createCard(owner, board.columns[0], 'Original board text')
    ).id;
    const db = await f.pool.connect();
    try {
      const context = await captureContext(db, board.id);
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
        VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v6','limited-markdown-v1','## Original result',clock_timestamp(),'synthetic','synthetic')`,
        [board.id, generation, context.digest],
      );
      await db.query(
        "UPDATE column_cards SET text='Changed since generation' WHERE id=$1",
        [card],
      );
    } finally {
      db.release();
    }
    f.events.length = 0;
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['created', 'brainstorm', 'voting', 'discussion', 'closed'] as const)(
    'certifies on %s with AI off/missing keys without queue, quota, profile or maintenance',
    async (phase) => {
      await f.pool.query('UPDATE boards SET phase=$2 WHERE id=$1', [
        board.id,
        phase,
      ]);
      const before = await row(),
        input = { ...(await intent()), confirmed: true };
      const maintenance = jest
        .spyOn(service, 'reconcile')
        .mockRejectedValue(Error('forbidden maintenance'));
      const quota = jest
        .spyOn(service.quota, 'inspect')
        .mockRejectedValue(Error('forbidden quota'));
      const profile = jest
        .spyOn(service.repo, 'profile')
        .mockRejectedValue(Error('forbidden profile'));
      expect(
        await service.confirmFreshness(owner, board.id, input),
      ).toMatchObject({
        operation: 'ai:confirm_result_freshness',
        status: 'applied',
        receipt: { contentRevision: '2' },
      });
      const after = await row();
      expect(after).toMatchObject({
        source_digest: before.source_digest,
        text: before.text,
        confirmed_source_digest: input.expectedSourceDigest,
        edited_text: null,
        edited_at: null,
        edited_by: null,
      });
      expect(after.generated_at).toEqual(before.generated_at);
      expect(maintenance).not.toHaveBeenCalled();
      expect(quota).not.toHaveBeenCalled();
      expect(profile).not.toHaveBeenCalled();
      expect(f.events).toEqual([]);
    },
  );
  it('same-text Save confirms without an overlay, shares state with list/filter/export, and revert clears confirmation-only state', async () => {
    const before = await row();
    await assertSharedState('stale');
    await edit(before.text);
    expect(await row()).toMatchObject({
      edited_text: null,
      content_revision: '2',
    });
    expect((await service.read(owner, board.id)).capabilities).toMatchObject({
      canRevertResult: true,
      canConfirmFreshness: false,
    });
    await assertSharedState('complete');
    expect(await edit(before.text)).toMatchObject({
      status: 'noop',
      receipt: { contentRevision: '2' },
    });
    await revert();
    expect(await row()).toMatchObject({
      confirmed_source_digest: null,
      edited_text: null,
      source_digest: before.source_digest,
      content_revision: '3',
    });
    await assertSharedState('stale');
  });
  it('Save confirms changed text and later relevant edits re-stale while unrelated board writes keep it current', async () => {
    await edit();
    expect(await row()).toMatchObject({
      edited_text: 'Manual text',
      content_revision: '2',
    });
    await f.pool.query(
      "UPDATE boards SET name='Renamed',commit_revision=commit_revision+1 WHERE id=$1",
      [board.id],
    );
    await assertSharedState('complete');
    await f.pool.query(
      "UPDATE column_cards SET text='A later change' WHERE id=$1",
      [card],
    );
    await assertSharedState('stale');
    await confirm();
    await assertSharedState('complete');
  });
  it.each(['edit', 'confirm'] as const)(
    'rejects unseen board changes for %s without mutations/receipt/events',
    async (op) => {
      const input = await intent();
      await f.pool.query(
        "UPDATE column_cards SET text='Raced board text' WHERE id=$1",
        [card],
      );
      const before = await state();
      await expect(
        op === 'edit'
          ? service.editResult(owner, board.id, {
              ...input,
              sourceText: 'Draft',
              sourceFormat: 'limited_markdown_v1',
            })
          : service.confirmFreshness(owner, board.id, {
              ...input,
              confirmed: true,
            }),
      ).rejects.toThrow('AI_SOURCE_CHANGED');
      expect(await state()).toEqual(before);
      expect(f.events).toEqual([]);
    },
  );
  it('checks the snapshot after an actual board-lock wait', async () => {
    const input = { ...(await intent()), confirmed: true };
    const db = await f.pool.connect();
    let pending: Promise<string>;
    try {
      await db.query('BEGIN');
      await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        board.id,
      ]);
      const pid = (
        await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      pending = service.confirmFreshness(owner, board.id, input).then(
        () => 'accepted',
        (e) => (e as Error).message,
      );
      const until = Date.now() + 5000;
      while (
        !(
          await f.observer.query(
            'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [pid],
          )
        ).rowCount
      ) {
        if (Date.now() > until) throw Error('Expected SQL lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await db.query(
        "UPDATE column_cards SET text='Committed ahead of confirmation' WHERE id=$1",
        [card],
      );
      await db.query('COMMIT');
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
    expect(await pending!).toBe('AI_SOURCE_CHANGED');
    expect(await row()).toMatchObject({
      confirmed_source_digest: null,
      content_revision: '1',
    });
  });
  it('admits one of simultaneous Save/confirm writers and protects the winner with content CAS', async () => {
    const a = await intent(),
      b = await intent();
    const results = await Promise.allSettled([
      service.editResult(owner, board.id, {
        ...a,
        sourceText: 'Winner draft',
        sourceFormat: 'limited_markdown_v1',
      }),
      service.confirmFreshness(owner, board.id, { ...b, confirmed: true }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.find((result) => result.status === 'rejected'),
    ).toMatchObject({ reason: { message: 'AI_RESULT_CHANGED' } });
    expect((await row()).content_revision).toBe('2');
  });
  it.each(['edit', 'confirm'] as const)(
    'rolls back %s binding/content/revision/receipt together on SQL failure',
    async (op) => {
      const input = await intent(),
        before = await state(),
        native = service.repo.bump.bind(
          service.repo,
        ) as typeof service.repo.bump;
      jest
        .spyOn(service.repo, 'bump')
        .mockImplementationOnce(async (...args) => {
          await native(...args);
          throw Error('isolated rollback');
        });
      await expect(
        op === 'edit'
          ? service.editResult(owner, board.id, {
              ...input,
              sourceText: 'Draft',
              sourceFormat: 'limited_markdown_v1',
            })
          : service.confirmFreshness(owner, board.id, {
              ...input,
              confirmed: true,
            }),
      ).rejects.toThrow('isolated rollback');
      expect(await state()).toEqual(before);
      expect(f.events).toEqual([]);
    },
  );
  it('replays a recovered confirmation without rebinding later changes and rejects command-ID reuse', async () => {
    const input = { ...(await intent()), confirmed: true };
    const accepted = await service.confirmFreshness(owner, board.id, input);
    await f.pool.query(
      "UPDATE column_cards SET text='Changed after acceptance' WHERE id=$1",
      [card],
    );
    const before = await state();
    expect(
      await service.confirmFreshness(owner, board.id, input),
    ).toMatchObject({ replayed: true, receipt: accepted.receipt });
    expect(
      await service.lookup(owner, board.id, input.commandId),
    ).toMatchObject({
      operation: 'ai:confirm_result_freshness',
      replayed: true,
      receipt: accepted.receipt,
    });
    await expect(
      service.confirmFreshness(owner, board.id, {
        ...input,
        expectedSourceDigest: 'a'.repeat(64),
      }),
    ).rejects.toThrow('COMMAND_ID_REUSED');
    expect(await state()).toEqual(before);
    await assertSharedState('stale');
  });
  it('does not expose binding metadata or owner actions to a participant', async () => {
    const participant = await f.user('google');
    await f.boards.roleSet(board.id, participant.sub, 'participant', 'public');
    const value = await service.read(participant, board.id);
    expect(value).not.toHaveProperty('currentSourceDigest');
    expect(value).not.toHaveProperty('freshnessConfirmationVersion');
    expect(value.capabilities).toMatchObject({
      canConfirmFreshness: false,
      canRevertResult: false,
    });
    await expect(
      service.confirmFreshness(participant, board.id, {
        ...(await intent()),
        confirmed: true,
      }),
    ).rejects.toThrow('AI_OWNER_REQUIRED');
  });
  it('rejects legacy unbound Save and malformed digest without writes', async () => {
    const input: Partial<Awaited<ReturnType<typeof intent>>> = {
      ...(await intent()),
    };
    delete input.expectedSourceDigest;
    const before = await state();
    expect(() =>
      service.editResult(owner, board.id, {
        ...input,
        sourceText: 'Legacy draft',
        sourceFormat: 'limited_markdown_v1',
      }),
    ).toThrow('AI_SOURCE_CHANGED');
    expect(() =>
      service.confirmFreshness(owner, board.id, {
        ...input,
        expectedSourceDigest: 42,
        confirmed: true,
      }),
    ).toThrow('VALIDATION_ERROR');
    expect(await state()).toEqual(before);
  });
  it('confirms unknown original digest versions using canonical v2 and returns to original stale semantics on revert', async () => {
    await f.pool.query(
      "UPDATE board_ai_summaries SET digest_version='unsupported-original' WHERE board_id=$1",
      [board.id],
    );
    await confirm();
    await assertSharedState('complete');
    await revert();
    await assertSharedState('stale');
    expect((await row()).digest_version).toBe('unsupported-original');
  });
  it('bounds invalid/oversized contexts, keeps reads/revert usable, and cannot silently certify', async () => {
    const input = { ...(await intent()), confirmed: true };
    await confirm();
    await f.pool.query(
      'UPDATE column_cards SET text=repeat($2,2097153) WHERE id=$1',
      [card, 'x'],
    );
    expect(await service.source(owner, board.id)).toMatchObject({
      currentSourceDigest: null,
    });
    expect(
      (await service.read(owner, board.id)).capabilities.canConfirmFreshness,
    ).toBe(false);
    await expect(
      service.confirmFreshness(owner, board.id, {
        ...input,
        expectedContentRevision: '2',
      }),
    ).rejects.toThrow('AI_CONTEXT_TOO_LARGE');
    await revert();
    expect((await row()).confirmed_source_digest).toBeNull();
  });
  it('invalidates an older AI preview after confirmation and clears binding only on successful regeneration', async () => {
    service = make(true);
    const c = commandIntent(),
      p = await service.preview(owner, board.id, c);
    await confirm();
    await expect(
      service.enqueue(owner, board.id, {
        ...c,
        previewToken: p.previewToken,
        confirmed: true,
      }),
    ).rejects.toThrow('AI_CONFIRMATION_CHANGED');
    const bound = (await row()).confirmed_source_digest;
    const accepted = await enqueue();
    await expect(confirm()).rejects.toThrow('AI_GENERATION_ACTIVE');
    await service.cancel(
      owner,
      board.id,
      accepted.receipt.jobId,
      commandIntent(),
    );
    expect((await row()).confirmed_source_digest).toBe(bound);
    await enqueue();
    const w = new AiSummaryWorker(service, {
      preflight: async () => {},
      execute: () =>
        Promise.resolve({ kind: 'permanent', code: 'AI_GENERATION_FAILED' }),
    });
    await w.runOne();
    expect((await row()).confirmed_source_digest).toBe(bound);
    await enqueue();
    await new AiSummaryWorker(service, {
      preflight: async () => {},
      execute: () =>
        Promise.resolve({ kind: 'success', text: '## New generation' }),
    }).runOne();
    expect(await row()).toMatchObject({
      confirmed_source_digest: null,
      edited_text: null,
      content_revision: '1',
      text: '## New generation',
    });
  });
});
