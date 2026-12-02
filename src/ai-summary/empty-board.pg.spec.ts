import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { errorStatus } from '../boards/board-command.types';
import { ExportRepository } from '../boards/export/export.repository';
import { AiSummaryService } from './service';
import { AiSummaryRepository } from './repository';
import { AiSummaryWorker } from './worker-engine';
import { captureContext } from './context';
import { SqlClock } from './clock';
import * as flags from '../development/flags';

r3Describe('Persisted-card prerequisite for new AI generations', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>, service: AiSummaryService;
  let owner: AuthUserExtended, board: { id: string; columns: string[] };
  const make = (enabled = true) =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, new SqlClock()),
      f.sessions,
      enabled
        ? testConfig({ ai: { summary: syntheticAiSummary() } })
        : testConfig(),
    );
  const state = async () =>
    (
      await f.observer.query<{ value: unknown }>(
        `SELECT jsonb_build_object(
    'board',(SELECT to_jsonb(b) FROM boards b WHERE id=$1),
    'summary',(SELECT to_jsonb(s) FROM board_ai_summaries s WHERE board_id=$1),
    'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(j)),'[]') FROM ai_summary_jobs j WHERE board_id=$1),
    'quota',(SELECT COALESCE(jsonb_agg(to_jsonb(q)),'[]') FROM ai_summary_daily_quota q WHERE user_id=$2),
    'receipts',(SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]') FROM board_command_receipts r WHERE scope=$1::text)) AS value`,
        [board.id, owner.sub],
      )
    ).rows[0].value;
  const preview = async () => {
    const command = commandIntent(),
      result = await service.preview(owner, board.id, command);
    return { ...command, previewToken: result.previewToken, confirmed: true };
  };
  async function context() {
    const db = await f.pool.connect();
    try {
      return await captureContext(db, board.id);
    } finally {
      db.release();
    }
  }
  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  afterAll(async () => {
    await f?.close();
  });
  beforeEach(async () => {
    await f.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
    );
    jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
    owner = await f.user('google');
    board = await f.board(owner, 'closed');
    service = make();
    f.events.length = 0;
  });
  afterEach(() => jest.restoreAllMocks());

  it('projects the public409 reason before profile/route/quota checks with no state change', async () => {
    const before = await state();
    const profile = jest
      .spyOn(service.repo, 'profile')
      .mockRejectedValue(Error('profile must not be read'));
    const profiles = jest
      .spyOn(service.profiles, 'list')
      .mockRejectedValue(Error('named profiles must not be read'));
    const route = jest
      .spyOn(service.routes, 'resolve')
      .mockImplementation(() => {
        throw Error('route must not resolve');
      });
    const quota = jest
      .spyOn(service.quota, 'inspect')
      .mockRejectedValue(Error('quota must not be read'));
    expect(await service.read(owner, board.id)).toMatchObject({
      capabilities: { canGenerate: false, unavailableReason: 'AI_EMPTY_BOARD' },
      routeOptions: {
        system: { route: null, errorCode: null },
        profiles: [],
        defaultProfileId: null,
        unavailableReason: 'AI_EMPTY_BOARD',
      },
    });
    expect(errorStatus('AI_EMPTY_BOARD')).toBe(409);
    expect(profile).not.toHaveBeenCalled();
    expect(profiles).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
    expect(quota).not.toHaveBeenCalled();
    expect(await state()).toEqual(before);
  });
  it('rejects preview before profile/route/quota/consent and does not treat titles or other boards as cards', async () => {
    const other = await f.board(owner, 'closed');
    await f.cards.createCard(owner, other.columns[0], 'Other board card');
    const before = await state();
    const profile = jest.spyOn(service.repo, 'profile'),
      route = jest.spyOn(service.routes, 'resolve'),
      quota = jest.spyOn(service.quota, 'inspect'),
      consent = jest.spyOn(service.crypto, 'encryptPreview');
    await expect(
      service.preview(owner, board.id, commandIntent()),
    ).rejects.toThrow('AI_EMPTY_BOARD');
    expect(profile).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
    expect(quota).not.toHaveBeenCalled();
    expect(consent).not.toHaveBeenCalled();
    expect(await state()).toEqual(before);
    expect(f.events).toEqual([]);
  });
  it('rejects zero-column boards too', async () => {
    await f.pool.query('DELETE FROM board_columns WHERE board_id=$1', [
      board.id,
    ]);
    await expect(
      service.preview(owner, board.id, commandIntent()),
    ).rejects.toThrow('AI_EMPTY_BOARD');
  });
  it.each(['', '  ', 'One idea'])(
    'permits a persisted card with text %p and freezes it without truncation',
    async (text) => {
      const card = await f.cards.createCard(owner, board.columns[0], text);
      expect(
        (await service.read(owner, board.id)).capabilities.canGenerate,
      ).toBe(true);
      const accepted = await service.enqueue(owner, board.id, await preview());
      const job = (
        await f.observer.query<{ input_snapshot: string }>(
          'SELECT input_snapshot FROM ai_summary_jobs WHERE id=$1',
          [accepted.receipt.jobId],
        )
      ).rows[0];
      expect((JSON.parse(job.input_snapshot) as unknown[])[2]).toEqual([
        expect.arrayContaining([card.id, text]),
      ]);
      expect(
        (
          await f.observer.query(
            'SELECT state FROM ai_summary_daily_quota WHERE job_id=$1',
            [accepted.receipt.jobId],
          )
        ).rows,
      ).toEqual([{ state: 'reserved' }]);
    },
  );
  it('rechecks after preview before profile/route/consent/freeze/quota reservation', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'Last card'),
      input = await preview();
    await f.cards.deleteCard(board.id, card.id);
    const before = await state(),
      profile = jest.spyOn(service.repo, 'profile'),
      route = jest.spyOn(service.routes, 'resolve'),
      quota = jest.spyOn(service.quota, 'reserve'),
      consent = jest.spyOn(service.crypto, 'decryptPreview'),
      freeze = jest.spyOn(service.crypto, 'seal');
    await expect(service.enqueue(owner, board.id, input)).rejects.toThrow(
      'AI_EMPTY_BOARD',
    );
    expect(profile).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
    expect(quota).not.toHaveBeenCalled();
    expect(consent).not.toHaveBeenCalled();
    expect(freeze).not.toHaveBeenCalled();
    expect(await state()).toEqual(before);
    expect(f.events).toEqual([]);
  });
  it('rejects deletion committed while enqueue waits for the board lock (isolated direct SQL fixture)', async () => {
    const card = await f.cards.createCard(owner, board.columns[0], 'Last card'),
      input = await preview();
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
      pending = service.enqueue(owner, board.id, input).then(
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
        if (Date.now() > until) throw Error('Expected board-lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      // Closed-phase public deletion is forbidden; this tests SQL serialization only.
      await db.query('DELETE FROM column_cards WHERE id=$1', [card.id]);
      await db.query('COMMIT');
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
    const before = await state();
    expect(await pending!).toBe('AI_EMPTY_BOARD');
    expect(await state()).toEqual(before);
    expect(
      (
        await f.observer.query(
          'SELECT id FROM ai_summary_jobs WHERE board_id=$1',
          [board.id],
        )
      ).rowCount,
    ).toBe(0);
    expect(f.events).toEqual([]);
  });
  it('retains permission/phase/AI-off precedence', async () => {
    const other = await f.user('google');
    await f.boards.roleSet(board.id, other.sub, 'participant', 'public');
    await expect(
      service.preview(other, board.id, commandIntent()),
    ).rejects.toThrow('AI_OWNER_REQUIRED');
    await f.pool.query("UPDATE boards SET phase='discussion' WHERE id=$1", [
      board.id,
    ]);
    await expect(
      service.preview(owner, board.id, commandIntent()),
    ).rejects.toThrow('AI_NOT_CLOSED');
    await f.pool.query("UPDATE boards SET phase='closed' WHERE id=$1", [
      board.id,
    ]);
    await expect(
      make(false).preview(owner, board.id, commandIntent()),
    ).rejects.toThrow('AI_DISABLED');
  });
  it('keeps accepted replay and pre-existing queued empty snapshots operational without worker changes', async () => {
    const card = await f.cards.createCard(
        owner,
        board.columns[0],
        'Legacy seed',
      ),
      input = await preview(),
      accepted = await service.enqueue(owner, board.id, input);
    await f.cards.deleteCard(board.id, card.id);
    const empty = await context();
    // Emulate a valid empty snapshot accepted before this feature, preserving route identity.
    await f.pool.query(
      'UPDATE ai_summary_jobs SET input_snapshot=$2,input_digest=$3 WHERE id=$1',
      [accepted.receipt.jobId, empty.input, empty.digest],
    );
    expect(await service.enqueue(owner, board.id, input)).toMatchObject({
      replayed: true,
      receipt: accepted.receipt,
    });
    expect(await service.read(owner, board.id)).toMatchObject({
      capabilities: { unavailableReason: 'AI_GENERATION_ACTIVE' },
    });
    let sends = 0;
    await new AiSummaryWorker(service, {
      preflight: async () => {},
      execute: (permit) => {
        sends++;
        expect(permit.input).toBe(empty.input);
        return Promise.resolve({
          kind: 'success',
          text: 'Legacy empty summary',
        });
      },
    }).runOne();
    expect(sends).toBe(1);
    expect(await service.read(owner, board.id)).toMatchObject({
      capabilities: { unavailableReason: 'AI_EMPTY_BOARD' },
      savedResult: { state: 'complete', text: 'Legacy empty summary' },
    });
  });
  it('keeps saved empty summaries readable/editable/confirmable/revertible/exportable/deletable', async () => {
    const generation = randomUUID(),
      empty = await context();
    await f.pool.query(
      `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
      VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v6','limited-markdown-v1','## Saved empty result',clock_timestamp(),'synthetic','synthetic')`,
      [board.id, generation, empty.digest],
    );
    const source = await service.source(owner, board.id);
    const edit = await service.editResult(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: source.lifecycleGeneration,
      generationId: generation,
      expectedContentRevision: source.contentRevision,
      expectedSourceDigest: source.currentSourceDigest,
      sourceText: 'Manual empty-board text',
      sourceFormat: 'plain_text',
    });
    await f.pool.query(
      "UPDATE board_ai_summaries SET confirmed_source_digest=repeat('f',64) WHERE board_id=$1",
      [board.id],
    );
    await service.confirmFreshness(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: source.lifecycleGeneration,
      generationId: generation,
      expectedContentRevision: edit.receipt.contentRevision,
      expectedSourceDigest: empty.digest,
      confirmed: true,
    });
    const current = await service.source(owner, board.id);
    const reverted = await service.revertResult(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: current.lifecycleGeneration,
      generationId: generation,
      expectedContentRevision: current.contentRevision,
      confirmed: true,
    });
    const exports = new ExportRepository(f.pool, f.sessions, f.service);
    expect(
      (await exports.status(board.id, owner, new AbortController().signal))
        .aiSummary.included,
    ).toBe(true);
    await service.deleteResult(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: current.lifecycleGeneration,
      generationId: generation,
      expectedContentRevision: reverted.receipt.contentRevision,
      confirmed: true,
    });
    expect((await service.read(owner, board.id)).savedResult).toBeNull();
  });
});
