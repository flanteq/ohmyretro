import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { AiSummaryService } from './service';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import { captureContext } from './context';
import { AiSummaryWorker } from './worker-engine';
import type { ResultRow } from './types';

r3Describe('Saved source overlays and original-generation integrity', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    service: AiSummaryService,
    owner: AuthUserExtended,
    board: { id: string; columns: string[] },
    generationId: string;
  const config = () =>
    testConfig({
      ai: {
        summary: { ...syntheticAiSummary(), quotas: { systemDailyLimit: 2 } },
      },
    });
  const create = (enabled = true) =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, new SqlClock()),
      f.sessions,
      enabled ? config() : testConfig(),
    );
  const source = () => service.source(owner, board.id);
  const raw = async () =>
    (
      await f.observer.query<ResultRow>(
        'SELECT * FROM board_ai_summaries WHERE board_id=$1',
        [board.id],
      )
    ).rows[0];
  let initialSourceDigest: string;
  const edit = (text: string, revision = '1') => ({
    ...commandIntent(),
    expectedLifecycleGeneration: '0',
    generationId,
    expectedContentRevision: revision,
    sourceText: text,
    sourceFormat: 'plain_text',
    expectedSourceDigest: initialSourceDigest,
  });
  const enqueue = async () => {
    const c = commandIntent(),
      p = await service.preview(owner, board.id, c);
    return service.enqueue(owner, board.id, {
      ...c,
      previewToken: p.previewToken,
      confirmed: true,
    });
  };
  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  afterAll(async () => {
    await f?.close();
  });
  beforeEach(async () => {
    owner = await f.user('google');
    board = await nonemptyAiBoard(f, owner, 'closed');
    service = create();
    generationId = randomUUID();
    const db = await f.pool.connect();
    try {
      const context = await captureContext(db, board.id);
      initialSourceDigest = context.digest;
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model) VALUES($1,$2,$3,'cards-counts-v2','summary-sections-v1','text-sections-v1',$4,clock_timestamp(),'synthetic','model')`,
        [
          board.id,
          generationId,
          context.digest,
          '## literal\r\n\r\n**not bold** &copy;',
        ],
      );
    } finally {
      db.release();
    }
  });
  afterEach(() => jest.restoreAllMocks());
  it('retains exact legacy source, edits with AI OFF and reverts without maintenance', async () => {
    service = create(false);
    const original = await raw();
    const reconcile = jest
      .spyOn(service, 'reconcile')
      .mockRejectedValue(Error('forbidden maintenance'));
    const quota = jest
      .spyOn(service.quota, 'inspect')
      .mockRejectedValue(Error('forbidden quota'));
    expect((await source()).sourceText).toBe(original.text);
    const saved = await service.editResult(
      owner,
      board.id,
      edit('manually edited'),
    );
    expect(saved.receipt.contentRevision).toBe('2');
    const current = await raw();
    expect(current.text).toBe(original.text);
    expect(current.generated_at).toEqual(original.generated_at);
    expect(current.source_digest).toBe(original.source_digest);
    expect((await source()).sourceText).toBe('manually edited');
    await service.revertResult(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: '0',
      generationId,
      expectedContentRevision: '2',
      confirmed: true,
    });
    expect((await source()).sourceText).toBe(original.text);
    expect((await raw()).edited_text).toBeNull();
    expect(reconcile).not.toHaveBeenCalled();
    expect(quota).not.toHaveBeenCalled();
  });
  it('admits one concurrent CAS writer and never reapplies a recovered old edit', async () => {
    const a = edit('one'),
      b = edit('two');
    const results = await Promise.allSettled([
      service.editResult(owner, board.id, a),
      service.editResult(owner, board.id, b),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { message: 'AI_RESULT_CHANGED' },
    });
    const accepted = results[0].status === 'fulfilled' ? a : b;
    await expect(
      service.deleteResult(owner, board.id, {
        ...commandIntent(),
        generationId,
        confirmed: true,
      }),
    ).rejects.toThrow('AI_RESULT_CHANGED');
    await service.revertResult(owner, board.id, {
      ...commandIntent(),
      expectedLifecycleGeneration: '0',
      generationId,
      expectedContentRevision: '2',
      confirmed: true,
    });
    const replay = await service.editResult(owner, board.id, accepted);
    expect(replay.replayed).toBe(true);
    expect(replay.receipt.contentRevision).toBe('2');
    expect((await raw()).content_revision).toBe('3');
    expect((await raw()).edited_text).toBeNull();
    expect(
      await service.lookup(owner, board.id, accepted.commandId),
    ).toMatchObject({ replayed: true, receipt: { contentRevision: '2' } });
  });
  it('fences old regeneration confirmation and resets overlay only on successful replacement', async () => {
    const command = commandIntent(),
      preview = await service.preview(owner, board.id, command);
    await service.editResult(
      owner,
      board.id,
      edit('edited before regeneration'),
    );
    await expect(
      service.enqueue(owner, board.id, {
        ...command,
        previewToken: preview.previewToken,
        confirmed: true,
      }),
    ).rejects.toThrow('AI_CONFIRMATION_CHANGED');
    await enqueue();
    await expect(
      service.editResult(owner, board.id, edit('too late', '2')),
    ).rejects.toThrow('AI_GENERATION_ACTIVE');
    const w = new AiSummaryWorker(service, {
      preflight: async () => {},
      execute: () => Promise.resolve({ kind: 'success', text: 'unused' }),
    });
    const prepared = await w.prepare(),
      permit = await w.intent(prepared!);
    await w.finish(permit!, {
      kind: 'permanent',
      code: 'AI_GENERATION_FAILED',
    });
    expect((await raw()).edited_text).toBe('edited before regeneration');
    await enqueue();
    const second = await w.prepare(),
      success = await w.intent(second!);
    await w.finish(success!, { kind: 'success', text: '## New original' });
    const result = await raw();
    expect(result.text).toBe('## New original');
    expect(result.edited_text).toBeNull();
    expect(result.content_revision).toBe('1');
    expect(result.generation_id).not.toBe(generationId);
  });
  it('rolls back overlay, board revision and receipt together after a SQL-side failure', async () => {
    const before = await raw(),
      revision = (
        await f.observer.query<{
          commit_revision: string;
          last_activity_at: Date;
        }>('SELECT commit_revision,last_activity_at FROM boards WHERE id=$1', [
          board.id,
        ])
      ).rows[0],
      command = edit('must rollback');
    const native = service.repo.bump.bind(
      service.repo,
    ) as typeof service.repo.bump;
    jest.spyOn(service.repo, 'bump').mockImplementationOnce(async (...args) => {
      await native(...args);
      throw Error('isolated injected rollback');
    });
    await expect(service.editResult(owner, board.id, command)).rejects.toThrow(
      'isolated injected rollback',
    );
    expect(await raw()).toEqual(before);
    expect(
      (
        await f.observer.query<{
          commit_revision: string;
          last_activity_at: Date;
        }>('SELECT commit_revision,last_activity_at FROM boards WHERE id=$1', [
          board.id,
        ])
      ).rows[0],
    ).toEqual(revision);
    expect(
      (
        await f.observer.query(
          'SELECT 1 FROM board_command_receipts WHERE command_id=$1',
          [command.commandId],
        )
      ).rowCount,
    ).toBe(0);
  });
});
