import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { validateConfig } from '../../scripts/app-config.cjs';
import {
  fixtureRoute,
  fixtureTransportConfig,
  latch,
  localProvider,
  protocolSuccess,
} from '../../test/ai-transport-fixtures';
import { registerPrincipal } from '../../test/auth-fixture';
import {
  databaseFromUrl,
  FIXTURE_SECRET,
  syntheticAiSummary,
} from '../../test/config-fixture';
import { SqlClock } from '../ai-summary/clock';
import { AiSummaryRepository } from '../ai-summary/repository';
import { AiSummaryService } from '../ai-summary/service';
import type { AuthUserExtended } from '../auth/auth.context';
import { SecuritySettings } from '../auth/security.settings';
import { SessionService } from '../auth/session.service';
import { BoardsRepository } from '../boards/boards.repository';
import { BoardTrashRepository } from '../boards/trash/board-trash.repository';
import { CardsRepository } from '../cards/cards.repository';
import { AnalyticsVectorCapability } from './capability';
import { AnalyticsExecution } from './execution';
import { AnalyticsJobWorker } from './job-worker';
import {
  AnalyticsJobs,
  type AnalyticsJobHooks,
  type AnalyticsJobReport,
} from './jobs';
import { AnalyticsRoutes } from './routes';
import type { ModerationAction } from './review';
import { buildAnalyticsSourceSnapshot } from './source';
import { storeAnalyticsVectorCache } from './vector-cache';
import { runAnalyticsWorker } from './worker-runtime';

const describeJobs =
  process.env.RUN_ANALYTICS_JOBS_PG_TESTS === '1' ? describe : describe.skip;
const JOBS_DB = 'retro_analytics_jobs_qa';
const BASE_DB = 'retro_analytics_jobs_base_qa';
const CARD_TEXT = 'Synthetic deployment handoff requires owner confirmation';
const CACHE = { spaceKey: 'd'.repeat(64), reuseScopeKey: 'e'.repeat(64) };
const routes = {
  embedding: {
    selection: { source: 'system' as const },
    fingerprint: 'a'.repeat(64),
  },
  generative: {
    selection: { source: 'system' as const },
    fingerprint: 'b'.repeat(64),
  },
};

type JobRow = {
  id: string;
  state: string;
  lease_owner: string | null;
  fence: string;
  embedding_sends: number;
  generative_sends: number;
  outcome_code: string | null;
  manifest: unknown;
};

function connection(url: URL, name: string) {
  const target = databaseFromUrl(url.toString());
  if (target.host !== 'db' || target.port !== 5432 || target.name !== name)
    throw new Error('Jobs QA requires the explicitly isolated fixture DB');
  return new Pool({
    connectionString: url.toString(),
    max: 6,
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
  });
}

async function createSeries(pool: Pool, upcoming = 0, cardsPerMeeting = 1) {
  const seriesId = randomUUID();
  const ownerId = randomUUID();
  const name = 'Synthetic durable jobs QA';
  return new BoardsRepository(pool).transaction(async (db) => {
    await db.query(
      "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,$2,'google',$1::text)",
      [ownerId, name],
    );
    await db.query('INSERT INTO retro_series(id,name) VALUES($1,$2)', [
      seriesId,
      name,
    ]);
    const boardIds: string[] = [];
    for (let index = 0; index < 2 + upcoming; index++) {
      const boardId = randomUUID();
      const columnId = randomUUID();
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [boardId, seriesId, boardIds.at(-1) ?? null],
      );
      await db.query(
        'INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,$2,$3,false,$4)',
        [boardId, name, index < 2 ? 'closed' : 'discussion', seriesId],
      );
      await db.query(
        "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',statement_timestamp(),'owner')",
        [boardId, ownerId],
      );
      await db.query(
        "INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,'Improve')",
        [columnId, boardId],
      );
      await db.query(
        `INSERT INTO column_cards(column_id,author_id,text,created_at)
         SELECT $1,$2,CASE WHEN $4::int=1 THEN $3 ELSE $3 || ' topic ' || n END,
           '2026-01-01T00:00:00Z'::timestamptz + n * interval '1 millisecond'
         FROM generate_series(1,$4::int) AS n`,
        [columnId, ownerId, `${CARD_TEXT} ${index + 1}`, cardsPerMeeting],
      );
      boardIds.push(boardId);
    }
    const snapshot = await buildAnalyticsSourceSnapshot(db, seriesId, ownerId);
    return { seriesId, ownerId, boardIds, snapshot, name };
  });
}

type SeriesFixture = Awaited<ReturnType<typeof createSeries>>;

function input(fixture: SeriesFixture, commandId = randomUUID()) {
  return {
    anchorId: fixture.boardIds[1],
    ownerId: fixture.ownerId,
    commandId,
    expectedSnapshotDigest: fixture.snapshot.digest,
    routes,
  };
}

function report(fixture: SeriesFixture, title: string) {
  return {
    topics: [
      {
        title,
        cardIds: fixture.snapshot.meetings.flatMap(({ cards }) =>
          cards.map(({ id }) => id),
        ),
        observation: 'A deployment handoff concern appeared in both meetings.',
        meetings: fixture.snapshot.meetings.map(({ id, order, cards }) => ({
          id,
          order,
          cardCount: cards.length,
        })),
        sources: fixture.snapshot.meetings
          .flatMap(({ id, cards }) =>
            cards.map(({ id: cardId }) => ({ boardId: id, cardId })),
          )
          .slice(0, 6),
      },
    ],
  };
}

function presentation(fixture: SeriesFixture, title: string) {
  return {
    topics: report(fixture, title).topics.map(
      ({ title, observation, meetings, sources }) => ({
        title,
        observation,
        meetings,
        sources,
      }),
    ),
  };
}

function cardGroup(fixture: SeriesFixture, index: number, title: string) {
  return report(
    {
      ...fixture,
      snapshot: {
        ...fixture.snapshot,
        meetings: fixture.snapshot.meetings.map((meeting) => ({
          ...meeting,
          cards: [meeting.cards[index]],
        })),
      },
    },
    title,
  ).topics[0];
}

