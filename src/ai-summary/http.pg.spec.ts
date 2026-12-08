import { nonemptyAiBoard } from '../../test/ai-generation-fixture';
import { randomUUID } from 'node:crypto';
import { captureContext } from './context';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../app.module';
import { configureApplication } from '../bootstrap';
import { DbService } from '../db/db.service';
import { BoardsGateway } from '../boards/boards.gateway';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { registeredToken } from '../../test/auth-fixture';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import type { AuthUserExtended } from '../auth/auth.context';
import { AiSummaryService } from './service';
import { AiSummaryWorker } from './worker-engine';
import { presentSummary, SUMMARY_MARKDOWN_SCHEMA_VERSION } from './document';
import { SessionService } from '../auth/session.service';
import { gatewayInternals } from '../../test/test-types';
import * as flags from '../development/flags';

type Accepted = {
  ok: boolean;
  status: string;
  commandId: string;
  replayed: boolean;
  receipt: { jobId: string; acceptedRevision: string };
  aiSummary: { status: string | null; savedResult?: unknown };
};
r3Describe('R16b2 native HTTP contracts and existing permission seams', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  beforeAll(async () => {
    f = await r3Fixture();
  }, 30000);
  afterAll(async () => {
    await f?.close();
  });
  describe.each(['', '/tools/retro'])('mount %p', (prefix) => {
    let app: NestExpressApplication,
      base: string,
      owner: AuthUserExtended,
      moderator: AuthUserExtended,
      board: { id: string; columns: string[] };
    let service: AiSummaryService;
    const headers = (actor = owner) => ({
      Origin: 'http://localhost:3000',
      Cookie: `token=${registeredToken(actor)}`,
      'X-Session-Id': actor.session!.id,
      'Content-Type': 'application/json',
    });
    const endpoint = (suffix = '') =>
      `${base}${prefix}/api/boards/${board.id}/ai-summary${suffix}`;
    const send = (url: string, body: unknown, actor = owner, method = 'POST') =>
      fetch(url, {
        method,
        headers: headers(actor),
        body: JSON.stringify(body),
      });
    async function intent() {
      const command = commandIntent();
      const response = await send(endpoint('/preview'), command);
      expect(response.status).toBe(200);
      const p = (await response.json()) as { previewToken: string };
      return { ...command, previewToken: p.previewToken, confirmed: true };
    }
    beforeAll(async () => {
      const config = testConfig({
        app: { basePath: prefix },
        ai: { summary: syntheticAiSummary() },
      });
      const module = await Test.createTestingModule({
        imports: [AppModule.register(config)],
      })
        .overrideProvider('PG_POOL')
        .useValue(f.pool)
        .overrideProvider(DbService)
        .useValue({
          ready: async () => {
            await f.pool.query('SELECT 1');
            return true;
          },
        })
        .compile();
      app = module.createNestApplication<NestExpressApplication>({
        logger: false,
      });
      configureApplication(app, config);
      await app.listen(0, '127.0.0.1');
      base = await app.getUrl();
      service = app.get(AiSummaryService);
    });
    beforeEach(async () => {
      jest.replaceProperty(flags, 'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA', false);
      await f.pool.query(
        'DELETE FROM board_command_receipts; DELETE FROM boards; DELETE FROM ai_summary_daily_quota; DELETE FROM user_ai_profiles; DELETE FROM auth_sessions; DELETE FROM users',
      );
      owner = await f.user('google');
      moderator = await f.user('google');
      board = await nonemptyAiBoard(f, owner, 'closed');
      await f.boards.roleSet(board.id, moderator.sub, 'moderator', 'public');
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
      if (app) {
        const gateway = app.get(BoardsGateway);
        gateway.server.disconnectSockets(true);
        for (const present of gatewayInternals(gateway).boardClients.values())
          if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
      }
      await app?.close();
    });
    it('authenticates named profiles and rejects embedding creation without persistence', async () => {
      const ui = await fetch(`${base}${prefix}/api/ui`);
      expect(await ui.json()).toMatchObject({
        features: {
          aiSummary: {
            enabled: true,
            personalProfiles: true,
            profileSharing: true,
          },
        },
      });
      const url = `${base}${prefix}/api/preferences/ai-profiles`;
      expect((await fetch(url)).status).toBe(401);
      const response = await send(url, {
        name: 'Deferred embedding',
        type: 'embedding',
        route: {
          provider: 'openai-compatible',
          model: 'synthetic-embedding-model',
          baseUrl: 'https://llm.example.invalid/v1',
          authMode: 'none',
        },
        transportMode: 'direct',
        apiKey: { operation: 'remove' },
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: 'AI_PROFILE_TYPE_MISMATCH',
      });
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM user_ai_named_profiles WHERE user_id=$1',
            [owner.sub],
          )
        ).rowCount,
      ).toBe(0);
    });
    it('requires an API key to save a named connection that uses key-based authorization', async () => {
      const url = `${base}${prefix}/api/preferences/ai-profiles`;
      const connection = {
        name: 'Synthetic named connection',
        route: {
          provider: 'openai-compatible',
          baseUrl: 'https://llm.example.invalid/v1',
          authMode: 'bearer',
        },
        transportMode: 'direct',
      };
      const withoutKey = { operation: 'remove' };
      const rejected = await send(url, {
        ...connection,
        type: 'generative',
        apiKey: withoutKey,
      });
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toMatchObject({
        code: 'AI_PROFILE_KEY_REQUIRED',
      });
      expect(
        (await f.pool.query('SELECT 1 FROM user_ai_named_profiles')).rowCount,
      ).toBe(0);

      const created = await send(url, {
        ...connection,
        type: 'generative',
        apiKey: { operation: 'replace', value: 'synthetic-named-api-key' },
      });
      expect(created.status).toBe(201);
      const { profile } = (await created.json()) as {
        profile: { id: string; revision: string; keyConfigured: boolean };
      };
      expect(profile).toMatchObject({
        keyConfigured: true,
        personalReadiness: { canDiscoverModels: true, modelSelected: false },
      });

      const removal = await send(
        `${url}/${profile.id}`,
        {
          ...connection,
          expectedRevision: profile.revision,
          apiKey: withoutKey,
        },
        owner,
        'PUT',
      );
      expect(removal.status).toBe(422);
      expect(await removal.json()).toMatchObject({
        code: 'AI_PROFILE_KEY_REQUIRED',
      });
      const listed = await fetch(url, { headers: headers() });
      expect(await listed.json()).toMatchObject({ profiles: [profile] });
    });
    it('B4 exposes only safe availability/page metadata and exports retained text when AI is OFF', async () => {
      const db = await f.pool.connect();
      try {
        const captured = await captureContext(db, board.id);
        await db.query(
          `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
          VALUES($1,$2,$3,'cards-counts-v2','summary-sections-v1','text-sections-v1','RETAINED HTTP SUMMARY',clock_timestamp(),'private-provider','private-model')`,
          [board.id, randomUUID(), captured.digest],
        );
      } finally {
        db.release();
      }
      // A distinct loaded OFF instance reflects the supported restart boundary;
      // immutable config objects are never changed in place.
      const config = testConfig({ app: { basePath: prefix } });
      const module = await Test.createTestingModule({
        imports: [AppModule.register(config)],
      })
        .overrideProvider('PG_POOL')
        .useValue(f.pool)
        .overrideProvider(DbService)
        .useValue({ ready: () => Promise.resolve(true) })
        .compile();
      const offApp = module.createNestApplication<NestExpressApplication>({
        logger: false,
      });
      configureApplication(offApp, config);
      await offApp.listen(0, '127.0.0.1');
      const offBase = await offApp.getUrl();
      try {
        const ui = await fetch(`${offBase}${prefix}/api/ui`),
          hint = (await ui.json()) as { features: unknown };
        expect(ui.status).toBe(200);
        expect(hint.features).toEqual({
          aiSummary: {
            enabled: false,
            personalProfiles: false,
            profileSharing: false,
          },
        });
        expect(JSON.stringify(hint)).not.toMatch(
          /private-model|fixture-model|synthetic-system-key|identityKey/,
        );
        const listed = await fetch(
          `${offBase}${prefix}/api/boards/my?view=all`,
          {
            headers: headers(moderator),
          },
        );
        expect(listed.status).toBe(200);
        expect(listed.headers.get('cache-control')).toContain('no-store');
        const tiles = (await listed.json()) as {
          columns: {
            boards: {
              id: string;
              aiSummary: { revision: string; savedResultState: string };
            }[];
          }[];
        };
        const tile = tiles.columns
          .flatMap((c) => c.boards)
          .find((b) => b.id === board.id)!;
        expect(tile.aiSummary.savedResultState).toBe('complete');
        expect(typeof tile.aiSummary.revision).toBe('string');
        expect(JSON.stringify(tiles)).not.toMatch(
          /RETAINED HTTP SUMMARY|private-provider|private-model|sourceDigest|ownerNotice|outcomeCode/,
        );
        const detail = await fetch(
          `${offBase}${prefix}/api/boards/${board.id}/ai-summary`,
          { headers: headers(moderator) },
        );
        expect(detail.status).toBe(200);
        expect(await detail.json()).toMatchObject({
          savedResult: { text: 'RETAINED HTTP SUMMARY', state: 'complete' },
        });
        const status = await fetch(
          `${offBase}${prefix}/api/boards/${board.id}/export/status`,
          { headers: headers(moderator) },
        );
        expect(status.status).toBe(200);
        expect(await status.json()).toMatchObject({
          aiSummary: { savedResultState: 'complete', included: true },
        });
        const download = await send(
          `${offBase}${prefix}/api/boards/${board.id}/export`,
          { format: 'markdown', includeAuthors: false, locale: 'en' },
          moderator,
        );
        expect(download.status).toBe(200);
        const text = await download.text();
        expect(text).toContain('AI Summary');
        expect(text).toContain('RETAINED HTTP SUMMARY');
        expect(text).not.toContain('private-model');
        expect(
          (await f.pool.query('SELECT 1 FROM ai_summary_jobs')).rowCount,
        ).toBe(0);
        expect(
          (await f.pool.query('SELECT 1 FROM ai_summary_daily_quota')).rowCount,
        ).toBe(0);
      } finally {
        await offApp.close();
      }
    });
    it('serves an additive normalized Markdown document to HTTP readers without a second generation', async () => {
      const source = '## Outcome\n\n- **Stable** result\n- Next question';
      const accepted = await send(endpoint('/jobs'), await intent());
      expect(accepted.status).toBe(202);
      const executor = {
        preflight: () => Promise.resolve(),
        execute: jest.fn(() =>
          Promise.resolve({ kind: 'success' as const, text: source }),
        ),
      };
      expect(await new AiSummaryWorker(service, executor).runOne()).toBe(true);
      for (const actor of [owner, moderator]) {
        const response = await fetch(endpoint(), { headers: headers(actor) });
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toContain('no-store');
        const snapshot = (await response.json()) as { savedResult: unknown };
        expect(snapshot).toMatchObject({
          protocol: 'ai-summary-v1',
          status: 'complete',
          savedResult: {
            ...presentSummary(source, SUMMARY_MARKDOWN_SCHEMA_VERSION),
            state: 'complete',
          },
        });
        if (actor === moderator)
          expect(snapshot.savedResult).not.toHaveProperty('provider');
      }
      expect(executor.execute).toHaveBeenCalledTimes(1);
    });
    it('returns preview200/enqueue202/cancel200 with minimal receipt and current string revision', async () => {
      const input = await intent(),
        accepted = await send(endpoint('/jobs'), input);
      expect(accepted.status).toBe(202);
      expect(accepted.headers.get('cache-control')).toContain('no-store');
      const body = (await accepted.json()) as Accepted;
      expect(body).toMatchObject({
        ok: true,
        status: 'applied',
        replayed: false,
        commandId: input.commandId,
        aiSummary: { status: 'queued' },
      });
      expect(body.receipt.acceptedRevision).toMatch(/^\d+$/);
      const oldBody = JSON.stringify(body.receipt);
      for (const forbidden of [
        'text',
        'digest',
        'snapshot',
        'secret',
        'previewToken',
        'route',
      ])
        expect(oldBody).not.toContain(forbidden);
      const cancelled = await send(
        endpoint(`/jobs/${body.receipt.jobId}/cancel`),
        commandIntent(),
      );
      expect(cancelled.status).toBe(200);
      expect(await cancelled.json()).toMatchObject({
        ok: true,
        status: 'applied',
        aiSummary: { status: null },
      });
      const replay = await send(endpoint('/jobs'), input);
      expect(replay.status).toBe(202);
      expect(await replay.json()).toMatchObject({
        replayed: true,
        receipt: body.receipt,
        aiSummary: { status: null },
      });
      const lookup = await fetch(endpoint(`/commands/${input.commandId}`), {
        headers: headers(),
      });
      expect(lookup.status).toBe(200);
      expect(await lookup.json()).toMatchObject({
        receipt: body.receipt,
        aiSummary: { status: null },
      });
    });
    it('requires current owner/access/sid and preserves allowed participant reads without owner metadata', async () => {
      expect(
        (await send(endpoint('/preview'), commandIntent(), moderator)).status,
      ).toBe(403);
      const input = await intent(),
        accepted = (await (
          await send(endpoint('/jobs'), input)
        ).json()) as Accepted;
      const participant = await fetch(endpoint(), {
        headers: headers(moderator),
      });
      expect(participant.status).toBe(200);
      const view: unknown = await participant.json();
      expect(view).not.toHaveProperty('lastJobOutcome');
      expect(JSON.stringify(view)).not.toContain('synthetic-system-key');
      await f.pool.query(
        "UPDATE board_members SET role='moderator' WHERE board_id=$1 AND user_id=$2",
        [board.id, owner.sub],
      );
      const denied = await send(endpoint('/jobs'), input);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({
        ok: false,
        status: 'rejected',
        code: 'AI_OWNER_REQUIRED',
      });
      const wrongSid = await fetch(endpoint(), {
        headers: { ...headers(), 'X-Session-Id': moderator.session!.id },
      });
      expect(wrongSid.status).toBe(409);
      expect(
        (
          await f.observer.query('SELECT id FROM ai_summary_jobs WHERE id=$1', [
            accepted.receipt.jobId,
          ])
        ).rowCount,
      ).toBe(1);
    });
    it('exposes deterministic503 as rejected and only a real ambiguous COMMIT as unknown', async () => {
      const input = await intent();
      const fault = jest
        .spyOn(service, 'enqueue')
        .mockRejectedValueOnce(new Error('AI_DISABLED'));
      const denied = await send(endpoint('/jobs'), input);
      expect(denied.status).toBe(503);
      expect(await denied.json()).toMatchObject({
        ok: false,
        status: 'rejected',
        retryable: false,
        code: 'AI_DISABLED',
        commandId: input.commandId,
      });
      fault.mockRestore();
      const sessions = app.get(SessionService),
        transaction = sessions.transaction.bind(
          sessions,
        ) as typeof sessions.transaction;
      const original = service.enqueue.bind(service) as typeof service.enqueue;
      const unknown = jest
        .spyOn(service, 'enqueue')
        .mockImplementationOnce((...args) => {
          const failed = jest
            .spyOn(sessions, 'transaction')
            .mockImplementationOnce(async (operation) => {
              await transaction(operation);
              throw Object.assign(new Error('lost commit confirmation'), {
                commitUnknown: true,
              });
            });
          return original(...args).finally(() => failed.mockRestore());
        });
      const response = await send(endpoint('/jobs'), input);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        ok: false,
        status: 'unknown',
        retryable: true,
        code: 'COMMIT_UNKNOWN',
      });
      unknown.mockRestore();
      const recovery = await fetch(endpoint(`/commands/${input.commandId}`), {
        headers: headers(),
      });
      expect(recovery.status).toBe(200);
      expect(await recovery.json()).toMatchObject({ ok: true, replayed: true });
      expect(await (await send(endpoint('/jobs'), input)).json()).toMatchObject(
        { ok: true, replayed: true },
      );
      expect(
        (await f.observer.query('SELECT id FROM ai_summary_jobs')).rowCount,
      ).toBe(1);
    });
    it('keeps quota metadata in details, pending cancel409, and guards repository reopen/deletion', async () => {
      const first = (await (
        await send(endpoint('/jobs'), await intent())
      ).json()) as Accepted;
      const worker = new AiSummaryWorker(service, {
        preflight: () => Promise.resolve(),
        execute: () =>
          Promise.resolve({ kind: 'success', text: 'local fixture' }),
      });
      const prepared = await worker.prepare(),
        permit = await worker.intent(prepared!);
      expect(permit).not.toBeNull();
      const pending = await send(
        endpoint(`/jobs/${first.receipt.jobId}/cancel`),
        commandIntent(),
      );
      expect(pending.status).toBe(409);
      expect(await pending.json()).toMatchObject({
        status: 'rejected',
        code: 'AI_ALREADY_STARTED',
      });
      const reopen = await send(
        `${base}${prefix}/api/boards/${board.id}/reopen`,
        commandIntent(),
      );
      expect(reopen.status).toBe(409);
      expect(await reopen.json()).toMatchObject({
        code: 'AI_GENERATION_ACTIVE',
      });
      await worker.finish(permit!, {
        kind: 'permanent',
        code: 'AI_GENERATION_FAILED',
      });
      const second = await nonemptyAiBoard(f, owner, 'closed');
      const quota = await send(
        `${base}${prefix}/api/boards/${second.id}/ai-summary/preview`,
        commandIntent(),
      );
      expect(quota.status).toBe(429);
      expect(await quota.json()).toMatchObject({
        code: 'AI_DAILY_QUOTA_EXCEEDED',
        details: { timeZone: 'UTC' },
      });
      const deleted = await send(
        `${base}${prefix}/api/boards/${board.id}`,
        commandIntent(),
        owner,
        'DELETE',
      );
      expect(deleted.status).toBe(200);
      expect(
        (
          await f.observer.query(
            'SELECT state,job_id FROM ai_summary_daily_quota',
          )
        ).rows,
      ).toEqual([{ state: 'consumed', job_id: first.receipt.jobId }]);
      expect(
        (
          await f.observer.query(
            'SELECT trashed_at IS NOT NULL AS trashed FROM boards WHERE id=$1',
            [board.id],
          )
        ).rows,
      ).toEqual([{ trashed: true }]);
      expect(
        (
          await f.observer.query('SELECT id FROM ai_summary_jobs WHERE id=$1', [
            first.receipt.jobId,
          ])
        ).rows,
      ).toEqual([{ id: first.receipt.jobId }]);
    });
    it('keeps profile CAS separate from session identity and rejects client-selected quota/proxy fields', async () => {
      const url = `${base}${prefix}/api/preferences/ai-summary`;
      const request = {
        expectedRevision: '0',
        route: {
          provider: 'openai-compatible',
          model: 'personal',
          baseUrl: 'https://llm.example.invalid/v1',
          authMode: 'none',
        },
        transportMode: 'direct',
        apiKey: { operation: 'keep' },
      };
      const saved = await send(url, request, owner, 'PUT');
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ revision: '1' });
      const conflict = await send(url, request, owner, 'PUT');
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({
        code: 'AI_PROFILE_VERSION_CONFLICT',
      });
      const bad = await send(
        url,
        { ...request, expectedRevision: '1', proxy: { host: 'forbidden' } },
        owner,
        'PUT',
      );
      expect(bad.status).toBe(400);
      const gen = await send(endpoint('/jobs'), {
        ...(await intent()),
        quotaPolicy: 'dev_bypass',
      });
      expect(gen.status).toBe(400);
      expect(
        (await f.observer.query('SELECT id FROM ai_summary_jobs')).rowCount,
      ).toBe(0);
    });
  });
});
