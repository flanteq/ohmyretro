import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Pool, type PoolClient } from 'pg';
import { loadConfig } from '../../scripts/app-config.cjs';
import {
  generateTransportTls,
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
import { AppModule } from '../app.module';
import type { AuthUserExtended } from '../auth/auth.context';
import { SessionService } from '../auth/session.service';
import { BoardsRepository } from '../boards/boards.repository';
import type { MySeriesEntry } from '../boards/series/types';
import { configureApplication } from '../bootstrap';
import { AnalyticsJobs, type AnalyticsJobSubmission } from './jobs';
import { buildAnalyticsSourceSnapshot } from './source';

const describeController =
  process.env.RUN_ANALYTICS_CONTROLLER_PG_TESTS === '1'
    ? describe
    : describe.skip;
const DATABASE = 'retro_analytics_controller_qa';
const ORIGIN = 'http://localhost:3000';
const PREFIX = '/qa-retro';
const PREVIEW_PROXY_HOST = 'preview-proxy.invalid';
const PREVIEW_GENERATIVE_KEY = 'synthetic-preview-generative-key';
const INPUT = [
  'Synthetic handoff delayed twice',
  'Synthetic handoff needs a named reviewer',
];

function principal(name: string): AuthUserExtended {
  return { sub: randomUUID(), name, type: 'google', avatarUrl: null };
}

async function seedSeries(
  pool: Pool,
  owner: AuthUserExtended,
  reader: AuthUserExtended,
  outsider: AuthUserExtended,
  secondBoardAnonymous = false,
) {
  const seriesId = randomUUID();
  return new BoardsRepository(pool).transaction(async (db) => {
    for (const actor of [owner, reader, outsider]) {
      await db.query(
        "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,$2,'google',$1::text)",
        [actor.sub, actor.name],
      );
    }
    await db.query(
      "INSERT INTO retro_series(id,name) VALUES($1,'Synthetic analytics controller QA')",
      [seriesId],
    );
    const sources: { boardId: string; cardId: string }[] = [];
    for (const [index, text] of INPUT.entries()) {
      const boardId = randomUUID();
      const columnId = randomUUID();
      const cardId = randomUUID();
      await db.query(
        'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
        [boardId, seriesId, sources.at(-1)?.boardId ?? null],
      );
      await db.query(
        "INSERT INTO boards(id,name,phase,is_guest,series_id,password_hash,anonymous) VALUES($1,'Synthetic controller board','closed',false,$2,'fixture-only',$3)",
        [boardId, seriesId, index === 1 && secondBoardAnonymous],
      );
      await db.query(
        "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',statement_timestamp(),'owner')",
        [boardId, owner.sub],
      );
      await db.query(
        "INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,'Improve')",
        [columnId, boardId],
      );
      await db.query(
        'INSERT INTO column_cards(id,column_id,author_id,text) VALUES($1,$2,$3,$4)',
        [cardId, columnId, owner.sub, text],
      );
      sources.push({ boardId, cardId });
    }
    await db.query(
      "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'participant',statement_timestamp(),'join')",
      [sources[0].boardId, reader.sub],
    );
    return { seriesId, sources };
  });
}

async function withController(
  test: (fixture: ControllerFixture) => Promise<void>,
  {
    expectedApiKey,
    analyticsEnabled = true,
    proxyGeneration = false,
  }: {
    expectedApiKey?: string;
    analyticsEnabled?: boolean;
    proxyGeneration?: boolean;
  } = {},
) {
  const rawDsn = process.env.ANALYTICS_CONTROLLER_QA_DSN;
  if (!rawDsn)
    throw new Error('Explicit Analytics HTTP QA database is required');
  const target = databaseFromUrl(rawDsn);
  if (target.host !== 'db' || target.port !== 5432 || target.name !== DATABASE)
    throw new Error('Analytics HTTP QA requires its isolated database');
  const pool = new Pool({
    connectionString: rawDsn,
    max: 3,
    connectionTimeoutMillis: 10000,
    statement_timeout: 10000,
  });
  const abort = new AbortController();
  let app: NestExpressApplication | undefined;
  let server: Awaited<ReturnType<typeof localProvider>> | undefined;
  let worker: Promise<void> | undefined;
  let directory: string | undefined;
  try {
    const identity = await pool.query(`SELECT current_database() AS database,
  (SELECT extversion FROM pg_extension WHERE extname='vector') AS vector,
  to_regclass('retro_analytics.jobs') IS NOT NULL AS ready`);
    expect(identity.rows).toEqual([
      { database: DATABASE, vector: '0.8.7', ready: true },
    ]);
    const tls =
      expectedApiKey || proxyGeneration
        ? await generateTransportTls()
        : undefined;
    server = await localProvider({ expectedApiKey, tls: tls?.api });
    const endpoint = `${tls ? 'https' : 'http'}://127.0.0.1:${server.port}/v1`;
    const rawSummary = syntheticAiSummary();
    const egress = {
      requireProxy: false,
      rules: [
        {
          id: 'loopback',
          endpointOrigin: new URL(endpoint).origin,
          basePath: '/v1',
          allowPublicAddresses: false,
          allowedCidrs: ['127.0.0.1/32'],
        },
      ],
    };
    const route = {
      ...rawSummary.default,
      baseUrl: endpoint,
      auth: { mode: 'none' },
    };
    const rawConfig = {
      version: 1,
      app: {
        publicOrigins: [ORIGIN],
        allowInsecureLocalhost: true,
        basePath: PREFIX,
      },
      database: target,
      auth: { jwtSecret: FIXTURE_SECRET },
      ...(proxyGeneration && {
        integrations: {
          proxy: {
            type: 'https',
            host: PREVIEW_PROXY_HOST,
            port: 443,
            allowedCidrs: ['127.0.0.1/32'],
          },
        },
      }),
      ai: {
        summary: {
          ...rawSummary,
          default: {
            ...route,
            allowForAnalytics: true,
            ...(proxyGeneration && {
              provider: 'anthropic',
              model: 'fixture-generative',
              auth: { mode: 'api_key', apiKey: PREVIEW_GENERATIVE_KEY },
              transport: { ...route.transport, mode: 'global_proxy' },
            }),
          },
          egress,
          ...(tls
            ? {
                trustProfiles: {
                  public: { systemRoots: false, caFile: 'loopback.pem' },
                },
              }
            : {}),
        },
        analytics: analyticsEnabled
          ? { enabled: true, embedding: { default: route }, egress }
          : { enabled: false },
      },
    };
    directory = await mkdtemp(join(tmpdir(), 'retro-analytics-http-qa-'));
    if (tls) {
      await mkdir(join(directory, 'certs'));
      await writeFile(join(directory, 'certs', 'loopback.pem'), tls.apiCa, {
        mode: 0o600,
      });
    }
    const configFile = join(directory, 'fixture.json');
    await writeFile(configFile, JSON.stringify(rawConfig), { mode: 0o600 });
    const config = loadConfig(configFile);
    const nest = await Test.createTestingModule({
      imports: [AppModule.register(config)],
    }).compile();
    app = nest.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    configureApplication(app, config);
    await app.listen(0, '127.0.0.1');
    const base = (await app.getUrl()) + PREFIX;
    await test({
      pool,
      base,
      endpoint,
      server,
      sessions: app.get(SessionService),
      startWorker: () => {
        worker = workerMain(['--config', configFile], undefined, abort.signal);
        void worker.catch(() => undefined);
      },
    });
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

type ControllerFixture = {
  pool: Pool;
  base: string;
  endpoint: string;
  server: Awaited<ReturnType<typeof localProvider>>;
  sessions: SessionService;
  startWorker: () => void;
};

function send(
  base: string,
  path: string,
  user?: AuthUserExtended,
  data?: unknown,
  method = data === undefined ? 'GET' : 'POST',
) {
  return fetch(base + path, {
    method,
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
      ...(user
        ? {
            Cookie: `token=${registeredToken(user)}`,
            'X-Session-Id': user.session!.id,
          }
        : {}),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(6000),
  });
}

async function seriesList(base: string, user: AuthUserExtended) {
  const response = await send(base, '/api/boards/series/mine', user);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  return ((await response.json()) as { series: MySeriesEntry[] }).series;
}

async function waitForBoardLock(pool: Pool, pid: number) {
  const until = Date.now() + 2000;
  do {
    const { rows } = await pool.query<{ blocked: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
        WHERE $1=ANY(pg_blocking_pids(pid)) AND query LIKE '%ORDER BY%FOR UPDATE%') AS blocked`,
      [pid],
    );
    if (rows[0].blocked) return;
    await delay(25);
  } while (Date.now() < until);
  throw new Error('Expected the report delete to wait for a board lock');
}

async function waitForJob(pool: Pool, jobId: string) {
  const readState = async () =>
    (
      await pool.query<{ state: string; outcome_code: string | null }>(
        'SELECT state,outcome_code FROM retro_analytics.jobs WHERE id=$1',
        [jobId],
      )
    ).rows[0];
  let state = await readState();
  for (
    let attempt = 0;
    attempt < 160 && (state.state === 'queued' || state.state === 'running');
    attempt++
  ) {
    await delay(50);
    state = await readState();
  }
  return state;
}

function providerReplies(
  server: ControllerFixture['server'],
  topic: { index: number; title: string; observation: string },
) {
  const embeddingReply = { body: { data: [{ index: 0, embedding: [1, 0] }] } };
  server.reply(embeddingReply);
  server.reply(embeddingReply);
  server.reply({
    body: protocolSuccess(
      'openai-compatible',
      JSON.stringify({ topics: [topic] }),
    ),
  });
}

describeController(
  'AI Analytics HTTP with the real shared worker and PostgreSQL',
  () => {
    it('discloses each preview route without credentials or proxy details', async () => {
      await withController(
        async ({ pool, base, endpoint, server, sessions }) => {
          const owner = principal('Synthetic preview owner');
          const { sources } = await seedSeries(
            pool,
            owner,
            principal('Synthetic preview participant'),
            principal('Synthetic preview outsider'),
          );
          await registerPrincipal(owner, pool, sessions);

          const response = await send(
            base,
            `/api/boards/${sources[1].boardId}/series/analytics/preview`,
            owner,
            {
              embeddingSelection: { source: 'system' },
              generativeSelection: { source: 'system' },
            },
          );
          expect(response.status).toBe(200);
          const body = await response.text();
          expect(body).not.toContain(PREVIEW_GENERATIVE_KEY);
          expect(body).not.toContain(PREVIEW_PROXY_HOST);
          const parsed = JSON.parse(body) as { stages: unknown };
          expect(parsed.stages).toEqual({
            embedding: {
              owner: null,
              provider: 'openai-compatible',
              model: 'fixture-model',
              recipient: endpoint,
              authMode: 'none',
              transportMode: 'direct',
              inputCount: 2,
              maxRequests: 2,
              remaining: 1,
            },
            generative: {
              owner: null,
              provider: 'anthropic',
              model: 'fixture-generative',
              recipient: endpoint,
              authMode: 'api_key',
              transportMode: 'global_proxy',
              inputCount: null,
              maxRequests: 1,
              remaining: 1,
            },
          });
          expect(server.captured).toHaveLength(0);
        },
        { proxyGeneration: true },
      );
    });

    it('omits the series badge field when analytics is disabled on migrated storage', async () => {
      await withController(
        async ({ pool, base, sessions }) => {
          const owner = principal('Synthetic owner with analytics disabled');
          const { seriesId } = await seedSeries(
            pool,
            owner,
            principal('Synthetic participant'),
            principal('Synthetic outsider'),
          );
          await registerPrincipal(owner, pool, sessions);
          const series = await seriesList(base, owner);
          expect(series).toMatchObject([{ id: seriesId }]);
          expect(series[0]).not.toHaveProperty('analyticsReportAvailable');
        },
        { analyticsEnabled: false },
      );
    });

    it('counts all active meetings and stored cards for the common owner in the empty state', async () => {
      await withController(async ({ pool, base, sessions }) => {
        const owner = principal('Synthetic totals owner');
        const reader = principal('Synthetic totals reader');
        const {
          seriesId,
          sources: [open, closed],
        } = await seedSeries(
          pool,
          owner,
          reader,
          principal('Synthetic outsider'),
        );
        for (const actor of [owner, reader])
          await registerPrincipal(actor, pool, sessions);

        const trashedId = randomUUID();
        const guestId = randomUUID();
        await new BoardsRepository(pool).transaction(async (db) => {
          await db.query("UPDATE boards SET phase='created' WHERE id=$1", [
            open.boardId,
          ]);
          await db.query(
            `INSERT INTO column_cards(column_id,author_id,parent_id,text)
             SELECT column_id,author_id,id,'Synthetic grouped idea'
             FROM column_cards WHERE id=$1`,
            [closed.cardId],
          );
          await db.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [trashedId, seriesId, closed.boardId],
          );
          await db.query(
            `INSERT INTO boards(id,series_id,phase,trashed_at,trash_purge_at,lifecycle_generation)
             VALUES($1,$2,'closed',statement_timestamp(),statement_timestamp()+interval '1 day',1)`,
            [trashedId, seriesId],
          );
          await db.query('INSERT INTO boards(id,is_guest) VALUES($1,true)', [
            guestId,
          ]);
          await db.query(
            `WITH columns AS (
               INSERT INTO board_columns(board_id,name)
               SELECT unnest($1::uuid[]),'Improve' RETURNING id
             )
             INSERT INTO column_cards(column_id,author_id,text)
             SELECT id,$2,'Synthetic outside card' FROM columns`,
            [[trashedId, guestId], owner.sub],
          );
        });

        const root = (id: string) => `/api/boards/${id}/series/analytics`;
        const checkStatus = async (
          actor: AuthUserExtended,
          expected: object,
        ) => {
          const response = await send(base, root(open.boardId), actor);
          expect(response.status).toBe(200);
          await expect(response.json()).resolves.toMatchObject({
            reportState: 'none',
            ...expected,
          });
        };
        await Promise.all([
          checkStatus(owner, {
            canRun: true,
            eligibleMeetingCount: 1,
            seriesTotals: { meetingCount: 2, cardCount: 3 },
          }),
          checkStatus(reader, {
            canRun: false,
            eligibleMeetingCount: null,
            seriesTotals: null,
          }),
        ]);
        for (const id of [trashedId, guestId])
          expect((await send(base, root(id), owner)).status).toBe(404);

        await pool.query(
          "UPDATE board_members SET role='participant' WHERE board_id=$1 AND user_id=$2",
          [closed.boardId, owner.sub],
        );
        await checkStatus(owner, { canRun: false, seriesTotals: null });
        await pool.query(
          "UPDATE board_members SET role='owner' WHERE board_id=$1 AND user_id=$2",
          [closed.boardId, owner.sub],
        );
        await pool.query(
          `DELETE FROM column_cards WHERE column_id IN (
             SELECT id FROM board_columns WHERE board_id=ANY($1::uuid[])
           )`,
          [[open.boardId, closed.boardId]],
        );
        await checkStatus(owner, {
          canRun: true,
          eligibleMeetingCount: 1,
          seriesTotals: { meetingCount: 2, cardCount: 0 },
        });
      });
    });

    it('runs only selected whole meetings when the full source exceeds the card limit', async () => {
      await withController(
        async ({ pool, base, server, sessions, startWorker }) => {
          const owner = principal('Synthetic scope owner');
          const reader = principal('Synthetic scope reader');
          const { seriesId, sources } = await seedSeries(
            pool,
            owner,
            reader,
            principal('Synthetic scope outsider'),
          );
          for (const actor of [owner, reader])
            await registerPrincipal(actor, pool, sessions);
          const empty = randomUUID();
          const excluded = randomUUID();
          const upcoming = randomUUID();
          const excludedColumn = randomUUID();
          const excludedParent = randomUUID();
          await new BoardsRepository(pool).transaction(async (db) => {
            for (const [id, previous, phase, name] of [
              [empty, sources[1].boardId, 'closed', 'Synthetic empty meeting'],
              [excluded, empty, 'closed', 'Synthetic scope meeting'],
              [upcoming, excluded, 'created', 'Synthetic scope meeting'],
            ]) {
              await db.query(
                'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
                [id, seriesId, previous],
              );
              await db.query(
                'INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,$2,$3,false,$4)',
                [id, name, phase, seriesId],
              );
              await db.query(
                "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',statement_timestamp(),'owner')",
                [id, owner.sub],
              );
            }
            await db.query(
              "INSERT INTO board_columns(id,board_id,name) VALUES($1,$2,'Synthetic excluded column')",
              [excludedColumn, excluded],
            );
            await db.query(
              "INSERT INTO column_cards(id,column_id,author_id,text) VALUES($1,$2,$3,'Synthetic excluded parent')",
              [excludedParent, excludedColumn, owner.sub],
            );
            await db.query(
              "INSERT INTO column_cards(column_id,author_id,parent_id,text) VALUES($1,$2,$3,'Synthetic excluded child')",
              [excludedColumn, owner.sub, excludedParent],
            );
            await db.query(
              "INSERT INTO column_cards(column_id,author_id,text) SELECT $1,$2,'Synthetic excluded card' FROM generate_series(1,1997)",
              [excludedColumn, owner.sub],
            );
          });

          const root = `/api/boards/${sources[0].boardId}/series/analytics`;
          const request = (suffix: string, data?: unknown, actor = owner) =>
            send(base, root + suffix, actor, data);
          const expectError = async (
            response: Response,
            status: number,
            code: string,
          ) => {
            expect(response.status).toBe(status);
            await expect(response.json()).resolves.toMatchObject({ code });
          };
          const catalogue = await request('/scope');
          expect(catalogue.status).toBe(200);
          expect(catalogue.headers.get('cache-control')).toBe(
            'private, no-store',
          );
          await expect(catalogue.json()).resolves.toEqual({
            cardLimit: 2000,
            minimumMeetings: 2,
            meetings: [
              ...sources.map(({ boardId }, index) => ({
                id: boardId,
                order: index + 1,
                name: 'Synthetic controller board',
                createdAt: expect.any(String) as unknown,
                cardCount: 1,
              })),
              {
                id: empty,
                order: 3,
                name: 'Synthetic empty meeting',
                createdAt: expect.any(String) as unknown,
                cardCount: 0,
              },
              {
                id: excluded,
                order: 4,
                name: 'Synthetic scope meeting',
                createdAt: expect.any(String) as unknown,
                cardCount: 1999,
              },
            ],
          });
          await expectError(
            await request('/scope', undefined, reader),
            403,
            'ANALYTICS_SOURCE_FORBIDDEN',
          );
          const selections = {
            embeddingSelection: { source: 'system' },
            generativeSelection: { source: 'system' },
          };
          await expectError(
            await request('/preview', selections),
            409,
            'ANALYTICS_SOURCE_LIMIT',
          );
          const preview = (meetingIds: string[]) =>
            request('/preview', { ...selections, meetingIds });
          const [first, second] = sources.map(({ boardId }) => boardId);
          await expectError(
            await preview([first, upcoming]),
            409,
            'ANALYTICS_SOURCE_SELECTION_INVALID',
          );
          await expectError(
            await preview([first]),
            409,
            'ANALYTICS_SOURCE_TOO_FEW_MEETINGS',
          );
          await expectError(
            await preview([first, first.toUpperCase()]),
            400,
            'VALIDATION_ERROR',
          );
          const previewed = await preview([second, empty, first]);
          expect(previewed.status).toBe(200);
          const approved = (await previewed.json()) as { previewToken: string };
          const selected = [first, second, empty].map((boardId, index) => ({
            id: boardId,
            order: index + 1,
            createdAt: expect.any(String) as unknown,
          }));
          expect(approved).toMatchObject({
            meetingCount: 3,
            cardCount: 2,
            stages: { embedding: { inputCount: 2, maxRequests: 2 } },
          });
          expect(approved).toHaveProperty('coverage', {
            partial: true,
            meetings: selected,
          });
          expect(server.captured).toHaveLength(0);
          const confirm = () =>
            request('/runs', {
              commandId: randomUUID(),
              previewToken: approved.previewToken,
              consent: { embedding: true, generative: true },
            });
          const setPhase = (phase: 'closed' | 'created') =>
            pool.query('UPDATE boards SET phase=$2 WHERE id=$1', [
              upcoming,
              phase,
            ]);
          await setPhase('closed');
          await expectError(
            await confirm(),
            409,
            'ANALYTICS_JOB_SOURCE_CHANGED',
          );
          await setPhase('created');

          const queued = await confirm();
          expect(queued.status).toBe(202);
          const { id } = (await queued.json()) as { id: string };
          providerReplies(server, {
            index: 0,
            title: 'Review handoff',
            observation: 'Both selected meetings report a handoff concern.',
          });
          startWorker();
          await expect(waitForJob(pool, id)).resolves.toEqual({
            state: 'succeeded',
            outcome_code: null,
          });
          expect(server.captured.map(({ path }) => path)).toEqual([
            '/v1/embeddings',
            '/v1/embeddings',
            '/v1/chat/completions',
          ]);
          for (const [index, text] of INPUT.entries())
            expect(server.captured[index].body).toMatchObject({
              input: [text],
            });

          const status = async (actor: AuthUserExtended) => {
            const response = await request('', undefined, actor);
            expect(response.status).toBe(200);
            expect(response.headers.get('cache-control')).toBe(
              'private, no-store',
            );
            return (await response.json()) as {
              report: { coverage: { meetings: { createdAt: string }[] } };
            };
          };
          const ownerStatus = await status(owner);
          expect(ownerStatus).toMatchObject({
            reportState: 'current',
            staleReasons: [],
            report: { cardCount: 2, meetingCount: 3 },
          });
          const names = [
            'Synthetic controller board',
            'Synthetic controller board',
            'Synthetic empty meeting',
          ];
          expect(ownerStatus.report.coverage).toEqual({
            partial: true,
            meetings: selected.map((meeting, index) => ({
              ...meeting,
              name: names[index],
            })),
          });
          const expectReaderCoverage = async (canReadSecond: boolean) => {
            const readerStatus = await status(reader);
            expect(readerStatus.report.coverage).toEqual({
              partial: true,
              meetings: selected.map(({ order }, index) => ({
                order,
                createdAt:
                  ownerStatus.report.coverage.meetings[index].createdAt,
                ...(index !== 1 || canReadSecond ? { name: names[index] } : {}),
              })),
            });
          };
          await expectReaderCoverage(false);
          await pool.query(
            "INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,'readonly')",
            [second, reader.sub],
          );
          await expectReaderCoverage(true);
          await pool.query(
            'UPDATE board_members SET role=NULL WHERE board_id=$1 AND user_id=$2',
            [second, reader.sub],
          );
          await expectReaderCoverage(false);
          await setPhase('closed');
          await expect(status(owner)).resolves.toMatchObject({
            reportState: 'stale',
            staleReasons: ['new_meetings'],
          });
        },
      );
    });

    it('confirms two routes, publishes and exports only for authorized series readers', async () => {
      await withController(
        async ({ pool, base, server, sessions, startWorker }) => {
          const owner = principal('Synthetic owner');
          const reader = principal('Synthetic qualified participant');
          const outsider = principal('Synthetic outsider');
          const { seriesId, sources } = await seedSeries(
            pool,
            owner,
            reader,
            outsider,
            true,
          );
          for (const user of [owner, reader, outsider])
            await registerPrincipal(user, pool, sessions);
          const root = `/api/boards/${sources[1].boardId}/series/analytics`;
          const request = (
            suffix: string,
            user?: AuthUserExtended,
            data?: unknown,
          ) => send(base, root + suffix, user, data);
          const errorCodes: { expected: string; received: unknown }[] = [];
          const expectError = async (
            result: Response,
            status: number,
            code: string,
          ) => {
            expect(result.status).toBe(status);
            const value = (await result.json()) as { code?: unknown };
            errorCodes.push({ expected: code, received: value.code });
          };
          const ui = await fetch(base + '/api/ui');
          expect(ui.status).toBe(200);
          await expect(ui.json()).resolves.toMatchObject({
            aiAnalyticsAvailable: true,
            features: { aiSummary: { enabled: true } },
          });
          const unauthenticated = await request('');
          expect(unauthenticated.status).toBe(401);
          await expect(unauthenticated.json()).resolves.toMatchObject({
            message: 'AUTH_UNAUTHORIZED',
          });
          for (const actor of [owner, reader])
            expect(await seriesList(base, actor)).toMatchObject([
              { id: seriesId, analyticsReportAvailable: false },
            ]);
          expect(await seriesList(base, outsider)).toEqual([]);
          const selections = {
            embeddingSelection: { source: 'system' },
            generativeSelection: { source: 'system' },
          };
          await expectError(
            await request('/preview', reader, selections),
            403,
            'ANALYTICS_SOURCE_FORBIDDEN',
          );
          const preview = await request('/preview', owner, selections);
          expect(preview.status).toBe(200);
          expect(preview.headers.get('cache-control')).toBe(
            'private, no-store',
          );
          const consent = (await preview.json()) as { previewToken: string };
          expect(typeof consent.previewToken).toBe('string');
          expect(consent.previewToken.length).toBeGreaterThan(0);
          expect(consent).toMatchObject({
            meetingCount: 2,
            cardCount: 2,
          });
          const confirmation = {
            commandId: randomUUID(),
            previewToken: consent.previewToken,
            consent: { embedding: true, generative: true },
          };
          await expectError(
            await request('/runs', owner, {
              ...confirmation,
              consent: { embedding: true, generative: false },
            }),
            400,
            'VALIDATION_ERROR',
          );
          await expectError(
            await request('/runs', reader, confirmation),
            409,
            'ANALYTICS_PREVIEW_INVALID',
          );
          expect(
            (
              await pool.query(
                'SELECT id FROM retro_analytics.jobs WHERE series_id=$1',
                [seriesId],
              )
            ).rowCount,
          ).toBe(0);
          const submissions = await Promise.all([
            request('/runs', owner, confirmation),
            request('/runs', owner, confirmation),
          ]);
          for (const response of submissions) expect(response.status).toBe(202);
          const [first, second] = (await Promise.all(
            submissions.map((response) => response.json()),
          )) as { id: string; status: string }[];
          expect(first.id).toMatch(/^[a-f0-9-]{36}$/);
          expect(first.status).toBe('queued');
          expect(second).toEqual(first);
          expect(
            (
              await pool.query(
                'SELECT id FROM retro_analytics.jobs WHERE series_id=$1',
                [seriesId],
              )
            ).rows,
          ).toEqual([{ id: first.id }]);
          const topic = {
            index: 0,
            title: 'Review handoff',
            observation: 'Both meetings report a handoff concern.',
          };
          providerReplies(server, topic);
          startWorker();
          expect(await waitForJob(pool, first.id)).toEqual({
            state: 'succeeded',
            outcome_code: null,
          });
          expect(
            server.captured.map(({ path, authMatches }) => [path, authMatches]),
          ).toEqual([
            ['/v1/embeddings', true],
            ['/v1/embeddings', true],
            ['/v1/chat/completions', true],
          ]);
          for (const [index, text] of INPUT.entries())
            expect(server.captured[index].body).toMatchObject({
              input: [text],
            });
          const data = await request('', reader);
          expect(data.status).toBe(200);
          const outcome: unknown = await data.json();
          expect(outcome).toMatchObject({
            canRun: false,
            seriesTotals: null,
            reportState: 'current',
            job: null,
            reportDeleted: false,
            report: {
              generationId: first.id,
              meetingCount: 2,
              cardCount: 2,
              topics: [
                {
                  title: topic.title,
                  observation: topic.observation,
                  sources: [],
                },
              ],
            },
          });
          const ownerData = await request('', owner);
          expect(ownerData.status).toBe(200);
          const ownerResult = (await ownerData.json()) as {
            report: { topics: { id: string }[] };
          };
          expect(ownerResult).toMatchObject({
            canRun: true,
            seriesTotals: null,
            job: { id: first.id, status: 'succeeded' },
            routes: {
              embedding: [{ selection: { source: 'system' }, available: true }],
              generative: [
                { selection: { source: 'system' }, available: true },
              ],
            },
          });
          const topicId = ownerResult.report.topics[0].id;
          const cardsRoute = `/report/topics/${topicId}/cards?generationId=${first.id}`;
          const readCards = async (actor: AuthUserExtended) => {
            const response = await request(cardsRoute, actor);
            expect(response.status).toBe(200);
            expect(response.headers.get('cache-control')).toBe(
              'private, no-store',
            );
            return (await response.json()) as {
              generationId: string;
              mode: string;
              revision: string;
              rows: { cardId: string; order: number; text: string }[];
              nextAfter: string | null;
            };
          };
          const firstPage = await readCards(reader);
          expect(firstPage).toEqual({
            generationId: first.id,
            mode: 'composition',
            revision: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
            nextAfter: null,
            rows: [
              {
                cardId: sources[0].cardId,
                order: 1,
                text: INPUT[0],
                columnName: 'Improve',
                createdAt: expect.any(String) as unknown,
              },
            ],
          });
          expect((await readCards(owner)).rows).toHaveLength(2);
          await expectError(
            await request(cardsRoute, outsider),
            403,
            'ANALYTICS_JOB_FORBIDDEN',
          );

          const secondSource = sources[1];
          await pool.query(
            "INSERT INTO board_members(board_id,user_id,role) VALUES($1,$2,'readonly')",
            [secondSource.boardId, reader.sub],
          );
          expect(
            (await readCards(reader)).rows.map(({ cardId }) => cardId),
          ).toContain(secondSource.cardId);
          await pool.query(
            'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
            [secondSource.boardId, reader.sub],
          );
          await pool.query('UPDATE boards SET password_hash=NULL WHERE id=$1', [
            secondSource.boardId,
          ]);
          const beforeTextChange = await readCards(reader);
          const text = 'Ж'.repeat(8000);
          await pool.query('UPDATE column_cards SET text=$2 WHERE id=$1', [
            secondSource.cardId,
            text,
          ]);
          const publicPage = await readCards(reader);
          expect(publicPage.revision).not.toBe(beforeTextChange.revision);
          expect(publicPage.rows).toContainEqual({
            cardId: secondSource.cardId,
            order: 2,
            text,
            columnName: 'Improve',
            createdAt: expect.any(String) as unknown,
          });
          await pool.query(
            "UPDATE boards SET phase='brainstorm',hide_ideas=true WHERE id=$1",
            [secondSource.boardId],
          );
          await expectError(
            await request(
              cardsRoute +
                `&after=${sources[0].cardId}&revision=${publicPage.revision}`,
              reader,
            ),
            409,
            'ANALYTICS_REPORT_CHANGED',
          );
          expect((await readCards(reader)).rows).toEqual(firstPage.rows);
          await pool.query('UPDATE column_cards SET author_id=$2 WHERE id=$1', [
            secondSource.cardId,
            reader.sub,
          ]);
          expect((await readCards(reader)).rows).toContainEqual({
            cardId: secondSource.cardId,
            order: 2,
            text,
            columnName: 'Improve',
            createdAt: expect.any(String) as unknown,
          });
          await pool.query(
            'UPDATE column_cards SET author_id=$2,text=$3 WHERE id=$1',
            [secondSource.cardId, owner.sub, INPUT[1]],
          );
          await pool.query(
            "UPDATE boards SET phase='closed',hide_ideas=false,password_hash='fixture-only' WHERE id=$1",
            [secondSource.boardId],
          );
          const moderation = await request('/moderation', owner);
          expect(moderation.status).toBe(200);
          const { revision } = (await moderation.json()) as {
            revision: string;
          };
          const changed = await send(
            base,
            root + '/moderation',
            owner,
            {
              revision,
              action: { kind: 'exclude', topicId, cardId: secondSource.cardId },
            },
            'PATCH',
          );
          expect(changed.status).toBe(200);
          const next = (await changed.json()) as { revision: string };
          await pool.query('UPDATE column_cards SET text=$2 WHERE id=$1', [
            secondSource.cardId,
            text,
          ]);
          const excludedRoute = `/moderation/topics/${topicId}/cards?kind=excluded`;
          const readExcluded = async () => {
            const response = await request(excludedRoute, owner);
            expect(response.status).toBe(200);
            return (await response.json()) as { rows: unknown[] };
          };
          expect((await readExcluded()).rows).toEqual([
            {
              boardId: secondSource.boardId,
              cardId: secondSource.cardId,
              order: 2,
              text,
            },
          ]);
          await pool.query(
            "UPDATE boards SET phase='brainstorm',hide_ideas=true WHERE id=$1",
            [secondSource.boardId],
          );
          await pool.query('UPDATE column_cards SET author_id=$2 WHERE id=$1', [
            secondSource.cardId,
            reader.sub,
          ]);
          expect((await readExcluded()).rows).toEqual([
            {
              boardId: null,
              cardId: secondSource.cardId,
              order: null,
              text: null,
            },
          ]);
          await pool.query(
            'UPDATE column_cards SET author_id=$2,text=$3 WHERE id=$1',
            [secondSource.cardId, owner.sub, INPUT[1]],
          );
          await pool.query(
            "UPDATE boards SET phase='closed',hide_ideas=false WHERE id=$1",
            [secondSource.boardId],
          );
          const restored = await send(
            base,
            root + '/moderation',
            owner,
            {
              revision: next.revision,
              action: { kind: 'restore', topicId, cardId: secondSource.cardId },
            },
            'PATCH',
          );
          expect(restored.status).toBe(200);
          for (const actor of [owner, reader])
            expect(await seriesList(base, actor)).toMatchObject([
              { id: seriesId, analyticsReportAvailable: true },
            ]);
          expect(await seriesList(base, outsider)).toEqual([]);
          const exported = await request('/export', reader);
          expect(exported.status).toBe(200);
          expect(exported.headers.get('content-type')).toMatch(
            /^text\/markdown/,
          );
          expect(exported.headers.get('cache-control')).toBe(
            'private, no-store',
          );
          const markdown = await exported.text();
          expect(markdown).toContain(topic.observation);
          expect(markdown).not.toContain('?card=');
          for (const sourceText of INPUT)
            expect(markdown).not.toContain(sourceText);
          let exportRevision = ((await restored.json()) as { revision: string })
            .revision;
          const exportedStatuses = [markdown];
          for (const kind of ['resolve', 'reopen']) {
            const transition = await send(
              base,
              root + '/moderation',
              owner,
              {
                revision: exportRevision,
                action: { kind, topicId },
              },
              'PATCH',
            );
            expect(transition.status).toBe(200);
            exportRevision = ((await transition.json()) as { revision: string })
              .revision;
            const updatedExport = await request('/export', reader);
            expect(updatedExport.status).toBe(200);
            exportedStatuses.push(await updatedExport.text());
          }
          expect(
            exportedStatuses.map((body) =>
              body.match(/^(Open|Resolved: .+|Reopened: .+)$/gm),
            ),
          ).toEqual([
            ['Open'],
            [expect.stringMatching(/^Resolved: \d{4}-\d{2}-\d{2}T/)],
            ['Open'],
          ]);
          await expectError(
            await request('', outsider),
            403,
            'ANALYTICS_JOB_FORBIDDEN',
          );
          await expectError(
            await request('/export', outsider),
            403,
            'ANALYTICS_JOB_FORBIDDEN',
          );
          const remove = (actor?: AuthUserExtended, generation = first.id) =>
            send(
              base,
              root + '/report/' + generation,
              actor,
              undefined,
              'DELETE',
            );
          const guest = {
            ...principal('Synthetic guest'),
            type: 'guest' as const,
          };
          await pool.query(
            "INSERT INTO users(id,name,type) VALUES($1,$2,'guest')",
            [guest.sub, guest.name],
          );
          await registerPrincipal(guest, pool, sessions);
          expect((await remove()).status).toBe(401);
          await expectError(
            await remove(guest),
            403,
            'ANALYTICS_SOURCE_FORBIDDEN',
          );
          for (const actor of [reader, outsider])
            await expectError(
              await remove(actor),
              403,
              'ANALYTICS_JOB_FORBIDDEN',
            );
          await expectError(
            await remove(owner, 'invalid'),
            400,
            'VALIDATION_ERROR',
          );
          await expectError(
            await remove(owner, randomUUID()),
            409,
            'ANALYTICS_REPORT_CHANGED',
          );
          const retainedData = async () =>
            (
              await pool.query<{ embeddings: unknown }>(
                `SELECT
                  ARRAY(SELECT to_jsonb(e) FROM retro_analytics.card_embeddings e
                    WHERE series_id=$1 ORDER BY card_id) AS embeddings,
                  (SELECT to_jsonb(q) FROM retro_analytics.embedding_quota q WHERE proof_job_id=$2) AS "embeddingQuota",
                  (SELECT to_jsonb(q) FROM ai_summary_daily_quota q WHERE proof_job_id=$2) AS "generativeQuota",
                  (SELECT to_jsonb(j)-'outcome_code' FROM retro_analytics.jobs j WHERE id=$2) AS job`,
                [seriesId, first.id],
              )
            ).rows[0];
          const beforeDelete = await retainedData();
          expect(beforeDelete).toMatchObject({
            embeddingQuota: { state: 'consumed' },
            generativeQuota: { state: 'consumed' },
            job: { state: 'succeeded' },
          });
          expect(beforeDelete.embeddings).toHaveLength(2);
          const deleted = await remove(owner);
          expect(deleted.status).toBe(204);
          expect(deleted.headers.get('cache-control')).toBe(
            'private, no-store',
          );
          expect(await deleted.text()).toBe('');
          expect((await remove(owner)).status).toBe(204);
          await expectError(
            await remove(reader),
            403,
            'ANALYTICS_JOB_FORBIDDEN',
          );
          for (const actor of [owner, reader]) {
            const status = await request('', actor);
            expect(status.status).toBe(200);
            await expect(status.json()).resolves.toMatchObject({
              report: null,
              reportState: 'none',
              reportDeleted: true,
              seriesTotals:
                actor === owner ? { meetingCount: 2, cardCount: 2 } : null,
            });
            await expectError(
              await request('/export', actor),
              404,
              'ANALYTICS_REPORT_NOT_FOUND',
            );
            expect(await seriesList(base, actor)).toMatchObject([
              { id: seriesId, analyticsReportAvailable: false },
            ]);
          }
          expect(await retainedData()).toEqual(beforeDelete);
          await expect(waitForJob(pool, first.id)).resolves.toEqual({
            state: 'succeeded',
            outcome_code: 'ANALYTICS_REPORT_DELETED',
          });
          expect(
            (
              await pool.query(
                `SELECT
                  (SELECT count(*)::int FROM retro_analytics.reports WHERE series_id=$1) AS reports,
                  (SELECT count(*)::int FROM retro_analytics.report_sources WHERE series_id=$1) AS sources`,
                [seriesId],
              )
            ).rows,
          ).toEqual([{ reports: 0, sources: 0 }]);
          const nextPreview = await request('/preview', owner, selections);
          expect(nextPreview.status).toBe(200);
          await expect(nextPreview.json()).resolves.toMatchObject({
            stages: { embedding: { inputCount: 0 } },
          });
          await sessions.revoke(owner.session!);
          expect((await remove(owner)).status).toBe(401);
          await pool.query(
            'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
            [sources[0].boardId, reader.sub],
          );
          expect(await seriesList(base, reader)).toEqual([]);
          await expectError(
            await request('', reader),
            403,
            'ANALYTICS_JOB_FORBIDDEN',
          );
          await expectError(
            await request('/export', reader),
            403,
            'ANALYTICS_JOB_FORBIDDEN',
          );
          expect(errorCodes).toEqual(
            errorCodes.map(({ expected }) => ({
              expected,
              received: expected,
            })),
          );
        },
      );
    }, 30000);

    it('reads current linked tasks and counts only tasks on visible included cards', async () => {
      await withController(async ({ pool, base, sessions, server }) => {
        const owner = principal('Synthetic task owner');
        const reader = principal('Synthetic task reader');
        const outsider = principal('Synthetic task outsider');
        const { seriesId, sources } = await seedSeries(
          pool,
          owner,
          reader,
          outsider,
        );
        for (const actor of [owner, reader, outsider])
          await registerPrincipal(actor, pool, sessions);
        const [first, second] = sources;
        // Keep the private board's task after fifty tasks from the reader's board.
        await pool.query(
          "UPDATE boards SET created_at='2000-01-01T00:00:00Z' WHERE id=$1",
          [second.boardId],
        );
        const snapshot = await new BoardsRepository(pool).transaction((db) =>
          buildAnalyticsSourceSnapshot(db, seriesId, owner.sub),
        );
        const jobs = new AnalyticsJobs(pool, {
          authorize: () => Promise.resolve(),
        });
        const route = {
          selection: { source: 'system' as const },
          fingerprint: '0'.repeat(64),
        };
        const { id: generationId } = await jobs.submit({
          anchorId: first.boardId,
          ownerId: owner.sub,
          commandId: randomUUID(),
          expectedSnapshotDigest: snapshot.digest,
          routes: { embedding: route, generative: route },
        });
        const claim = await jobs.claim(randomUUID());
        if (!claim || claim.job.id !== generationId)
          throw new Error('Expected the synthetic task topic job');
        await jobs.authorizeSend(claim, 'generative', 0);
        await jobs.complete(claim, {
          topics: [
            {
              title: 'Synthetic linked task topic',
              observation: 'Two meetings with handoff cards.',
              cardIds: sources.map(({ cardId }) => cardId),
              meetings: snapshot.meetings.map(({ id, order }) => ({
                id,
                order,
                cardCount: 1,
              })),
              sources,
            },
          ],
        });
        const root = `/api/boards/${first.boardId}/series/analytics`;
        const moderationUrl = root + '/moderation';
        const moderation = (await (
          await send(base, moderationUrl, owner)
        ).json()) as {
          revision: string;
          topics: { id: string }[];
        };
        const topicId = moderation.topics[0].id;
        const query = `?generationId=${generationId}`;
        const tasksUrl = root + `/report/topics/${topicId}/tasks` + query;
        const privateUrl = moderationUrl + `/topics/${topicId}/tasks` + query;
        const cardsUrl = root + `/report/topics/${topicId}/cards` + query;
        const readCards = async (
          actor: AuthUserExtended,
          path = cardsUrl + '&view=combined',
        ) => {
          const response = await send(base, path, actor);
          expect(response.status).toBe(200);
          return (await response.json()) as {
            revision: string;
            rows: {
              cardId: string;
              linkedTaskId?: string;
              excluded?: boolean;
            }[];
          };
        };
        const read = async (path = tasksUrl, actor = reader) => {
          const response = await send(base, path, actor);
          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe(
            'private, no-store',
          );
          return (await response.json()) as {
            total: number;
            revision: string;
            nextAfter: string | null;
            rows: { id: string; title: string; overdue: boolean }[];
            linkedTask?: { id: string; title: string } | null;
          };
        };
        expect(await read()).toMatchObject({ rows: [], total: 0 });
        const unlinked = await readCards(reader);
        expect(unlinked.rows[0]).not.toHaveProperty('linkedTaskId');
        const {
          rows: [{ id: changedId }],
        } = await pool.query<{ id: string }>(
          `INSERT INTO action_items(source_board_id,source_card_id,title,assignee_id,due_date)
           SELECT $1,$2,'Visible '||n,$3,'2000-01-01' FROM generate_series(1,51) n RETURNING id`,
          [first.boardId, first.cardId, reader.sub],
        );
        await pool.query(
          `INSERT INTO action_items(source_board_id,source_card_id,title)
           VALUES($1,NULL,'Standalone'),($2,$3,'Private'),($1,$3,'Wrong source board')`,
          [first.boardId, second.boardId, second.cardId],
        );
        const page = await read();
        expect(page.total).toBe(51);
        expect(page.rows).toHaveLength(50);
        expect(page.rows[0]).toMatchObject({
          assignee: { id: reader.sub, name: reader.name },
          dueDate: '2000-01-01',
          overdue: true,
          sourceCard: {
            cardId: first.cardId,
            text: INPUT[0],
            columnName: 'Improve',
          },
        });
        const next =
          tasksUrl + `&after=${page.nextAfter}&revision=${page.revision}`;
        expect((await read(next)).rows).toHaveLength(1);
        const readerCards = await readCards(reader);
        expect(readerCards.revision).not.toBe(unlinked.revision);
        expect(readerCards.rows).toMatchObject([
          { cardId: first.cardId, linkedTaskId: page.rows[0].id },
        ]);
        expect((await readCards(reader, cardsUrl)).rows[0]).not.toHaveProperty(
          'linkedTaskId',
        );
        const ownerCards = await readCards(owner);
        const hiddenTaskId = ownerCards.rows.find(
          ({ cardId }) => cardId === second.cardId,
        )?.linkedTaskId;
        expect(hiddenTaskId).toBeDefined();
        const taskFocus = '&taskId=' + hiddenTaskId;
        const ownerPage = await read(tasksUrl, owner);
        expect(ownerPage.rows.map(({ id }) => id)).not.toContain(hiddenTaskId);
        const ownerFocus = await read(tasksUrl + taskFocus, owner);
        expect(ownerFocus).toEqual({
          ...ownerPage,
          linkedTask: expect.objectContaining({
            id: hiddenTaskId,
            title: 'Private',
            sourceCard: expect.objectContaining({
              cardId: second.cardId,
            }) as unknown,
          }) as unknown,
        });
        expect(await read(tasksUrl + taskFocus)).toEqual({
          ...page,
          linkedTask: null,
        });
        expect((await send(base, next + taskFocus, owner)).status).toBe(400);
        expect((await send(base, tasksUrl + '&taskId=bad', owner)).status).toBe(
          400,
        );
        await pool.query(
          'UPDATE action_items SET source_card_id=NULL WHERE id=$1',
          [hiddenTaskId],
        );
        expect(await readCards(reader)).toEqual(readerCards);
        expect((await readCards(owner)).revision).not.toBe(ownerCards.revision);
        await pool.query(
          'UPDATE action_items SET source_card_id=$2 WHERE id=$1',
          [hiddenTaskId, second.cardId],
        );
        expect((await read(privateUrl, owner)).total).toBe(52);
        expect((await send(base, privateUrl, reader)).status).toBe(403);
        expect((await send(base, tasksUrl, outsider)).status).toBe(403);
        await pool.query(
          "UPDATE action_items SET title='Updated',description='Current',status='done' WHERE id=$1",
          [changedId],
        );
        expect((await send(base, next, reader)).status).toBe(409);
        const latest = await read();
        const tail = await read(
          tasksUrl + `&after=${latest.nextAfter}&revision=${latest.revision}`,
        );
        expect([...latest.rows, ...tail.rows]).toContainEqual(
          expect.objectContaining({
            id: changedId,
            title: 'Updated',
            description: 'Current',
            status: 'done',
            overdue: false,
          }),
        );
        const moderate = (kind: 'exclude' | 'restore', revision: string) =>
          send(
            base,
            moderationUrl,
            owner,
            { revision, action: { kind, topicId, cardId: first.cardId } },
            'PATCH',
          );
        const exclusion = await moderate('exclude', moderation.revision);
        expect(exclusion.status).toBe(200);
        // A topic with only one meeting left moves to the owner's private view.
        expect((await send(base, tasksUrl, reader)).status).toBe(404);
        expect(await read(privateUrl, owner)).toMatchObject({
          total: 1,
          rows: [{ title: 'Private' }],
        });
        const privateCardsUrl =
          moderationUrl + `/topics/${topicId}/cards?kind=combined`;
        const excludedCard = (
          await readCards(owner, privateCardsUrl)
        ).rows.find(({ cardId }) => cardId === first.cardId);
        expect(excludedCard).toMatchObject({ excluded: true });
        expect(excludedCard).not.toHaveProperty('linkedTaskId');
        expect(
          await read(privateUrl + '&taskId=' + changedId, owner),
        ).toMatchObject({ linkedTask: null });
        const restoration = await moderate(
          'restore',
          ((await exclusion.json()) as { revision: string }).revision,
        );
        expect(restoration.status).toBe(200);
        expect((await read()).total).toBe(51);
        expect((await readCards(reader)).rows[0].linkedTaskId).toBeDefined();
        const beforeDelete = await readCards(reader);
        await pool.query('DELETE FROM action_items WHERE source_card_id=$1', [
          first.cardId,
        ]);
        const afterDelete = await readCards(reader);
        expect(afterDelete.revision).not.toBe(beforeDelete.revision);
        expect(afterDelete.rows[0]).not.toHaveProperty('linkedTaskId');
        await pool.query('DELETE FROM column_cards WHERE id=$1', [
          first.cardId,
        ]);
        expect(await read()).toMatchObject({ rows: [], total: 0 });
        await sessions.revoke(reader.session!);
        expect((await send(base, tasksUrl, reader)).status).toBe(401);
        expect(server.captured).toEqual([]);
        expect(
          (
            await pool.query(
              'SELECT id,state FROM retro_analytics.jobs WHERE series_id=$1',
              [seriesId],
            )
          ).rows,
        ).toEqual([{ id: generationId, state: 'succeeded' }]);
      });
    }, 30000);

    it('paginates combined cards by meeting and preserves private restoration', async () => {
      await withController(async ({ pool, base, sessions }) => {
        const owner = principal('Synthetic combined owner');
        const reader = principal('Synthetic combined reader');
        const {
          seriesId,
          sources: [first, second],
        } = await seedSeries(
          pool,
          owner,
          reader,
          principal('Synthetic outsider'),
        );
        for (const actor of [owner, reader])
          await registerPrincipal(actor, pool, sessions);
        const firstDate = '2026-04-04T11:00:00.000000Z';
        const secondDate = '2026-04-20T11:00:00.000000Z';
        const outsideDate = '2026-03-10T11:00:00.000000Z';
        const outsideBoard = randomUUID();
        const outsideCard = randomUUID();
        const hiddenCard = randomUUID();
        const visibleExclusion = randomUUID();
        const boards = new BoardsRepository(pool);
        const snapshot = await boards.transaction(async (db) => {
          await db.query(
            "UPDATE boards SET name='First retro',created_at=$2 WHERE id=$1",
            [first.boardId, firstDate],
          );
          await db.query(
            "UPDATE boards SET name='Second retro',created_at=$2 WHERE id=$1",
            [second.boardId, secondDate],
          );
          await db.query(
            "UPDATE board_columns SET name='First column',style='bg-info border-info' WHERE board_id=$1",
            [first.boardId],
          );
          await db.query(
            "UPDATE board_columns SET name='Second column',style='url(invalid)',position=-1 WHERE board_id=$1",
            [second.boardId],
          );
          await db.query(
            "UPDATE column_cards SET created_at='2026-04-05T11:00:00Z' WHERE id=$1",
            [first.cardId],
          );
          await db.query(
            `INSERT INTO column_cards(column_id,author_id,text,created_at)
             SELECT c.id,$2,'Synthetic ordered card ' || n,'2026-04-05T11:00:00Z'::timestamptz+n*interval '1 second'
             FROM board_columns c CROSS JOIN generate_series(1,51) n WHERE c.board_id=$1`,
            [first.boardId, owner.sub],
          );
          await db.query(
            `INSERT INTO column_cards(id,column_id,author_id,text)
             SELECT seeded.id,c.id,seeded.author,seeded.text FROM board_columns c
             CROSS JOIN (VALUES ($2::uuid,$3::uuid,'Hidden exclusion'),($4::uuid,$5::uuid,'Visible exclusion')) seeded(id,author,text)
             WHERE c.board_id=$1`,
            [
              second.boardId,
              hiddenCard,
              reader.sub,
              visibleExclusion,
              owner.sub,
            ],
          );
          await db.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [outsideBoard, seriesId, second.boardId],
          );
          await db.query(
            "INSERT INTO boards(id,series_id,name,created_at,phase) VALUES($1,$2,'Outside retro',$3,'discussion')",
            [outsideBoard, seriesId, outsideDate],
          );
          await db.query(
            "INSERT INTO board_members(board_id,user_id,role,qualified_at,basis) VALUES($1,$2,'owner',now(),'owner')",
            [outsideBoard, owner.sub],
          );
          await db.query(
            `WITH col AS (INSERT INTO board_columns(board_id,name,style) VALUES($1,'Outside column','mint') RETURNING id)
             INSERT INTO column_cards(id,column_id,author_id,text) SELECT $2,col.id,$3,'Outside exclusion' FROM col`,
            [outsideBoard, outsideCard, owner.sub],
          );
          return buildAnalyticsSourceSnapshot(db, seriesId, owner.sub);
        });
        expect(snapshot.meetings).toHaveLength(2);
        const jobs = new AnalyticsJobs(pool, {
          authorize: () => Promise.resolve(),
        });
        const route = {
          selection: { source: 'system' as const },
          fingerprint: '0'.repeat(64),
        };
        const { id: generationId } = await jobs.submit({
          anchorId: first.boardId,
          ownerId: owner.sub,
          commandId: randomUUID(),
          expectedSnapshotDigest: snapshot.digest,
          routes: { embedding: route, generative: route },
        });
        const claim = await jobs.claim(randomUUID());
        if (!claim || claim.job.id !== generationId)
          throw new Error('Expected the synthetic combined job');
        await jobs.authorizeSend(claim, 'generative', 0);
        await jobs.complete(claim, {
          topics: [
            {
              title: 'Synthetic combined topic',
              observation: 'Two verified meetings',
              cardIds: snapshot.meetings.flatMap(({ cards }) =>
                cards.map(({ id }) => id),
              ),
              meetings: snapshot.meetings.map(({ id, order, cards }) => ({
                id,
                order,
                cardCount: cards.length,
              })),
              sources: [first, second],
            },
          ],
        });
        const root = `/api/boards/${first.boardId}/series/analytics`;
        const moderation = async () => {
          const result = await send(base, root + '/moderation', owner);
          expect(result.status).toBe(200);
          return (await result.json()) as {
            revision: string;
            topics: { id: string }[];
          };
        };
        let current = await moderation();
        const topicId = current.topics[0].id;
        const change = async (action: {
          kind: 'exclude' | 'restore';
          topicId: string;
          cardId: string;
        }) => {
          const response = await send(
            base,
            root + '/moderation',
            owner,
            { revision: current.revision, action },
            'PATCH',
          );
          expect(response.status).toBe(200);
          current = (await response.json()) as typeof current;
        };
        for (const cardId of [visibleExclusion, hiddenCard])
          await change({ kind: 'exclude', topicId, cardId });
        await pool.query(
          'INSERT INTO retro_analytics.topic_card_exclusions(series_id,topic_id,card_id) VALUES($1,$2,$3)',
          [seriesId, topicId, outsideCard],
        );
        await pool.query(
          "UPDATE boards SET phase='brainstorm',hide_ideas=true WHERE id=$1",
          [second.boardId],
        );

        const published = `/report/topics/${topicId}/cards?generationId=${generationId}`;
        const combined = published + '&view=combined';
        const privateCombined = `/moderation/topics/${topicId}/cards?kind=combined`;
        const read = async (path: string, actor: AuthUserExtended) => {
          const res = await send(base, root + path, actor);
          expect(res.status).toBe(200);
          expect(res.headers.get('cache-control')).toBe('private, no-store');
          return (await res.json()) as {
            generationId: string | null;
            revision: string;
            mode: string;
            nextAfter: string | null;
            rows: {
              cardId: string;
              order: number | null;
              text: string | null;
              excluded: boolean;
            }[];
          };
        };
        const append = (page: Awaited<ReturnType<typeof read>>) =>
          `&after=${page.nextAfter}&revision=${page.revision}`;
        const ownerPage = await read(combined, owner);
        expect(ownerPage.rows).toHaveLength(50);
        expect(ownerPage.rows[0]).toMatchObject({
          cardId: outsideCard,
          order: null,
          meetingName: 'Outside retro',
          meetingDate: outsideDate,
          columnName: 'Outside column',
          columnColor: 'mint',
          excluded: true,
        });
        expect(ownerPage.rows[1]).toMatchObject({
          cardId: first.cardId,
          order: 1,
          meetingName: 'First retro',
          meetingDate: firstDate,
          createdAt: '2026-04-05T11:00:00.000Z',
          columnName: 'First column',
          columnColor: 'cyan',
          excluded: false,
        });
        expect(ownerPage.nextAfter).toBe(ownerPage.rows.at(-1)?.cardId);
        expect(await read(privateCombined, owner)).toEqual(ownerPage);
        const ownerTail = await read(combined + append(ownerPage), owner);
        expect(ownerTail.nextAfter).toBeNull();
        expect(ownerTail.rows.at(-1)).toEqual({
          cardId: hiddenCard,
          order: null,
          text: null,
          createdAt: null,
          meetingDate: null,
          meetingName: null,
          columnName: null,
          columnColor: null,
          excluded: true,
        });
        expect(ownerTail.rows).toContainEqual(
          expect.objectContaining({
            cardId: visibleExclusion,
            meetingDate: secondDate,
            meetingName: 'Second retro',
            columnName: 'Second column',
            columnColor: 'blue',
            excluded: true,
          }),
        );
        for (const row of [...ownerPage.rows, ...ownerTail.rows])
          expect(row).not.toHaveProperty('boardId');
        const readerPage = await read(combined, reader);
        const readerTail = await read(combined + append(readerPage), reader);
        expect(readerPage.rows).toHaveLength(50);
        expect(readerTail.rows).toHaveLength(2);
        expect(readerTail.nextAfter).toBeNull();
        expect(
          [...readerPage.rows, ...readerTail.rows].every(
            ({ order, excluded }) => order === 1 && !excluded,
          ),
        ).toBe(true);
        expect((await send(base, root + privateCombined, reader)).status).toBe(
          403,
        );
        const old = await read(published, owner);
        expect(old.rows[0]).not.toHaveProperty('excluded');
        expect(old.rows[0]).not.toHaveProperty('columnColor');

        await change({ kind: 'restore', topicId, cardId: hiddenCard });
        await expect(read(combined, reader)).resolves.toEqual(readerPage);
        const stale = await send(
          base,
          root + combined + append(ownerPage),
          owner,
        );
        expect(stale.status).toBe(409);
        await expect(stale.json()).resolves.toMatchObject({
          code: 'ANALYTICS_REPORT_CHANGED',
        });

        const retired = randomUUID();
        await pool.query(
          'INSERT INTO retro_analytics.topics(series_id,id,title) VALUES($1,$2,$3)',
          [seriesId, retired, 'Synthetic retired topic'],
        );
        await pool.query(
          'INSERT INTO retro_analytics.topic_card_exclusions(series_id,topic_id,card_id) VALUES($1,$2,$3)',
          [seriesId, retired, outsideCard],
        );
        const deleted = await send(
          base,
          root + '/report/' + generationId,
          owner,
          undefined,
          'DELETE',
        );
        expect(deleted.status).toBe(204);
        const historical = await read(
          `/moderation/topics/${retired}/cards?kind=combined`,
          owner,
        );
        expect(historical).toMatchObject({
          generationId: null,
          mode: 'composition',
          nextAfter: null,
          rows: [
            {
              cardId: outsideCard,
              excluded: true,
              meetingName: 'Outside retro',
              meetingDate: outsideDate,
              columnColor: 'mint',
            },
          ],
        });
      });
    }, 30000);

    it('serializes deletion with submit and publication, rolls back a failed commit, and distinguishes a purged source', async () => {
      await withController(async ({ pool, base, sessions }) => {
        const owner = principal('Synthetic publication owner');
        const reader = principal('Synthetic publication reader');
        const outsider = principal('Synthetic outsider');
        const { seriesId, sources } = await seedSeries(
          pool,
          owner,
          reader,
          outsider,
        );
        for (const actor of [owner, reader])
          await registerPrincipal(actor, pool, sessions);
        const anchorId = sources[1].boardId;
        const root = `/api/boards/${anchorId}/series/analytics`;
        const remainingRoot = `/api/boards/${sources[0].boardId}/series/analytics`;
        const remove = (id: string) =>
          send(base, root + '/report/' + id, owner, undefined, 'DELETE');
        const expectError = async (
          result: Response,
          status: number,
          code: string,
        ) => {
          expect(result.status).toBe(status);
          await expect(result.json()).resolves.toMatchObject({ code });
        };
        const jobs = new AnalyticsJobs(pool);
        const boards = new BoardsRepository(pool);
        const snapshot = await boards.transaction((db) =>
          buildAnalyticsSourceSnapshot(db, seriesId, owner.sub),
        );
        const route = {
          selection: { source: 'system' as const },
          fingerprint: '0'.repeat(64),
        };
        const submission = (): AnalyticsJobSubmission => ({
          ownerId: owner.sub,
          anchorId,
          commandId: randomUUID(),
          expectedSnapshotDigest: snapshot.digest,
          routes: { embedding: route, generative: route },
        });
        const claim = async (expected: string) => {
          const value = await jobs.claim(randomUUID());
          if (!value || value.job.id !== expected)
            throw new Error('Expected to claim the fixture job');
          return value;
        };
        const report = { topics: [] };
        const checkStatus = async (
          expected: object,
          path = root,
          actor = reader,
        ) => {
          const status = await send(base, path, actor);
          expect(status.status).toBe(200);
          await expect(status.json()).resolves.toMatchObject(expected);
        };
        const first = await jobs.submit(submission());
        await checkStatus(
          { job: { status: 'queued' }, seriesTotals: null },
          root,
          owner,
        );
        const firstClaim = await claim(first.id);
        await checkStatus(
          { job: { status: 'running' }, seriesTotals: null },
          root,
          owner,
        );
        await jobs.complete(firstClaim, report);
        const checkAvailability = async (available: boolean) => {
          expect(await seriesList(base, reader)).toMatchObject([
            { id: seriesId, analyticsReportAvailable: available },
          ]);
        };
        const deleteAfter = async <T>(
          generationId: string,
          write: (db: PoolClient) => Promise<T>,
        ) => {
          let deleting!: Promise<Response>;
          const value = await boards.transaction(async (db) => {
            const {
              rows: [{ pid }],
            } = await db.query<{ pid: number }>(
              'SELECT pg_backend_pid() AS pid',
            );
            const result = await write(db);
            deleting = remove(generationId);
            await waitForBoardLock(pool, pid);
            return result;
          });
          return { value, response: await deleting };
        };
        const {
          value: { id: nextId },
          response: afterSubmit,
        } = await deleteAfter(first.id, (db) =>
          jobs.submitOn(db, submission()),
        );
        await expectError(afterSubmit, 409, 'ANALYTICS_JOB_ALREADY_PENDING');
        const nextClaim = await claim(nextId);
        await expectError(
          await remove(first.id),
          409,
          'ANALYTICS_JOB_ALREADY_PENDING',
        );
        await checkStatus({
          report: { generationId: first.id },
          reportDeleted: false,
        });

        const reachedPublication = latch();
        const allowPublication = latch();
        let publisherPid = 0;
        const publisher = new AnalyticsJobs(pool, {
          authorize: async (db, _job, stage) => {
            if (stage !== 'embedding') return;
            const { rows } = await db.query<{ pid: number }>(
              'SELECT pg_backend_pid() AS pid',
            );
            publisherPid = rows[0].pid;
            reachedPublication.release();
            await allowPublication.wait;
          },
        });
        const publishing = publisher.complete(nextClaim, report);
        let deleting: Promise<Response>;
        try {
          await Promise.race([reachedPublication.wait, publishing]);
          deleting = remove(first.id);
          await waitForBoardLock(pool, publisherPid);
        } finally {
          allowPublication.release();
          await publishing;
        }
        await expectError(await deleting, 409, 'ANALYTICS_REPORT_CHANGED');
        await expectError(
          await remove(first.id),
          409,
          'ANALYTICS_REPORT_CHANGED',
        );
        await checkStatus({
          report: { generationId: nextId },
          reportDeleted: false,
        });

        const otherBoard = sources[0].boardId;
        const { response: afterDemotion } = await deleteAfter(
          nextId,
          async (db) => {
            await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
              otherBoard,
            ]);
            await db.query(
              "UPDATE board_members SET role='participant' WHERE board_id=$1 AND user_id=$2",
              [otherBoard, owner.sub],
            );
          },
        );
        await expectError(afterDemotion, 403, 'ANALYTICS_JOB_FORBIDDEN');
        await checkStatus({
          report: { generationId: nextId },
          reportDeleted: false,
        });
        await pool.query(
          "UPDATE board_members SET role='owner' WHERE board_id=$1 AND user_id=$2",
          [otherBoard, owner.sub],
        );

        await pool.query(`
          CREATE FUNCTION retro_analytics.qa_reject_report_delete() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            RAISE EXCEPTION 'Synthetic commit failure' USING ERRCODE='23514';
          END $$;
          CREATE CONSTRAINT TRIGGER qa_reject_report_delete AFTER UPDATE
          ON retro_analytics.jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
          WHEN (NEW.series_id = '${seriesId}' AND NEW.outcome_code = 'ANALYTICS_REPORT_DELETED')
          EXECUTE FUNCTION retro_analytics.qa_reject_report_delete()
        `);
        try {
          await expectError(await remove(nextId), 503, 'COMMIT_UNKNOWN');
          await checkStatus({
            report: { generationId: nextId },
            reportDeleted: false,
          });
          expect(
            (
              await pool.query<{ n: number }>(
                'SELECT count(*)::int AS n FROM retro_analytics.report_sources WHERE series_id=$1',
                [seriesId],
              )
            ).rows[0].n,
          ).toBe(2);
          expect((await waitForJob(pool, nextId)).outcome_code).toBeNull();
        } finally {
          await pool.query(`
            DROP TRIGGER qa_reject_report_delete ON retro_analytics.jobs;
            DROP FUNCTION retro_analytics.qa_reject_report_delete()
          `);
        }
        const repeats = await Promise.all([remove(nextId), remove(nextId)]);
        expect(repeats.map(({ status }) => status)).toEqual([204, 204]);
        await checkStatus({
          report: null,
          reportState: 'none',
          reportDeleted: true,
        });

        const third = await jobs.submit(submission());
        await jobs.complete(await claim(third.id), report);
        const editSource = (text: string) =>
          pool.query('UPDATE column_cards SET text=$2 WHERE id=$1', [
            sources[1].cardId,
            text,
          ]);
        await editSource('Edited synthetic handoff');
        await checkStatus({
          reportState: 'stale',
          staleReasons: ['source_content_changed'],
        });
        await checkAvailability(true);

        const trash = (db: PoolClient) =>
          db.query(
            `UPDATE boards SET trashed_at=statement_timestamp(),
                 trash_purge_at=statement_timestamp() + interval '1 day',
                 lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1
               WHERE id=$1`,
            [anchorId],
          );
        const restore = () =>
          pool.query(
            `UPDATE boards SET trashed_at=NULL,trash_purge_at=NULL,
                 lifecycle_generation=lifecycle_generation+1,commit_revision=commit_revision+1
               WHERE id=$1`,
            [anchorId],
          );
        await boards.transaction(async (db) => {
          await trash(db);
          await checkAvailability(true);
        });
        await checkStatus({ reportState: 'unavailable' }, remainingRoot);
        await checkStatus(
          { canRun: true, reportState: 'unavailable', seriesTotals: null },
          remainingRoot,
          owner,
        );
        await checkAvailability(false);
        await restore();
        await checkStatus({ reportState: 'unavailable' });
        await checkAvailability(false);

        await editSource(INPUT[1]);
        await boards.transaction(trash);
        await restore();
        await checkAvailability(true);
        await boards.transaction(async (db) => {
          const newBoardId = randomUUID();
          await db.query(
            'INSERT INTO retro_series_nodes(id,series_id,previous_node_id) VALUES($1,$2,$3)',
            [newBoardId, seriesId, anchorId],
          );
          await db.query(
            "INSERT INTO boards(id,name,phase,is_guest,series_id) VALUES($1,'Synthetic new meeting','closed',false,$2)",
            [newBoardId, seriesId],
          );
        });
        await checkStatus({
          reportState: 'stale',
          staleReasons: ['new_meetings'],
        });
        await checkAvailability(true);

        // Purge a source while retaining the participant ACL on the other board.
        await pool.query('DELETE FROM boards WHERE id=$1', [anchorId]);
        const afterPurge = await send(base, remainingRoot, reader);
        expect(afterPurge.status).toBe(200);
        await expect(afterPurge.json()).resolves.toMatchObject({
          report: null,
          reportState: 'unavailable',
          reportDeleted: false,
        });
        await checkAvailability(false);
      });
    }, 30000);

    it('uses two stage-specific grants through publication and blocks them after revocation or a model change', async () => {
      const fixtureKey = 'synthetic-shared-profile-key';
      await withController(
        async ({ pool, base, endpoint, server, sessions, startWorker }) => {
          const owner = principal('Synthetic series owner');
          const profileOwner = principal('Synthetic profile owner');
          const outsider = principal('Synthetic nonmember');
          const { seriesId, sources } = await seedSeries(
            pool,
            owner,
            profileOwner,
            outsider,
          );
          for (const actor of [owner, profileOwner, outsider])
            await registerPrincipal(actor, pool, sessions);

          const root = `/api/boards/${sources[1].boardId}/series/analytics`;
          const profiles = '/api/preferences/ai-profiles';
          const sharing = '/api/preferences/ai-profile-sharing';
          const analytics = (suffix: string, data?: unknown) =>
            send(base, root + suffix, owner, data);
          const expectError = async (
            result: Response,
            status: number,
            code: string,
          ) => {
            expect(result.status).toBe(status);
            expect(await result.json()).toMatchObject({ code });
          };
          const ask = (stage: 'embedding' | 'generative') =>
            analytics('/sharing-requests', {
              profileOwnerId: profileOwner.sub,
              operation: `analytics_${stage}`,
            });
          const initial = await analytics('');
          expect(initial.status).toBe(200);
          expect(await initial.json()).toMatchObject({ canRun: true });
          const setRole = (role: 'participant' | 'owner') =>
            new BoardsRepository(pool).withBoardTransaction(
              sources[0].boardId,
              ({ client }) =>
                client.query(
                  'UPDATE board_members SET role=$3 WHERE board_id=$1 AND user_id=$2',
                  [sources[0].boardId, owner.sub, role],
                ),
            );
          expect((await setRole('participant')).rowCount).toBe(1);
          await expectError(
            await ask('embedding'),
            403,
            'ANALYTICS_SOURCE_FORBIDDEN',
          );
          expect(
            (
              await pool.query(
                'SELECT id FROM ai_profile_sharing WHERE requester_id=$1',
                [owner.sub],
              )
            ).rowCount,
          ).toBe(0);
          expect((await setRole('owner')).rowCount).toBe(1);

          const firstRequest = await ask('embedding');
          const secondRequest = await ask('generative');
          expect(firstRequest.status).toBe(200);
          expect(secondRequest.status).toBe(200);
          const { sharing: embeddingRequest } = (await firstRequest.json()) as {
            sharing: { id: string };
          };
          const { sharing: generativeRequest } =
            (await secondRequest.json()) as { sharing: { id: string } };
          expect(embeddingRequest).toMatchObject({
            operation: 'analytics_embedding',
            profileType: 'embedding',
            status: 'pending',
          });
          expect(generativeRequest).toMatchObject({
            operation: 'analytics_generative',
            profileType: 'generative',
            status: 'pending',
          });
          expect(embeddingRequest.id).not.toBe(generativeRequest.id);

          const profileForm = (stage: 'embedding' | 'generative') => ({
            name: `Synthetic ${stage} profile`,
            type: stage,
            route: {
              provider: 'openai-compatible',
              model: `fixture-${stage}`,
              baseUrl: endpoint,
              authMode: 'bearer',
            },
            transportMode: 'direct',
            apiKey: { operation: 'replace', value: fixtureKey },
          });
          const create = async (stage: 'embedding' | 'generative') => {
            const response = await send(
              base,
              profiles,
              profileOwner,
              profileForm(stage),
            );
            const body = (await response.json()) as {
              profile: { id: string; revision: string; routeRevision: string };
              code?: string;
            };
            expect({ status: response.status, code: body.code }).toEqual({
              status: 201,
              code: undefined,
            });
            const { profile } = body;
            expect(profile).toMatchObject({
              type: stage,
              keyConfigured: true,
              analyticsReadiness: { generationRouteReady: true },
            });
            expect(JSON.stringify(profile)).not.toContain(fixtureKey);
            return profile;
          };
          const embedding = await create('embedding');
          const generative = await create('generative');

          const accept = (grantId: string, profile: typeof embedding) =>
            send(base, `${sharing}/${grantId}/accept`, profileOwner, {
              profileId: profile.id,
              expectedProfileRevision: profile.revision,
              limit: 3,
            });
          await expectError(
            await accept(embeddingRequest.id, generative),
            422,
            'AI_PROFILE_TYPE_MISMATCH',
          );
          await expectError(
            await accept(generativeRequest.id, embedding),
            422,
            'AI_PROFILE_TYPE_MISMATCH',
          );
          const granted = await accept(embeddingRequest.id, embedding);
          expect(granted.status).toBe(200);
          expect(await granted.json()).toMatchObject({
            sharing: {
              id: embeddingRequest.id,
              status: 'accepted',
              profileName: profileForm('embedding').name,
              remaining: 3,
            },
          });
          const grantedGeneration = await accept(
            generativeRequest.id,
            generative,
          );
          expect(grantedGeneration.status).toBe(200);
          expect(await grantedGeneration.json()).toMatchObject({
            sharing: {
              id: generativeRequest.id,
              status: 'accepted',
              profileName: profileForm('generative').name,
              remaining: 3,
            },
          });
          expect(
            (
              await pool.query(
                'SELECT id,profile_id FROM ai_profile_sharing WHERE requester_id=$1 ORDER BY operation',
                [owner.sub],
              )
            ).rows,
          ).toEqual([
            { id: embeddingRequest.id, profile_id: embedding.id },
            { id: generativeRequest.id, profile_id: generative.id },
          ]);

          const selections = {
            embeddingSelection: {
              source: 'shared',
              grantId: embeddingRequest.id,
            },
            generativeSelection: {
              source: 'shared',
              grantId: generativeRequest.id,
            },
          };
          const summaryPreview = `/api/boards/${sources[1].boardId}/ai-summary/preview`;
          for (const selection of Object.values(selections)) {
            const issuedAt = Date.now();
            await expectError(
              await send(base, summaryPreview, owner, {
                issuedAt,
                commandId: `${issuedAt}:${randomUUID()}`,
                selection,
              }),
              409,
              'AI_SHARING_UNAVAILABLE',
            );
          }
          await expectError(
            await analytics('/preview', {
              ...selections,
              embeddingSelection: selections.generativeSelection,
            }),
            409,
            'AI_SHARING_UNAVAILABLE',
          );
          expect(server.captured).toHaveLength(0);

          async function preview() {
            const response = await analytics('/preview', selections);
            expect(response.status).toBe(200);
            const result = (await response.json()) as { previewToken: string };
            expect(result).toMatchObject({
              meetingCount: 2,
              cardCount: 2,
              stages: {
                embedding: {
                  owner: profileOwner.name,
                  model: 'fixture-embedding',
                },
                generative: {
                  owner: profileOwner.name,
                  model: 'fixture-generative',
                },
              },
            });
            expect(result.previewToken.length).toBeGreaterThan(0);
            return {
              commandId: randomUUID(),
              previewToken: result.previewToken,
              consent: { embedding: true, generative: true },
            };
          }

          const response = await analytics('/runs', await preview());
          expect(response.status).toBe(202);
          const queued = (await response.json()) as { id: string };
          expect(queued).toMatchObject({ status: 'queued' });
          const charges = async () =>
            (
              await pool.query<{
                operation: string;
                sharing_id: string;
                units: number;
                state: string;
              }>(
                'SELECT operation, sharing_id, units, state FROM ai_profile_usage WHERE launch_id=$1 ORDER BY operation',
                [queued.id],
              )
            ).rows;
          const usage = [
            {
              operation: 'analytics_embedding',
              sharing_id: embeddingRequest.id,
              units: 1,
            },
            {
              operation: 'analytics_generative',
              sharing_id: generativeRequest.id,
              units: 1,
            },
          ];
          expect(await charges()).toEqual(
            usage.map((row) => ({ ...row, state: 'reserved' })),
          );
          const topic = {
            index: 0,
            title: 'Review handoff',
            observation: 'Both meetings report a handoff concern.',
          };
          providerReplies(server, topic);
          startWorker();
          expect(await waitForJob(pool, queued.id)).toEqual({
            state: 'succeeded',
            outcome_code: null,
          });
          expect(await charges()).toEqual(
            usage.map((row) => ({ ...row, state: 'consumed' })),
          );
          expect(
            server.captured.map(({ path, authMatches }) => [path, authMatches]),
          ).toEqual([
            ['/v1/embeddings', true],
            ['/v1/embeddings', true],
            ['/v1/chat/completions', true],
          ]);
          expect(server.captured[0].body).toMatchObject({
            model: 'fixture-embedding',
          });
          expect(server.captured[2].body).toMatchObject({
            model: 'fixture-generative',
          });
          const published = await analytics('');
          expect(published.status).toBe(200);
          expect(await published.json()).toMatchObject({
            reportState: 'current',
            report: { topics: [{ title: topic.title, sources: [] }] },
          });

          const staleConfirmation = await preview();
          const revoked = await send(
            base,
            `${sharing}/${embeddingRequest.id}/revoke`,
            profileOwner,
            {},
          );
          expect(revoked.status).toBe(200);
          expect(await revoked.json()).toMatchObject({
            sharing: { status: 'revoked' },
          });
          await expectError(
            await analytics('/runs', staleConfirmation),
            409,
            'AI_SHARING_UNAVAILABLE',
          );
          await expectError(
            await analytics('/preview', selections),
            409,
            'AI_SHARING_UNAVAILABLE',
          );
          const { name, route, transportMode } = profileForm('generative');
          const changed = await send(
            base,
            `${profiles}/${generative.id}`,
            profileOwner,
            {
              name,
              transportMode,
              route: { ...route, model: 'fixture-generative-v2' },
              expectedRevision: generative.revision,
              apiKey: { operation: 'keep' },
            },
            'PUT',
          );
          expect(changed.status).toBe(200);
          const { profile: changedProfile } = (await changed.json()) as {
            profile: { routeRevision: string };
          };
          expect(changedProfile.routeRevision).not.toBe(
            generative.routeRevision,
          );
          await expectError(
            await analytics('/preview', {
              ...selections,
              embeddingSelection: { source: 'system' },
            }),
            409,
            'AI_SHARING_UNAVAILABLE',
          );
          expect(
            (
              await pool.query(
                'SELECT operation,status FROM ai_profile_sharing WHERE requester_id=$1 ORDER BY operation',
                [owner.sub],
              )
            ).rows,
          ).toEqual([
            { operation: 'analytics_embedding', status: 'revoked' },
            { operation: 'analytics_generative', status: 'invalidated' },
          ]);
          expect(
            (
              await pool.query(
                'SELECT id FROM retro_analytics.jobs WHERE series_id=$1',
                [seriesId],
              )
            ).rows,
          ).toEqual([{ id: queued.id }]);
          expect(
            (
              await send(
                base,
                root + '/report/' + queued.id,
                owner,
                undefined,
                'DELETE',
              )
            ).status,
          ).toBe(204);
          expect(await charges()).toEqual(
            usage.map((row) => ({ ...row, state: 'consumed' })),
          );
          expect(server.captured).toHaveLength(3);
        },
        { expectedApiKey: fixtureKey },
      );
    }, 30000);
  },
);
