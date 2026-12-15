import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Client, Pool, type PoolClient } from 'pg';
import { loadConfig, type AppConfig } from '../../scripts/app-config.cjs';
import { runMigrations } from '../../scripts/migrate.cjs';
import {
  latch,
  localProvider,
  protocolSuccess,
} from '../../test/ai-transport-fixtures';
import { registeredToken, registerPrincipal } from '../../test/auth-fixture';
import {
  databaseFromUrl,
  FIXTURE_SECRET,
  syntheticAiSummary,
} from '../../test/config-fixture';
import { workerMain } from '../ai-summary/worker-main';
import { AiSummaryService } from '../ai-summary/service';
import { AppModule } from '../app.module';
import type { AuthUserExtended } from '../auth/auth.context';
import { SessionService } from '../auth/session.service';
import { BoardsRepository } from '../boards/boards.repository';
import { configureApplication } from '../bootstrap';
import { AnalyticsVectorCapability } from './capability';
import { AnalyticsJobs, type AnalyticsJobReport } from './jobs';
import { createAnalyticsRouteResolvers } from './route-policy';
import { AnalyticsRoutes } from './routes';
import {
  ANALYTICS_VECTOR_CACHE_LIMITS,
  storeAnalyticsVectorCache,
} from './vector-cache';
import { buildAnalyticsSourceSnapshot } from './source';

const describeLifecycle =
  process.env.RUN_ANALYTICS_LIFECYCLE_PG_TESTS === '1'
    ? describe
    : describe.skip;
const DATABASE = 'retro_analytics_lifecycle_qa';
const UPGRADE_DATABASE = 'retro_analytics_lifecycle_upgrade_qa';
const ORIGIN = 'http://localhost:3000';
const PREFIX = '/qa-topic-review';
const LEGACY_TITLE = 'Legacy review queue backlog';
const GENERATED_TITLE = 'Current review queue backlog';
const CARD_TEXT = 'Review requests sit in the queue until the next handoff.';

function arrayContaining(values: unknown[]): unknown {
  return expect.arrayContaining(values) as unknown;
}

type ClientQuery = (this: Client, ...args: unknown[]) => unknown;

function spyOnClientQuery(
  observe: (query: ClientQuery, client: Client, args: unknown[]) => unknown,
) {
  // The driver accepts both callbacks and promises. Preserve the receiver and
  // forward all arguments while observing the calls used by this test.
  const prototype: { query: ClientQuery } = Client.prototype;
  const query = Reflect.get(prototype, 'query');
  return jest.spyOn(prototype, 'query').mockImplementation(function (
    this: Client,
    ...args
  ) {
    return observe(query, this, args);
  });
}

type Actor = AuthUserExtended;
type Source = { boardId: string; cardId: string; columnId: string };
type PublishedTopic = {
  id: string;
  title: string;
  observation: string;
  status: 'open' | 'resolved';
  resolvedAt?: string | null;
  reopenedAt?: string | null;
  observationStale?: boolean;
  meetings: { id: string; order: number; cardCount: number }[];
  sources: { boardId: string; cardId: string }[];
};
type Published = { generationId: string; topics: PublishedTopic[] };
type EvidenceCard = {
  boardId: string | null;
  cardId: string;
  order: number | null;
  text: string | null;
};
type Proposal = {
  id: string;
  kind: 'match' | 'recurrence';
  title?: string;
  cardCount?: number | null;
  meetingCount?: number | null;
  topicId?: string;
  choices?: {
    id: string;
    title: string;
    topicId?: string | null;
    evidence: EvidenceCard[];
  }[];
  evidence?: EvidenceCard[];
};
type Moderation = {
  revision: string;
  proposals: Proposal[];
  topics: PublishedTopic[];
};
type Status = {
  report: Published | null;
  reportState: 'current' | 'stale' | 'unavailable' | 'none';
  canModerate?: boolean;
  moderationRevision?: string | null;
};
type CardPage = {
  revision: string;
  rows: { boardId: string; cardId: string; order: number; text: string }[];
  nextAfter: string | null;
};
type PublishedCardPage = {
  generationId: string;
  revision: string;
  mode: 'composition' | 'examples';
  rows: {
    cardId: string;
    order: number;
    text: string;
    columnName: string;
    createdAt: string;
  }[];
  nextAfter: string | null;
};
type CombinedCardPage = Omit<PublishedCardPage, 'generationId' | 'rows'> & {
  generationId: string | null;
  rows: {
    cardId: string;
    order: number | null;
    text: string | null;
    columnName: string | null;
    columnColor: string | null;
    meetingName: string | null;
    meetingDate: string | null;
    createdAt: string | null;
    excluded: boolean;
  }[];
};
type PageCursor = Pick<PublishedCardPage, 'revision' | 'nextAfter'>;
type Fixture = {
  pool: Pool;
  config: AppConfig;
  jobs: AnalyticsJobs;
  legacy?: SeriesRows;
  repository: BoardsRepository;
  server: Awaited<ReturnType<typeof localProvider>>;
  startWorker: () => void;
  sessions: SessionService;
  send: (
    path: string,
    user?: Actor,
    method?: string,
    body?: unknown,
  ) => Promise<Response>;
};

function actor(name: string, sub: string = randomUUID()): Actor {
  return { sub, name, type: 'google', avatarUrl: null };
}

async function withFixture(
  test: (fixture: Fixture) => Promise<void>,
  upgrade = false,
) {
  const expectedDatabase = upgrade ? UPGRADE_DATABASE : DATABASE;
  const dsn = upgrade
    ? process.env.ANALYTICS_LIFECYCLE_UPGRADE_QA_DSN
    : process.env.ANALYTICS_LIFECYCLE_QA_DSN;
  if (!dsn)
    throw new Error('An explicit Analytics lifecycle QA DSN is required');
  const database = databaseFromUrl(dsn);
  if (
    database.host !== 'db' ||
    database.port !== 5432 ||
    database.name !== expectedDatabase
  )
    throw new Error(
      'Analytics lifecycle QA requires its isolated db:5432 database',
    );
  const pool = new Pool({
    connectionString: dsn,
    max: 6,
    statement_timeout: 8000,
  });
  const abort = new AbortController();
  let app: NestExpressApplication | undefined;
  let server: Awaited<ReturnType<typeof localProvider>> | undefined;
  let worker: Promise<void> | undefined;
  let directory: string | undefined;
  try {
    const identity = await pool.query(
      `SELECT current_database() AS database, host(inet_server_addr()) AS ip,
        (SELECT system_identifier::text FROM pg_control_system()) AS system,
        (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector,
        ARRAY(SELECT version FROM retro_analytics.schema_migrations ORDER BY version) AS ledger`,
    );
    expect(process.env.ANALYTICS_LIFECYCLE_QA_IP).toBeTruthy();
    expect(process.env.ANALYTICS_LIFECYCLE_QA_SYSTEM).toBeTruthy();
    expect(identity.rows).toEqual([
      {
        database: expectedDatabase,
        ip: process.env.ANALYTICS_LIFECYCLE_QA_IP,
        system: process.env.ANALYTICS_LIFECYCLE_QA_SYSTEM,
        vector: '0.8.7',
        ledger: upgrade ? [1, 2] : [1, 2, 3, 4, 5],
      },
    ]);
    server = await localProvider();
    const endpointOrigin = `http://127.0.0.1:${server.port}`;
    const egress = {
      requireProxy: false,
      rules: [
        {
          id: 'loopback',
          endpointOrigin,
          basePath: '/v1',
          allowPublicAddresses: false,
          allowedCidrs: ['127.0.0.1/32'],
        },
      ],
    };
    const summary = syntheticAiSummary();
    const route = {
      ...summary.default,
      baseUrl: endpointOrigin + '/v1',
      auth: { mode: 'none' },
    };
    directory = await mkdtemp(join(tmpdir(), 'retro-topic-lifecycle-qa-'));
    const configFile = join(directory, 'fixture.json');
    await writeFile(
      configFile,
      JSON.stringify({
        version: 1,
        database,
        app: {
          publicOrigins: [ORIGIN],
          allowInsecureLocalhost: true,
          basePath: PREFIX,
        },
        auth: { jwtSecret: FIXTURE_SECRET },
        ai: {
          summary: {
            ...summary,
            default: { ...route, allowForAnalytics: true },
            quotas: { systemDailyLimit: 10 },
            egress,
          },
          analytics: {
            enabled: true,
            embedding: { default: route, quotas: { systemDailyLimit: 10 } },
            egress,
          },
        },
      }),
      { mode: 0o600 },
    );
    const config = loadConfig(configFile);
    const repository = new BoardsRepository(pool);
    const legacy = upgrade ? await seedSeriesRows(repository, true) : undefined;
    if (legacy) {
      const partial = new AnalyticsVectorCapability(config, pool);
      await partial.onApplicationBootstrap();
      expect(partial.status).toBe('installed');
      expect(partial.storageReady).toBe(false);
      await storeVectors(repository, config, legacy);
      const previousAnalytics = await mkdtemp(
        join(directory, 'analytics-004-'),
      );
      for (const migration of [
        '001_vector_cache.sql',
        '002_jobs_and_reports.sql',
        '003_topic_review.sql',
        '004_topic_moderation.sql',
      ])
        await copyFile(
          join('migrations', 'analytics', migration),
          join(previousAnalytics, migration),
        );
      await runMigrations({
        config,
        analytics: true,
        directory: previousAnalytics,
      });
      await pool.query(
        `INSERT INTO retro_analytics.topics(series_id,id,title,status,resolution_id,resolved_at)
         VALUES($1,$2,'Previously resolved topic','resolved',$3,statement_timestamp())`,
        [legacy.seriesId, randomUUID(), randomUUID()],
      );
      const stored = async () =>
        (
          await pool.query<Record<string, unknown>>(
            `SELECT (SELECT to_jsonb(r) FROM retro_analytics.reports r WHERE r.series_id=$1) AS report,
           (SELECT jsonb_agg(to_jsonb(s) ORDER BY s.board_id) FROM retro_analytics.report_sources s WHERE s.series_id=$1) AS sources,
           (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.topic_id) FROM retro_analytics.report_topics t WHERE t.series_id=$1) AS composition,
           (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) FROM retro_analytics.topics t WHERE t.series_id=$1) AS states,
           (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.card_id) FROM retro_analytics.card_embeddings c WHERE c.series_id=$1) AS cache`,
            [legacy.seriesId],
          )
        ).rows;
      const previous = await stored();
      expect(previous[0]).toMatchObject({
        report: expect.any(Object) as unknown,
        states: arrayContaining([
          expect.objectContaining({ status: 'resolved' }),
        ]),
        cache: [expect.any(Object), expect.any(Object)],
      });
      await runMigrations({ config, analytics: true });
      expect(await stored()).toEqual(previous);
    }
    const nest = await Test.createTestingModule({
      imports: [AppModule.register(config)],
    }).compile();
    app = nest.createNestApplication<NestExpressApplication>({ logger: false });
    configureApplication(app, config);
    await app.listen(0, '127.0.0.1');
    const base = (await app.getUrl()) + PREFIX;
    const sessions = app.get(SessionService);
    const routes = new AnalyticsRoutes(
      config,
      app.get(AiSummaryService),
      sessions,
      pool,
    );
    const fixture: Fixture = {
      pool,
      config,
      jobs: new AnalyticsJobs(pool, routes.hooks),
      legacy,
      repository,
      server,
      startWorker: () => {
        if (worker) return;
        worker = workerMain(['--config', configFile], undefined, abort.signal);
        void worker.catch(() => undefined);
      },
      sessions,
      send: (path, user, method = 'GET', body) =>
        fetch(base + path, {
          method,
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            ...(user && {
              Cookie: `token=${registeredToken(user)}`,
              'X-Session-Id': user.session!.id,
            }),
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(6000),
        }),
    };
    await test(fixture);
  } finally {
    abort.abort();
    try {
      await worker;
    } finally {
      await Promise.all([app?.close(), server?.close(), pool.end()]);
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  }
}

async function addMeeting(
  db: PoolClient,
  seriesId: string,
  owner: Actor,
  previous: Source | undefined,
  text: string,
) {
  const source = {
    boardId: randomUUID(),
    cardId: randomUUID(),
    columnId: randomUUID(),
  };
  await db.query(
    'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
    [source.boardId, seriesId, previous?.boardId ?? null],
  );
  await db.query(
    `INSERT INTO boards(id,name,phase,is_guest,series_id,password_hash,created_at)
     VALUES($1,'Synthetic topic lifecycle meeting','closed',false,$2,'fixture-only',clock_timestamp())`,
    [source.boardId, seriesId],
  );
  await db.query(
    `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
     VALUES($1,$2,'owner',statement_timestamp(),'owner')`,
    [source.boardId, owner.sub],
  );
  await db.query(
    "INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,'Improve')",
    [source.columnId, source.boardId],
  );
  await db.query(
    'INSERT INTO column_cards(id,column_id,author_id,text) VALUES($1,$2,$3,$4)',
    [source.cardId, source.columnId, owner.sub, text],
  );
  return source;
}

async function seedSeriesRows(repository: BoardsRepository, legacy = false) {
  const owner = actor('Synthetic series owner');
  const secondSession = actor(owner.name, owner.sub);
  const reader = actor('Synthetic participant');
  const moderator = actor('Synthetic moderator');
  const outsider = actor('Synthetic outsider');
  const seriesId = randomUUID();
  const legacyGenerationId = randomUUID();
  const { sources, publication } = await repository.transaction(async (db) => {
    for (const user of [owner, reader, moderator, outsider])
      await db.query(
        "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,$2,'google',$1::text)",
        [user.sub, user.name],
      );
    await db.query(
      "INSERT INTO retro_series(id,name) VALUES($1,'Synthetic topic lifecycle series')",
      [seriesId],
    );
    const first = await addMeeting(db, seriesId, owner, undefined, CARD_TEXT);
    const second = await addMeeting(
      db,
      seriesId,
      owner,
      first,
      CARD_TEXT + ' This happened twice.',
    );
    await db.query(
      `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
       VALUES($1,$2,'participant',statement_timestamp(),'join'),
             ($1,$3,'moderator',statement_timestamp(),'join')`,
      [first.boardId, reader.sub, moderator.sub],
    );
    const sources = [first, second];
    if (!legacy) return { sources, publication: undefined };
    const snapshot = await buildAnalyticsSourceSnapshot(
      db,
      seriesId,
      owner.sub,
    );
    const manifest = snapshot.meetings.map(
      ({ id, order, createdAt, lifecycleGeneration, contentDigest }) => ({
        id,
        order,
        createdAt,
        lifecycleGeneration,
        contentDigest,
      }),
    );
    const publication = {
      topics: [
        {
          title: LEGACY_TITLE,
          observation: 'Both old meetings describe a wait for reviews.',
          meetings: manifest.map(({ id, order }) => ({
            id,
            order,
            cardCount: 1,
          })),
          sources: sources.map(({ boardId, cardId }) => ({
            boardId,
            cardId,
          })),
        },
      ],
    };
    await db.query(
      `INSERT INTO retro_analytics.reports(series_id,generation_id,owner_id,snapshot_digest,card_count,manifest,document)
       VALUES($1,$2,$3,$4,2,$5,$6)`,
      [
        seriesId,
        legacyGenerationId,
        owner.sub,
        snapshot.digest,
        JSON.stringify(manifest),
        publication,
      ],
    );
    await db.query(
      `INSERT INTO retro_analytics.report_sources(series_id,board_id,source_digest,available_generation)
       SELECT $1,id,retro_analytics.report_board_digest(id),lifecycle_generation
       FROM boards WHERE id=ANY($2::uuid[])`,
      [seriesId, sources.map(({ boardId }) => boardId)],
    );
    return { sources, publication };
  });
  return {
    owner,
    secondSession,
    reader,
    moderator,
    outsider,
    seriesId,
    sources,
    publication,
    legacyGenerationId,
  };
}

type SeriesRows = Awaited<ReturnType<typeof seedSeriesRows>>;

async function storeVectors(
  repository: BoardsRepository,
  config: AppConfig,
  series: SeriesRows,
  vectors: ReadonlyMap<string, readonly number[]> = new Map(
    series.sources.map(({ cardId }) => [cardId, [1, 0]]),
  ),
) {
  const resolver = createAnalyticsRouteResolvers(config)!.embedding;
  const selection = { source: 'system' } as const;
  const route = resolver.resolve(series.owner.sub, null, false).route;
  const scope = {
    dimension: 2,
    spaceKey: resolver.crypto.privateHmac(
      { selection, stage: 'embedding', route: route.fingerprint },
      'analytics-route',
    ),
    reuseScopeKey: resolver.crypto.privateHmac(
      { selection, ownerId: series.owner.sub },
      'analytics-reuse',
    ),
  };
  await repository.transaction(async (db) => {
    const snapshot = await buildAnalyticsSourceSnapshot(
      db,
      series.seriesId,
      series.owner.sub,
    );
    const entries = [...vectors].map(([cardId, embedding]) => ({
      cardId,
      embedding,
    }));
    const batchSize = ANALYTICS_VECTOR_CACHE_LIMITS.batchCards;
    for (let start = 0; start < entries.length; start += batchSize) {
      await storeAnalyticsVectorCache(
        db,
        snapshot,
        scope,
        entries.slice(start, start + batchSize),
      );
    }
  });
}

async function seedSeries(fixture: Fixture) {
  const rows = fixture.legacy ?? (await seedSeriesRows(fixture.repository));
  const { owner, secondSession, reader, moderator, outsider, sources } = rows;
  for (const user of [owner, secondSession, reader, moderator, outsider])
    await registerPrincipal(user, fixture.pool, fixture.sessions);
  const root = `/api/boards/${sources[0].boardId}/series/analytics`;
  const request = (suffix = '', user = owner, method = 'GET', body?: unknown) =>
    fixture.send(root + suffix, user, method, body);
  return { ...rows, request };
}

type Series = Awaited<ReturnType<typeof seedSeries>>;

async function json<T>(response: Response, status = 200): Promise<T> {
  const body: unknown = await response.json();
  expect({
    status: response.status,
    error: response.ok ? undefined : body,
  }).toEqual(
    status < 400
      ? { status, error: undefined }
      : { status, error: expect.any(Object) as unknown },
  );
  return body as T;
}

async function error(response: Response, status: number, code: string) {
  expect(await json(response, status)).toMatchObject({ code });
}

const moderation = async (series: Series) =>
  json<Moderation>(await series.request('/moderation'));

function patch(
  series: Series,
  revision: string,
  action: unknown,
  user = series.owner,
) {
  return series.request('/moderation', user, 'PATCH', { revision, action });
}

async function change(series: Series, previous: Moderation, action: unknown) {
  const updated = await json<Moderation>(
    await patch(series, previous.revision, action),
  );
  expect(updated.revision).not.toBe(previous.revision);
  return updated;
}

const status = async (series: Series, user = series.reader) =>
  json<Status>(await series.request('', user));

async function exported(series: Series) {
  const response = await series.request('/export', series.reader);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/markdown');
  return response.text();
}

async function requestRun(series: Series, meetingIds?: string[]) {
  const preview = await json<{ previewToken: string }>(
    await series.request('/preview', series.owner, 'POST', {
      embeddingSelection: { source: 'system' },
      generativeSelection: { source: 'system' },
      ...(meetingIds && { meetingIds }),
    }),
  );
  return json<{ id: string }>(
    await series.request('/runs', series.owner, 'POST', {
      commandId: randomUUID(),
      previewToken: preview.previewToken,
      consent: { embedding: true, generative: true },
    }),
    202,
  );
}

async function waitForJob(fixture: Fixture, id: string) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const {
      rows: [job],
    } = await fixture.pool.query<{
      state: string;
      outcome_code: string | null;
    }>('SELECT state,outcome_code FROM retro_analytics.jobs WHERE id=$1', [id]);
    if (job.state !== 'queued' && job.state !== 'running') return job;
    await delay(50);
  }
  throw new Error('Analytics run did not reach a terminal state');
}

