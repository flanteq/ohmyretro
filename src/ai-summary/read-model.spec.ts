import { randomUUID } from 'node:crypto';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { testConfig } from '../../test/config-fixture';
import { captureContext, canonicalizeContext } from './context';
import { AiSummaryRepository } from './repository';
import { AiSummaryService } from './service';
import { SqlClock } from './clock';
import {
  projectSummaryList,
  type OwnerOutcome,
  type SummaryListRead,
} from './read-model';

const outcomes: OwnerOutcome[] = ['failed', 'cancelled', 'expired', 'stopped'];
const empty: SummaryListRead = { saved: null, active: null, notice: false };
describe('AI owner outcome metadata projection', () => {
  it.each(outcomes)(
    'exposes only the owner outcome %s without changing status or existing notice',
    (outcome) => {
      const value = projectSummaryList('9007199254740993', 'owner', {
        ...empty,
        notice: true,
        outcome,
      });
      expect(value).toEqual({
        protocol: 'ai-summary-v1',
        revision: '9007199254740993',
        status: null,
        savedResultState: null,
        generatedAt: null,
        ownerNotice: true,
        ownerOutcome: outcome,
      });
    },
  );
  it.each(['moderator', 'participant', 'readonly'])(
    'omits both private fields for %s even if the internal input contains them',
    (role) => {
      const value = projectSummaryList('1', role, {
        ...empty,
        notice: true,
        outcome: 'failed',
      });
      expect(value).not.toHaveProperty('ownerNotice');
      expect(value).not.toHaveProperty('ownerOutcome');
      expect(Object.keys(value).sort()).toEqual([
        'generatedAt',
        'protocol',
        'revision',
        'savedResultState',
        'status',
      ]);
    },
  );
  it('accepts legacy internal notice-only fixtures and defaults ownerOutcome to null', () => {
    expect(projectSummaryList('1', 'owner', empty)).toMatchObject({
      ownerNotice: false,
      ownerOutcome: null,
    });
  });
  it('preserves saved freshness and active priority with the additive field', () => {
    const context = { columns: [], cards: [], engagement: [] };
    const saved = {
      digestVersion: 'cards-counts-v2',
      sourceDigest: canonicalizeContext(context).digest,
      generatedAt: '2026-11-27T00:00:00.000Z',
      context,
    };
    expect(
      projectSummaryList('1', 'owner', {
        saved,
        active: null,
        notice: true,
        outcome: 'failed',
      }),
    ).toMatchObject({
      status: 'complete',
      savedResultState: 'complete',
      ownerNotice: true,
      ownerOutcome: 'failed',
    });
    expect(
      projectSummaryList('2', 'owner', {
        saved,
        active: 'queued',
        notice: false,
        outcome: null,
      }),
    ).toMatchObject({
      status: 'queued',
      savedResultState: 'complete',
      ownerNotice: false,
      ownerOutcome: null,
    });
  });
});

