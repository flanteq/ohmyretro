import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { randomUUID } from 'node:crypto';
import {
  commandIntent,
  gate,
  r3Describe,
  r3Fixture,
} from '../../test/r3-fixture';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { ExportRepository } from '../boards/export/export.repository';
import { exportOptions } from '../boards/export/export.types';
import { renderMarkdown } from '../boards/export/report-render';
import { captureContext } from './context';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../app.module';
import { configureApplication } from '../bootstrap';
import { DbService } from '../db/db.service';
import { registeredToken } from '../../test/auth-fixture';

r3Describe('Independent saved source CAS and writer ordering', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let service: AiSummaryService, owner: AuthUserExtended;
  let board: { id: string; columns: string[] }, generation: string;
  const original = '## Original\r\n\r\n**untouched** &copy;  \r\n';
  const config = () =>
    testConfig({
      ai: {
        summary: { ...syntheticAiSummary(), quotas: { systemDailyLimit: 2 } },
      },
    });
  const makeService = (enabled = true) =>
    new AiSummaryService(
      new AiSummaryRepository(f.pool, new SqlClock()),
      f.sessions,
      enabled ? config() : testConfig(),
    );
  let initialSourceDigest: string;
  const edit = (sourceText = 'Owner draft', revision = '1') => ({
    ...commandIntent(),
    expectedLifecycleGeneration: '0',
    generationId: generation,
    expectedContentRevision: revision,
    sourceText,
    sourceFormat: 'plain_text',
    expectedSourceDigest: initialSourceDigest,
  });
  const revert = (revision: string) => ({
    ...commandIntent(),
    expectedLifecycleGeneration: '0',
    generationId: generation,
    expectedContentRevision: revision,
    confirmed: true,
  });
  const row = async () =>
    (
      await f.observer.query<{ value: Record<string, unknown> }>(
        'SELECT to_jsonb(s) AS value FROM board_ai_summaries s WHERE board_id=$1',
        [board.id],
      )
    ).rows[0]?.value;
  const state = async () =>
    (
      await f.observer.query<{
        value: {
          board: Record<string, unknown>;
          saved: unknown;
          receipts: unknown;
          jobs: unknown;
          quota: unknown;
        };
      }>(
        `SELECT jsonb_build_object(
    'board',(SELECT to_jsonb(b) FROM boards b WHERE id=$1),
    'saved',(SELECT to_jsonb(s) FROM board_ai_summaries s WHERE board_id=$1),
    'receipts',(SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY command_id),'[]') FROM board_command_receipts r),
    'jobs',(SELECT COALESCE(jsonb_agg(to_jsonb(j) ORDER BY id),'[]') FROM ai_summary_jobs j),
    'quota',(SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY user_id,local_date),'[]') FROM ai_summary_daily_quota q)) AS value`,
        [board.id],
      )
    ).rows[0].value;
  async function queued() {
    const command = { ...commandIntent(), expectedLifecycleGeneration: '0' };
    const preview = await service.preview(owner, board.id, command);
    return service.enqueue(owner, board.id, {
      ...command,
      previewToken: preview.previewToken,
      confirmed: true,
    });
  }
  async function blockingSave(input: ReturnType<typeof edit>) {
    const entered = gate(),
      proceed = gate();
    const native = service.repo.bump.bind(
      service.repo,
    ) as typeof service.repo.bump;
    jest.spyOn(service.repo, 'bump').mockImplementationOnce(async (...args) => {
      const result = await native(...args);
      entered.release();
      await proceed.wait;
      return result;
    });
    const pending = service.editResult(owner, board.id, input);
    await entered.wait;
    return { pending, release: proceed.release };
  }
  async function waitForBlock() {
    const deadline = Date.now() + 5000;
    while (
      !(
        await f.observer.query(
          'SELECT 1 FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid))>0 AND datname=current_database()',
        )
      ).rowCount
    ) {
      if (Date.now() > deadline) throw new Error('Expected real PG lock wait');
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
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
    service = makeService();
    generation = randomUUID();
    const db = await f.pool.connect();
    try {
      const context = await captureContext(db, board.id);
      initialSourceDigest = context.digest;
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
        VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v5','limited-markdown-v1',$4,clock_timestamp(),'synthetic','synthetic')`,
        [board.id, generation, context.digest, original],
      );
    } finally {
      db.release();
    }
    f.events.length = 0;
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await f?.close();
  });

  it('reads exact raw and preserves original, digest, activity, queue and quota with AI off', async () => {
    service = makeService(false);
    const before = await state();
    const spies = [
      jest
        .spyOn(service, 'reconcile')
        .mockRejectedValue(new Error('No maintenance')),
      jest
        .spyOn(service.quota, 'inspect')
        .mockRejectedValue(new Error('No quota')),
      jest
        .spyOn(service.repo, 'profile')
        .mockRejectedValue(new Error('No profile')),
    ];
    expect(await service.source(owner, board.id)).toMatchObject({
      sourceText: original,
      sourceFormat: 'limited_markdown_v1',
      contentRevision: '1',
      edited: false,
    });
    const noop = await service.editResult(owner, board.id, {
      ...edit(original),
      sourceFormat: 'limited_markdown_v1',
    });
    expect(noop.status).toBe('noop');
    expect(await row()).toEqual(before.saved);
    const saved = await service.editResult(owner, board.id, edit());
    expect(saved).toMatchObject({
      status: 'applied',
      receipt: { generationId: generation, contentRevision: '2' },
    });
    expect(await row()).toMatchObject({
      text: original,
      result_schema_version: 'limited-markdown-v1',
      edited_text: 'Owner draft',
      content_revision: 2,
    });
    const after = await state();
    expect(after.board.last_activity_at).toEqual(before.board.last_activity_at);
    expect(after.jobs).toEqual(before.jobs);
    expect(after.quota).toEqual(before.quota);
    expect((after.saved as Record<string, unknown>).source_digest).toEqual(
      (before.saved as Record<string, unknown>).source_digest,
    );
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(f.events).toEqual([]);
    expect(
      await service.revertResult(owner, board.id, revert('2')),
    ).toMatchObject({ status: 'applied', receipt: { contentRevision: '3' } });
    expect(await service.source(owner, board.id)).toMatchObject({
      sourceText: original,
      edited: false,
      contentRevision: '3',
    });
    expect(
      await service.revertResult(owner, board.id, revert('3')),
    ).toMatchObject({ status: 'noop' });
  });

  it.each(['moderator', 'participant', 'readonly'] as const)(
    'denies %s editable source/save/revert',
    async (role) => {
      const actor = await f.user('google');
      await f.boards.roleSet(board.id, actor.sub, role, 'public');
      const before = await state();
      for (const operation of [
        () => service.source(actor, board.id),
        () => service.editResult(actor, board.id, edit()),
        () => service.revertResult(actor, board.id, revert('1')),
      ])
        await expect(operation()).rejects.toThrow('AI_OWNER_REQUIRED');
      expect(await state()).toEqual(before);
    },
  );

  it('serializes two editors in real PG and refuses the stale CAS without losing the winner', async () => {
    const first = await blockingSave(edit('Winner'));
    const loser = service.editResult(owner, board.id, edit('Loser')).then(
      () => 'unexpected success',
      (error: Error) => error.message,
    );
    try {
      await waitForBlock();
    } finally {
      first.release();
    }
    await expect(first.pending).resolves.toMatchObject({ status: 'applied' });
    expect(await loser).toBe('AI_RESULT_CHANGED');
    expect(await service.source(owner, board.id)).toMatchObject({
      sourceText: 'Winner',
      contentRevision: '2',
    });
  });

  it('checks fresh owner rights after a real board-lock wait', async () => {
    const db = await f.pool.connect();
    await db.query('BEGIN');
    await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [board.id]);
    const pending = service.editResult(owner, board.id, edit()).then(
      () => 'unexpected success',
      (error: Error) => error.message,
    );
    try {
      await waitForBlock();
      await db.query(
        "UPDATE board_members SET role='participant' WHERE board_id=$1 AND user_id=$2",
        [board.id, owner.sub],
      );
      await db.query('COMMIT');
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
    expect(await pending).toBe('AI_OWNER_REQUIRED');
    expect(await row()).toMatchObject({
      edited_text: null,
      content_revision: 1,
    });
  });

  it('confirms freshness on save and restores original stale state on revert on a reopened board', async () => {
    await f.pool.query(
      "UPDATE board_ai_summaries SET source_digest=repeat('f',64) WHERE board_id=$1",
      [board.id],
    );
    await f.pool.query("UPDATE boards SET phase='discussion' WHERE id=$1", [
      board.id,
    ]);
    await expect(
      service.editResult(owner, board.id, edit()),
    ).resolves.toMatchObject({ status: 'applied' });
    expect(await service.read(owner, board.id)).toMatchObject({
      savedResult: { state: 'complete', edited: true },
    });
    await service.revertResult(owner, board.id, revert('2'));
    expect(await service.read(owner, board.id)).toMatchObject({
      savedResult: { state: 'stale', edited: false },
    });
  });

  it('enforces the native HTTP source/mutation boundary and returns exact source with no-store', async () => {
    const module = await Test.createTestingModule({
      imports: [AppModule.register(config())],
    })
      .overrideProvider('PG_POOL')
      .useValue(f.pool)
      .overrideProvider(DbService)
      .useValue({ ready: () => Promise.resolve(true) })
      .compile();
    const app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    try {
      configureApplication(app, config());
      await app.listen(0, '127.0.0.1');
      const path = `${await app.getUrl()}/api/boards/${board.id}/ai-summary/result`;
      const headers = (actor = owner) => ({
        Origin: 'http://localhost:3000',
        Cookie: `token=${registeredToken(actor)}`,
        'X-Session-Id': actor.session!.id,
        'Content-Type': 'application/json',
      });
      const response = await fetch(`${path}/source`, { headers: headers() });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect(await response.json()).toMatchObject({
        sourceText: original,
        contentRevision: '1',
      });
      const moderator = await f.user('google');
      await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
      expect(
        (await fetch(`${path}/source`, { headers: headers(moderator) })).status,
      ).toBe(403);
      const command = edit('Native HTTP overlay');
      const saved = await fetch(`${path}/edit`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(command),
      });
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({
        status: 'applied',
        receipt: { contentRevision: '2' },
      });
      const wrongShape = await fetch(`${path}/edit`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          ...edit('x', '2'),
          html: '<b>not accepted</b>',
        }),
      });
      expect(wrongShape.status).toBe(400);
      const before = await state();
      const denied = await fetch(`${path}/revert`, {
        method: 'POST',
        headers: headers(moderator),
        body: JSON.stringify(revert('2')),
      });
      expect(denied.status).toBe(403);
      expect(await state()).toEqual(before);
      await f.cards.createCard(
        owner,
        board.columns[0],
        'Changed after editor read',
      );
      const seen = await fetch(`${path}/source`, { headers: headers() });
      const binding = (await seen.json()) as {
        generationId: string;
        contentRevision: string;
        lifecycleGeneration: string;
        currentSourceDigest: string;
        freshnessConfirmationVersion: number;
      };
      expect(binding.freshnessConfirmationVersion).toBe(1);
      expect(binding.currentSourceDigest).toMatch(/^[0-9a-f]{64}$/);
      const certification = {
        ...commandIntent(),
        generationId: binding.generationId,
        expectedContentRevision: binding.contentRevision,
        expectedLifecycleGeneration: binding.lifecycleGeneration,
        expectedSourceDigest: binding.currentSourceDigest,
        confirmed: true,
      };
      const raced = await fetch(`${path}/confirm-freshness`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          ...certification,
          expectedSourceDigest: initialSourceDigest,
        }),
      });
      expect(raced.status).toBe(409);
      expect(await raced.json()).toMatchObject({
        code: 'AI_SOURCE_CHANGED',
        commandId: certification.commandId,
      });
      const confirmed = await fetch(`${path}/confirm-freshness`, {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify(certification),
      });
      expect(confirmed.status).toBe(200);
      expect(confirmed.headers.get('cache-control')).toBe('private, no-store');
      const receipt = (await confirmed.json()) as { receipt: unknown };
      expect(receipt).toMatchObject({
        operation: 'ai:confirm_result_freshness',
        status: 'applied',
        receipt: { contentRevision: '3' },
      });
      const recovered = await fetch(
        `${path.replace(/\/result$/, '/commands')}/${certification.commandId}`,
        { headers: headers() },
      );
      expect(recovered.status).toBe(200);
      expect(await recovered.json()).toMatchObject({
        operation: 'ai:confirm_result_freshness',
        replayed: true,
        receipt: receipt.receipt,
      });
    } finally {
      await app.close();
    }
  });

  it('allows unrelated board revision changes but rejects stale revert and legacy delete of overlay', async () => {
    await f.pool.query(
      'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1',
      [board.id],
    );
    await service.editResult(owner, board.id, edit());
    const before = await state();
    await expect(
      service.revertResult(owner, board.id, revert('1')),
    ).rejects.toThrow('AI_RESULT_CHANGED');
    await expect(
      service.deleteResult(owner, board.id, {
        ...commandIntent(),
        generationId: generation,
        confirmed: true,
      }),
    ).rejects.toThrow('AI_RESULT_CHANGED');
    expect(await state()).toEqual(before);
    await expect(
      service.deleteResult(owner, board.id, {
        ...commandIntent(),
        generationId: generation,
        expectedContentRevision: '2',
        confirmed: true,
      }),
    ).resolves.toMatchObject({ status: 'applied' });
    expect(await row()).toBeUndefined();
  });

  it('rolls back an already-written overlay, receipt and board revision on failure without an event', async () => {
    const before = await state(),
      native = service.repo.bump.bind(service.repo) as typeof service.repo.bump;
    jest.spyOn(service.repo, 'bump').mockImplementationOnce(async (...args) => {
      await native(...args);
      throw new Error('QA failure after mutation');
    });
    await expect(service.editResult(owner, board.id, edit())).rejects.toThrow(
      'QA failure after mutation',
    );
    expect(await state()).toEqual(before);
    expect(f.events).toEqual([]);
  });

  it('freezes receipt history across later edit and active job, rejects changed reuse and revoked owner', async () => {
    const command = edit('First'),
      first = await service.editResult(owner, board.id, command);
    await service.editResult(owner, board.id, edit('Second', '2'));
    await queued();
    const before = await state();
    expect(await service.editResult(owner, board.id, command)).toMatchObject({
      replayed: true,
      receipt: first.receipt,
    });
    expect(
      await service.lookup(owner, board.id, command.commandId),
    ).toMatchObject({ replayed: true, receipt: first.receipt });
    await expect(
      service.editResult(owner, board.id, {
        ...command,
        sourceText: 'Changed',
      }),
    ).rejects.toThrow('COMMAND_ID_REUSED');
    expect(await state()).toEqual(before);
    await f.pool.query(
      "UPDATE board_members SET role='participant' WHERE board_id=$1 AND user_id=$2",
      [board.id, owner.sub],
    );
    await expect(service.editResult(owner, board.id, command)).rejects.toThrow(
      'AI_OWNER_REQUIRED',
    );
  });

  it('rejects new maintenance while an overdue job exists without expiring/refunding it', async () => {
    await queued();
    await f.pool.query(
      "UPDATE ai_summary_jobs SET created_at=created_at-interval '25 hours',deadline_at=deadline_at-interval '25 hours' WHERE board_id=$1",
      [board.id],
    );
    const before = await state();
    await expect(service.editResult(owner, board.id, edit())).rejects.toThrow(
      'AI_GENERATION_ACTIVE',
    );
    await expect(
      service.revertResult(owner, board.id, revert('1')),
    ).rejects.toThrow('AI_GENERATION_ACTIVE');
    expect(await service.source(owner, board.id)).toMatchObject({
      sourceText: original,
    });
    expect(await state()).toEqual(before);
  });

  it('invalidates regeneration preview on changed result identity', async () => {
    const command = { ...commandIntent(), expectedLifecycleGeneration: '0' };
    const preview = await service.preview(owner, board.id, command);
    await service.editResult(owner, board.id, edit());
    const before = await state();
    await expect(
      service.enqueue(owner, board.id, {
        ...command,
        previewToken: preview.previewToken,
        confirmed: true,
      }),
    ).rejects.toThrow('AI_CONFIRMATION_CHANGED');
    expect(await state()).toEqual(before);
  });

  it('preserves edited result on failed generation and atomically resets it on success', async () => {
    const command = edit('Saved overlay');
    const accepted = await service.editResult(owner, board.id, command);
    await queued();
    const worker = new AiSummaryWorker(service, {
      preflight: () => Promise.resolve(),
      execute: () => Promise.resolve({ kind: 'success', text: 'Unused' }),
    });
    const prepared = await worker.prepare();
    expect(prepared).not.toBeNull();
    const permit = await worker.intent(prepared!);
    expect(permit).not.toBeNull();
    const before = await row();
    await worker.finish(permit!, {
      kind: 'permanent',
      code: 'AI_GENERATION_FAILED',
    });
    expect(await row()).toEqual(before);
    await queued();
    const prepared2 = await worker.prepare(),
      permit2 = await worker.intent(prepared2!);
    expect(
      await worker.finish(permit2!, {
        kind: 'success',
        text: '## New original',
      }),
    ).toBe(true);
    expect(await row()).toMatchObject({
      text: '## New original',
      edited_text: null,
      edited_at: null,
      edited_by: null,
      content_revision: 1,
    });
    const fresh = await row();
    expect(await service.editResult(owner, board.id, command)).toMatchObject({
      replayed: true,
      receipt: accepted.receipt,
    });
    expect(await row()).toEqual(fresh);
  });

  it('exports effective source and refuses old bytes after a concurrent edit', async () => {
    const exports = new ExportRepository(f.pool, f.sessions, f.service),
      signal = new AbortController().signal;
    const frozen = await exports.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown', locale: 'en' }),
      signal,
    );
    await service.editResult(owner, board.id, edit('Current exported overlay'));
    const send = jest.fn();
    await expect(
      exports.handoff(board.id, owner, frozen, signal, send),
    ).rejects.toThrow('EXPORT_STATE_CHANGED');
    expect(send).not.toHaveBeenCalled();
    const current = await exports.capture(
      board.id,
      owner,
      exportOptions({ format: 'markdown', locale: 'en' }),
      signal,
    );
    const rendered = renderMarkdown(
      current.report,
      exportOptions({ format: 'markdown', locale: 'en' }),
    ).toString('utf8');
    expect(rendered).toContain('Current exported overlay');
    expect(rendered).not.toContain('untouched');
    await expect(
      exports.handoff(board.id, owner, current, signal, send),
    ).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