function generationReply(
  fixture: Fixture,
  titles: string | string[],
  gate?: Promise<void>,
) {
  fixture.server.reply({
    body: protocolSuccess(
      'openai-compatible',
      JSON.stringify({
        topics: [titles].flat().map((title, index) => ({
          index,
          title,
          observation: 'Several meetings describe ' + title + '.',
        })),
      }),
    ),
    gate,
  });
}

async function waitForProvider(fixture: Fixture, count: number) {
  const abort = new AbortController();
  try {
    await Promise.race([
      fixture.server.waitFor(count),
      delay(6500, undefined, { signal: abort.signal }).then(() => {
        throw new Error('Expected local AI request was not made');
      }),
    ]);
  } finally {
    abort.abort();
  }
}

async function generate(
  fixture: Fixture,
  series: Series,
  titles?: string | string[],
  meetingIds?: string[],
) {
  const before = fixture.server.captured.length;
  if (titles) generationReply(fixture, titles);
  const job = await requestRun(series, meetingIds);
  fixture.startWorker();
  expect(await waitForJob(fixture, job.id)).toMatchObject({
    state: 'succeeded',
    outcome_code: null,
  });
  const requests = fixture.server.captured.slice(before);
  expect(requests.map(({ path }) => path)).toEqual(
    titles ? ['/v1/chat/completions'] : [],
  );
  return { id: job.id, requests };
}

async function addCard(
  fixture: Fixture,
  series: Series,
  meeting: Source,
  text: string,
  createdAt?: string,
) {
  const cardId = randomUUID();
  await fixture.pool.query(
    'INSERT INTO column_cards(id,column_id,author_id,text,created_at) VALUES($1,$2,$3,$4,coalesce($5::timestamptz,clock_timestamp()))',
    [cardId, meeting.columnId, series.owner.sub, text, createdAt ?? null],
  );
  return { ...meeting, cardId };
}

function preparedTopic(
  title: string,
  series: Series,
  members: readonly Source[],
) {
  return {
    title,
    observation: 'Generated observation for ' + title,
    meetings: series.sources.flatMap(({ boardId }, index) => {
      const cardCount = members.filter(
        (member) => member.boardId === boardId,
      ).length;
      return cardCount ? [{ id: boardId, order: index + 1, cardCount }] : [];
    }),
    sources: members
      .slice(0, 6)
      .map(({ boardId, cardId }) => ({ boardId, cardId })),
    cardIds: members.map(({ cardId }) => cardId),
  };
}

async function complete(
  fixture: Fixture,
  series: Series,
  topics: AnalyticsJobReport['topics'],
  proposals?: AnalyticsJobReport['proposals'],
) {
  const job = await requestRun(series);
  const { jobs } = fixture;
  const claim = await jobs.claim(randomUUID());
  expect(claim?.job.id).toBe(job.id);
  if (topics.length || proposals?.some(({ kind }) => kind === 'match'))
    await jobs.authorizeSend(claim!, 'generative', 0);
  await jobs.complete(claim!, { topics, proposals });
  expect(await waitForJob(fixture, job.id)).toMatchObject({
    state: 'succeeded',
  });
  return job.id;
}

async function storedTopic(fixture: Fixture, series: Series, topicId: string) {
  const {
    rows: [stored],
  } = await fixture.pool.query<{
    status: 'open' | 'resolved';
    resolutionId: string | null;
    resolvedAt: string | null;
    decisions: number;
  }>(
    `SELECT status,resolution_id AS "resolutionId",
       to_char(resolved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "resolvedAt",
       (SELECT count(*)::int FROM retro_analytics.topic_status_history h
          WHERE h.series_id=t.series_id AND h.topic_id=t.id) AS decisions
     FROM retro_analytics.topics t WHERE t.series_id=$1 AND t.id=$2`,
    [series.seriesId, topicId],
  );
  return stored;
}

async function waitForBlockedWriter(pool: Pool, blocker: PoolClient) {
  const {
    rows: [{ pid }],
  } = await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  for (let attempt = 0; attempt < 60; attempt++) {
    const {
      rows: [{ waiting }],
    } = await pool.query<{ waiting: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS waiting',
      [pid],
    );
    if (waiting) return;
    await delay(20);
  }
  throw new Error('Moderation did not wait for the in-flight board writer');
}

async function page(
  series: Series,
  topicId: string,
  kind: 'included' | 'excluded',
  after?: string,
) {
  const params = new URLSearchParams({ kind });
  if (after) params.set('after', after);
  return json<CardPage>(
    await series.request(
      '/moderation/topics/' + topicId + '/cards?' + params.toString(),
    ),
  );
}

function publishedCards(
  series: Series,
  topicKey: string,
  generationId: string,
  reader = series.reader,
  previous?: PageCursor,
  view?: 'combined',
) {
  const query = new URLSearchParams({ generationId });
  if (view) query.set('view', view);
  if (previous?.nextAfter) {
    query.set('after', previous.nextAfter);
    query.set('revision', previous.revision);
  }
  return series.request(
    '/report/topics/' + topicKey + '/cards?' + query.toString(),
    reader,
  );
}
async function combinedModerationPage(series: Series, topicId: string) {
  return json<CombinedCardPage>(
    await series.request(
      '/moderation/topics/' + topicId + '/cards?kind=combined',
    ),
  );
}