r3Describe('AI owner outcome single SQL snapshot', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>, owner: AuthUserExtended;
  let board: { id: string; columns: string[] };
  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  beforeEach(async () => {
    await f.pool.query(
      'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
    );
    owner = await f.user('google');
    board = await f.board(owner, 'closed');
  });
  afterAll(async () => {
    await f?.close();
  });
  async function job(state: string, revision = 1, boardId = board.id) {
    const id = randomUUID(),
      active = ['waiting', 'running', 'retry_wait'].includes(state),
      started = active && state !== 'waiting';
    await f.pool.query(
      `INSERT INTO ai_summary_jobs(id,board_id,owner_id,command_id,enqueue_revision,route_source,quota_policy,route_fingerprint,profile_revision,route_snapshot,
        input_snapshot,input_digest,credential_envelope,prompt_version,state,created_at,deadline_at,next_attempt_at,
        attempt_count,first_attempt_intent_at,attempt_started_at,lease_owner,lease_until,terminal_at,outcome_code)
       VALUES($1,$2,$3,$4,$5,'server_default','dev_bypass',repeat('a',64),1,'{"privateRoute":"synthetic-hidden"}',
         CASE WHEN $7 THEN 'SYNTHETIC_PRIVATE_CONTEXT' ELSE NULL END,CASE WHEN $7 THEN repeat('b',64) ELSE NULL END,
         CASE WHEN $7 THEN '{"privateKey":"synthetic-hidden"}'::jsonb ELSE NULL END,
         'summary-markdown-v3',$6,statement_timestamp(),statement_timestamp()+interval '24 hours',clock_timestamp(),
         CASE WHEN $8 THEN 1 ELSE 0 END,CASE WHEN $8 THEN clock_timestamp() ELSE NULL END,CASE WHEN $8 THEN clock_timestamp() ELSE NULL END,
         CASE WHEN $6='running' THEN '00000000-0000-4000-8000-000000000001'::uuid ELSE NULL END,CASE WHEN $6='running' THEN clock_timestamp()+interval '1 minute' ELSE NULL END,
         CASE WHEN $7 THEN NULL ELSE clock_timestamp() END,'SYNTHETIC_PRIVATE_ERROR')`,
      [
        id,
        boardId,
        owner.sub,
        commandIntent().commandId,
        revision,
        state,
        active,
        started,
      ],
    );
    return id;
  }
  async function rows(actor = owner) {
    const db = await f.pool.connect();
    const query = jest.spyOn(db, 'query');
    try {
      const pages = await f.boards.myBoards(actor, 1, 1, 'all', db, {
        view: 'all',
      });
      expect(query).toHaveBeenCalledTimes(1);
      return pages
        .flatMap((page) => page.boards)
        .map((row) => ({
          id: row.id,
          wire: projectSummaryList(
            row.commit_revision,
            row.role,
            row.ai_summary,
          ),
        }));
    } finally {
      query.mockRestore();
      db.release();
    }
  }
  async function metadata(actor = owner) {
    return (await rows(actor)).find((row) => row.id === board.id)!.wire;
  }
  async function history() {
    return (
      await f.observer.query<{ value: unknown }>(
        `SELECT jsonb_build_object('jobs',(SELECT jsonb_agg(to_jsonb(j) ORDER BY id) FROM ai_summary_jobs j),
      'quota',(SELECT jsonb_agg(to_jsonb(q) ORDER BY user_id,local_date) FROM ai_summary_daily_quota q)) AS value`,
      )
    ).rows[0].value;
  }
  it.each(outcomes)(
    'returns terminal %s only to owner using the same page snapshot',
    async (outcome) => {
      await job(outcome);
      const before = await history();
      expect(await metadata()).toMatchObject({
        status: null,
        ownerNotice: true,
        ownerOutcome: outcome,
      });
      for (const role of ['moderator', 'readonly'] as const) {
        const viewer = await f.user('google');
        // A former moderator remains qualified for My Boards after demotion.
        await f.boards.roleSet(board.id, viewer.sub, 'moderator', 'public');
        if (role === 'readonly')
          await f.boards.roleSet(board.id, viewer.sub, role, 'public');
        const value = await metadata(viewer);
        expect(value).not.toHaveProperty('ownerNotice');
        expect(value).not.toHaveProperty('ownerOutcome');
        expect(JSON.stringify(value)).not.toMatch(
          /synthetic-hidden|PRIVATE|worker|jobId|outcomeCode|route|key|error/iu,
        );
      }
      expect(await history()).toEqual(before);
    },
  );
  it.each(['succeeded', 'waiting', 'running', 'retry_wait'])(
    'uses latest overall %s instead of retaining a previous failed outcome',
    async (latest) => {
      await job('failed');
      await job(latest, 2);
      const before = await history();
      expect(await metadata()).toMatchObject({
        status:
          latest === 'waiting'
            ? 'queued'
            : latest === 'succeeded'
              ? null
              : 'pending',
        ownerNotice: false,
        ownerOutcome: null,
      });
      expect(await history()).toEqual(before);
    },
  );
  it('keeps independent per-board outcomes in one page query and null when no job exists', async () => {
    expect(await metadata()).toMatchObject({
      ownerNotice: false,
      ownerOutcome: null,
    });
    const other = await f.board(owner, 'closed');
    await job('stopped', 1, other.id);
    await job('expired');
    const page = await rows();
    expect(page).toHaveLength(2);
    expect(page.find((row) => row.id === other.id)?.wire.ownerOutcome).toBe(
      'stopped',
    );
    expect(page.find((row) => row.id === board.id)?.wire.ownerOutcome).toBe(
      'expired',
    );
  });
  it('preserves outcome with complete/stale saved metadata and after physical result deletion without maintenance', async () => {
    await job('failed');
    const generationId = randomUUID(),
      db = await f.pool.connect();
    try {
      const captured = await captureContext(db, board.id);
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
        VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v3','limited-markdown-v1','SYNTHETIC_PRIVATE_SUMMARY',clock_timestamp(),'private-provider','private-model')`,
        [board.id, generationId, captured.digest],
      );
    } finally {
      db.release();
    }
    await f.pool.query(
      `INSERT INTO ai_summary_daily_quota(user_id,local_date,zone,day_start,day_end,state,job_id,proof_job_id)
      VALUES($1,'2000-01-01','UTC','2000-01-01T00:00:00Z','2000-01-02T00:00:00Z','reserved',NULL,$2)`,
      [owner.sub, randomUUID()],
    );
    const before = await history();
    expect(await metadata()).toMatchObject({
      status: 'complete',
      savedResultState: 'complete',
      ownerNotice: true,
      ownerOutcome: 'failed',
    });
    await f.pool.query(
      "UPDATE board_ai_summaries SET source_digest=repeat('0',64) WHERE board_id=$1",
      [board.id],
    );
    expect(await metadata()).toMatchObject({
      status: 'stale',
      savedResultState: 'stale',
      ownerOutcome: 'failed',
    });
    const service = new AiSummaryService(
      new AiSummaryRepository(f.pool, new SqlClock()),
      f.sessions,
      testConfig(),
    );
    await service.deleteResult(owner, board.id, {
      ...commandIntent(),
      generationId,
      confirmed: true,
    });
    expect(await metadata()).toMatchObject({
      status: null,
      savedResultState: null,
      generatedAt: null,
      ownerNotice: true,
      ownerOutcome: 'failed',
    });
    expect(await history()).toEqual(before);
  });
});