describeJobs('Independent durable AI Analytics jobs on PostgreSQL', () => {
  let pool: Pool;
  let basePool: Pool;
  let baseUrl: URL;
  let jobs: AnalyticsJobs;
  let verifiedFixture = false;
  const authorize: AnalyticsJobHooks['authorize'] = () => Promise.resolve();

  beforeAll(async () => {
    const raw = process.env.ANALYTICS_JOBS_QA_DSN;
    if (!raw)
      throw new Error('Explicit Analytics jobs QA database is required');
    const url = new URL(raw);
    pool = connection(url, JOBS_DB);
    baseUrl = new URL(url);
    baseUrl.pathname = `/${BASE_DB}`;
    basePool = connection(baseUrl, BASE_DB);
    const verify = async (target: Pool, database: string, vector: boolean) => {
      const { rows } = await target.query<{
        database: string;
        major: number;
        vector: boolean;
      }>(`SELECT current_database() AS database,
         current_setting('server_version_num')::integer / 10000 AS major,
         EXISTS (SELECT 1 FROM pg_extension WHERE extname='vector') AS vector`);
      expect(rows).toEqual([{ database, major: 16, vector }]);
    };
    await verify(pool, JOBS_DB, true);
    await verify(basePool, BASE_DB, false);
    const { rows } = await pool.query<{ version: number }>(
      'SELECT version FROM retro_analytics.schema_migrations ORDER BY version',
    );
    expect(rows.map(({ version }) => version)).toEqual([1, 2, 3, 4, 5]);
    jobs = new AnalyticsJobs(pool, { authorize });
    await pool.query(`CREATE TABLE IF NOT EXISTS public.qa_analytics_budget_events (
      job_id uuid NOT NULL REFERENCES retro_analytics.jobs(id) ON DELETE CASCADE,
      stage text NOT NULL,
      event text NOT NULL,
      sequence bigserial PRIMARY KEY,
      UNIQUE(job_id,stage,event)
    )`);
    verifiedFixture = true;
  }, 30000);

  beforeEach(async () => {
    if (!verifiedFixture)
      throw new Error('Jobs QA database verification failed');
    await pool.query('DELETE FROM retro_analytics.jobs');
  });

  afterAll(async () => {
    await Promise.all([pool?.end(), basePool?.end()]);
  });

  async function rows(seriesId: string): Promise<JobRow[]> {
    return (
      await pool.query<JobRow>(
        `SELECT id,state,lease_owner,fence,embedding_sends,generative_sends,outcome_code,manifest
         FROM retro_analytics.jobs WHERE series_id=$1 ORDER BY created_at,id`,
        [seriesId],
      )
    ).rows;
  }

  async function expireLease(id: string) {
    const result = await pool.query(
      `UPDATE retro_analytics.jobs SET lease_until=clock_timestamp()-interval '1 second'
       WHERE id=$1 AND state='running'`,
      [id],
    );
    expect(result.rowCount).toBe(1);
  }

  async function savedReport(seriesId: string) {
    return (
      await pool.query<{ generation_id: string; document: unknown }>(
        'SELECT generation_id,document FROM retro_analytics.reports WHERE series_id=$1',
        [seriesId],
      )
    ).rows[0];
  }

  async function claimOne(service = jobs, workerId = randomUUID()) {
    const claim = await service.claim(workerId);
    if (!claim) throw new Error('Expected to claim a queued analytics job');
    return claim;
  }

  async function publishResult(
    fixture: SeriesFixture,
    result: AnalyticsJobReport,
  ) {
    await jobs.submit(input(fixture));
    const claim = await claimOne();
    await jobs.authorizeSend(claim, 'generative', 0);
    await jobs.complete(claim, result);
  }

  async function putReport(fixture: SeriesFixture, title: string) {
    await publishResult(fixture, report(fixture, title));
    const saved = await savedReport(fixture.seriesId);
    expect(saved?.document).toMatchObject(presentation(fixture, title));
    return saved;
  }

  function budgetEvent(event: string) {
    return async (db: PoolClient, job: { id: string }, stage: string) => {
      await db.query(
        'INSERT INTO public.qa_analytics_budget_events(job_id,stage,event) VALUES($1,$2,$3)',
        [job.id, stage, event],
      );
    };
  }

  async function budgetEvents(jobId: string) {
    const { rows } = await pool.query<{ stage: string; event: string }>(
      'SELECT stage,event FROM public.qa_analytics_budget_events WHERE job_id=$1 ORDER BY sequence',
      [jobId],
    );
    return rows.map(({ stage, event }) => `${stage}:${event}`);
  }

  function localExecution(port: number) {
    const endpoint = `http://127.0.0.1:${port}/v1`;
    const policy = fixtureTransportConfig(endpoint);
    return new AnalyticsExecution(pool, () =>
      Promise.resolve({
        embedding: {
          route: fixtureRoute(endpoint),
          credentials: {},
          policy,
          cache: CACHE,
        },
        generative: { route: fixtureRoute(endpoint), credentials: {}, policy },
      }),
    );
  }

  function syntheticTopic() {
    return {
      index: 0,
      title: 'Deployment handoff',
      observation:
        'A deployment handoff concern appeared in the approved meetings.',
    };
  }

  it('runs the worker, exact clustering and report publication through a synthetic loopback provider, reusing old vectors', async () => {
    const fixture = await createSeries(pool, 2);
    const server = await localProvider();
    try {
      const { index, ...description } = syntheticTopic();
      const generation = {
        body: protocolSuccess(
          'openai-compatible',
          JSON.stringify({ topics: [{ index, ...description }] }),
        ),
      };
      const worker = new AnalyticsJobWorker(jobs, localExecution(server.port));
      const initial = await jobs.submit(input(fixture));
      server.reply({ body: { data: [{ index: 0, embedding: [1, 0] }] } });
      server.reply({ body: { data: [{ index: 0, embedding: [1, 0] }] } });
      server.reply(generation);
      await expect(worker.runOne()).resolves.toBe(true);
      await expect(worker.runOne()).resolves.toBe(false);
      expect((await rows(fixture.seriesId))[0]).toMatchObject({
        id: initial.id,
        state: 'succeeded',
        embedding_sends: 2,
        generative_sends: 1,
      });
      expect(server.captured.map(({ path }) => path)).toEqual([
        '/v1/embeddings',
        '/v1/embeddings',
        '/v1/chat/completions',
      ]);
      expect((await savedReport(fixture.seriesId))?.document).toMatchObject({
        topics: [
          {
            ...description,
            meetings: fixture.snapshot.meetings.map(({ id, order }) => ({
              id,
              order,
              cardCount: 1,
            })),
          },
        ],
      });
      const boards = new BoardsRepository(pool);
      for (const boardId of fixture.boardIds.slice(2)) {
        await boards.withBoardTransaction(boardId, ({ client }) =>
          client.query("UPDATE boards SET phase='closed' WHERE id=$1", [
            boardId,
          ]),
        );
      }
      const snapshot = await boards.transaction((db) =>
        buildAnalyticsSourceSnapshot(db, fixture.seriesId, fixture.ownerId),
      );
      const next = await jobs.submit(input({ ...fixture, snapshot }));
      server.reply({
        body: {
          data: [
            { index: 0, embedding: [1, 0] },
            { index: 1, embedding: [1, 0] },
          ],
        },
      });
      server.reply(generation);
      await expect(worker.runOne()).resolves.toBe(true);
      expect((await rows(fixture.seriesId))[1]).toMatchObject({
        id: next.id,
        state: 'succeeded',
        embedding_sends: 1,
        generative_sends: 1,
      });
      expect(server.captured.slice(3).map(({ path }) => path)).toEqual([
        '/v1/embeddings',
        '/v1/chat/completions',
      ]);
      expect(server.captured[3].body).toMatchObject({
        input: [`${CARD_TEXT} 3`, `${CARD_TEXT} 4`],
      });
      const generationBody = JSON.stringify(server.captured[4].body);
      for (const id of [
        ...fixture.boardIds,
        fixture.ownerId,
        ...snapshot.meetings.flatMap(({ cards }) => cards.map(({ id }) => id)),
      ]) {
        expect(generationBody).not.toContain(id);
      }
      const expected = presentation(
        { ...fixture, snapshot },
        description.title,
      );
      expect(await savedReport(fixture.seriesId)).toMatchObject({
        generation_id: next.id,
        document: { topics: [{ ...expected.topics[0], ...description }] },
      });
    } finally {
      await server.close();
    }
  });

  it('publishes all 17 synthetic topics across two generative batches and charges the stage once', async () => {
    const topicCount = 17;
    const fixture = await createSeries(pool, 0, topicCount);
    await new BoardsRepository(pool).transaction(async (db) => {
      const entries = fixture.snapshot.meetings.flatMap(({ cards }) =>
        cards.map(({ id }, index) => ({
          cardId: id,
          embedding: Array.from({ length: topicCount }, (_, pos) =>
            Number(pos === index),
          ),
        })),
      );
      const saved = await storeAnalyticsVectorCache(
        db,
        fixture.snapshot,
        { ...CACHE, dimension: topicCount },
        entries,
      );
      expect(saved).toHaveLength(2 * topicCount);
    });
    const service = new AnalyticsJobs(pool, {
      authorize,
      reserve: budgetEvent('reserve'),
      consume: budgetEvent('consume'),
      release: budgetEvent('release'),
    });
    const makeTopics = (start: number, end: number) =>
      Array.from({ length: end - start }, (_, offset) => {
        const index = start + offset;
        return {
          index,
          title: `Deployment handoff ${index + 1}`,
          observation: 'Repeated in both synthetic meetings.',
        };
      });
    const server = await localProvider();
    try {
      const submission = await service.submit(input(fixture));
      for (const topics of [makeTopics(0, 16), makeTopics(16, 17)]) {
        server.reply({
          body: protocolSuccess(
            'openai-compatible',
            JSON.stringify({ topics }),
          ),
        });
      }
      const worker = new AnalyticsJobWorker(
        service,
        localExecution(server.port),
      );
      await expect(worker.runOne()).resolves.toBe(true);
      expect((await rows(fixture.seriesId))[0]).toMatchObject({
        id: submission.id,
        state: 'succeeded',
        embedding_sends: 0,
        generative_sends: 2,
      });
      expect(server.captured.map(({ path }) => path)).toEqual([
        '/v1/chat/completions',
        '/v1/chat/completions',
      ]);
      expect(await budgetEvents(submission.id)).toEqual([
        'embedding:reserve',
        'generative:reserve',
        'generative:consume',
        'embedding:release',
      ]);
      const { report: result } = await service.read(
        fixture.seriesId,
        fixture.ownerId,
      );
      expect(result?.generationId).toBe(submission.id);
      expect(result?.document.topics.map(({ title }) => title)).toEqual(
        makeTopics(0, 17).map(({ title }) => title),
      );
      const last = result?.document.topics.at(-1);
      expect(last?.sources).toEqual(
        fixture.snapshot.meetings.map(({ id, cards }) => ({
          boardId: id,
          cardId: cards[16].id,
        })),
      );
    } finally {
      await server.close();
    }
  });

  it('replays an exact approved branch when alternatives change and leaves fresh recurrence evidence private', async () => {
    let fixture = await createSeries(pool, 0, 3);
    const repository = new BoardsRepository(pool);
    const { seriesId, ownerId } = fixture;
    const moderate = (action: ModerationAction) =>
      repository.transaction(async (db) => {
        const { revision } = await jobs.reviews.baseline(db, seriesId);
        return jobs.changeModerationOn(
          db,
          seriesId,
          fixture.boardIds[1],
          ownerId,
          revision,
          action,
        );
      });
    const view = () =>
      repository.transaction((db) =>
        jobs.readModerationOn(db, seriesId, ownerId),
      );
    const core = cardGroup(fixture, 0, 'Established topic');
    const extra = cardGroup(fixture, 1, 'Separately found group');
    const unrelated = cardGroup(fixture, 2, 'Third alternative');
    await publishResult(fixture, { topics: [core] });
    const topicId = (await jobs.read(seriesId, ownerId)).report!.document
      .topics[0].id!;
    const basis = { ...core, id: topicId };
    const existing = { kind: 'existing', topicId, topic: extra } as const;
    await publishResult(fixture, {
      topics: [basis],
      proposals: [
        {
          kind: 'match',
          group: extra,
          choices: [existing, { kind: 'new', topic: extra }],
        },
      ],
    });
    const initial = (await view()).proposals.find(
      ({ kind }) => kind === 'match',
    )!;
    await moderate({
      kind: 'decide_match',
      proposalId: initial.id,
      choiceId: initial.choices!.find(({ kind }) => kind === 'existing')!.id,
    });
    await moderate({
      kind: 'edit',
      topicId,
      title: 'Reviewed manual title',
      observation: 'Reviewed manual observation.',
    });
    await moderate({ kind: 'resolve', topicId });
    const {
      rows: [{ resolutionId }],
    } = await pool.query<{ resolutionId: string }>(
      'SELECT resolution_id AS "resolutionId" FROM retro_analytics.topics WHERE series_id=$1 AND id=$2',
      [seriesId, topicId],
    );
    const {
      rows: [{ id: evidenceCardId }],
    } = await pool.query<{ id: string }>(
      `INSERT INTO column_cards(column_id,author_id,text,created_at)
       SELECT column_id,$2,'A later, distinct piece of evidence',clock_timestamp()
       FROM column_cards WHERE id=$1 RETURNING id`,
      [core.cardIds[0], ownerId],
    );
    fixture = {
      ...fixture,
      snapshot: await repository.transaction((db) =>
        buildAnalyticsSourceSnapshot(db, seriesId, ownerId),
      ),
    };
    await publishResult(fixture, {
      topics: [basis],
      proposals: [
        {
          kind: 'match',
          group: extra,
          choices: [
            {
              ...existing,
              recurrence: { resolutionId, evidenceCardIds: [evidenceCardId] },
            },
            { kind: 'new', topic: extra },
            { kind: 'new', topic: unrelated },
          ],
        },
      ],
    });
    expect((await view()).proposals).toEqual([
      expect.objectContaining({
        kind: 'recurrence',
        topicId,
        evidence: [expect.objectContaining({ cardId: evidenceCardId })],
      }),
    ]);
    expect(
      (await jobs.read(seriesId, ownerId)).report?.document.topics,
    ).toEqual([
      expect.objectContaining({
        id: topicId,
        status: 'resolved',
        cardCount: 4,
        title: 'Reviewed manual title',
        observation: 'Reviewed manual observation.',
        observationStale: false,
      }),
    ]);
    const { rows: members } = await pool.query<{ cardId: string }>(
      'SELECT card_id AS "cardId" FROM retro_analytics.report_topic_members WHERE series_id=$1 AND topic_id=$2',
      [seriesId, topicId],
    );
    expect(members.map(({ cardId }) => cardId).sort()).toEqual(
      [...core.cardIds, ...extra.cardIds].sort(),
    );
  });

  it('recovers the exact approved group after a previous report lost its anchors', async () => {
    let fixture = await createSeries(pool, 0, 2);
    const repository = new BoardsRepository(pool);
    const { seriesId, ownerId } = fixture;
    const core = cardGroup(fixture, 0, 'Established topic');
    const extra = cardGroup(fixture, 1, 'Lost branch');
    await publishResult(fixture, { topics: [core] });
    const topicId = (await jobs.read(seriesId, ownerId)).report!.document
      .topics[0].id!;
    const basis = { ...core, id: topicId };
    await publishResult(fixture, {
      topics: [basis],
      proposals: [
        {
          kind: 'match',
          group: extra,
          choices: [
            { kind: 'existing', topicId, topic: extra },
            { kind: 'new', topic: extra },
          ],
        },
      ],
    });
    const {
      rows: [{ id, payload }],
    } = await pool.query<{ id: string; payload: unknown }>(
      'SELECT id,payload FROM retro_analytics.moderation_proposals WHERE series_id=$1',
      [seriesId],
    );
    await repository.transaction(async (db) => {
      const view = await jobs.readModerationOn(db, seriesId, ownerId);
      await jobs.changeModerationOn(
        db,
        seriesId,
        fixture.boardIds[1],
        ownerId,
        view.revision,
        {
          kind: 'decide_match',
          proposalId: id,
          choiceId: view.proposals[0].choices!.find(
            ({ kind }) => kind === 'existing',
          )!.id,
        },
      );
    });
    const restoreOldFailure = () =>
      repository.transaction(async (db) => {
        await db.query(
          'DELETE FROM retro_analytics.report_topic_members WHERE series_id=$1 AND topic_id=$2 AND card_id=ANY($3::uuid[])',
          [seriesId, topicId, extra.cardIds],
        );
        await db.query(
          'DELETE FROM retro_analytics.topic_members WHERE series_id=$1 AND topic_id=$2 AND card_id=ANY($3::uuid[])',
          [seriesId, topicId, extra.cardIds],
        );
        await db.query(
          "UPDATE retro_analytics.report_topics SET observation='' WHERE series_id=$1 AND topic_id=$2",
          [seriesId, topicId],
        );
        await db.query(
          `UPDATE retro_analytics.reports SET document=jsonb_set(document,'{topics,0}',
          (document->'topics'->0) || jsonb_build_object('cardCount',2,'meetings',$2::jsonb,'observation','')) WHERE series_id=$1`,
          [seriesId, JSON.stringify(basis.meetings)],
        );
        await db.query(
          'INSERT INTO retro_analytics.moderation_proposals(series_id,id,payload) VALUES($1,$2,$3)',
          [seriesId, id, payload],
        );
      });

    await restoreOldFailure();
    await publishResult(fixture, { topics: [basis, extra] });
    expect(
      (await jobs.read(seriesId, ownerId)).report?.document.topics,
    ).toEqual([
      expect.objectContaining({
        id: topicId,
        cardCount: 4,
        observation: basis.observation,
        observationStale: true,
      }),
    ]);
    expect(
      (
        await repository.transaction((db) =>
          jobs.readModerationOn(db, seriesId, ownerId),
        )
      ).proposals,
    ).toEqual([]);

    await restoreOldFailure();
    await pool.query(
      "UPDATE column_cards SET text='Genuinely changed content' WHERE id=$1",
      [extra.cardIds[0]],
    );
    fixture = {
      ...fixture,
      snapshot: await repository.transaction((db) =>
        buildAnalyticsSourceSnapshot(db, seriesId, ownerId),
      ),
    };
    await publishResult(fixture, { topics: [basis, extra] });
    expect(
      (await jobs.read(seriesId, ownerId)).report?.document.topics,
    ).toEqual([
      expect.objectContaining({ id: topicId, cardCount: 2 }),
      expect.objectContaining({ title: 'Lost branch', cardCount: 2 }),
    ]);
  });

  it('replays a chosen new topic once and keeps an exact omitted proposal dismissed', async () => {
    const fixture = await createSeries(pool, 0, 3);
    const repository = new BoardsRepository(pool);
    const { seriesId, ownerId } = fixture;
    const kept = cardGroup(fixture, 0, 'Unrelated normal topic');
    const created = cardGroup(fixture, 1, 'Chosen new topic');
    const omitted = cardGroup(fixture, 2, 'Omitted group');
    const proposals = [created, omitted].map((topic) => ({
      kind: 'match' as const,
      group: topic,
      choices: [{ kind: 'new' as const, topic }],
    }));
    const decision = (title: string, include: boolean) =>
      repository.transaction(async (db) => {
        const view = await jobs.readModerationOn(db, seriesId, ownerId);
        const proposal = view.proposals
          .filter(({ kind }) => kind === 'match')
          .find((item) => item.title === title)!;
        return jobs.changeModerationOn(
          db,
          seriesId,
          fixture.boardIds[1],
          ownerId,
          view.revision,
          {
            kind: 'decide_match',
            proposalId: proposal.id,
            choiceId: include ? proposal.choices![0].id : null,
          },
        );
      });
    await publishResult(fixture, { topics: [kept], proposals });
    await decision(created.title, true);
    await decision(omitted.title, false);
    const confirmed = (await jobs.read(seriesId, ownerId)).report!.document
      .topics;
    const unchangedId = confirmed.find(({ title }) => title === kept.title)!.id;
    const chosenId = confirmed.find(({ title }) => title === created.title)!.id;
    await publishResult(fixture, {
      topics: [
        { ...kept, id: unchangedId },
        { ...created, id: chosenId },
      ],
      proposals,
    });
    expect(
      (await jobs.read(seriesId, ownerId)).report!.document.topics,
    ).toEqual([
      expect.objectContaining({ id: unchangedId, cardCount: 2 }),
      expect.objectContaining({ id: chosenId, cardCount: 2 }),
    ]);
    expect(
      (
        await repository.transaction((db) =>
          jobs.readModerationOn(db, seriesId, ownerId),
        )
      ).proposals,
    ).toEqual([]);
  });

  it('deduplicates concurrent and terminal replays without accepting parameter drift', async () => {
    const fixture = await createSeries(pool);
    const request = input(fixture);
    const submissions = await Promise.all([
      jobs.submit(request),
      jobs.submit(request),
    ]);
    expect(submissions[0].id).toBe(submissions[1].id);
    const [persisted] = await rows(fixture.seriesId);
    expect(await rows(fixture.seriesId)).toHaveLength(1);
    expect(persisted.state).toBe('queued');
    expect(JSON.stringify(persisted.manifest)).not.toContain(CARD_TEXT);
    await expect(
      jobs.submit({
        ...request,
        routes: {
          ...routes,
          generative: { ...routes.generative, fingerprint: 'c'.repeat(64) },
        },
      }),
    ).rejects.toMatchObject({ code: 'ANALYTICS_JOB_COMMAND_CONFLICT' });
    await expect(jobs.submit(input(fixture))).rejects.toMatchObject({
      code: 'ANALYTICS_JOB_ALREADY_PENDING',
    });
    await jobs.cancel(fixture.seriesId, persisted.id, fixture.ownerId);
    await jobs.submit(request);
    expect(await rows(fixture.seriesId)).toEqual([
      expect.objectContaining({ id: persisted.id, state: 'cancelled' }),
    ]);
  });

  it('records an expired queued job without any durable send', async () => {
    const fixture = await createSeries(pool);
    const queued = await jobs.submit(input(fixture));
    await pool.query(
      `UPDATE retro_analytics.jobs
      SET created_at=clock_timestamp()-interval '2 days',deadline_at=clock_timestamp()-interval '1 day'
      WHERE id=$1`,
      [queued.id],
    );
    expect(await jobs.claim(randomUUID())).toBeNull();
    expect(await rows(fixture.seriesId)).toEqual([
      expect.objectContaining({
        id: queued.id,
        state: 'expired',
        embedding_sends: 0,
        generative_sends: 0,
        outcome_code: 'ANALYTICS_JOB_EXPIRED',
      }),
    ]);
  });

  it('admits one running job across independent claimants and then advances another series', async () => {
    const first = await createSeries(pool);
    const second = await createSeries(pool);
    await jobs.submit(input(first));
    await jobs.submit(input(second));
    const otherPool = connection(
      new URL(process.env.ANALYTICS_JOBS_QA_DSN!),
      JOBS_DB,
    );
    try {
      const other = new AnalyticsJobs(otherPool, { authorize });
      const workerA = randomUUID();
      const workerB = randomUUID();
      const claimed = await Promise.all([
        jobs.claim(workerA),
        other.claim(workerB),
      ]);
      expect(claimed.filter(Boolean)).toHaveLength(1);
      const [running] = await rows(first.seriesId);
      const [waiting] = await rows(second.seriesId);
      expect(running.state).toBe('running');
      expect([workerA, workerB]).toContain(running.lease_owner);
      expect(waiting.state).toBe('queued');
      await jobs.cancel(first.seriesId, running.id, first.ownerId);
      await jobs.fail(
        claimed.find((claim) => claim !== null)!,
        'ANALYTICS_JOB_CANCELLED',
      );
      await claimOne(other);
      expect(await rows(second.seriesId)).toEqual([
        expect.objectContaining({ id: waiting.id, state: 'running' }),
      ]);
    } finally {
      await otherPool.end();
    }
  });

  it('fences an expired lease before intent and lets a current claimant continue', async () => {
    const fixture = await createSeries(pool);
    await jobs.submit(input(fixture));
    const first = await claimOne();
    const [before] = await rows(fixture.seriesId);
    await expireLease(before.id);
    const second = await claimOne();
    const [after] = await rows(fixture.seriesId);
    expect(after.id).toBe(before.id);
    expect(after.lease_owner).not.toBe(before.lease_owner);
    expect(Number(after.fence)).toBeGreaterThan(Number(before.fence));
    await expect(jobs.heartbeat(first)).resolves.toBe(false);
    await expect(
      jobs.authorizeSend(first, 'embedding', 0),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_JOB_LEASE_LOST',
    });
    await expect(
      jobs.complete(first, report(fixture, 'Superseded claimant')),
    ).rejects.toMatchObject({
      code: 'ANALYTICS_JOB_LEASE_LOST',
    });
    await jobs.authorizeSend(second, 'embedding', 0);
    expect(await rows(fixture.seriesId)).toEqual([
      expect.objectContaining({
        id: before.id,
        state: 'running',
        embedding_sends: 1,
      }),
    ]);
  });

  it('does not retry after an expired lease with committed intent and requires a fresh command', async () => {
    const fixture = await createSeries(pool);
    const saved = await putReport(
      fixture,
      'Previously approved deployment handoff',
    );
    const request = input(fixture);
    await jobs.submit(request);
    const first = await claimOne();
    await jobs.authorizeSend(first, 'embedding', 0);
    const [, running] = await rows(fixture.seriesId);
    await expireLease(running.id);
    expect(await jobs.claim(randomUUID())).toBeNull();
    const [, expired] = await rows(fixture.seriesId);
    expect(expired).toMatchObject({
      state: 'failed',
      embedding_sends: 1,
      generative_sends: 0,
    });
    expect(expired.outcome_code).toBe('ANALYTICS_JOB_DELIVERY_UNKNOWN');
    await jobs.submit(request);
    expect(await jobs.claim(randomUUID())).toBeNull();
    expect(await rows(fixture.seriesId)).toHaveLength(2);
    expect(await savedReport(fixture.seriesId)).toEqual(saved);
    await jobs.submit(input(fixture));
    await claimOne();
    expect(await rows(fixture.seriesId)).toHaveLength(3);
  });

  it.each([false, true])(
    'cancels a running job with earlier committed intent %s',
    async (sendFirst) => {
      const fixture = await createSeries(pool);
      const saved = await putReport(fixture, 'Existing deployment handoff');
      const service = new AnalyticsJobs(pool, {
        authorize,
        reserve: budgetEvent('reserve'),
        consume: budgetEvent('consume'),
        release: budgetEvent('release'),
      });
      await service.submit(input(fixture));
      const claim = await claimOne(service);
      const [, running] = await rows(fixture.seriesId);
      if (sendFirst) {
        await service.authorizeSend(claim, 'embedding', 0);
        await expect(
          service.authorizeSend(claim, 'embedding', 0),
        ).rejects.toMatchObject({
          code: 'ANALYTICS_JOB_SEND_ORDER',
        });
        await service.authorizeSend(claim, 'embedding', 1);
      }
      const cancellation = await service.cancel(
        fixture.seriesId,
        running.id,
        fixture.ownerId,
      );
      expect(cancellation.state).toBe('running');
      expect(cancellation.cancelRequestedAt).toBeInstanceOf(Date);
      await expect(service.heartbeat(claim)).resolves.toBe(false);
      await expect(
        service.authorizeSend(claim, 'generative', 0),
      ).rejects.toMatchObject({
        code: 'ANALYTICS_JOB_CANCELLED',
      });
      await expect(
        service.complete(
          claim,
          report(fixture, 'Late output after cancellation'),
        ),
      ).rejects.toMatchObject({
        code: 'ANALYTICS_JOB_CANCELLED',
      });
      await service.fail(claim, 'ANALYTICS_JOB_CANCELLED');
      expect((await rows(fixture.seriesId))[1]).toMatchObject({
        id: running.id,
        state: 'cancelled',
        embedding_sends: sendFirst ? 2 : 0,
        generative_sends: 0,
      });
      expect(await budgetEvents(running.id)).toEqual([
        'embedding:reserve',
        'generative:reserve',
        sendFirst ? 'embedding:consume' : 'embedding:release',
        'generative:release',
      ]);
      expect(await savedReport(fixture.seriesId)).toEqual(saved);
    },
  );

  it('rejects publication after a committed card writer shifted an approved source', async () => {
    const fixture = await createSeries(pool);
    const saved = await putReport(
      fixture,
      'Previously approved deployment handoff',
    );
    await jobs.submit(input(fixture));
    const claim = await claimOne();
    await jobs.authorizeSend(claim, 'generative', 0);
    const [meeting] = fixture.snapshot.meetings;
    const cards = new CardsRepository(pool);
    let publishBlockedByWriter = false;
    await new BoardsRepository(pool)
      .withBoardTransaction(meeting.id, async ({ client }) => {
        const {
          rows: [{ pid }],
        } = await client.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        await cards.editCard(
          meeting.id,
          meeting.cards[0].id,
          'Corrected synthetic observation',
          client,
        );
        const publication = expect(
          jobs.complete(
            claim,
            report(fixture, 'Late output for changed source'),
          ),
        ).rejects.toMatchObject({ code: 'ANALYTICS_JOB_SOURCE_CHANGED' });
        for (
          let attempt = 0;
          attempt < 50 && !publishBlockedByWriter;
          attempt++
        ) {
          const {
            rows: [{ blocked }],
          } = await pool.query<{ blocked: boolean }>(
            `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS blocked`,
            [pid],
          );
          publishBlockedByWriter = blocked;
          if (!blocked) await delay(10);
        }
        // Returning the promise itself would wait before releasing the board lock.
        return { publication };
      })
      .then(({ publication }) => publication);
    expect(publishBlockedByWriter).toBe(true);
    await jobs.fail(claim, 'ANALYTICS_JOB_SOURCE_CHANGED');
    expect(await savedReport(fixture.seriesId)).toEqual(saved);
    expect((await rows(fixture.seriesId))[1]).toMatchObject({
      state: 'failed',
      outcome_code: 'ANALYTICS_JOB_SOURCE_CHANGED',
    });
  });

  it('publishes the approved snapshot after two further meetings close', async () => {
    const fixture = await createSeries(pool, 2);
    await jobs.submit(input(fixture));
    const claim = await claimOne();
    const boards = new BoardsRepository(pool);
    for (const boardId of fixture.boardIds.slice(2)) {
      await boards.withBoardTransaction(boardId, ({ client }) =>
        client.query("UPDATE boards SET phase='closed' WHERE id=$1", [boardId]),
      );
    }
    const current = await boards.transaction((db) =>
      buildAnalyticsSourceSnapshot(db, fixture.seriesId, fixture.ownerId),
    );
    expect(current.meetings.map(({ id }) => id)).toEqual(fixture.boardIds);
    const approved = await jobs.sourceForClaim(claim);
    expect(approved).toEqual(fixture.snapshot);
    await jobs.authorizeSend(claim, 'generative', 0);
    await jobs.complete(
      claim,
      report(fixture, 'Two approved deployment handoffs'),
    );
    expect((await rows(fixture.seriesId))[0].state).toBe('succeeded');
    expect((await savedReport(fixture.seriesId))?.document).toMatchObject(
      presentation(fixture, 'Two approved deployment handoffs'),
    );
    await expect(
      jobs.read(fixture.seriesId, fixture.ownerId),
    ).resolves.toMatchObject({
      report: {
        snapshotDigest: fixture.snapshot.digest,
        document: presentation(fixture, 'Two approved deployment handoffs'),
      },
      reportUnavailable: false,
      staleReasons: ['new_meetings'],
    });
    const { rows: links } = await pool.query<{ board_id: string }>(
      'SELECT board_id FROM retro_analytics.report_sources WHERE series_id=$1',
      [fixture.seriesId],
    );
    expect(links.map(({ board_id }) => board_id).sort()).toEqual(
      fixture.boardIds.slice(0, 2).sort(),
    );
  });

  it.each([false, true])(
    'projects visibility after restoring a %s edited source',
    async (editedBeforeRestore) => {
      const fixture = await createSeries(pool);
      const title = 'Previously approved deployment handoff';
      const saved = await putReport(fixture, title);
      const [meeting] = fixture.snapshot.meetings;
      const boards = new BoardsRepository(pool);
      const trash = new BoardTrashRepository(pool);
      const cards = new CardsRepository(pool);
      const projection = () => jobs.read(fixture.seriesId, fixture.ownerId);
      const visible = {
        report: {
          generationId: saved.generation_id,
          document: presentation(fixture, title),
        },
        reportUnavailable: false,
      };
      const hidden = {
        report: null,
        reportUnavailable: true,
        staleReasons: [],
      };
      const edit = () =>
        boards.withBoardTransaction(meeting.id, ({ client }) =>
          cards.editCard(
            meeting.id,
            meeting.cards[0].id,
            'Later source correction',
            client,
          ),
        );
      const changeLifecycle = (transition: 'trash' | 'restore' | 'purge') =>
        boards.transaction(async (db) => {
          const board = await trash.lock(db, meeting.id);
          if (!board) throw new Error('Expected the source board to exist');
          await trash.lockSeries(db, board);
          if (transition === 'trash')
            return trash.markTrashed(db, board, fixture.ownerId);
          if (transition === 'restore') return trash.restore(db, board);
          expect(await trash.purge(db, board)).toBe(true);
        });
      await expect(projection()).resolves.toMatchObject({
        ...visible,
        staleReasons: [],
      });
      if (editedBeforeRestore) {
        await edit();
        await expect(projection()).resolves.toMatchObject({
          ...visible,
          staleReasons: ['source_content_changed'],
        });
      }
      await changeLifecycle('trash');
      await expect(projection()).resolves.toMatchObject(hidden);
      expect(await savedReport(fixture.seriesId)).toEqual(saved);
      await changeLifecycle('restore');
      if (editedBeforeRestore) {
        await expect(projection()).resolves.toMatchObject(hidden);
      } else {
        await expect(projection()).resolves.toMatchObject({
          ...visible,
          staleReasons: [],
        });
        await edit();
        await expect(projection()).resolves.toMatchObject({
          ...visible,
          staleReasons: ['source_content_changed'],
        });
      }
      await changeLifecycle('trash');
      await changeLifecycle('purge');
      await expect(projection()).resolves.toMatchObject(hidden);
      expect(await savedReport(fixture.seriesId)).toBeUndefined();
    },
  );

  it('does not send again or replace the report after a loopback provider drops an in-flight reply', async () => {
    const fixture = await createSeries(pool);
    const saved = await putReport(fixture, 'Existing deployment handoff');
    const server = await localProvider();
    const reply = latch();
    let run: Promise<boolean> | undefined;
    try {
      const request = input(fixture);
      const queued = await jobs.submit(request);
      server.reply({ gate: reply.wait, drop: true });
      const worker = new AnalyticsJobWorker(jobs, localExecution(server.port));
      run = worker.runOne();
      await Promise.race([
        server.waitFor(1),
        run.then(() => {
          throw new Error('Worker finished before any provider request');
        }),
      ]);
      expect((await rows(fixture.seriesId))[1]).toMatchObject({
        id: queued.id,
        state: 'running',
        embedding_sends: 1,
      });
      reply.release();
      await expect(run).resolves.toBe(true);
      await expect(jobs.submit(request)).resolves.toMatchObject({
        id: queued.id,
        state: 'failed',
      });
      await expect(worker.runOne()).resolves.toBe(false);
      expect((await rows(fixture.seriesId))[1]).toMatchObject({
        embedding_sends: 1,
        generative_sends: 0,
        outcome_code: 'ANALYTICS_JOB_DELIVERY_UNKNOWN',
      });
      expect(server.captured.map(({ path }) => path)).toEqual([
        '/v1/embeddings',
      ]);
      expect(await savedReport(fixture.seriesId)).toEqual(saved);
    } finally {
      reply.release();
      await server.close();
      await run;
    }
  });

  it('keeps the existing Summary read and consent preview available without pgvector', async () => {
    const config = validateConfig({
      version: 1,
      app: {
        publicOrigins: ['http://localhost:3000'],
        allowInsecureLocalhost: true,
      },
      database: databaseFromUrl(baseUrl.toString()),
      auth: { jwtSecret: FIXTURE_SECRET },
      ai: { analytics: { enabled: true }, summary: syntheticAiSummary() },
    });
    const capability = new AnalyticsVectorCapability(config, basePool);
    const sessions = new SessionService(basePool, new SecuritySettings(config));
    const summary = new AiSummaryService(
      new AiSummaryRepository(basePool, new SqlClock()),
      sessions,
      config,
    );
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      await capability.onApplicationBootstrap();
      expect(capability.status).toBe('missing');
      expect(capability.storageReady).toBe(false);
      expect(warn.mock.calls.flat().join(' ')).toContain(
        'AI_ANALYTICS_VECTOR_MISSING',
      );
      const fixture = await createSeries(basePool);
      const user: AuthUserExtended = {
        sub: fixture.ownerId,
        name: fixture.name,
        type: 'google',
        avatarUrl: null,
      };
      await registerPrincipal(user, basePool, sessions);
      const boardId = fixture.boardIds[0];
      await expect(summary.read(user, boardId)).resolves.toMatchObject({
        capabilities: { canGenerate: true },
      });
      const issuedAt = Date.now();
      const preview = await summary.preview(user, boardId, {
        issuedAt,
        commandId: `${issuedAt}:${randomUUID()}`,
      });
      expect(typeof preview.previewToken).toBe('string');
      expect(preview.previewToken.length).toBeGreaterThan(0);
    } finally {
      warn.mockRestore();
      sessions.onModuleDestroy();
    }
  });

  function systemServices() {
    const raw = syntheticAiSummary();
    const config = validateConfig({
      version: 1,
      app: {
        publicOrigins: ['http://localhost:3000'],
        allowInsecureLocalhost: true,
      },
      database: databaseFromUrl(process.env.ANALYTICS_JOBS_QA_DSN!),
      auth: { jwtSecret: FIXTURE_SECRET },
      ai: {
        summary: {
          ...raw,
          quotas: { systemDailyLimit: 1 },
          default: { ...raw.default, allowForAnalytics: true },
        },
        analytics: {
          enabled: true,
          egress: raw.egress,
          embedding: { default: raw.default, quotas: { systemDailyLimit: 2 } },
        },
      },
    });
    const sessions = new SessionService(pool, new SecuritySettings(config));
    const summary = new AiSummaryService(
      new AiSummaryRepository(pool, new SqlClock()),
      sessions,
      config,
    );
    const connection = new AnalyticsRoutes(config, summary, sessions);
    const service = new AnalyticsJobs(pool, connection.hooks);
    return { config, sessions, summary, connection, service };
  }

  async function systemInput(
    fixture: SeriesFixture,
    connection: AnalyticsRoutes,
  ) {
    const frozen = await new BoardsRepository(pool).transaction(async (db) => {
      const embedding = await connection.resolve(
        db,
        fixture.ownerId,
        'embedding',
        routes.embedding.selection,
      );
      const generative = await connection.resolve(
        db,
        fixture.ownerId,
        'generative',
        routes.generative.selection,
      );
      return {
        embedding: {
          ...routes.embedding,
          fingerprint: embedding.route.fingerprint,
        },
        generative: {
          ...routes.generative,
          fingerprint: generative.route.fingerprint,
        },
      };
    });
    return { ...input(fixture), routes: frozen };
  }

  it('reserves the real shared generative quota and restores Summary preview after queued cancellation', async () => {
    const { sessions, summary, connection, service } = systemServices();
    try {
      const fixture = await createSeries(pool);
      const submission = await service.submit(
        await systemInput(fixture, connection),
      );
      const accounting = async () =>
        (
          await pool.query<{ scope: string; state: string }>(
            `SELECT 'embedding' AS scope,state FROM retro_analytics.embedding_quota WHERE proof_job_id=$1
           UNION ALL SELECT operation AS scope,state FROM public.ai_summary_daily_quota WHERE proof_job_id=$1
           ORDER BY scope`,
            [submission.id],
          )
        ).rows;
      expect(await accounting()).toEqual([
        { scope: 'analytics', state: 'reserved' },
        { scope: 'embedding', state: 'reserved' },
      ]);
      const owner: AuthUserExtended = {
        sub: fixture.ownerId,
        name: fixture.name,
        type: 'google',
        avatarUrl: null,
      };
      await registerPrincipal(owner, pool, sessions);
      const preview = () => {
        const issuedAt = Date.now();
        return summary.preview(owner, fixture.boardIds[0], {
          issuedAt,
          commandId: `${issuedAt}:${randomUUID()}`,
        });
      };
      await expect(preview()).rejects.toThrow('AI_DAILY_QUOTA_EXCEEDED');
      await service.cancel(fixture.seriesId, submission.id, fixture.ownerId);
      expect(await accounting()).toEqual([
        { scope: 'analytics', state: 'released' },
        { scope: 'embedding', state: 'released' },
      ]);
      const afterCancellation = await preview();
      expect(typeof afterCancellation.previewToken).toBe('string');
      expect(afterCancellation.previewToken.length).toBeGreaterThan(0);
    } finally {
      sessions.onModuleDestroy();
    }
  });

  it('publishes an empty report and releases generative quota for single-meeting clusters', async () => {
    const fixture = await createSeries(pool, 0, 2);
    const server = await localProvider();
    const { sessions, connection, service } = systemServices();
    try {
      const submission = await service.submit(
        await systemInput(fixture, connection),
      );
      server.reply({ body: { data: [{ index: 0, embedding: [1, 0] }] } });
      server.reply({
        body: {
          data: [
            { index: 0, embedding: [1, 0] },
            { index: 1, embedding: [0, 1] },
            { index: 2, embedding: [0, 1] },
          ],
        },
      });
      const worker = new AnalyticsJobWorker(
        service,
        localExecution(server.port),
      );
      await expect(worker.runOne()).resolves.toBe(true);
      expect(server.captured.map(({ path }) => path)).toEqual([
        '/v1/embeddings',
        '/v1/embeddings',
      ]);
      expect((await rows(fixture.seriesId))[0]).toMatchObject({
        id: submission.id,
        state: 'succeeded',
        embedding_sends: 2,
        generative_sends: 0,
      });
      expect(await savedReport(fixture.seriesId)).toEqual({
        generation_id: submission.id,
        document: { topics: [] },
      });
      const { rows: accounting } = await pool.query<{ state: string }>(
        `SELECT state FROM public.ai_summary_daily_quota
         WHERE proof_job_id=$1 AND operation='analytics'`,
        [submission.id],
      );
      expect(accounting).toEqual([{ state: 'released' }]);
    } finally {
      sessions.onModuleDestroy();
      await server.close();
    }
  });

  it('recovers from a transient PostgreSQL claim lock timeout without restarting the analytics worker', async () => {
    const { config, sessions, summary, connection, service } = systemServices();
    const abort = new AbortController();
    const deferred = latch();
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation((message: unknown) => {
        if (message === 'AI_ANALYTICS_POLL_DEFERRED') deferred.release();
      });
    let runtime: Promise<void> | undefined;
    try {
      const fixture = await createSeries(pool, 0, 0);
      const submission = await service.submit(
        await systemInput(fixture, connection),
      );
      await new BoardsRepository(pool).transaction(async (db) => {
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('retro-analytics-claim-v1',0))",
        );
        runtime = runAnalyticsWorker(config, summary, sessions, abort.signal);
        const guard = new AbortController();
        try {
          await Promise.race([
            deferred.wait,
            runtime.then(() => {
              throw new Error(
                'Analytics worker exited while there was a queued job',
              );
            }),
            delay(7000, undefined, { signal: guard.signal }).then(() => {
              throw new Error(
                'Analytics worker did not report the expected claim lock timeout',
              );
            }),
          ]);
        } finally {
          guard.abort();
        }
        expect((await rows(fixture.seriesId))[0].state).toBe('queued');
      });
      let state = 'queued';
      for (
        let attempt = 0;
        attempt < 120 && (state === 'queued' || state === 'running');
        attempt++
      ) {
        await delay(50);
        state = (await rows(fixture.seriesId))[0].state;
      }
      expect((await rows(fixture.seriesId))[0]).toMatchObject({
        id: submission.id,
        state: 'succeeded',
        embedding_sends: 0,
        generative_sends: 0,
      });
      expect(await savedReport(fixture.seriesId)).toEqual({
        generation_id: submission.id,
        document: { topics: [] },
      });
      expect(warn.mock.calls).toEqual([['AI_ANALYTICS_POLL_DEFERRED']]);
    } finally {
      abort.abort();
      try {
        await runtime;
      } finally {
        sessions.onModuleDestroy();
        warn.mockRestore();
      }
    }
  });
});