describeLifecycle(
  'AI Analytics live moderation in Nest on isolated PostgreSQL',
  () => {
    it('upgrades a populated 001–002 database and autowrites the next report using compatible cached vectors', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const ledger = await fixture.pool.query<{ version: number }>(
          'SELECT version FROM retro_analytics.schema_migrations ORDER BY version',
        );
        expect(ledger.rows.map(({ version }) => version)).toEqual([
          1, 2, 3, 4, 5,
        ]);
        const before = await status(series);
        expect(before).toMatchObject({
          reportState: 'current',
          report: {
            generationId: series.legacyGenerationId,
            topics: series.publication!.topics.map((topic) => ({
              ...topic,
              sources: [],
            })),
          },
        });
        expect(before.report!.topics[0].id).toEqual(expect.any(String));
        const previousExport = await exported(series);
        expect(previousExport).toContain(LEGACY_TITLE);
        expect(previousExport).not.toContain('/board/');
        expect(previousExport).not.toContain(series.sources[0].cardId);
        const oldCards = await json<PublishedCardPage>(
          await publishedCards(
            series,
            before.report!.topics[0].id,
            series.legacyGenerationId,
          ),
        );
        expect(oldCards.mode).toBe('examples');
        expect(oldCards.rows.map(({ cardId }) => cardId)).toEqual([
          series.sources[0].cardId,
        ]);

        const gate = latch();
        generationReply(fixture, GENERATED_TITLE, gate.wait);
        const job = await requestRun(series);
        fixture.startWorker();
        try {
          await waitForProvider(fixture, 1);
          expect((await status(series)).report).toEqual(before.report);
          expect(await exported(series)).toBe(previousExport);
        } finally {
          gate.release();
        }
        expect(await waitForJob(fixture, job.id)).toMatchObject({
          state: 'succeeded',
        });
        expect(fixture.server.captured.map(({ path }) => path)).toEqual([
          '/v1/chat/completions',
        ]);
        expect(await status(series)).toMatchObject({
          reportState: 'current',
          report: {
            generationId: job.id,
            topics: [{ title: GENERATED_TITLE }],
          },
        });
        expect(await exported(series)).toContain(GENERATED_TITLE);

        const topicId = (await status(series)).report!.topics[0].id;
        const cardId = series.sources[0].cardId;
        const excluded = await change(series, await moderation(series), {
          kind: 'exclude',
          topicId,
          cardId,
        });
        await change(series, excluded, { kind: 'restore', topicId, cardId });
        fixture.server.reply({ status: 400 });
        const failed = await requestRun(series);
        expect(await waitForJob(fixture, failed.id)).toMatchObject({
          state: 'failed',
          outcome_code: 'ANALYTICS_PROVIDER_RESPONSE',
        });
        expect((await status(series)).report?.generationId).toBe(job.id);
        expect(await exported(series)).toContain(GENERATED_TITLE);
      }, true);
    }, 30000);

    it('pages only authorized full card text and prevents cursor reuse after a concurrent source-role revocation', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [publicMember, protectedSource] = series.sources;
        const fullText = CARD_TEXT.repeat(16) + ' Full text ends here.';
        const long = await addCard(fixture, series, publicMember, fullText);
        const meetingDate = '2026-11-20T11:00:00Z';
        const createdAt = '2026-11-23T12:15:00Z';
        await fixture.repository.transaction(async (db) => {
          await db.query(
            "UPDATE boards SET name='Visible meeting header',created_at=$2 WHERE id=$1",
            [publicMember.boardId, meetingDate],
          );
          await db.query(
            "UPDATE boards SET name='Hidden source meeting',created_at='2026-11-25T10:00:00Z' WHERE id=$1",
            [protectedSource.boardId],
          );
          await db.query(
            "UPDATE board_columns SET name='Visible work column',style='bg-success-subtle' WHERE id=$1",
            [publicMember.columnId],
          );
          await db.query(
            "UPDATE board_columns SET name='Hidden source column',style='coral' WHERE id=$1",
            [protectedSource.columnId],
          );
          await db.query('UPDATE column_cards SET created_at=$2 WHERE id=$1', [
            long.cardId,
            createdAt,
          ]);
        });
        const many = async (source: Source, count: number, low = false) => {
          const { rows } = await fixture.pool.query<{ cardId: string }>(
            `INSERT INTO column_cards(id,column_id,author_id,text)
              SELECT CASE WHEN $4::boolean
                THEN ('00000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
                ELSE gen_random_uuid() END,$1,$2,'Synthetic ACL card ' || n
              FROM generate_series(1,$3::int) n RETURNING id AS "cardId"`,
            [source.columnId, series.owner.sub, count, low],
          );
          return rows.map(({ cardId }) => ({ ...source, cardId }));
        };
        const allowed = [publicMember, long, ...(await many(publicMember, 50))];
        const hidden = [
          protectedSource,
          ...(await many(protectedSource, 10, true)),
        ];
        const generationId = await complete(fixture, series, [
          preparedTopic(GENERATED_TITLE, series, [...allowed, ...hidden]),
        ]);
        const report = (await status(series)).report!;
        const topicId = report.topics[0].id;
        expect(report.topics[0].sources).toEqual([]);
        const read = async (previous?: PublishedCardPage) =>
          json<PublishedCardPage>(
            await publishedCards(
              series,
              topicId,
              generationId,
              series.reader,
              previous,
            ),
          );
        const first = await read();
        const last = await read(first);
        expect([first.rows.length, last.rows.length]).toEqual([50, 2]);
        expect(first.revision).toMatch(/^[a-f0-9]{64}$/);
        expect(last).toMatchObject({
          revision: first.revision,
          mode: 'composition',
          nextAfter: null,
        });
        expect(
          new Set([...first.rows, ...last.rows].map(({ cardId }) => cardId)),
        ).toEqual(new Set(allowed.map(({ cardId }) => cardId)));
        const full = [...first.rows, ...last.rows].find(
          ({ cardId }) => cardId === long.cardId,
        )!;
        expect(full.text).toBe(fullText);
        expect(Object.keys(full).sort()).toEqual([
          'cardId',
          'columnName',
          'createdAt',
          'order',
          'text',
        ]);
        await error(
          await publishedCards(series, topicId, generationId, series.outsider),
          403,
          'ANALYTICS_JOB_FORBIDDEN',
        );
        await error(
          await publishedCards(series, topicId, randomUUID()),
          409,
          'ANALYTICS_REPORT_CHANGED',
        );

        await fixture.pool.query(
          "INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,'participant')",
          [protectedSource.boardId, series.reader.sub],
        );
        const beforeRevocation = await read();
        expect(beforeRevocation.rows.map(({ cardId }) => cardId)).toEqual(
          arrayContaining(hidden.slice(1).map(({ cardId }) => cardId)),
        );
        const entered = latch(),
          resume = latch();
        const lock = fixture.sessions.lock.bind(
          fixture.sessions,
        ) as SessionService['lock'];
        const pause = jest
          .spyOn(fixture.sessions, 'lock')
          .mockImplementation(async (db, user) => {
            await lock(db, user);
            if (user.sub === series.reader.sub) {
              entered.release();
              await resume.wait;
            }
          });
        const inFlight = read();
        try {
          await Promise.race([
            entered.wait,
            inFlight.then(() => {
              throw new Error(
                'Published card read did not wait at the snapshot barrier',
              );
            }),
          ]);
          await fixture.pool.query(
            'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
            [protectedSource.boardId, series.reader.sub],
          );
        } finally {
          resume.release();
          pause.mockRestore();
        }
        expect((await inFlight).rows).toEqual(beforeRevocation.rows);
        await error(
          await publishedCards(
            series,
            topicId,
            generationId,
            series.reader,
            beforeRevocation,
          ),
          409,
          'ANALYTICS_REPORT_CHANGED',
        );
        expect((await read()).rows).toEqual(first.rows);

        await fixture.pool.query(
          'UPDATE boards SET password_hash=NULL WHERE id=$1',
          [protectedSource.boardId],
        );
        expect((await read()).rows).toEqual(beforeRevocation.rows);
        await fixture.pool.query(
          "UPDATE boards SET password_hash='fixture-only' WHERE id=$1",
          [protectedSource.boardId],
        );
        const combined = async (reader: Actor, previous?: PageCursor) =>
          json<CombinedCardPage>(
            await publishedCards(
              series,
              topicId,
              generationId,
              reader,
              previous,
              'combined',
            ),
          );
        const combinedFirst = await combined(series.reader);
        const combinedLast = await combined(series.reader, combinedFirst);
        expect([combinedFirst.rows.length, combinedLast.rows.length]).toEqual([
          50, 2,
        ]);
        const visibleRows = [...combinedFirst.rows, ...combinedLast.rows];
        expect(visibleRows.some(({ excluded }) => excluded)).toBe(false);
        expect(JSON.stringify(visibleRows)).not.toContain('Hidden source');
        const withHeader = visibleRows.find(
          ({ cardId }) => cardId === long.cardId,
        )!;
        expect(withHeader).toMatchObject({
          cardId: long.cardId,
          order: 1,
          text: fullText,
          columnName: 'Visible work column',
          columnColor: 'mint',
          meetingName: 'Visible meeting header',
          excluded: false,
        });
        expect(Date.parse(withHeader.meetingDate!)).toBe(
          Date.parse(meetingDate),
        );
        expect(Date.parse(withHeader.createdAt!)).toBe(Date.parse(createdAt));
        expect(Object.keys(withHeader).sort()).toEqual([
          'cardId',
          'columnColor',
          'columnName',
          'createdAt',
          'excluded',
          'meetingDate',
          'meetingName',
          'order',
          'text',
        ]);
        await change(series, await moderation(series), {
          kind: 'exclude',
          topicId,
          cardId: protectedSource.cardId,
        });
        expect(await combined(series.reader, combinedFirst)).toEqual(
          combinedLast,
        );
        await change(series, await moderation(series), {
          kind: 'restore',
          topicId,
          cardId: protectedSource.cardId,
        });
        await change(series, await moderation(series), {
          kind: 'exclude',
          topicId,
          cardId: long.cardId,
        });
        await error(
          await publishedCards(
            series,
            topicId,
            generationId,
            series.reader,
            combinedFirst,
            'combined',
          ),
          409,
          'ANALYTICS_REPORT_CHANGED',
        );
        const ownerFirst = await combined(series.owner);
        const ownerLast = await combined(series.owner, ownerFirst);
        const ownerRows = [...ownerFirst.rows, ...ownerLast.rows];
        expect([ownerFirst.rows.length, ownerLast.rows.length]).toEqual([
          50, 13,
        ]);
        expect(new Set(ownerRows.map(({ cardId }) => cardId))).toEqual(
          new Set([...allowed, ...hidden].map(({ cardId }) => cardId)),
        );
        expect(ownerRows.filter(({ excluded }) => excluded)).toEqual([
          { ...withHeader, excluded: true },
        ]);
        const readerAgain = await combined(series.reader);
        const readerLast = await combined(series.reader, readerAgain);
        expect(
          [...readerAgain.rows, ...readerLast.rows].some(
            ({ cardId, excluded }) => cardId === long.cardId || excluded,
          ),
        ).toBe(false);

        const exportedReport = await exported(series);
        expect(exportedReport).not.toContain('/board/');
        expect(exportedReport).not.toContain('Synthetic ACL card');
      });
    }, 35000);

    it('keeps proposals owner-only while immediately publishing unrelated topics and applying match decisions', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [a1, a2] = series.sources;
        const [b1, b2, c1, c2] = await Promise.all([
          addCard(fixture, series, a1, 'Support topic first card'),
          addCard(fixture, series, a2, 'Support topic second card'),
          addCard(fixture, series, a1, 'Release topic first card'),
          addCard(fixture, series, a2, 'Release topic second card'),
        ]);
        await complete(fixture, series, [
          preparedTopic('Review', series, [a1, a2]),
          preparedTopic('Support', series, [b1, b2]),
          preparedTopic('Old release', series, [c1, c2]),
        ]);
        const first = (await status(series)).report!;
        const review = first.topics.find(({ title }) => title === 'Review')!;
        const support = first.topics.find(({ title }) => title === 'Support')!;
        const release = first.topics.find(
          ({ title }) => title === 'Old release',
        )!;
        await change(series, await moderation(series), {
          kind: 'resolve',
          topicId: review.id,
        });
        const { resolutionId } = await storedTopic(fixture, series, review.id);
        const newEvidence = await addCard(
          fixture,
          series,
          a2,
          'Possible recurrence in the review topic',
        );
        const ambiguity = preparedTopic('Ambiguous proposal', series, [
          a1,
          a2,
          b1,
          b2,
        ]);
        const independent = {
          ...preparedTopic('Independent release', series, [c1, c2]),
          id: release.id,
        };
        const matches: AnalyticsJobReport['proposals'] = [
          {
            kind: 'match',
            choices: [
              {
                kind: 'existing',
                topicId: review.id,
                topic: { ...ambiguity, title: 'Review proposal' },
                recurrence: {
                  resolutionId: resolutionId!,
                  evidenceCardIds: [newEvidence.cardId],
                },
              },
              { kind: 'existing', topicId: support.id, topic: ambiguity },
            ],
          },
        ];
        const generationId = await complete(
          fixture,
          series,
          [independent],
          matches,
        );
        const view = await moderation(series);
        expect(view.proposals).toEqual([
          expect.objectContaining({
            kind: 'match',
            title: '',
            cardCount: null,
            meetingCount: null,
            evidence: [],
            choices: [
              expect.objectContaining({
                topicId: review.id,
                topicStatus: 'resolved',
                topicResolvedAt: expect.any(String) as unknown,
                hasRecurrence: true,
                meetingCount: 2,
                cardCount: 4,
                proposedEvidence: [
                  expect.objectContaining({ cardId: a1.cardId }),
                  expect.objectContaining({ cardId: a2.cardId }),
                ],
                recurrenceEvidence: [
                  expect.objectContaining({
                    cardId: newEvidence.cardId,
                    text: 'Possible recurrence in the review topic',
                  }),
                ],
              }),
              expect.objectContaining({
                topicId: support.id,
                topicStatus: 'open',
                recurrenceEvidence: [],
              }),
            ],
          }),
        ]);
        const readerView = await status(series);
        expect(readerView).toMatchObject({
          canModerate: false,
          moderationRevision: null,
        });
        expect(await status(series, series.owner)).toMatchObject({
          canModerate: true,
          moderationRevision: view.revision,
        });
        expect(readerView.report).toMatchObject({
          generationId,
          topics: [{ id: release.id, title: 'Independent release' }],
        });
        expect(JSON.stringify(readerView)).not.toContain('Ambiguous proposal');
        expect(await exported(series)).toContain('Independent release');
        expect(await exported(series)).not.toContain('Ambiguous proposal');
        const forbidden = await Promise.all([
          series.request('/moderation', series.reader),
          series.request('/moderation', series.moderator),
          series.request('/moderation', series.outsider),
          series.request(
            '/moderation/topics/' + release.id + '/cards?kind=included',
            series.reader,
          ),
          patch(
            series,
            view.revision,
            {
              kind: 'edit',
              topicId: release.id,
              title: 'Invalid',
              observation: 'Invalid',
            },
            series.moderator,
          ),
          series.request('/export', series.outsider),
        ]);
        expect(forbidden.map(({ status }) => status)).toEqual([
          403, 403, 403, 403, 403, 403,
        ]);
        const proposal = view.proposals[0];
        const chosen = proposal.choices?.find(
          ({ title }) => title === 'Ambiguous proposal',
        );
        expect(chosen).toBeDefined();
        const applied = await change(series, view, {
          kind: 'decide_match',
          proposalId: proposal.id,
          choiceId: chosen!.id,
        });
        expect(applied.proposals).toEqual([]);
        expect((await status(series)).report?.topics).toEqual(
          arrayContaining([
            expect.objectContaining({
              id: release.id,
              title: 'Independent release',
            }),
            expect.objectContaining({
              id: support.id,
              title: 'Ambiguous proposal',
            }),
          ]),
        );
        expect(await exported(series)).toContain('Ambiguous proposal');
        const rerun = await complete(fixture, series, [independent], matches);
        expect((await moderation(series)).proposals).toEqual([]);
        expect((await status(series)).report).toMatchObject({
          generationId: rerun,
          topics: arrayContaining([
            expect.objectContaining({ id: support.id }),
          ]),
        });
        expect(fixture.server.captured).toHaveLength(0);
      });
    }, 25000);

    it('regenerates one topic from two to eight SQL race cards and preserves current manual text', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [first, second] = series.sources;
        const texts = Array.from(
          { length: 8 },
          (_, index) => `SQL race finding #${index + 1}`,
        );
        await fixture.pool.query(
          'UPDATE column_cards SET text=CASE WHEN id=$1 THEN $3 ELSE $4 END WHERE id IN ($1,$2)',
          [first.cardId, second.cardId, texts[0], texts[1]],
        );
        await storeVectors(fixture.repository, fixture.config, series);
        await generate(fixture, series, 'SQL races in two meetings');
        const topic = async () => (await status(series)).report!.topics[0];
        const topicId = (await topic()).id;
        expect(
          (await topic()).meetings.map(({ cardCount }) => cardCount),
        ).toEqual([1, 1]);

        const [third, fourth] = await fixture.repository.transaction(
          async (db) => {
            const third = await addMeeting(
              db,
              series.seriesId,
              series.owner,
              second,
              texts[2],
            );
            const fourth = await addMeeting(
              db,
              series.seriesId,
              series.owner,
              third,
              texts[3],
            );
            return [third, fourth];
          },
        );
        const meetings = [first, second, third, fourth];
        const added = await Promise.all(
          meetings.map((meeting, index) =>
            addCard(fixture, series, meeting, texts[index + 4]),
          ),
        );
        await storeVectors(
          fixture.repository,
          fixture.config,
          series,
          new Map(
            [...meetings, ...added].map(({ cardId }) => [cardId, [1, 0]]),
          ),
        );
        const recalculated = await generate(
          fixture,
          series,
          'SQL race patterns in four meetings',
        );
        const { messages } = recalculated.requests[0].body as {
          messages: { role: string; content: string }[];
        };
        const input = JSON.parse(
          messages.find(({ role }) => role === 'user')!.content,
        ) as {
          topics: {
            observationCounts: { cardCount: number }[];
            examples: { text: string }[];
          }[];
        };
        expect(input.topics).toHaveLength(1);
        expect(
          input.topics[0].observationCounts.map(({ cardCount }) => cardCount),
        ).toEqual([2, 2, 2, 2]);
        expect(input.topics[0].examples.map(({ text }) => text).sort()).toEqual(
          [...texts].sort(),
        );
        expect(await topic()).toMatchObject({
          id: topicId,
          title: 'SQL race patterns in four meetings',
          observation:
            'Several meetings describe SQL race patterns in four meetings.',
          observationStale: false,
        });

        const cardId = added[0].cardId;
        const markStale = async () => {
          const before = fixture.server.captured.length;
          const excluded = await change(series, await moderation(series), {
            kind: 'exclude',
            topicId,
            cardId,
          });
          const stale = await change(series, excluded, {
            kind: 'restore',
            topicId,
            cardId,
          });
          expect((await topic()).observationStale).toBe(true);
          expect(fixture.server.captured).toHaveLength(before);
          return stale;
        };
        await markStale();
        await generate(
          fixture,
          series,
          'Rechecked the eight SQL race findings',
        );
        expect(await topic()).toMatchObject({
          id: topicId,
          title: 'Rechecked the eight SQL race findings',
          observation:
            'Several meetings describe Rechecked the eight SQL race findings.',
          observationStale: false,
        });

        const stale = await markStale();
        const beforeEdit = fixture.server.captured.length;
        const manualText = {
          title: 'Owner title',
          observation: 'Owner analysis of eight cards.',
        };
        await change(series, stale, { kind: 'edit', topicId, ...manualText });
        expect(await topic()).toMatchObject({
          ...manualText,
          observationStale: false,
        });
        expect(fixture.server.captured).toHaveLength(beforeEdit);
        const unchanged = await generate(fixture, series);
        expect((await status(series)).report).toMatchObject({
          generationId: unchanged.id,
          topics: [{ ...manualText, id: topicId, observationStale: false }],
        });
        expect(
          await fixture.pool.query(
            'SELECT generative_sends FROM retro_analytics.jobs WHERE id=$1',
            [unchanged.id],
          ),
        ).toMatchObject({ rows: [{ generative_sends: 0 }] });

        const unrelated = await fixture.repository.transaction((db) =>
          addMeeting(
            db,
            series.seriesId,
            series.owner,
            fourth,
            'Unrelated observation',
          ),
        );
        await storeVectors(
          fixture.repository,
          fixture.config,
          series,
          new Map([
            ...[...meetings, ...added].map(({ cardId }): [string, number[]] => [
              cardId,
              [1, 0],
            ]),
            [unrelated.cardId, [0, 1]],
          ]),
        );
        await generate(fixture, series);
        const narrowed = await generate(
          fixture,
          series,
          undefined,
          meetings.map(({ boardId }) => boardId),
        );
        expect((await status(series)).report).toMatchObject({
          generationId: narrowed.id,
          topics: [{ ...manualText, id: topicId, observationStale: false }],
        });
      });
    }, 25000);

    it('regenerates text after combining both accepted branches of an open topic on a worker rerun', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [first, second] = series.sources;
        const [third, fourth] = await fixture.repository.transaction(
          async (db) => {
            const third = await addMeeting(
              db,
              series.seriesId,
              series.owner,
              second,
              'Third review meeting',
            );
            const fourth = await addMeeting(
              db,
              series.seriesId,
              series.owner,
              third,
              'Fourth review meeting',
            );
            for (const { boardId } of [second, third, fourth]) {
              await db.query(
                `INSERT INTO board_members(board_id,user_id,role,qualified_at,basis)
               VALUES($1,$2,'participant',statement_timestamp(),'join')`,
                [boardId, series.reader.sub],
              );
            }
            return [third, fourth];
          },
        );
        const core = await addCard(
          fixture,
          series,
          first,
          'Initial core review card',
        );
        const historical = await addCard(
          fixture,
          series,
          second,
          'Historical review handoff',
        );
        const excluded = await addCard(
          fixture,
          series,
          fourth,
          'Unrelated detail excluded by the owner',
        );
        const originalCore = [first, second, third, fourth, core];
        const vectors = new Map<string, number[]>(
          [...originalCore, excluded].map(({ cardId }) => [cardId, [1, 0]]),
        );
        // The historical anchor first clusters with the core (54° apart), then
        // clusters with the incoming 90° card (36° apart), splitting the topic.
        vectors.set(historical.cardId, [
          Math.cos((3 * Math.PI) / 10),
          Math.sin((3 * Math.PI) / 10),
        ]);
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        const title = 'Review handoff across teams';
        const observation = 'Several meetings describe ' + title + '.';
        await generate(fixture, series, title);
        const topicId = (await status(series)).report!.topics[0].id;
        const expectTopic = async (count: number) => {
          const report = (await status(series)).report!;
          const topic = report.topics.find(({ id }) => id === topicId);
          expect(topic).toMatchObject({ title, status: 'open' });
          expect(topic!.meetings).toHaveLength(4);
          expect(
            topic!.meetings.reduce(
              (sum, meeting) => sum + meeting.cardCount,
              0,
            ),
          ).toBe(count);
          return { report, topic: topic! };
        };
        expect((await expectTopic(7)).topic.observation).toBe(observation);
        await change(series, await moderation(series), {
          kind: 'exclude',
          topicId,
          cardId: excluded.cardId,
        });
        await expectTopic(6);

        const newCore = await addCard(
          fixture,
          series,
          first,
          'New core review card',
        );
        const incoming = await addCard(
          fixture,
          series,
          third,
          'A further review handoff',
        );
        vectors.set(newCore.cardId, [1, 0]);
        vectors.set(incoming.cardId, [0, 1]);
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        await generate(fixture, series);
        const split = await moderation(series);
        const coreBranch = split.proposals.find(
          ({ cardCount }) => cardCount === 7,
        )!;
        const satellite = split.proposals.find(
          ({ cardCount }) => cardCount === 2,
        )!;
        expect([coreBranch, satellite]).toEqual([
          expect.objectContaining({
            kind: 'match',
            choices: arrayContaining([expect.objectContaining({ topicId })]),
          }),
          expect.objectContaining({
            kind: 'match',
            meetingCount: 2,
            evidence: arrayContaining(
              [historical, incoming].map(
                ({ cardId }) => expect.objectContaining({ cardId }) as unknown,
              ),
            ),
          }),
        ]);
        const attach = (proposal: Proposal) => ({
          kind: 'decide_match',
          proposalId: proposal.id,
          choiceId: proposal.choices!.find(
            (choice) => choice.topicId === topicId,
          )!.id,
        });
        const afterCore = await change(series, split, attach(coreBranch));
        const restoredText = (await expectTopic(6)).topic.observation;
        const edited =
          'The owner reviewed handoff delays across all four meetings.';
        const afterEdit = await change(series, afterCore, {
          kind: 'edit',
          topicId,
          title,
          observation: edited,
        });
        const pending = afterEdit.proposals.find(
          ({ cardCount }) => cardCount === 2,
        )!;
        await error(
          await patch(
            series,
            split.revision,
            attach(satellite),
            series.secondSession,
          ),
          409,
          'ANALYTICS_MODERATION_CHANGED',
        );
        const applied = await change(series, afterEdit, attach(pending));
        expect(applied.proposals).toEqual([]);
        const before = await expectTopic(8);
        expect(before.topic).toMatchObject({
          observation: edited,
          observationStale: true,
        });
        const activeIds = [...originalCore, newCore, historical, incoming]
          .map(({ cardId }) => cardId)
          .sort();
        const cards = async (generationId: string) =>
          json<CombinedCardPage>(
            await publishedCards(
              series,
              topicId,
              generationId,
              series.reader,
              undefined,
              'combined',
            ),
          );
        expect(
          (await cards(before.report.generationId)).rows
            .map(({ cardId }) => cardId)
            .sort(),
        ).toEqual(activeIds);

        const refreshedTitle = 'Review handoff across both accepted branches';
        const rerun = await generate(fixture, series, refreshedTitle);
        const report = (await status(series)).report!;
        const after = await moderation(series);
        const topic = report.topics.find(({ id }) => id === topicId);
        expect({
          generationId: report.generationId,
          pending: after.proposals.map(({ kind, cardCount }) => ({
            kind,
            cardCount,
          })),
          topic: topic && {
            status: topic.status,
            title: topic.title,
            observation: topic.observation,
            observationStale: topic.observationStale,
            counts: topic.meetings.map(({ cardCount }) => cardCount),
          },
        }).toEqual({
          generationId: rerun.id,
          pending: [],
          topic: {
            status: 'open',
            title: refreshedTitle,
            observation: 'Several meetings describe ' + refreshedTitle + '.',
            observationStale: false,
            counts: [3, 2, 2, 1],
          },
        });
        expect(
          (await cards(rerun.id)).rows.map(({ cardId }) => cardId).sort(),
        ).toEqual(activeIds);
        expect(after.revision).not.toBe(applied.revision);
        expect(restoredText).toBe(observation);

        // A prior link decision must not authorize a different card version.
        await fixture.pool.query(
          'UPDATE column_cards SET text=$2 WHERE id=$1',
          [incoming.cardId, 'Review handoff changed after the decision'],
        );
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        const remainingTitle = 'Review handoff across the confirmed cards';
        const changed = await generate(fixture, series, remainingTitle);
        const changedView = await moderation(series);
        expect(changedView.proposals).toEqual([
          expect.objectContaining({
            kind: 'match',
            cardCount: 2,
            evidence: arrayContaining([
              expect.objectContaining({
                cardId: incoming.cardId,
                text: 'Review handoff changed after the decision',
              }),
            ]),
          }),
        ]);
        expect(
          (await cards(changed.id)).rows.map(({ cardId }) => cardId),
        ).not.toContain(incoming.cardId);
        expect(
          changedView.topics.find(({ id }) => id === topicId),
        ).toMatchObject({
          status: 'open',
          title: remainingTitle,
          observationStale: false,
        });
      });
    }, 35000);

    it.each([
      ['keep', true],
      ['reopen', true],
      ['keep', false],
      ['reopen', false],
      ['attach', false],
    ] as const)(
      'atomically applies %s for an existing match (nested recurrence: %s)',
      async (decision, withRecurrence) => {
        await withFixture(async (fixture) => {
          const series = await seedSeries(fixture);
          const [first, second] = series.sources;
          const excluded = await addCard(
            fixture,
            series,
            first,
            'Excluded for the destination',
          );
          const added = await addCard(
            fixture,
            series,
            first,
            'Part of the found group',
          );
          const old = await addCard(
            fixture,
            series,
            second,
            'Previously authored second-card input',
          );
          await complete(fixture, series, [
            preparedTopic('Established target', series, [
              first,
              second,
              excluded,
            ]),
          ]);
          const target = (await status(series)).report!.topics[0].id;
          const resolved = await change(series, await moderation(series), {
            kind: 'resolve',
            topicId: target,
          });
          await change(series, resolved, {
            kind: 'exclude',
            topicId: target,
            cardId: excluded.cardId,
          });
          const { resolutionId, resolvedAt } = await storedTopic(
            fixture,
            series,
            target,
          );
          const selected = withRecurrence
            ? await addCard(
                fixture,
                series,
                second,
                'Reviewed recurrence evidence',
              )
            : old;
          const remain = await addCard(
            fixture,
            series,
            first,
            'Independent pending recurrence evidence',
          );
          await complete(
            fixture,
            series,
            [
              {
                ...preparedTopic('Established target', series, [first, second]),
                id: target,
              },
            ],
            [
              {
                kind: 'match',
                group: preparedTopic('Actual found group', series, [
                  added,
                  selected,
                  excluded,
                ]),
                choices: [
                  {
                    kind: 'new',
                    topic: preparedTopic('New alternative', series, [
                      added,
                      selected,
                      excluded,
                    ]),
                  },
                  {
                    kind: 'existing',
                    topicId: target,
                    topic: preparedTopic('Unapproved candidate text', series, [
                      added,
                      withRecurrence ? second : selected,
                    ]),
                    ...(withRecurrence && {
                      recurrence: {
                        resolutionId: resolutionId!,
                        evidenceCardIds: [selected.cardId],
                      },
                    }),
                  },
                ],
              },
              {
                kind: 'recurrence',
                topicId: target,
                resolutionId: resolutionId!,
                evidenceCardIds: (withRecurrence
                  ? [remain, selected]
                  : [remain]
                ).map(({ cardId }) => cardId),
              },
            ],
          );
          let before = await moderation(series);
          if (decision === 'attach') {
            before = await change(series, before, {
              kind: 'reopen',
              topicId: target,
            });
            before = await change(series, before, {
              kind: 'edit',
              topicId: target,
              title: 'Reviewed target',
              observation: 'Owner-authored observation',
            });
          }
          const match = before.proposals.find(({ kind }) => kind === 'match')!;
          const choice = match.choices!.find(
            ({ topicId }) => topicId === target,
          )!;
          expect(match).toMatchObject({
            title: 'Actual found group',
            meetingCount: 2,
            cardCount: 3,
            evidence: arrayContaining([
              expect.objectContaining({
                cardId: selected.cardId,
                columnName: 'Improve',
                meetingName: 'Synthetic topic lifecycle meeting',
                meetingDate: expect.any(String) as unknown,
                columnColor: 'blue',
              }),
            ]),
          });
          const limited = await fixture.repository.transaction((db) =>
            fixture.jobs.reviews.view(db, series.seriesId, series.reader.sub),
          );
          const limitedMatch = limited.proposals.find(
            ({ kind }) => kind === 'match',
          )!;
          expect(limitedMatch).toMatchObject({
            meetingCount: 1,
            cardCount: 2,
            evidence: expect.any(Array) as unknown,
          });
          expect(JSON.stringify(limitedMatch.evidence)).not.toContain(
            selected.cardId,
          );
          expect(
            (await series.request('/moderation', series.reader)).status,
          ).toBe(403);

          const action = {
            kind: 'decide_match',
            proposalId: match.id,
            choiceId: choice.id,
            ...(decision !== 'attach' && { resolutionDecision: decision }),
          };
          await error(
            await patch(series, before.revision, {
              ...action,
              cardId: excluded.cardId,
            }),
            400,
            'VALIDATION_ERROR',
          );
          await error(
            await patch(series, before.revision, {
              ...action,
              choiceId: null,
              resolutionDecision: 'keep',
            }),
            400,
            'VALIDATION_ERROR',
          );
          await error(
            await patch(series, before.revision, {
              ...action,
              resolutionDecision: 'keep',
              choiceId: match.choices!.find(({ topicId }) => topicId === null)!
                .id,
            }),
            400,
            'ANALYTICS_JOB_INVALID',
          );
          if (decision === 'attach')
            await error(
              await patch(series, before.revision, {
                ...action,
                resolutionDecision: 'reopen',
              }),
              400,
              'ANALYTICS_JOB_INVALID',
            );
          await error(
            await patch(series, before.revision, action, series.reader),
            403,
            'ANALYTICS_SOURCE_FORBIDDEN',
          );

          let accepted: Moderation;
          if (decision === 'keep' && withRecurrence) {
            const [linked, edit] = await Promise.all([
              patch(series, before.revision, action),
              patch(
                series,
                before.revision,
                {
                  kind: 'edit',
                  topicId: target,
                  title: 'Owner edit',
                  observation: 'Owner text',
                },
                series.secondSession,
              ),
            ]);
            expect([linked.status, edit.status].sort()).toEqual([200, 409]);
            if (linked.ok) {
              await error(edit, 409, 'ANALYTICS_MODERATION_CHANGED');
              accepted = await json<Moderation>(linked);
            } else {
              await error(linked, 409, 'ANALYTICS_MODERATION_CHANGED');
              accepted = await change(
                series,
                await json<Moderation>(edit),
                action,
              );
              expect(accepted.topics).toEqual([
                expect.objectContaining({
                  title: 'Owner edit',
                  observation: 'Owner text',
                }),
              ]);
            }
          } else accepted = await change(series, before, action);

          const statusAfter = decision === 'keep' ? 'resolved' : 'open';
          expect(accepted.topics).toEqual([
            expect.objectContaining({
              id: target,
              status: statusAfter,
              observationStale: true,
            }),
          ]);
          if (decision === 'attach')
            expect(accepted.topics).toEqual([
              expect.objectContaining({
                title: 'Reviewed target',
                observation: 'Owner-authored observation',
              }),
            ]);
          expect(accepted.proposals).toEqual([
            expect.objectContaining({
              kind: 'recurrence',
              evidence: [expect.objectContaining({ cardId: remain.cardId })],
            }),
          ]);
          expect(await storedTopic(fixture, series, target)).toMatchObject({
            status: statusAfter,
            resolutionId,
            resolvedAt,
          });
          const page = await combinedModerationPage(series, target);
          expect(
            page.rows
              .filter(({ excluded }) => !excluded)
              .map(({ cardId }) => cardId)
              .sort(),
          ).toEqual(
            [first, second, added, selected].map(({ cardId }) => cardId).sort(),
          );
          expect(page.rows.filter(({ excluded }) => excluded)).toMatchObject([
            { cardId: excluded.cardId },
          ]);
          const ledger = await fixture.pool.query(
            `SELECT card_id AS "cardId",decision FROM retro_analytics.topic_recurrence_cards
           WHERE series_id=$1 AND topic_id=$2 AND resolution_id=$3 AND decision<>'pending'`,
            [series.seriesId, target, resolutionId],
          );
          expect(ledger.rows).toEqual(
            withRecurrence
              ? [
                  {
                    cardId: selected.cardId,
                    decision: decision === 'keep' ? 'include' : 'confirm',
                  },
                ]
              : [],
          );
          if (decision === 'keep' && withRecurrence) {
            await storeVectors(
              fixture.repository,
              fixture.config,
              series,
              new Map([
                ...[first, second, added, excluded, selected, remain].map(
                  ({ cardId }): [string, number[]] => [cardId, [1, 0]],
                ),
                [old.cardId, [0, 1]],
              ]),
            );
            await generate(fixture, series, 'Kept matching evidence');
            const recalculated = await moderation(series);
            expect(recalculated.proposals).toEqual([
              expect.objectContaining({
                kind: 'recurrence',
                evidence: [expect.objectContaining({ cardId: remain.cardId })],
              }),
            ]);
            expect(recalculated.topics).toEqual([
              expect.objectContaining({
                id: target,
                status: 'resolved',
                cardCount: 4,
              }),
            ]);
          }
        });
      },
      35000,
    );

    it('updates participant export immediately and rejects a stale second owner tab and a revoked writer', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const generationId = await complete(fixture, series, [
          preparedTopic(GENERATED_TITLE, series, series.sources),
        ]);
        const before = await moderation(series);
        const topicId = (await status(series)).report!.topics[0].id;
        const responses = await Promise.all([
          patch(series, before.revision, {
            kind: 'edit',
            topicId,
            title: 'Owner text A',
            observation: 'Owner note A',
          }),
          patch(
            series,
            before.revision,
            {
              kind: 'edit',
              topicId,
              title: 'Owner text B',
              observation: 'Owner note B',
            },
            series.secondSession,
          ),
        ]);
        expect(responses.map(({ status }) => status).sort()).toEqual([
          200, 409,
        ]);
        const rejected = responses.find(({ status }) => status === 409)!;
        await error(rejected, 409, 'ANALYTICS_MODERATION_CHANGED');
        const kept = responses[0].ok ? 'A' : 'B';
        const successful = await json<Moderation>(
          responses.find(({ status }) => status === 200)!,
        );
        const after = await status(series);
        expect(after.report).toMatchObject({
          generationId,
          topics: [
            {
              id: topicId,
              title: 'Owner text ' + kept,
              observation: 'Owner note ' + kept,
            },
          ],
        });
        expect(await exported(series)).toContain('Owner note ' + kept);
        expect(
          (
            await json<Moderation>(
              await series.request('/moderation', series.secondSession),
            )
          ).revision,
        ).toBe(successful.revision);

        const blocker = await fixture.pool.connect();
        const [, other] = series.sources;
        try {
          await blocker.query('BEGIN');
          await blocker.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
            other.boardId,
          ]);
          const request = patch(
            series,
            successful.revision,
            { kind: 'resolve', topicId },
            series.secondSession,
          );
          const barrier = waitForBlockedWriter(fixture.pool, blocker);
          await Promise.race([
            barrier,
            request.then((result) => {
              throw new Error(
                'Moderation returned ' +
                  result.status +
                  ' before the board writer released its lock',
              );
            }),
          ]);
          await blocker.query(
            "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
            [other.boardId, series.owner.sub],
          );
          await blocker.query('COMMIT');
          expect((await request).status).toBe(403);
        } finally {
          await blocker.query('ROLLBACK');
          blocker.release();
        }
        expect((await series.request('/moderation', series.owner)).status).toBe(
          403,
        );
        expect((await status(series)).report).toEqual(after.report);
        expect(await status(series, series.secondSession)).toMatchObject({
          canModerate: false,
          report: { generationId, topics: after.report!.topics },
        });
        expect(await storedTopic(fixture, series, topicId)).toMatchObject({
          status: 'open',
          decisions: 0,
        });
        expect(fixture.server.captured).toHaveLength(0);
      });
    }, 25000);

    it('keeps the previous report during a worker run and rejects completion over later title and exclusion edits', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const extra = await addCard(
          fixture,
          series,
          series.sources[0],
          'Same review delay in another card',
        );
        const initial = await complete(fixture, series, [
          preparedTopic(GENERATED_TITLE, series, [...series.sources, extra]),
        ]);
        const topicId = (await status(series)).report!.topics[0].id;
        const excluded = await change(series, await moderation(series), {
          kind: 'exclude',
          topicId,
          cardId: extra.cardId,
        });
        await change(series, excluded, {
          kind: 'restore',
          topicId,
          cardId: extra.cardId,
        });
        const original = (await status(series)).report!;
        const gate = latch();
        fixture.server.reply({
          body: { data: [{ index: 0, embedding: [1, 0] }] },
        });
        fixture.server.reply({
          body: { data: [0, 1].map((index) => ({ index, embedding: [1, 0] })) },
        });
        generationReply(fixture, 'Late worker text', gate.wait);
        const running = await requestRun(series);
        fixture.startWorker();
        let updated: Moderation;
        try {
          await waitForProvider(fixture, 3);
          expect((await status(series)).report).toEqual(original);
          const edited = await change(series, await moderation(series), {
            kind: 'edit',
            topicId,
            title: 'Committed title',
            observation: 'Committed observation',
          });
          updated = await change(series, edited, {
            kind: 'exclude',
            topicId,
            cardId: extra.cardId,
          });
          expect((await status(series)).report).toMatchObject({
            generationId: initial,
            topics: [
              {
                id: topicId,
                title: 'Committed title',
                observation: 'Committed observation',
                observationStale: true,
              },
            ],
          });
          expect(await exported(series)).toContain('Committed observation');
        } finally {
          gate.release();
        }
        expect(await waitForJob(fixture, running.id)).toEqual({
          state: 'failed',
          outcome_code: 'ANALYTICS_MODERATION_CHANGED',
        });
        expect(await moderation(series)).toEqual(updated!);
        expect(
          (await page(series, topicId, 'excluded')).rows.map(
            ({ cardId }) => cardId,
          ),
        ).toEqual([extra.cardId]);
        expect(fixture.server.captured).toHaveLength(3);
      });
    }, 25000);

    it('fences the expired worker on takeover and only lets the valid job replace the report', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const initial = await complete(fixture, series, [
          preparedTopic(GENERATED_TITLE, series, series.sources),
        ]);
        const old = await requestRun(series);
        const first = await fixture.jobs.claim(randomUUID());
        expect(first?.job.id).toBe(old.id);
        await fixture.pool.query(
          "UPDATE retro_analytics.jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",
          [old.id],
        );
        const takeover = await fixture.jobs.claim(randomUUID());
        expect(takeover?.job.id).toBe(old.id);
        expect(BigInt(takeover!.fence)).toBeGreaterThan(BigInt(first!.fence));

        const id = (await status(series)).report!.topics[0].id;
        const topic = {
          ...preparedTopic('Takeover winner', series, series.sources),
          id,
        };
        await expect(
          fixture.jobs.complete(first!, { topics: [topic] }),
        ).rejects.toMatchObject({
          code: 'ANALYTICS_JOB_LEASE_LOST',
        });
        expect((await status(series)).report?.generationId).toBe(initial);
        await fixture.jobs.authorizeSend(takeover!, 'generative', 0);
        await fixture.jobs.complete(takeover!, { topics: [topic] });
        expect((await status(series)).report).toMatchObject({
          generationId: old.id,
          topics: [{ id, title: 'Takeover winner' }],
        });
        expect(await waitForJob(fixture, old.id)).toMatchObject({
          state: 'succeeded',
        });
      });
    }, 25000);

    it('uses the creation time of one new card on an old board, ignores equal timestamps, and preserves a dismissal after card edits', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [oldBoard, second] = series.sources;
        const independent = await Promise.all([
          addCard(
            fixture,
            series,
            oldBoard,
            'Independent deployment finding one',
          ),
          addCard(
            fixture,
            series,
            second,
            'Independent deployment finding two',
          ),
        ]);
        await complete(fixture, series, [
          preparedTopic('Established reviews', series, [oldBoard, second]),
          preparedTopic('Established deployment', series, independent),
        ]);
        const topicId = (await status(series)).report!.topics.find(
          ({ title }) => title === 'Established reviews',
        )!.id;
        await change(series, await moderation(series), {
          kind: 'resolve',
          topicId,
        });
        const solved = await storedTopic(fixture, series, topicId);
        const { resolvedAt } = solved;
        if (resolvedAt === null) throw new Error('Expected a resolved topic');
        await fixture.pool.query(
          `UPDATE boards SET trashed_at=statement_timestamp(),
            trash_purge_at=statement_timestamp()+interval '1 day',trashed_by=$2,
            lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1
            WHERE id=$1`,
          [second.boardId, series.owner.sub],
        );
        expect((await status(series)).reportState).toBe('unavailable');
        expect((await series.request('/export', series.reader)).status).toBe(
          404,
        );
        await fixture.pool.query(
          `UPDATE boards SET trashed_at=NULL,trash_purge_at=NULL,trashed_by=NULL,
            lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1
            WHERE id=$1`,
          [second.boardId],
        );
        expect((await status(series)).reportState).toBe('current');
        expect(await exported(series)).toContain('Established reviews');
        const newer = async (label: string, micros: 1 | 2) => {
          const {
            rows: [{ createdAt }],
          } = await fixture.pool.query<{ createdAt: string }>(
            `SELECT to_char(($1::timestamptz + $2::int * interval '1 microsecond')
            AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"`,
            [resolvedAt, micros],
          );
          return addCard(fixture, series, oldBoard, label, createdAt);
        };
        const equal = await addCard(
          fixture,
          series,
          oldBoard,
          'Same time review',
          resolvedAt,
        );
        const evidenceText = 'New review observation '.repeat(15);
        const evidence = await newer(evidenceText, 1);
        await fixture.pool.query(
          "UPDATE board_columns SET style='bg-success-subtle' WHERE id=$1",
          [oldBoard.columnId],
        );
        const {
          rows: [{ older, meetingDate }],
        } = await fixture.pool.query<{ older: boolean; meetingDate: string }>(
          `SELECT created_at < $2::timestamptz AS older,
             to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "meetingDate"
           FROM boards WHERE id=$1`,
          [oldBoard.boardId, resolvedAt],
        );
        expect(older).toBe(true);
        const vectors = new Map(
          [oldBoard, second, equal, evidence, ...independent].map(
            ({ cardId }) => [
              cardId,
              independent.some((card) => card.cardId === cardId)
                ? [0, 1]
                : [1, 0],
            ],
          ),
        );
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        const run = await generate(fixture, series, 'The established finding');
        const withPending = await moderation(series);
        expect(withPending.proposals).toEqual([
          expect.objectContaining({
            kind: 'recurrence',
            topicId,
            evidence: [
              {
                boardId: oldBoard.boardId,
                cardId: evidence.cardId,
                order: 1,
                text: evidenceText.slice(0, 300),
                meetingName: 'Synthetic topic lifecycle meeting',
                meetingDate,
                columnName: 'Improve',
                columnColor: 'mint',
              },
            ],
          }),
        ]);
        const setRole = (role: 'owner' | null) =>
          fixture.pool.query(
            'UPDATE board_members SET role=$3 WHERE board_id=$1 AND user_id=$2',
            [oldBoard.boardId, series.owner.sub, role],
          );
        await setRole(null);
        expect((await series.request('/moderation', series.owner)).status).toBe(
          403,
        );
        // Verify the source-card ACL independently of the HTTP moderation gate.
        const denied = await fixture.repository.transaction((db) =>
          fixture.jobs.reviews.view(db, series.seriesId, series.owner.sub),
        );
        expect(denied.proposals).toEqual([
          expect.objectContaining({
            kind: 'recurrence',
            evidence: [
              {
                boardId: null,
                cardId: evidence.cardId,
                order: null,
                text: null,
              },
            ],
          }),
        ]);
        await setRole('owner');
        expect(await moderation(series)).toEqual(withPending);
        const view = await status(series);
        expect(view.report?.generationId).toBe(run.id);
        expect(view.report?.topics).toHaveLength(2);
        expect(
          view.report?.topics.find(({ id }) => id === topicId),
        ).toMatchObject({
          status: 'resolved',
          title: 'The established finding',
        });
        expect(view.report?.topics).toContainEqual(
          expect.objectContaining({ title: 'Established deployment' }),
        );
        expect(JSON.stringify(view)).not.toContain(evidence.cardId);
        expect(await exported(series)).not.toContain(evidence.cardId);
        expect(
          (await series.request('/moderation', series.reader)).status,
        ).toBe(403);
        await change(series, withPending, {
          kind: 'decide_recurrence',
          proposalId: withPending.proposals[0].id,
          decision: 'dismiss',
        });
        expect(await storedTopic(fixture, series, topicId)).toMatchObject({
          status: 'resolved',
          resolutionId: solved.resolutionId,
        });
        const dismissed = await fixture.pool.query(
          'SELECT card_id AS id FROM retro_analytics.topic_recurrence_dismissals WHERE series_id=$1 AND topic_id=$2 AND resolution_id=$3',
          [series.seriesId, topicId, solved.resolutionId],
        );
        expect(dismissed.rows).toEqual([{ id: evidence.cardId }]);
        await fixture.pool.query(
          'UPDATE column_cards SET text=$2 WHERE id=$1',
          [
            evidence.cardId,
            'Edited wording of the dismissed review observation',
          ],
        );
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        await generate(fixture, series);
        expect((await moderation(series)).proposals).toEqual([]);
        const secondEvidence = await newer('Another new review observation', 2);
        vectors.set(secondEvidence.cardId, [1, 0]);
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        await generate(fixture, series);
        const pending = await moderation(series);
        expect(pending.proposals).toEqual([
          expect.objectContaining({
            kind: 'recurrence',
            topicId,
            evidence: [
              expect.objectContaining({ cardId: secondEvidence.cardId }),
            ],
          }),
        ]);
        const reopened = await change(series, pending, {
          kind: 'decide_recurrence',
          proposalId: pending.proposals[0].id,
          decision: 'confirm',
        });
        expect(reopened.proposals).toEqual([]);
        expect(
          (await status(series)).report?.topics.find(
            ({ id }) => id === topicId,
          ),
        ).toMatchObject({
          status: 'open',
          reopenedAt: expect.any(String) as unknown,
        });
        expect(await storedTopic(fixture, series, topicId)).toMatchObject({
          status: 'open',
          decisions: 2,
        });
      });
    }, 35000);

    it('decides recurrence cards separately and carries only compatible pending evidence across recalculation and status changes', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [first, second] = series.sources;
        const third = await fixture.repository.transaction((db) =>
          addMeeting(
            db,
            series.seriesId,
            series.owner,
            second,
            'Independent third meeting',
          ),
        );
        const allMeetings = { ...series, sources: [first, second, third] };
        const unrelated = await addCard(
          fixture,
          series,
          first,
          'Unconfirmed speculative candidate',
        );
        await complete(fixture, series, [
          preparedTopic('Established reviews', series, [first, second]),
        ]);
        const topicId = (await status(series)).report!.topics[0].id;
        await change(series, await moderation(series), {
          kind: 'resolve',
          topicId,
        });
        const original = await storedTopic(fixture, series, topicId);
        const [included, confirmed, excluded, pending, changed] =
          await Promise.all([
            addCard(fixture, series, first, 'Include while resolved'),
            addCard(fixture, series, second, 'Confirm the recurrence'),
            addCard(fixture, series, first, 'Exclude from this topic'),
            addCard(fixture, series, third, 'Await later review'),
            addCard(fixture, series, second, 'Change this evidence later'),
          ]);
        const evidenceCards = [included, confirmed, excluded, pending, changed];
        await complete(
          fixture,
          series,
          [
            {
              ...preparedTopic('Established reviews', series, [first, second]),
              id: topicId,
            },
          ],
          [
            {
              kind: 'recurrence',
              topicId,
              resolutionId: original.resolutionId!,
              evidenceCardIds: evidenceCards.map(({ cardId }) => cardId),
              topic: preparedTopic('Speculative version', allMeetings, [
                first,
                second,
                unrelated,
                ...evidenceCards,
              ]),
            },
          ],
        );
        const item = (view: Moderation) =>
          view.proposals.find(({ kind }) => kind === 'recurrence')!;
        const expectPending = (view: Moderation, expected: Source[]) =>
          expect(
            item(view)
              ?.evidence?.map(({ cardId }) => cardId)
              .sort() ?? [],
          ).toEqual(expected.map(({ cardId }) => cardId).sort());
        const action = (
          view: Moderation,
          card: Source,
          decision: 'include' | 'confirm' | 'exclude',
        ) => ({
          kind: 'decide_recurrence_card',
          proposalId: item(view).id,
          cardId: card.cardId,
          decision,
        });
        const expectMembers = async (cards: Source[]) => {
          const members = await fixture.pool.query<{ cardId: string }>(
            `SELECT m.card_id AS "cardId" FROM retro_analytics.report_topic_members m
             WHERE m.series_id=$1 AND m.topic_id=$2 AND NOT EXISTS (
               SELECT 1 FROM retro_analytics.topic_card_exclusions e
               WHERE e.series_id=m.series_id AND e.topic_id=m.topic_id AND e.card_id=m.card_id)`,
            [series.seriesId, topicId],
          );
          expect(members.rows.map(({ cardId }) => cardId).sort()).toEqual(
            cards.map(({ cardId }) => cardId).sort(),
          );
        };

        const initial = await moderation(series);
        expectPending(initial, evidenceCards);
        expect(
          await fixture.pool.query(
            `SELECT 1 FROM retro_analytics.topic_recurrence_cards
           WHERE series_id=$1 AND topic_id=$2 AND resolution_id=$3 AND decision='pending'`,
            [series.seriesId, topicId, original.resolutionId],
          ),
        ).toMatchObject({ rowCount: 5 });
        await error(
          await patch(
            series,
            initial.revision,
            action(initial, unrelated, 'include'),
          ),
          404,
          'ANALYTICS_MODERATION_NOT_FOUND',
        );
        await error(
          await patch(
            series,
            initial.revision,
            action(initial, included, 'include'),
            series.reader,
          ),
          403,
          'ANALYTICS_SOURCE_FORBIDDEN',
        );
        const afterInclude = await change(
          series,
          initial,
          action(initial, included, 'include'),
        );
        expectPending(afterInclude, [confirmed, excluded, pending, changed]);
        expect(afterInclude.topics).toEqual([
          expect.objectContaining({
            id: topicId,
            status: 'resolved',
            observationStale: true,
          }),
        ]);
        await expectMembers([first, second, included]);
        await error(
          await patch(
            series,
            initial.revision,
            action(initial, confirmed, 'confirm'),
          ),
          409,
          'ANALYTICS_MODERATION_CHANGED',
        );
        const afterConfirm = await change(
          series,
          afterInclude,
          action(afterInclude, confirmed, 'confirm'),
        );
        expectPending(afterConfirm, [excluded, pending, changed]);
        expect(item(afterConfirm)).toMatchObject({ topicId, status: 'open' });
        await expectMembers([first, second, included, confirmed]);

        const resolved = await change(series, afterConfirm, {
          kind: 'resolve',
          topicId,
        });
        expectPending(resolved, [excluded, pending, changed]);
        expect(item(resolved)).toMatchObject({ topicId, status: 'resolved' });
        const reopened = await change(series, resolved, {
          kind: 'reopen',
          topicId,
        });
        expectPending(reopened, [excluded, pending, changed]);
        expect(item(reopened)).toMatchObject({ topicId, status: 'open' });
        const afterExclude = await change(
          series,
          reopened,
          action(reopened, excluded, 'exclude'),
        );
        expectPending(afterExclude, [pending, changed]);
        expect(afterExclude.topics).toEqual([
          expect.objectContaining({ id: topicId, excludedCount: 1 }),
        ]);
        await expectMembers([first, second, included, confirmed]);

        await fixture.pool.query(
          'UPDATE column_cards SET text=$2 WHERE id=$1',
          [changed.cardId, 'Updated independent content'],
        );
        expectPending(await moderation(series), []);
        await error(
          await patch(series, afterExclude.revision, {
            kind: 'decide_recurrence',
            proposalId: item(afterExclude).id,
            decision: 'confirm',
          }),
          409,
          'ANALYTICS_MODERATION_SOURCE_CHANGED',
        );
        expect(fixture.server.captured).toHaveLength(0);
        await storeVectors(
          fixture.repository,
          fixture.config,
          series,
          new Map([
            ...[first, second, ...evidenceCards].map(
              ({ cardId }): [string, number[]] => [cardId, [1, 0]],
            ),
            [third.cardId, [0, 1]],
            [unrelated.cardId, [0, -1]],
            [changed.cardId, [-1, 0]],
          ]),
        );
        await generate(fixture, series, 'Scoped reviews only', [
          first.boardId,
          second.boardId,
        ]);
        expectPending(await moderation(series), []);
        await expectMembers([first, second, included, confirmed]);

        await generate(fixture, series);
        const restored = await moderation(series);
        expectPending(restored, [pending]);
        await expectMembers([first, second, included, confirmed]);
        expect(restored.topics).toContainEqual(
          expect.objectContaining({
            title: 'Scoped reviews only',
            observationStale: false,
          }),
        );
        expect(await exported(series)).not.toContain('Await later review');
        const legacyConfirmation = await change(series, restored, {
          kind: 'decide_recurrence',
          proposalId: item(restored).id,
          decision: 'confirm',
        });
        expectPending(legacyConfirmation, []);
        await expectMembers([first, second, included, confirmed, pending]);
      });
    }, 35000);

    it('recovers confirmed compatible anchors when accepting evidence for an otherwise hidden topic', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [first, second] = series.sources;
        const speculative = await addCard(
          fixture,
          series,
          first,
          'Unreviewed suggested anchor',
        );
        await complete(fixture, series, [
          preparedTopic('Established reviews', series, [first, second]),
        ]);
        const topicId = (await status(series)).report!.topics[0].id;
        await change(series, await moderation(series), {
          kind: 'resolve',
          topicId,
        });
        const { resolutionId } = await storedTopic(fixture, series, topicId);
        const chosen = await addCard(
          fixture,
          series,
          second,
          'One selected new card',
        );
        const remaining = await addCard(
          fixture,
          series,
          second,
          'One remaining new card',
        );
        await complete(
          fixture,
          series,
          [],
          [
            {
              kind: 'recurrence',
              topicId,
              resolutionId: resolutionId!,
              evidenceCardIds: [chosen.cardId, remaining.cardId],
              topic: preparedTopic('Candidate membership', series, [
                first,
                speculative,
                chosen,
                remaining,
              ]),
            },
          ],
        );
        const before = await moderation(series);
        expect(before.topics).toEqual([]);
        expect(before.proposals).toEqual([
          expect.objectContaining({
            kind: 'recurrence',
            topicId,
            status: 'resolved',
          }),
        ]);
        const accepted = await change(series, before, {
          kind: 'decide_recurrence_card',
          proposalId: before.proposals[0].id,
          cardId: chosen.cardId,
          decision: 'include',
        });
        expect(accepted.topics).toEqual([
          expect.objectContaining({
            id: topicId,
            meetingCount: 2,
            cardCount: 2,
            status: 'resolved',
            published: true,
            observationStale: true,
          }),
        ]);
        expect(accepted.proposals).toEqual([
          expect.objectContaining({
            kind: 'recurrence',
            evidence: [expect.objectContaining({ cardId: remaining.cardId })],
          }),
        ]);
        const page = await combinedModerationPage(series, topicId);
        expect(page.rows.map(({ cardId }) => cardId).sort()).toEqual(
          [first.cardId, chosen.cardId].sort(),
        );
      });
    }, 25000);

    it('autopublishes an empty public result when every calculated match needs an owner decision', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [a1, a2] = series.sources;
        const [b1, b2] = await Promise.all([
          addCard(fixture, series, a1, 'Other established finding one'),
          addCard(fixture, series, a2, 'Other established finding two'),
        ]);
        await complete(fixture, series, [
          preparedTopic('First known topic', series, [a1, a2]),
          preparedTopic('Second known topic', series, [b1, b2]),
        ]);
        await storeVectors(
          fixture.repository,
          fixture.config,
          series,
          new Map([a1, a2, b1, b2].map(({ cardId }) => [cardId, [1, 0]])),
        );
        const run = await generate(fixture, series);
        const { proposals } = await moderation(series);
        expect(proposals).toEqual([expect.objectContaining({ kind: 'match' })]);
        const matchEvidence = proposals[0].choices!.flatMap(
          ({ evidence }) => evidence,
        );
        expect(matchEvidence.length).toBeGreaterThan(0);
        for (const card of matchEvidence)
          expect(card).toEqual({
            boardId: expect.any(String) as unknown,
            cardId: expect.any(String) as unknown,
            order: expect.any(Number) as unknown,
            text: expect.any(String) as unknown,
          });
        expect((await status(series)).report).toMatchObject({
          generationId: run.id,
          topics: [],
        });
        expect(await exported(series)).toContain(
          'No recurring topics were found.',
        );
      });
    }, 22000);

    it('confirms one eligible card in a selected horizon while retaining the two-meeting publication threshold', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [first, second] = series.sources;
        const third = await fixture.repository.transaction((db) =>
          addMeeting(
            db,
            series.seriesId,
            series.owner,
            second,
            'Unrelated finding in the selected horizon',
          ),
        );
        await complete(fixture, series, [
          preparedTopic('Established reviews', series, [first, second]),
        ]);
        const topicId = (await status(series)).report!.topics[0].id;
        await change(series, await moderation(series), {
          kind: 'resolve',
          topicId,
        });
        const evidence = await addCard(
          fixture,
          series,
          first,
          'Fresh observation in an earlier meeting',
        );
        await storeVectors(
          fixture.repository,
          fixture.config,
          series,
          new Map([
            [first.cardId, [1, 0]],
            [second.cardId, [1, 0]],
            [third.cardId, [0, 1]],
            [evidence.cardId, [1, 0]],
          ]),
        );
        await generate(fixture, series, undefined, [
          first.boardId,
          third.boardId,
        ]);
        const pending = await moderation(series);
        expect(pending.proposals).toEqual([
          expect.objectContaining({
            kind: 'recurrence',
            topicId,
            evidence: [expect.objectContaining({ cardId: evidence.cardId })],
          }),
        ]);
        expect((await status(series)).report?.topics).toEqual([]);
        const confirmed = await change(series, pending, {
          kind: 'decide_recurrence',
          proposalId: pending.proposals[0].id,
          decision: 'confirm',
        });
        expect(confirmed.proposals).toEqual([]);
        expect(confirmed.topics).toEqual([
          expect.objectContaining({
            id: topicId,
            status: 'open',
            published: false,
            meetingCount: 1,
            compositionAvailable: true,
            observationStale: true,
          }),
        ]);
        const edited = await change(series, confirmed, {
          kind: 'edit',
          topicId,
          title: 'Title after confirmation',
          observation: 'Owner text for one meeting',
        });
        expect(edited.topics).toEqual([
          expect.objectContaining({
            id: topicId,
            status: 'open',
            published: false,
            observation: 'Owner text for one meeting',
            observationStale: false,
          }),
        ]);
        expect((await status(series)).report?.topics).toEqual([]);
        expect(fixture.server.captured).toHaveLength(0);
      });
    }, 25000);

    it('scopes exclusions to one topic, keeps cache and registry, and recomputes membership and export', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const [a1, a2] = series.sources;
        const [b1, b2, transfer] = await Promise.all([
          addCard(fixture, series, a1, 'Deployment evidence one'),
          addCard(fixture, series, a2, 'Deployment evidence two'),
          addCard(fixture, series, a1, 'Transfer to deployment topic'),
        ]);
        const vectors = new Map([
          [a1.cardId, [1, 0]],
          [a2.cardId, [1, 0]],
          [b1.cardId, [0, 1]],
          [b2.cardId, [0, 1]],
          [transfer.cardId, [0, 1]],
        ]);
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        await complete(fixture, series, [
          preparedTopic('Topic A', series, [a1, a2, transfer]),
          preparedTopic('Topic B', series, [b1, b2]),
        ]);
        const first = (await status(series)).report!;
        const a = first.topics.find(({ title }) => title === 'Topic A')!;
        const b = first.topics.find(({ title }) => title === 'Topic B')!;
        const resolved = await change(series, await moderation(series), {
          kind: 'resolve',
          topicId: a.id,
        });
        const tooFew = await change(series, resolved, {
          kind: 'exclude',
          topicId: a.id,
          cardId: a2.cardId,
        });
        expect(
          (await status(series)).report?.topics.map(({ id }) => id),
        ).toEqual([b.id]);
        expect(await exported(series)).not.toContain('Topic A');
        expect(tooFew.topics.find(({ id }) => id === a.id)).toMatchObject({
          status: 'resolved',
          published: false,
          meetingCount: 1,
        });
        expect((await page(series, a.id, 'excluded')).rows).toMatchObject([
          { cardId: a2.cardId },
        ]);
        await error(
          await publishedCards(
            series,
            a.id,
            first.generationId,
            series.reader,
            undefined,
            'combined',
          ),
          404,
          'ANALYTICS_REPORT_TOPIC_NOT_FOUND',
        );
        const hiddenTopic = await combinedModerationPage(series, a.id);
        expect(hiddenTopic.rows).toHaveLength(3);
        expect(
          hiddenTopic.rows.filter(({ excluded }) => excluded),
        ).toMatchObject([
          {
            cardId: a2.cardId,
            meetingName: 'Synthetic topic lifecycle meeting',
          },
        ]);
        expect(await storedTopic(fixture, series, a.id)).toMatchObject({
          status: 'resolved',
          decisions: 1,
        });

        const restored = await change(series, tooFew, {
          kind: 'restore',
          topicId: a.id,
          cardId: a2.cardId,
        });
        expect(
          (await status(series)).report?.topics.find(({ id }) => id === a.id),
        ).toMatchObject({
          status: 'resolved',
          observationStale: true,
          meetings: [
            { id: a1.boardId, cardCount: 2 },
            { id: a2.boardId, cardCount: 1 },
          ],
        });
        const edited = await change(series, restored, {
          kind: 'edit',
          topicId: a.id,
          title: 'Topic A',
          observation: 'Manually updated interpretation',
        });
        expect(
          (await status(series)).report?.topics.find(({ id }) => id === a.id),
        ).toMatchObject({
          observation: 'Manually updated interpretation',
          observationStale: false,
        });
        await change(series, edited, {
          kind: 'exclude',
          topicId: a.id,
          cardId: transfer.cardId,
        });
        const cached = await fixture.pool.query(
          'SELECT card_id AS id FROM retro_analytics.card_embeddings WHERE series_id=$1 AND card_id=$2',
          [series.seriesId, transfer.cardId],
        );
        expect(cached.rows).toEqual([{ id: transfer.cardId }]);
        expect(fixture.server.captured).toHaveLength(0);

        const movedText = 'Transfer moved to a different meeting';
        const fullMovedText =
          movedText + '. ' + 'Additional detail. '.repeat(20);
        await fixture.pool.query(
          'UPDATE column_cards SET column_id=$2,text=$3 WHERE id=$1',
          [transfer.cardId, a2.columnId, fullMovedText],
        );
        await storeVectors(fixture.repository, fixture.config, series, vectors);
        const recalculated = await generate(fixture, series, [
          'Fresh A',
          'Fresh B',
        ]);
        expect((await moderation(series)).proposals).toEqual([]);
        expect((await page(series, a.id, 'excluded')).rows).toMatchObject([
          { cardId: transfer.cardId, boardId: a2.boardId, text: fullMovedText },
        ]);
        expect(
          (await page(series, a.id, 'included')).rows.map(
            ({ cardId }) => cardId,
          ),
        ).not.toContain(transfer.cardId);
        expect(
          (await page(series, b.id, 'included')).rows.map(
            ({ cardId }) => cardId,
          ),
        ).toContain(transfer.cardId);
        const { messages } = recalculated.requests[0].body as {
          messages: { role: string; content: string }[];
        };
        const context = JSON.parse(
          messages.find(({ role }) => role === 'user')!.content,
        ) as {
          topics: { examples: { text: string }[] }[];
        };
        expect(context.topics).toHaveLength(2);
        const reportA = context.topics.find(({ examples }) =>
          examples.some(({ text }) => text === CARD_TEXT),
        )!;
        const reportB = context.topics.find(({ examples }) =>
          examples.some(({ text }) => text === 'Deployment evidence one'),
        )!;
        expect(
          reportA.examples.some(({ text }) => text.startsWith(movedText)),
        ).toBe(false);
        expect(
          reportB.examples.some(({ text }) => text.startsWith(movedText)),
        ).toBe(true);
        const report = (await status(series)).report!;
        expect(report.topics.find(({ id }) => id === a.id)).toMatchObject({
          status: 'resolved',
          cardCount: 2,
        });
        expect(report.topics.find(({ id }) => id === b.id)).toMatchObject({
          cardCount: 3,
        });
        await fixture.repository.transaction(async (db) => {
          await db.query('UPDATE column_cards SET author_id=$2 WHERE id=$1', [
            transfer.cardId,
            series.reader.sub,
          ]);
          await db.query(
            "UPDATE boards SET phase='brainstorm',hide_ideas=true WHERE id=$1",
            [a2.boardId],
          );
        });
        expect((await page(series, a.id, 'excluded')).rows).toEqual([
          { cardId: transfer.cardId, boardId: null, order: null, text: null },
        ]);
        const unavailable = await combinedModerationPage(series, a.id);
        expect(
          unavailable.rows.find(({ cardId }) => cardId === transfer.cardId),
        ).toEqual({
          cardId: transfer.cardId,
          excluded: true,
          order: null,
          text: null,
          columnName: null,
          columnColor: null,
          meetingName: null,
          meetingDate: null,
          createdAt: null,
        });
        const publicOwner = await json<CombinedCardPage>(
          await publishedCards(
            series,
            a.id,
            report.generationId,
            series.owner,
            undefined,
            'combined',
          ),
        );
        expect(
          publicOwner.rows.find(({ cardId }) => cardId === transfer.cardId),
        ).toEqual(
          unavailable.rows.find(({ cardId }) => cardId === transfer.cardId),
        );
        await change(series, await moderation(series), {
          kind: 'restore',
          topicId: a.id,
          cardId: transfer.cardId,
        });
        expect(
          (await combinedModerationPage(series, a.id)).rows.map(
            ({ cardId }) => cardId,
          ),
        ).not.toContain(transfer.cardId);
      });
    }, 30000);

    it('publishes 2,000 source memberships in bounded SQL and rejects 2,001 cards', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const members = await Promise.all(
          series.sources.map(async (source) => {
            const { rows } = await fixture.pool.query<{ cardId: string }>(
              `INSERT INTO column_cards(column_id,author_id,text)
            SELECT $1,$2,'Synthetic scale evidence ' || n FROM generate_series(1,999) n
            RETURNING id AS "cardId"`,
              [source.columnId, series.owner.sub],
            );
            return [
              source,
              ...rows.map(({ cardId }) => ({ ...source, cardId })),
            ];
          }),
        );
        const topics = Array.from({ length: 100 }, (_, index) =>
          preparedTopic(
            'Scaled topic ' + index,
            series,
            members.flatMap((meeting) =>
              meeting.slice(index * 10, index * 10 + 10),
            ),
          ),
        );
        const observations: { client: Client; sql: string }[] = [];
        const spy = spyOnClientQuery((query, client, args) => {
          if (typeof args[0] === 'string')
            observations.push({ client, sql: args[0] });
          return Reflect.apply(query, client, args);
        });
        try {
          await complete(fixture, series, topics);
        } finally {
          spy.mockRestore();
        }
        const reportWriter = observations.find(({ sql }) =>
          /INSERT INTO retro_analytics\.reports\(/i.test(sql),
        );
        expect(reportWriter).toBeDefined();
        const connection = observations.filter(
          ({ client }) => client === reportWriter!.client,
        );
        const start = connection.indexOf(reportWriter!);
        const begin = connection.findLastIndex(
          ({ sql }, index) => index < start && /^BEGIN/.test(sql),
        );
        const end = connection.findIndex(
          ({ sql }, index) => index > start && sql === 'COMMIT',
        );
        expect(begin).toBeGreaterThanOrEqual(0);
        expect(end).toBeGreaterThan(start);
        const commands = connection.slice(begin, end + 1).map(({ sql }) => sql);
        expect(commands.length).toBeLessThanOrEqual(40);
        expect(
          commands.filter((sql) =>
            /INSERT INTO retro_analytics\.report_topic_members\(/i.test(sql),
          ),
        ).toHaveLength(1);
        expect(
          commands.filter((sql) =>
            /INSERT INTO retro_analytics\.topics\(/i.test(sql),
          ),
        ).toHaveLength(1);
        const { rows } = await fixture.pool.query(
          `SELECT
          (SELECT count(*)::int FROM retro_analytics.topics WHERE series_id=$1) AS topics,
          (SELECT count(*)::int FROM retro_analytics.report_topic_members WHERE series_id=$1) AS members,
          (SELECT jsonb_array_length(document->'topics') FROM retro_analytics.reports WHERE series_id=$1) AS published`,
          [series.seriesId],
        );
        expect(rows).toEqual([{ topics: 100, members: 2000, published: 100 }]);
        await addCard(
          fixture,
          series,
          series.sources[0],
          '2,001st card is outside the limit',
        );
        await error(
          await series.request('/preview', series.owner, 'POST', {
            embeddingSelection: { source: 'system' },
            generativeSelection: { source: 'system' },
          }),
          409,
          'ANALYTICS_SOURCE_LIMIT',
        );
        expect(fixture.server.captured).toHaveLength(0);
      });
    }, 35000);

    it('uses the 200 ms delay between consecutive exact SQL blocks of a live worker run', async () => {
      await withFixture(async (fixture) => {
        const series = await seedSeries(fixture);
        const added = await Promise.all(
          series.sources.map(async (source) => {
            const { rows } = await fixture.pool.query<{ cardId: string }>(
              `INSERT INTO column_cards(column_id,author_id,text)
            SELECT $1,$2,'Synthetic paced SQL ' || n FROM generate_series(1,64) n
            RETURNING id AS "cardId"`,
              [source.columnId, series.owner.sub],
            );
            return rows;
          }),
        );
        await storeVectors(
          fixture.repository,
          fixture.config,
          series,
          new Map(
            [...series.sources, ...added.flat()].map(({ cardId }) => [
              cardId,
              [1, 0],
            ]),
          ),
        );
        const blocks: {
          client: Client;
          startedAt: number;
          endedAt?: number;
        }[] = [];
        const spy = spyOnClientQuery((query, client, args) => {
          const sql = args[0];
          if (
            typeof sql !== 'string' ||
            !sql.includes('public.l2_normalize(e.embedding)')
          )
            return Reflect.apply(query, client, args);
          const timing: (typeof blocks)[number] = {
            client,
            startedAt: performance.now(),
          };
          blocks.push(timing);
          const result = Reflect.apply(query, client, args);
          if (!(result instanceof Promise))
            throw new Error('Expected the exact SQL block to return a promise');
          return result.then((value: unknown) => {
            timing.endedAt = performance.now();
            return value;
          });
        });
        try {
          await generate(fixture, series, 'Paced analytics');
        } finally {
          spy.mockRestore();
        }
        expect(blocks).toHaveLength(3);
        expect(new Set(blocks.map(({ client }) => client)).size).toBe(1);
        for (let next = 1; next < blocks.length; next++) {
          const previous = blocks[next - 1];
          expect(previous.endedAt).toBeDefined();
          expect(
            blocks[next].startedAt - previous.endedAt!,
          ).toBeGreaterThanOrEqual(195);
        }
        const topicId = (await status(series)).report!.topics[0].id;
        const first = await page(series, topicId, 'included');
        const second = await page(
          series,
          topicId,
          'included',
          first.nextAfter!,
        );
        const last = await page(series, topicId, 'included', second.nextAfter!);
        expect([
          first.rows.length,
          second.rows.length,
          last.rows.length,
        ]).toEqual([50, 50, 30]);
        expect(last.nextAfter).toBeNull();
        expect([second.revision, last.revision]).toEqual([
          first.revision,
          first.revision,
        ]);
        expect(
          new Set(
            [first, second, last].flatMap(({ rows }) =>
              rows.map(({ cardId }) => cardId),
            ),
          ).size,
        ).toBe(130);
      });
    }, 25000);
  },
);
