import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { ExportRepository } from '../boards/export/export.repository';
import { exportOptions } from '../boards/export/export.types';
import { renderMarkdown } from '../boards/export/report-render';
import { captureContext, contextSql } from './context';
import * as reads from './read-model';
import { SqlClock } from './clock';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import {
  presentSummary,
  SUMMARY_MARKDOWN_SCHEMA_VERSION,
  SUMMARY_MARKDOWN_PROMPT_VERSION,
} from './document';

r3Describe('R16b4 page metadata and frozen saved-summary exports', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>, owner: AuthUserExtended;
  let board: { id: string; columns: string[] },
    service: AiSummaryService,
    exports: ExportRepository;
  const signal = () => new AbortController().signal;
  const options = exportOptions({ format: 'markdown' });
  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  beforeEach(async () => {
    owner = await f.user('google');
    board = await nonemptyAiBoard(f, owner, 'closed');
    service = new AiSummaryService(
      new AiSummaryRepository(f.pool, new SqlClock()),
      f.sessions,
      testConfig({ ai: { summary: syntheticAiSummary() } }),
    );
    exports = new ExportRepository(f.pool, f.sessions, f.service);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await f?.close();
  });
  async function context() {
    const db = await f.pool.connect();
    try {
      return await captureContext(db, board.id);
    } finally {
      db.release();
    }
  }
  async function seed(text = 'SAVED PRIVATE SUMMARY') {
    const input = await context();
    await f.pool.query(
      `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
      VALUES($1,$2,$3,'cards-counts-v2','summary-sections-v1','text-sections-v1',$4,clock_timestamp(),'private-provider','private-model')
      ON CONFLICT(board_id) DO UPDATE SET text=EXCLUDED.text,source_digest=EXCLUDED.source_digest,generation_id=EXCLUDED.generation_id`,
      [board.id, randomUUID(), input.digest, text],
    );
    return input;
  }
  async function enqueue() {
    const input = commandIntent(),
      p = await service.preview(owner, board.id, input);
    return service.enqueue(owner, board.id, {
      ...input,
      previewToken: p.previewToken,
      confirmed: true,
    });
  }
  it.each(['text-sections-v1', 'limited-markdown-v1', 'unknown-future-schema'])(
    'uses one frozen presentation for API and export when stored schema is %s and keys are unavailable',
    async (schema) => {
      const source =
        '## Saved outcome\n\n- **Stable** result\n- [unsafe](javascript:x)';
      await seed(source);
      await f.pool.query(
        'UPDATE board_ai_summaries SET result_schema_version=$2,prompt_version=$3 WHERE board_id=$1',
        [board.id, schema, SUMMARY_MARKDOWN_PROMPT_VERSION],
      );
      const offService = new AiSummaryService(
        new AiSummaryRepository(f.pool, new SqlClock()),
        f.sessions,
        testConfig(),
      );
      const expected = presentSummary(source, schema);
      expect(
        (await offService.read(owner, board.id)).savedResult,
      ).toMatchObject({ ...expected, state: 'complete' });
      const frozen = await exports.capture(board.id, owner, options, signal());
      expect(frozen.report.aiSummary).toMatchObject(expected);
      expect(JSON.stringify(frozen.report.aiSummary)).not.toMatch(
        /private-provider|private-model/,
      );
      const md = renderMarkdown(frozen.report, options).toString('utf8');
      if (schema === SUMMARY_MARKDOWN_SCHEMA_VERSION) {
        expect(md).toContain('### Saved outcome');
        expect(md).toContain('**Stable**');
      } else {
        expect(md).toContain('\\#\\# Saved outcome');
        expect(md).toContain('\\*\\*Stable\\*\\*');
      }
      expect(
        (
          await f.pool.query(
            'SELECT id FROM ai_summary_jobs WHERE board_id=$1',
            [board.id],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await f.pool.query(
            'SELECT user_id FROM ai_summary_daily_quota WHERE user_id=$1',
            [owner.sub],
          )
        ).rowCount,
      ).toBe(0);
    },
  );
  async function list(actor = owner) {
    const value = await f.sessions.read(actor, (db) =>
      f.service.getBoardsByUser(actor, '1', '1', db, 'all', { view: 'all' }),
    );
    return value.columns.flatMap((c) => c.boards) as {
      id: string;
      aiSummary: ReturnType<typeof reads.projectSummaryList>;
    }[];
  }
  async function blockedBy(pid: number) {
    const until = Date.now() + 5000;
    while (
      !(
        await f.observer.query(
          'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
          [pid],
        )
      ).rowCount
    ) {
      if (Date.now() > until)
        throw new Error('Expected isolated PostgreSQL lock wait');
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  async function publish(db: PoolClient, text: string) {
    await db.query(
      'UPDATE board_ai_summaries SET text=$2,generation_id=$3 WHERE board_id=$1',
      [board.id, text, randomUUID()],
    );
    await db.query(
      'UPDATE boards SET commit_revision=commit_revision+1 WHERE id=$1',
      [board.id],
    );
  }
  it('keeps exact legacy canonical bytes: Unicode, escapes, microseconds, tie ordering and distinct family engagement', async () => {
    await f.pool.query(
      'DELETE FROM column_cards WHERE column_id=ANY($1::uuid[])',
      [board.columns],
    );
    const other = await f.user('google'),
      root = randomUUID(),
      child = randomUUID(),
      empty = randomUUID();
    const raw = 'é😀\n"\\\t\u2028';
    await f.pool.query(
      "INSERT INTO column_cards(id,column_id,text,author_id,created_at) VALUES($1,$4,$5,$6,$7),($2,$4,$8,$6,$7),($3,$4,'',$6,$7)",
      [
        root,
        child,
        empty,
        board.columns[0],
        raw,
        owner.sub,
        '2026-11-26T00:00:00.000123Z',
        'child',
      ],
    );
    await f.pool.query('UPDATE column_cards SET parent_id=$2 WHERE id=$1', [
      child,
      root,
    ]);
    await f.pool.query(
      'INSERT INTO card_likes(card_id,author_id) VALUES($1,$3),($2,$3),($1,$4)',
      [root, child, owner.sub, other.sub],
    );
    await f.pool.query(
      "INSERT INTO card_comments(card_id,author_id,text) VALUES($1,$3,'NOT IN CONTEXT'),($2,$3,'ALSO PRIVATE')",
      [root, child, other.sub],
    );
    const expected = JSON.stringify([
      'cards-counts-v2',
      [
        [board.columns[0], 'Good', 0],
        [board.columns[1], 'Improve', 1],
      ],
      [
        { id: root, text: raw, parent: null },
        { id: child, text: 'child', parent: root },
        { id: empty, text: '', parent: null },
      ]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((c) => [
          c.id,
          '2026-11-26T00:00:00.000123Z',
          c.text,
          board.columns[0],
          c.parent,
        ]),
      [root, empty]
        .sort()
        .map((id) => [id, id === root ? 2 : 0, id === root ? 2 : 0]),
    ]);
    const c = await context();
    expect(c.input).toBe(expected);
    expect(c.digest).toBe(createHash('sha256').update(expected).digest('hex'));
    await seed();
    expect((await list())[0].aiSummary.savedResultState).toBe('complete');
    expect((await service.read(owner, board.id)).savedResult?.state).toBe(
      'complete',
    );
    expect(
      (await exports.capture(board.id, owner, options, signal())).report
        .aiSummary?.text,
    ).toBe('SAVED PRIVATE SUMMARY');
  });
  it('returns only current page metadata in one SQL query, string revision and no private payload', async () => {
    await seed();
    await f.pool.query(
      'UPDATE boards SET commit_revision=9007199254740993 WHERE id=$1',
      [board.id],
    );
    for (let n = 0; n < 13; n++) await nonemptyAiBoard(f, owner, 'closed');
    const db = await f.pool.connect();
    try {
      const spy = jest.spyOn(db, 'query');
      const pages = await f.boards.myBoards(owner, 1, 1, 'all', db, {
        view: 'all',
        sort: 'oldest',
      });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(pages[0].boards).toHaveLength(12);
      const row = pages[0].boards.find((b) => b.id === board.id)!;
      expect(row.commit_revision).toBe('9007199254740993');
      expect(JSON.stringify(row.ai_summary)).not.toContain(
        'SAVED PRIVATE SUMMARY',
      );
      expect(JSON.stringify(row.ai_summary)).not.toContain('private-model');
      const wire = reads.projectSummaryList(
        row.commit_revision,
        row.role,
        row.ai_summary,
      );
      expect(wire.revision).toBe('9007199254740993');
      expect(wire.savedResultState).toBe('complete');
      expect(Object.keys(wire).sort()).toEqual([
        'generatedAt',
        'ownerNotice',
        'ownerOutcome',
        'protocol',
        'revision',
        'savedResultState',
        'status',
      ]);
    } finally {
      db.release();
    }
  });
  it('preserves participant visibility without owner notice/provider/route/error data', async () => {
    await seed();
    const mod = await f.user('google');
    await f.boards.roleSet(board.id, mod.sub, 'moderator', 'public');
    const accepted = await enqueue();
    await service.cancel(
      owner,
      board.id,
      accepted.receipt.jobId,
      commandIntent(),
    );
    expect((await list())[0].aiSummary.ownerNotice).toBe(true);
    const row = (await list(mod))[0].aiSummary;
    expect(row).not.toHaveProperty('ownerNotice');
    expect(JSON.stringify(row)).not.toMatch(
      /provider|route|error|SAVED|model|quota/,
    );
    await enqueue();
    expect((await list())[0].aiSummary).toMatchObject({
      status: 'queued',
      savedResultState: 'complete',
      ownerNotice: false,
    });
  });
  it.each(['pdf', 'markdown'] as const)(
    'includes the effective saved summary by default and omits it only for this %s download when disabled',
    async (format) => {
      await seed('ORIGINAL SAVED SUMMARY');
      await f.pool.query(
        `UPDATE board_ai_summaries SET edited_text='CURRENT EDITED SUMMARY',
          edited_result_schema_version='text-sections-v1',edited_at=clock_timestamp(),edited_by=$2
          WHERE board_id=$1`,
        [board.id, owner.sub],
      );
      const before = (
        await f.pool.query(
          'SELECT text,edited_text,content_revision FROM board_ai_summaries WHERE board_id=$1',
          [board.id],
        )
      ).rows;
      const status = await exports.status(board.id, owner, signal());
      expect(status.aiSummary).toEqual({
        savedResultState: 'complete',
        included: true,
      });
      const parsed = exportOptions({ format });
      const legacy = { ...parsed };
      delete legacy.includeAiSummary;
      let baseline: unknown;
      const selections: (typeof parsed)[] = [
        parsed,
        { ...parsed, includeAiSummary: true },
        { ...parsed, includeAiSummary: false },
        legacy,
      ];
      for (const selected of selections) {
        const frozen = await exports.capture(
          board.id,
          owner,
          selected,
          signal(),
        );
        if (selected.includeAiSummary === false) {
          expect(frozen.report).not.toHaveProperty('aiSummary');
          expect(
            renderMarkdown(frozen.report, selected).toString(),
          ).not.toMatch(
            /ИИ-сводка|CURRENT EDITED SUMMARY|ORIGINAL SAVED SUMMARY/,
          );
        } else {
          expect(frozen.report.aiSummary).toMatchObject({
            text: 'CURRENT EDITED SUMMARY',
            edited: true,
          });
        }
        const ordinary: Partial<typeof frozen.report> = { ...frozen.report };
        delete ordinary.captured;
        delete ordinary.aiSummary;
        if (baseline) expect(ordinary).toEqual(baseline);
        else baseline = ordinary;
        expect(await exports.status(board.id, owner, signal())).toEqual(status);
      }
      expect(
        (
          await f.pool.query(
            'SELECT text,edited_text,content_revision FROM board_ai_summaries WHERE board_id=$1',
            [board.id],
          )
        ).rows,
      ).toEqual(before);
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM ai_summary_jobs WHERE board_id=$1',
            [board.id],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM ai_summary_daily_quota WHERE user_id=$1',
            [owner.sub],
          )
        ).rowCount,
      ).toBe(0);
    },
  );
  it('is complete again after exact source reversion, stale after vote/count changes, and exports no stale text', async () => {
    const card = await f.cardsRepo.createCard(
      owner,
      board.columns[0],
      'ORIGINAL',
    );
    await seed();
    await f.pool.query("UPDATE column_cards SET text='CHANGED' WHERE id=$1", [
      card.id,
    ]);
    expect((await list())[0].aiSummary.savedResultState).toBe('stale');
    expect((await exports.status(board.id, owner, signal())).aiSummary).toEqual(
      { savedResultState: 'stale', included: false },
    );
    for (const includeAiSummary of [true, false])
      expect(
        (
          await exports.capture(
            board.id,
            owner,
            { ...options, includeAiSummary },
            signal(),
          )
        ).report,
      ).not.toHaveProperty('aiSummary');
    await f.pool.query("UPDATE column_cards SET text='ORIGINAL' WHERE id=$1", [
      card.id,
    ]);
    expect((await list())[0].aiSummary.savedResultState).toBe('complete');
    await f.pool.query(
      'INSERT INTO card_likes(card_id,author_id) VALUES($1,$2)',
      [card.id, owner.sub],
    );
    expect((await list())[0].aiSummary.savedResultState).toBe('stale');
  });
  it('retains old complete export with a new active job, permits same-input regeneration and reads keyless/OFF', async () => {
    await seed();
    await enqueue();
    service = new AiSummaryService(service.repo, f.sessions, testConfig());
    expect((await service.read(owner, board.id)).savedResult?.state).toBe(
      'complete',
    );
    expect((await exports.status(board.id, owner, signal())).aiSummary).toEqual(
      { savedResultState: 'complete', included: true },
    );
    expect(
      (await exports.capture(board.id, owner, options, signal())).report
        .aiSummary?.text,
    ).toBe('SAVED PRIVATE SUMMARY');
  });
  it('omits stale unsupported/oversized contexts and bounds empty-card metadata before JSON materialization', async () => {
    await seed();
    await f.pool.query(
      "UPDATE board_ai_summaries SET digest_version='future' WHERE board_id=$1",
      [board.id],
    );
    expect((await list())[0].aiSummary.savedResultState).toBe('stale');
    await f.pool.query(
      "UPDATE board_ai_summaries SET digest_version='cards-counts-v2' WHERE board_id=$1",
      [board.id],
    );
    await f.pool.query(
      "INSERT INTO column_cards(column_id,text,author_id) SELECT $1,'',$2 FROM generate_series(1,18000)",
      [board.columns[0], owner.sub],
    );
    const db = await f.pool.connect();
    try {
      const c = (
        await db.query<{ context: unknown }>(
          `SELECT ${contextSql('$1')} AS context`,
          [board.id],
        )
      ).rows[0].context;
      expect(c).toBeNull();
    } finally {
      db.release();
    }
    expect((await list())[0].aiSummary.savedResultState).toBe('stale');
  }, 30000);
  it('bounds an individual oversized legacy field before even escaped-scalar JSON accounting', async () => {
    await seed();
    await f.pool.query(
      "UPDATE board_columns SET name=repeat('x',2097153) WHERE id=$1",
      [board.columns[0]],
    );
    const db = await f.pool.connect();
    try {
      expect(
        (
          await db.query<{ context: unknown }>(
            `SELECT ${contextSql('$1')} AS context`,
            [board.id],
          )
        ).rows[0].context,
      ).toBeNull();
    } finally {
      db.release();
    }
    expect((await list())[0].aiSummary.savedResultState).toBe('stale');
    expect((await service.read(owner, board.id)).savedResult?.state).toBe(
      'stale',
    );
  });
  it('projects expired active jobs as idle without lazy per-tile reconcile or quota changes', async () => {
    await seed();
    const accepted = await enqueue();
    await f.pool.query(
      `WITH t AS(SELECT clock_timestamp()-interval '25 hours' AS v)
      UPDATE ai_summary_jobs SET created_at=t.v,deadline_at=t.v+interval '24 hours' FROM t WHERE id=$1`,
      [accepted.receipt.jobId],
    );
    const before = (
      await f.pool.query(
        'SELECT state,terminal_at FROM ai_summary_jobs WHERE id=$1',
        [accepted.receipt.jobId],
      )
    ).rows;
    expect((await list())[0].aiSummary).toMatchObject({
      status: 'complete',
      savedResultState: 'complete',
      ownerNotice: false,
    });
    expect(
      (
        await f.pool.query(
          'SELECT state,terminal_at FROM ai_summary_jobs WHERE id=$1',
          [accepted.receipt.jobId],
        )
      ).rows,
    ).toEqual(before);
  });
  it('counts only an included complete summary in the report source cap before text fetch', async () => {
    // This export-only fixture measures one participant name, without cards.
    await f.pool.query(
      'DELETE FROM column_cards WHERE column_id=ANY($1::uuid[])',
      [board.columns],
    );
    await seed('x'.repeat(131072));
    await f.pool.query(
      "UPDATE users SET name=repeat('r',2000000) WHERE id=$1",
      [owner.sub],
    );
    await expect(
      exports.capture(board.id, owner, options, signal()),
    ).rejects.toThrow('EXPORT_TOO_LARGE');
    const withoutSummary = { ...options, includeAiSummary: false };
    expect(
      (await exports.capture(board.id, owner, withoutSummary, signal())).report,
    ).not.toHaveProperty('aiSummary');
    expect((await exports.status(board.id, owner, signal())).aiSummary).toEqual(
      {
        savedResultState: 'complete',
        included: true,
      },
    );
    await f.pool.query(
      "UPDATE users SET name=repeat('r',2100000) WHERE id=$1",
      [owner.sub],
    );
    await expect(
      exports.capture(board.id, owner, withoutSummary, signal()),
    ).rejects.toThrow('EXPORT_TOO_LARGE');
  });
  it('capture first: SHARE freezes old complete result; publication then invalidates handoff without sending', async () => {
    await seed();
    const seen = gate(),
      release = gate(),
      original = reads.readSavedSummary;
    jest
      .spyOn(reads, 'readSavedSummary')
      .mockImplementationOnce(async (...args) => {
        const r = await original(...args);
        seen.release();
        await release.wait;
        return r;
      });
    const capturing = exports.capture(board.id, owner, options, signal());
    await seen.wait;
    const writer = await f.pool.connect();
    let publishing: Promise<void> | undefined;
    try {
      const pid = (
        await f.observer.query<{ pid: number }>(
          "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND query LIKE 'SELECT (SELECT json_build_object%' AND state='idle in transaction' ORDER BY query_start DESC LIMIT 1",
        )
      ).rows[0]?.pid;
      // The capture connection is idle while the explicit helper barrier holds SHARE.
      expect(pid).toBeDefined();
      publishing = (async () => {
        await writer.query('BEGIN');
        await writer.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          board.id,
        ]);
        await publish(writer, 'NEW');
        await writer.query('COMMIT');
      })();
      await blockedBy(pid);
      release.release();
      const frozen = await capturing;
      expect(frozen.report.aiSummary?.text).toBe('SAVED PRIVATE SUMMARY');
      await publishing;
      const send = jest.fn();
      await expect(
        exports.handoff(board.id, owner, frozen, signal(), send),
      ).rejects.toThrow('EXPORT_STATE_CHANGED');
      expect(send).not.toHaveBeenCalled();
    } finally {
      release.release();
      await capturing.catch(() => {});
      await publishing?.catch(() => {});
      await writer.query('ROLLBACK');
      writer.release();
    }
  });
  it('publication first: capture waits and gets the new result and matching revision', async () => {
    await seed();
    const writer = await f.pool.connect();
    let capturing: ReturnType<ExportRepository['capture']> | undefined;
    try {
      await writer.query('BEGIN');
      await writer.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        board.id,
      ]);
      await publish(writer, 'NEW');
      const pid = (
        await writer.query<{ pid: number }>('SELECT pg_backend_pid() pid')
      ).rows[0].pid;
      capturing = exports.capture(board.id, owner, options, signal());
      await blockedBy(pid);
      await writer.query('COMMIT');
      const frozen = await capturing;
      expect(frozen.report.aiSummary?.text).toBe('NEW');
      const send = jest.fn();
      await exports.handoff(board.id, owner, frozen, signal(), send);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
      await capturing?.catch(() => {});
    }
  });
  it('handoff first may deliver the valid frozen report before a waiting publication', async () => {
    await seed();
    const frozen = await exports.capture(board.id, owner, options, signal());
    const seen = gate(),
      release = gate(),
      original = f.sessions.final.bind(f.sessions) as typeof f.sessions.final;
    let handoffPid = 0;
    jest.spyOn(f.sessions, 'final').mockImplementationOnce(async (...args) => {
      await original(...args);
      handoffPid = (
        await args[0].query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      seen.release();
      await release.wait;
    });
    let sent = false;
    const handing = exports.handoff(board.id, owner, frozen, signal(), () => {
      sent = true;
    });
    await seen.wait;
    const writer = await f.pool.connect();
    let writing: Promise<void> | undefined;
    try {
      writing = (async () => {
        await writer.query('BEGIN');
        await writer.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
          board.id,
        ]);
        expect(sent).toBe(true);
        await publish(writer, 'NEW');
        await writer.query('COMMIT');
      })();
      await blockedBy(handoffPid);
      release.release();
      await handing;
      await writing;
      expect(sent).toBe(true);
    } finally {
      release.release();
      await handing.catch(() => {});
      await writing?.catch(() => {});
      await writer.query('ROLLBACK');
      writer.release();
    }
  });
  it('revocation before handoff sends no saved text; anonymous export keeps authors/roster rules', async () => {
    board = await nonemptyAiBoard(
      f,
      owner,
      'closed',
      'synthetic-password',
      true,
    );
    await seed();
    const mod = await f.user('google');
    await f.boards.roleSet(board.id, mod.sub, 'moderator', 'protected');
    const frozen = await exports.capture(board.id, mod, options, signal());
    expect(frozen.report.aiSummary?.text).toBe('SAVED PRIVATE SUMMARY');
    expect(renderMarkdown(frozen.report, options).toString()).toContain(
      'ИИ-сводка',
    );
    await f.boards.withBoardTransaction(board.id, async ({ client }) => {
      await client.query(
        'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
        [board.id, mod.sub],
      );
    });
    const send = jest.fn();
    await expect(
      exports.handoff(board.id, mod, frozen, signal(), send),
    ).rejects.toThrow('ACCESS_DENIED');
    expect(send).not.toHaveBeenCalled();
  });
});
