import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { runMigrations } from '../../scripts/migrate.cjs';
import { loadConfig } from '../../scripts/app-config.cjs';
import {
  databaseFromUrl,
  FIXTURE_SECRET,
  syntheticAiSummary,
  testConfig,
} from '../../test/config-fixture';
import { registerPrincipal } from '../../test/auth-fixture';
import { r3Describe, commandIntent } from '../../test/r3-fixture';
import {
  generateTransportTls,
  latch,
  localProvider,
} from '../../test/ai-transport-fixtures';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import type { AuthUserExtended } from '../auth/auth.context';
import { BoardsRepository } from '../boards/boards.repository';
import { AiSummaryService } from './service';
import { AiSummaryRepository } from './repository';
import { SqlClock } from './clock';
import * as flags from '../development/flags';
import { workerMain } from './worker-main';

async function closeCliDatabase(admin: Pool, name: string, pool?: Pool) {
  if (!/^retro_r3_test_transport_worker_[a-f0-9]{32}$/.test(name))
    throw new Error('Unexpected CLI fixture database');
  await pool?.end();
  const deadline = Date.now() + 5000;
  while (
    (
      await admin.query('SELECT 1 FROM pg_stat_activity WHERE datname=$1', [
        name,
      ])
    ).rowCount
  ) {
    if (Date.now() > deadline)
      throw new Error('CLI fixture database did not drain');
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
}

r3Describe(
  'R16b3 real native worker CLI, concurrent lanes and graceful stop',
  () => {
    beforeEach(() => {
      // This fixture verifies persisted system_daily policy, independently of
      // the installation's source-only development override.
      jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
    });
    afterEach(() => jest.restoreAllMocks());
    it('exits with AI OFF before connecting to PostgreSQL', async () => {
      const directory = await fs.mkdtemp(join(tmpdir(), 'ai-off-cli-'));
      const connect = jest.spyOn(Pool.prototype, 'connect');
      connect.mockImplementation(() => {
        throw new Error('AI_OFF_MUST_NOT_CONNECT');
      });
      try {
        const configPath = join(directory, 'config.yml');
        await fs.writeFile(
          configPath,
          JSON.stringify({
            version: 1,
            app: {
              publicOrigins: ['http://localhost:3000'],
              allowInsecureLocalhost: true,
            },
            database: {
              host: '127.0.0.1',
              port: 1,
              name: 'isolated_ai_off',
              user: 'postgres',
              password: '',
            },
            auth: { jwtSecret: FIXTURE_SECRET },
            ai: { summary: { enabled: false } },
          }),
        );
        await expect(
          workerMain(['--config', configPath]),
        ).resolves.toBeUndefined();
        expect(connect).not.toHaveBeenCalled();
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    });

    it.each([23, 24, 25, 99])(
      'rejects schema%i in the native CLI without migrating or bootstrapping',
      async (schemaVersion) => {
        const baseTarget = new URL(process.env.R3_TEST_DATABASE_URL ?? '');
        if (
          baseTarget.hostname !== 'db' ||
          baseTarget.port !== '5432' ||
          baseTarget.pathname !== '/retro_r3_test_20261113'
        )
          throw new Error('Explicit isolated backend PG target required');
        const admin = new Pool({ connectionString: baseTarget.href, max: 2 });
        const name = `retro_r3_test_transport_worker_${randomUUID().replaceAll('-', '')}`;
        const target = new URL(baseTarget);
        target.pathname = `/${name}`;
        const directory = await fs.mkdtemp(
          join(tmpdir(), 'ai-old-schema-cli-'),
        );
        let pool: Pool | undefined;
        let child: ChildProcessWithoutNullStreams | undefined;
        let exited:
          | Promise<{ code: number | null; signal: NodeJS.Signals | null }>
          | undefined;
        try {
          expect(
            (
              await admin.query(
                'SELECT current_database() AS name,inet_server_port() AS port',
              )
            ).rows[0],
          ).toEqual({ name: 'retro_r3_test_20261113', port: 5432 });
          await admin.query(`CREATE DATABASE ${name}`);
          pool = new Pool({ connectionString: target.href });
          expect(
            (
              await pool.query<{ name: string }>(
                'SELECT current_database() AS name',
              )
            ).rows[0].name,
          ).toBe(name);
          // Only an old ledger sentinel: reaching bootstrap would fail on the
          // deliberately absent application tables instead of the version guard.
          await pool.query(
            `CREATE TABLE schema_migrations(version integer PRIMARY KEY); INSERT INTO schema_migrations VALUES(${schemaVersion})`,
          );
          const configPath = join(directory, 'config.yml');
          await fs.writeFile(
            configPath,
            JSON.stringify({
              version: 1,
              app: {
                publicOrigins: ['http://localhost:3000'],
                allowInsecureLocalhost: true,
              },
              database: databaseFromUrl(target.href),
              auth: { jwtSecret: FIXTURE_SECRET },
              ai: { summary: syntheticAiSummary() },
            }),
          );
          // Direct invocation proves the exact guard, then the process proves its
          // public CLI failure and that neither path auto-migrates the ledger.
          await expect(workerMain(['--config', configPath])).rejects.toThrow(
            'AI_WORKER_SCHEMA_MISMATCH',
          );
          child = spawn(
            process.execPath,
            [
              '-r',
              'ts-node/register/transpile-only',
              '-r',
              'tsconfig-paths/register',
              'src/ai-summary/worker-main.ts',
              '--config',
              configPath,
            ],
            {
              cwd: process.cwd(),
              env: {
                ...process.env,
                NODE_ENV: 'test',
                TS_NODE_PROJECT: 'tsconfig.spec.json',
              },
              stdio: 'pipe',
            },
          );
          let stdout = '',
            stderr = '';
          child.stdin.end();
          child.stdout.on('data', (b: Buffer) => {
            stdout += b.toString();
          });
          child.stderr.on('data', (b: Buffer) => {
            stderr += b.toString();
          });
          exited = new Promise((resolve, reject) => {
            child!.once('error', reject);
            child!.once('exit', (code, signal) => resolve({ code, signal }));
          });
          expect(await exited).toEqual({ code: 1, signal: null });
          expect(stderr).toContain('AI_WORKER_UNAVAILABLE');
          expect(stdout + stderr).not.toContain('synthetic-system-key');
          expect(
            (await pool.query('SELECT * FROM schema_migrations')).rows,
          ).toEqual([{ version: schemaVersion }]);
          expect(
            (
              await pool.query(
                "SELECT tablename FROM pg_tables WHERE schemaname='public'",
              )
            ).rows,
          ).toEqual([{ tablename: 'schema_migrations' }]);
        } finally {
          if (child && child.exitCode === null) {
            child.kill('SIGKILL');
            await exited;
          }
          await closeCliDatabase(admin, name, pool);
          await admin.end();
          await fs.rm(directory, { recursive: true, force: true });
        }
      },
      30000,
    );

    it('runs two native attempts in one process, keeps the occupied default lane waiting, and aborts both on SIGTERM without migrating or resending', async () => {
      const baseTarget = new URL(process.env.R3_TEST_DATABASE_URL ?? '');
      if (
        baseTarget.hostname !== 'db' ||
        baseTarget.port !== '5432' ||
        baseTarget.pathname !== '/retro_r3_test_20261113'
      )
        throw new Error('Explicit isolated backend PG target required');
      const admin = new Pool({
        connectionString: baseTarget.href,
        max: 2,
        connectionTimeoutMillis: 5000,
      });
      const name = `retro_r3_test_transport_worker_${randomUUID().replaceAll('-', '')}`;
      const target = new URL(baseTarget);
      target.pathname = `/${name}`;
      const directory = await fs.mkdtemp(join(tmpdir(), 'ai-native-cli-'));
      let pool: Pool | undefined,
        sessions: SessionService | undefined,
        child: ChildProcessWithoutNullStreams | undefined,
        api: Awaited<ReturnType<typeof localProvider>> | undefined;
      let stdout = '',
        stderr = '';
      const hold = latch();
      let exited:
        | Promise<{ code: number | null; signal: NodeJS.Signals | null }>
        | undefined;
      try {
        const identity = (
          await admin.query<{ name: string; port: number }>(
            'SELECT current_database() AS name,inet_server_port() AS port',
          )
        ).rows[0];
        expect(identity).toEqual({
          name: 'retro_r3_test_20261113',
          port: 5432,
        });
        await admin.query(`CREATE DATABASE ${name}`);
        await runMigrations({
          config: testConfig({ database: databaseFromUrl(target.href) }),
        });
        pool = new Pool({
          connectionString: target.href,
          max: 6,
          connectionTimeoutMillis: 5000,
          statement_timeout: 15000,
        });
        const current = (
          await pool.query<{ name: string }>(
            'SELECT current_database() AS name',
          )
        ).rows[0].name;
        expect(current).toBe(name);
        const certs = await generateTransportTls();
        api = await localProvider({
          tls: certs.api,
          expectedApiKey: 'synthetic-api-key',
        });
        api.reply({ gate: hold.wait });
        api.reply({ gate: hold.wait });
        const endpoint = `https://127.0.0.1:${api.port}/v1`,
          raw = syntheticAiSummary();
        await fs.mkdir(join(directory, 'certs'));
        await fs.writeFile(join(directory, 'certs', 'api.pem'), certs.apiCa);
        const configPath = join(directory, 'config.yml');
        await fs.writeFile(
          configPath,
          JSON.stringify({
            version: 1,
            app: {
              publicOrigins: ['http://localhost:3000'],
              allowInsecureLocalhost: true,
            },
            database: databaseFromUrl(target.href),
            auth: { jwtSecret: FIXTURE_SECRET },
            ai: {
              summary: {
                ...raw,
                default: {
                  ...raw.default,
                  baseUrl: endpoint,
                  auth: { mode: 'bearer', apiKey: 'synthetic-api-key' },
                },
                trustProfiles: {
                  public: { systemRoots: false, caFile: 'api.pem' },
                },
                egress: {
                  requireProxy: false,
                  rules: [
                    {
                      id: 'cli-local',
                      endpointOrigin: new URL(endpoint).origin,
                      basePath: '/v1',
                      allowPublicAddresses: false,
                      allowedCidrs: ['127.0.0.1/32'],
                    },
                  ],
                },
                worker: { attemptTimeoutSeconds: 10 },
              },
            },
          }),
        );
        const config = loadConfig(configPath);
        sessions = new SessionService(pool, new SecuritySettings(config));
        const service = new AiSummaryService(
            new AiSummaryRepository(pool, new SqlClock()),
            sessions,
            config,
          ),
          boards = new BoardsRepository(pool, config, service);
        async function accepted(personal = false) {
          const user: AuthUserExtended = {
            sub: randomUUID(),
            name: 'Synthetic CLI owner',
            type: 'google',
            avatarUrl: null,
          };
          await pool!.query(
            "INSERT INTO users(id,name,type,external_id) VALUES($1::uuid,$2,'google',$1::text)",
            [user.sub, user.name],
          );
          await registerPrincipal(user, pool!, sessions!);
          if (personal)
            await service.profilePut(user, {
              expectedRevision: '0',
              route: {
                provider: 'openai-compatible',
                model: 'personal-model',
                baseUrl: endpoint,
                authMode: 'bearer',
              },
              transportMode: 'direct',
              apiKey: { operation: 'replace', value: 'synthetic-api-key' },
            });
          const board = await boards.createBoard(
            'Synthetic CLI board',
            false,
            null,
            null,
          );
          await boards.addOwner(board.id, user);
          await pool!.query(
            "WITH col AS (INSERT INTO board_columns(board_id,name,position) VALUES($1,'Generation fixture',0) RETURNING id) INSERT INTO column_cards(column_id,author_id,text) SELECT id,$2,'Generation fixture' FROM col",
            [board.id, user.sub],
          );
          await boards.changePhase(board.id, 'closed');
          const command = commandIntent(),
            preview = await service.preview(user, board.id, command),
            reply = await service.enqueue(user, board.id, {
              ...command,
              previewToken: preview.previewToken,
              confirmed: true,
            });
          return { user, board, jobId: reply.receipt.jobId };
        }
        const first = await accepted(),
          personal = await accepted(true),
          waiting = await accepted();
        const ledgerBefore = (
          await pool.query<Record<string, unknown>>(
            'SELECT * FROM schema_migrations ORDER BY version',
          )
        ).rows;
        expect(ledgerBefore.map(({ version }) => version)).toEqual([1, 2]);
        child = spawn(
          process.execPath,
          [
            '-r',
            'ts-node/register/transpile-only',
            '-r',
            'tsconfig-paths/register',
            'src/ai-summary/worker-main.ts',
            '--config',
            configPath,
          ],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: 'test',
              NODE_DEBUG: '',
              DEBUG: '*',
              TS_NODE_PROJECT: 'tsconfig.spec.json',
            },
            stdio: 'pipe',
          },
        );
        child.stdin.end();
        child.stdout.on('data', (b: Buffer) => {
          stdout = (stdout + b.toString()).slice(-65536);
        });
        child.stderr.on('data', (b: Buffer) => {
          stderr = (stderr + b.toString()).slice(-65536);
        });
        exited = new Promise((resolve, reject) => {
          child!.once('error', reject);
          child!.once('exit', (code, signal) => resolve({ code, signal }));
        });
        void exited.catch(() => {});
        await Promise.race([
          api.waitFor(2),
          exited.then(() => {
            throw new Error(
              `Native worker exited before attempts: ${stderr.slice(-1500)}`,
            );
          }),
        ]);
        expect(
          api.captured.map((c) => (c.body as { model: string }).model).sort(),
        ).toEqual(['fixture-model', 'personal-model']);
        const running = (
          await pool.query<{ id: string; state: string }>(
            'SELECT id,state FROM ai_summary_jobs ORDER BY id',
          )
        ).rows;
        expect(running.find((r) => r.id === first.jobId)?.state).toBe(
          'running',
        );
        expect(running.find((r) => r.id === personal.jobId)?.state).toBe(
          'running',
        );
        expect(running.find((r) => r.id === waiting.jobId)?.state).toBe(
          'waiting',
        );
        expect(
          (
            await pool.query<{ n: number; lanes: number }>(
              "SELECT count(*)::int AS n,count(DISTINCT route_snapshot->>'budgetScope')::int AS lanes FROM ai_summary_jobs WHERE state='running'",
            )
          ).rows[0],
        ).toEqual({ n: 2, lanes: 2 });
        child.kill('SIGTERM');
        expect(await exited).toEqual({ code: 0, signal: null });
        hold.release();
        const stopped = (
          await pool.query<{
            id: string;
            state: string;
            outcome_code: string | null;
            input_snapshot: string | null;
          }>(
            'SELECT id,state,outcome_code,input_snapshot FROM ai_summary_jobs ORDER BY id',
          )
        ).rows;
        for (const id of [first.jobId, personal.jobId])
          expect(stopped.find((r) => r.id === id)).toMatchObject({
            state: 'failed',
            outcome_code: 'AI_DELIVERY_UNKNOWN',
            input_snapshot: null,
          });
        expect(stopped.find((r) => r.id === waiting.jobId)?.state).toBe(
          'waiting',
        );
        const quota = (
          await pool.query<{ proof_job_id: string; state: string }>(
            'SELECT proof_job_id,state FROM ai_summary_daily_quota',
          )
        ).rows;
        expect(quota).toEqual(
          expect.arrayContaining([
            { proof_job_id: first.jobId, state: 'consumed' },
            { proof_job_id: waiting.jobId, state: 'reserved' },
          ]),
        );
        expect(quota).toHaveLength(2);
        expect(
          (
            await pool.query<Record<string, unknown>>(
              'SELECT * FROM schema_migrations ORDER BY version',
            )
          ).rows,
        ).toEqual(ledgerBefore);
        expect(api.captured).toHaveLength(2);
        expect(stdout + stderr).not.toContain('synthetic-api-key');
      } finally {
        hold.release();
        if (child && child.exitCode === null) {
          child.kill('SIGKILL');
          await exited;
        }
        await api?.close();
        sessions?.onModuleDestroy();
        await closeCliDatabase(admin, name, pool);
        await admin.end();
        await fs.rm(directory, { recursive: true, force: true });
      }
    }, 30000);
  },
);
