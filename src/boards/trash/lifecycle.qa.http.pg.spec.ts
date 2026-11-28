import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { io, type Socket } from 'socket.io-client';
import { AppModule } from '../../app.module';
import { configureApplication } from '../../bootstrap';
import { DbService } from '../../db/db.service';
import type { AuthUserExtended } from '../../auth/auth.context';
import { SessionService } from '../../auth/session.service';
import { BoardsGateway } from '../boards.gateway';
import { BoardCoordinator } from '../board-coordinator';
import { BoardTrashRepository } from './board-trash.repository';
import { captureContext } from '../../ai-summary/context';
import { AiSummaryService } from '../../ai-summary/service';
import { AiSummaryWorker } from '../../ai-summary/worker-engine';
import type { SummaryExecutor, JobRow } from '../../ai-summary/types';
import * as developmentFlags from '../../development/flags';
import type { SeriesService } from '../series/service';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../../test/r3-fixture';
import { registeredToken, registerPrincipal } from '../../../test/auth-fixture';
import { testConfig, syntheticAiSummary } from '../../../test/config-fixture';
import { gatewayInternals } from '../../../test/test-types';

type Refs = { boardId?: string; cardId?: string };
type Reply = {
  ok: boolean;
  code?: string;
  status?: string;
  message?: string;
  boardId?: string;
  replayed?: boolean;
  lifecycleGeneration?: string;
  lifecycle?: { state: string; generation: string; revision: string };
  result?: { refs: Refs; resourceGone?: boolean };
  edit?: { editId: string; expiresAt: number };
};
type TrashRow = {
  id: string;
  name: string;
  phase: string;
  revision: string;
  lifecycleGeneration: string;
  canRestore: boolean;
};
type View = {
  lifecycleGeneration: string;
  board: {
    id?: string;
    name: string;
    phase?: string;
    lifecycleGeneration: string;
  };
  needsAccess?: boolean;
};
type Snapshot = {
  board: { lifecycleGeneration: string };
  epoch: string;
  revision: number;
  subscriptionId: string;
  ownEdit: unknown;
  edits: unknown[];
};
type Frame = { changes?: { event: string; payload: unknown }[] };

r3Describe('Independent trash C2 native HTTP and Socket.IO lifecycle', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>;
  let app: NestExpressApplication, base: string;
  const sockets: Socket[] = [];
  beforeAll(async () => {
    f = await r3Fixture();
    const config = testConfig({ ai: { summary: syntheticAiSummary() } });
    const module = await Test.createTestingModule({
      imports: [AppModule.register(config)],
    })
      .overrideProvider('PG_POOL')
      .useValue(f.pool)
      .overrideProvider(DbService)
      .useValue({ ready: () => Promise.resolve(true) })
      .compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    configureApplication(app, config);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 30000);
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    if (app) {
      const gateway = app.get(BoardsGateway);
      gateway.server.disconnectSockets(true);
      for (const present of gatewayInternals(gateway).boardClients.values())
        if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
      await app.close();
    }
    await f?.close();
  });

  function headers(actor: AuthUserExtended) {
    return {
      Origin: 'http://localhost:3000',
      Cookie: `token=${registeredToken(actor)}`,
      'X-Session-Id': actor.session!.id,
      'Content-Type': 'application/json',
    };
  }
  async function request<T>(
    path: string,
    actor: AuthUserExtended,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
    override?: Record<string, string>,
  ) {
    const response = await fetch(base + path, {
      method,
      headers: override ?? headers(actor),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { response, body: (await response.json()) as T };
  }
  async function list(actor: AuthUserExtended) {
    const result = await request<{
      items: TrashRow[];
      pagination: { total: number; pages: number; page: number };
    }>('/api/boards/trash?page=1', actor);
    expect(result.response.status).toBe(200);
    return result.body;
  }
  async function trash(id: string, actor: AuthUserExtended) {
    const confirmation = await request<{
      commitRevision: string;
      actionItemsTotal: number;
      lifecycleGeneration: string;
    }>(`/api/boards/${id}/delete-confirmation`, actor);
    expect(confirmation.response.status).toBe(200);
    const body = {
      ...commandIntent(),
      expectedRevision: confirmation.body.commitRevision,
      confirmedActionItemsTotal: confirmation.body.actionItemsTotal,
      expectedLifecycleGeneration: confirmation.body.lifecycleGeneration,
    };
    const result = await request<Reply>(
      `/api/boards/${id}`,
      actor,
      body,
      'DELETE',
    );
    expect(result.response.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      message: 'BOARD_DELETED',
      boardId: id,
      lifecycle: { state: 'trashed' },
    });
    return result.body;
  }
  async function restore(id: string, actor: AuthUserExtended) {
    const row = (await list(actor)).items.find((item) => item.id === id);
    if (!row) throw new Error('Expected owner trash row');
    const body = {
      ...commandIntent(),
      expectedRevision: row.revision,
      expectedLifecycleGeneration: row.lifecycleGeneration,
      confirmed: true,
    };
    const result = await request<Reply>(
      `/api/boards/${id}/restore`,
      actor,
      body,
    );
    expect(result.response.status).toBe(200);
    expect(result.body).toMatchObject({
      ok: true,
      message: 'BOARD_RESTORED',
      lifecycle: { state: 'active' },
    });
    return { body, result: result.body };
  }
  async function boardRow(id: string) {
    return (
      await f.pool.query<{ row: unknown }>(
        'SELECT to_jsonb(b) AS row FROM boards b WHERE id=$1',
        [id],
      )
    ).rows[0]?.row;
  }
  function once<T>(socket: Socket, event: string): Promise<T> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Missing native event ${event}`)),
        5000,
      );
      socket.once(event, (value: T) => {
        clearTimeout(timeout);
        resolve(value);
      });
    });
  }
  async function connect(actor: AuthUserExtended) {
    const socket = io(base, {
      autoConnect: false,
      forceNew: true,
      transports: ['websocket'],
      reconnection: false,
      auth: { sessionId: actor.session!.id },
      extraHeaders: headers(actor),
    });
    sockets.push(socket);
    const connected = new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    socket.connect();
    await connected;
    return socket;
  }
  async function join(socket: Socket, id: string, generation: string) {
    const binding = {
      boardId: id,
      joinRequestId: randomUUID(),
      requestId: randomUUID(),
      admissionId: randomUUID(),
      admissionMode: 'enter',
      boardProtocol: 'anonymous-v3',
      expectedLifecycleGeneration: generation,
    };
    const state = once<Snapshot>(socket, 'board:state');
    void state.catch(() => {});
    const ack = (await socket
      .timeout(5000)
      .emitWithAck('board:join', binding)) as Reply;
    expect(ack).toMatchObject({ ok: true, lifecycleGeneration: generation });
    const snapshot = await state;
    expect(snapshot.board.lifecycleGeneration).toBe(generation);
    return { binding, snapshot };
  }
  async function ws(
    socket: Socket,
    event: string,
    binding: { boardId: string; joinRequestId: string },
    generation: string,
    fields: Record<string, unknown> = {},
  ) {
    const payload = {
      boardId: binding.boardId,
      joinRequestId: binding.joinRequestId,
      ...commandIntent(),
      expectedLifecycleGeneration: generation,
      ...fields,
    };
    const response: unknown = await socket
      .timeout(5000)
      .emitWithAck(event, payload);
    return response as Reply;
  }

  async function continuation(id: string, actor: AuthUserExtended) {
    const value = await request<Awaited<ReturnType<SeriesService['context']>>>(
      `/api/boards/${id}/continuation`,
      actor,
    );
    expect(value.response.status).toBe(200);
    return value.body;
  }
  function childInput(context: Awaited<ReturnType<SeriesService['context']>>) {
    return {
      ...commandIntent(),
      expectedLifecycleGeneration: context.lifecycleGeneration,
      expectedContinuationVersion: context.continuation.version,
      ...(context.series
        ? {}
        : { seriesName: 'Synthetic QA canonical series' }),
      board: {
        name: 'Synthetic QA next board',
        access: { mode: 'public' },
        columns: [
          { name: 'Good', color: 'mint' },
          { name: 'Improve', color: 'violet' },
        ],
      },
    };
  }
  async function child(id: string, actor: AuthUserExtended) {
    const result = await request<
      Awaited<ReturnType<SeriesService['continue']>>
    >(
      `/api/boards/${id}/continue`,
      actor,
      childInput(await continuation(id, actor)),
    );
    expect(result.response.status).toBe(201);
    expect(result.body.ok).toBe(true);
    const next = result.body.result.refs.boardId;
    if (!next) throw new Error('Missing permitted continuation reference');
    return next;
  }

  it.each(['queued', 'prepared', 'intent'] as const)(
    'stops %s AI through native trash and never resumes or publishes a late result after restore',
    async (stage) => {
      // The established local development quota bypass is a product setting;
      // this isolated policy fixture deliberately exercises the real daily ledger.
      jest.replaceProperty(
        developmentFlags,
        'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA',
        false,
      );
      const owner = await f.user('google'),
        made = await f.board(owner, 'closed');
      const card = await f.cards.createCard(
        owner,
        made.columns[0],
        'Synthetic AI source',
      );
      expect(card.id).toBeTruthy();
      const ai = app.get<AiSummaryService>(AiSummaryService);
      const intent = { ...commandIntent(), expectedLifecycleGeneration: '0' };
      const preview = await request<
        Awaited<ReturnType<AiSummaryService['preview']>>
      >(`/api/boards/${made.id}/ai-summary/preview`, owner, intent);
      expect(preview.response.status).toBe(200);
      const accepted = await request<
        Awaited<ReturnType<AiSummaryService['enqueue']>>
      >(`/api/boards/${made.id}/ai-summary/jobs`, owner, {
        ...intent,
        previewToken: preview.body.previewToken,
        confirmed: true,
      });
      expect(accepted.response.status).toBe(202);
      let sends = 0;
      const executor: SummaryExecutor = {
        preflight: () => Promise.resolve(),
        execute: () => {
          sends++;
          return Promise.resolve({
            kind: 'success',
            text: 'Synthetic late result',
          });
        },
      };
      const worker = new AiSummaryWorker(ai, executor);
      const prepared = stage === 'queued' ? null : await worker.prepare();
      if (stage !== 'queued')
        expect(prepared?.job.id).toBe(accepted.body.receipt.jobId);
      const permit = stage === 'intent' ? await worker.intent(prepared!) : null;
      if (stage === 'intent') expect(permit).not.toBeNull();
      const frozenDelete = await request<Reply>(
        `/api/boards/${made.id}/ai-summary/result/delete`,
        owner,
        {
          ...commandIntent(),
          expectedLifecycleGeneration: '0',
          generationId: randomUUID(),
          confirmed: true,
        },
      );
      expect(frozenDelete.response.status).toBe(409);
      expect(frozenDelete.body.code).toBe('AI_GENERATION_ACTIVE');
      const quota = async () =>
        (
          await f.pool.query<{ state: string }>(
            'SELECT state FROM ai_summary_daily_quota WHERE user_id=$1',
            [owner.sub],
          )
        ).rows[0]?.state;
      expect(await quota()).toBe(stage === 'intent' ? 'consumed' : 'reserved');
      await trash(made.id, owner);
      const job = async () =>
        (
          await f.pool.query<JobRow>(
            'SELECT * FROM ai_summary_jobs WHERE id=$1',
            [accepted.body.receipt.jobId],
          )
        ).rows[0];
      expect(await job()).toMatchObject({
        state: 'stopped',
        outcome_code: 'AI_DELETED',
      });
      expect((await job()).terminal_at).not.toBeNull();
      expect(await quota()).toBe(stage === 'intent' ? 'consumed' : 'released');
      if (prepared && !permit) expect(await worker.intent(prepared)).toBeNull();
      if (permit)
        expect(
          await worker.finish(permit, {
            kind: 'success',
            text: 'Synthetic late result',
          }),
        ).toBe(false);
      await restore(made.id, owner);
      if (permit)
        expect(
          await worker.finish(permit, {
            kind: 'success',
            text: 'Synthetic late result after same UUID restore',
          }),
        ).toBe(false);
      expect(await worker.runOne()).toBe(false);
      expect(sends).toBe(0);
      expect((await job()).state).toBe('stopped');
      expect(await quota()).toBe(stage === 'intent' ? 'consumed' : 'released');
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM board_ai_summaries WHERE board_id=$1',
            [made.id],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM board_timer WHERE board_id=$1 AND (is_running OR started_at IS NOT NULL)',
            [made.id],
          )
        ).rowCount,
      ).toBe(0);
    },
  );

  it('rejects a genuinely in-flight synthetic executor response after trash and restoration', async () => {
    jest.replaceProperty(
      developmentFlags,
      'DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA',
      false,
    );
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    await f.cards.createCard(
      owner,
      made.columns[0],
      'Synthetic in-flight source',
    );
    const ai = app.get<AiSummaryService>(AiSummaryService),
      input = { ...commandIntent(), expectedLifecycleGeneration: '0' };
    const preview = await ai.preview(owner, made.id, input);
    const accepted = await ai.enqueue(owner, made.id, {
      ...input,
      previewToken: preview.previewToken,
      confirmed: true,
    });
    const entered = gate(),
      finish = gate();
    let sends = 0;
    const executor: SummaryExecutor = {
      preflight: () => Promise.resolve(),
      execute: async () => {
        sends++;
        entered.release();
        await finish.wait;
        return {
          kind: 'success',
          text: 'Synthetic provider response after restore',
        };
      },
    };
    const worker = new AiSummaryWorker(ai, executor),
      pending = worker.runOne();
    try {
      await entered.wait;
      expect(sends).toBe(1);
      await trash(made.id, owner);
      await restore(made.id, owner);
      finish.release();
      await pending;
      expect(await worker.runOne()).toBe(false);
      expect(sends).toBe(1);
      const job = (
        await f.pool.query<JobRow>(
          'SELECT * FROM ai_summary_jobs WHERE id=$1',
          [accepted.receipt.jobId],
        )
      ).rows[0];
      expect(job).toMatchObject({
        state: 'stopped',
        outcome_code: 'AI_DELETED',
      });
      expect(
        (
          await f.pool.query<{ state: string }>(
            'SELECT state FROM ai_summary_daily_quota WHERE user_id=$1',
            [owner.sub],
          )
        ).rows[0].state,
      ).toBe('consumed');
      expect(
        (
          await f.pool.query(
            'SELECT 1 FROM board_ai_summaries WHERE board_id=$1',
            [made.id],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      finish.release();
      await pending;
    }
  });

  it('retains the presentation target lock on native trash and permits deletion only after explicit stop', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'discussion');
    await f.timers.start(made.id, 10);
    const card = await f.cards.createCard(
      owner,
      made.columns[0],
      'Synthetic presentation target',
    );
    const socket = await connect(owner),
      { binding } = await join(socket, made.id, '0');
    const coordinator = app.get<BoardCoordinator>(BoardCoordinator);
    const start = await ws(socket, 'presentation:start', binding, '0', {
      epoch: coordinator.epoch,
      expectedVersion: coordinator.presentation.read(made.id).version,
      targetCardId: card.id,
    });
    expect(start).toMatchObject({ ok: true });
    const before = await boardRow(made.id);
    const denied = await request<Reply>(
      `/api/boards/${made.id}`,
      owner,
      { ...commandIntent(), expectedLifecycleGeneration: '0' },
      'DELETE',
    );
    expect(denied.response.status).toBe(409);
    expect(denied.body.code).toBe('PRESENTATION_TARGET_LOCKED');
    expect(await boardRow(made.id)).toEqual(before);
    const current = coordinator.presentation.read(made.id);
    const stop = await ws(socket, 'presentation:stop', binding, '0', {
      epoch: coordinator.epoch,
      sessionId: current.sessionId,
      expectedTargetGeneration: current.targetGeneration,
    });
    expect(stop.ok).toBe(true);
    expect((await trash(made.id, owner)).lifecycle?.state).toBe('trashed');
    await restore(made.id, owner);
    expect(
      (
        await f.pool.query<{ is_running: boolean; started_at: unknown }>(
          'SELECT is_running,started_at FROM board_timer WHERE board_id=$1',
          [made.id],
        )
      ).rows[0],
    ).toMatchObject({ is_running: false, started_at: null });
  });

  it('keeps canonical A→Btrash→C, source generations and current ACL when restoring the middle board', async () => {
    const owner = await f.user('google'),
      leader = await f.user('google');
    const a = await f.board(owner, 'closed'),
      b = await child(a.id, owner);
    await f.pool.query(
      "UPDATE boards SET phase='closed',password_hash='synthetic-private' WHERE id=$1",
      [b],
    );
    // A new moderator on visible A has never been qualified on private B.
    await f.boards.roleSet(a.id, leader.sub, 'moderator', 'public');
    const ta = randomUUID(),
      tb = randomUUID();
    await f.pool.query(
      "INSERT INTO action_items(id,source_board_id,title) VALUES($1,$2,'Synthetic A task'),($3,$4,'Synthetic B task')",
      [ta, a.id, tb, b],
    );
    await trash(b, owner);
    expect(JSON.stringify(await continuation(a.id, leader))).not.toContain(b);
    const c = await child(a.id, leader);
    expect(
      (
        await f.pool.query<{ previous_node_id: string }>(
          'SELECT previous_node_id FROM retro_series_nodes WHERE id=$1',
          [c],
        )
      ).rows[0].previous_node_id,
    ).toBe(b);
    expect(
      (
        await f.pool.query<{ role: string }>(
          'SELECT role FROM board_members WHERE board_id=$1 AND user_id=$2',
          [c, leader.sub],
        )
      ).rows[0]?.role,
    ).toBe('moderator');
    const inherited = async (actor: AuthUserExtended) => {
      const response = await request<
        Awaited<ReturnType<SeriesService['inherited']>>
      >(`/api/boards/${c}/series/action-items`, actor);
      expect(response.response.status).toBe(200);
      return response.body;
    };
    expect((await inherited(owner)).items.map((item) => item.id)).toEqual([ta]);
    expect(JSON.stringify(await inherited(leader))).not.toContain(tb);
    expect(
      (await continuation(a.id, owner)).continuation.existingBoard?.id,
    ).toBe(c);
    await restore(b, owner);
    expect(
      (await continuation(a.id, owner)).continuation.existingBoard?.id,
    ).toBe(b);
    expect((await continuation(b, owner)).continuation.existingBoard?.id).toBe(
      c,
    );
    const visible = await inherited(owner);
    expect(new Set(visible.items.map((item) => item.id))).toEqual(
      new Set([ta, tb]),
    );
    expect(
      visible.items.find((item) => item.id === tb)?.board.lifecycleGeneration,
    ).toBe('2');
    expect(JSON.stringify(await inherited(leader))).not.toContain(tb);
    expect(
      (await request<View>(`/api/boards/${b}/view`, leader)).body.needsAccess,
    ).toBe(true);
    expect(
      (
        await f.pool.query(
          'SELECT 1 FROM board_members WHERE board_id=$1 AND user_id=$2',
          [b, leader.sub],
        )
      ).rowCount,
    ).toBe(0);
    const status = (generation: string) =>
      request<Reply>(`/api/boards/${b}/action-items/${tb}/status`, owner, {
        ...commandIntent(),
        expectedLifecycleGeneration: generation,
        expectedVersion: '1',
        status: 'done',
      });
    const wrongAnchor = await status('0');
    expect(wrongAnchor.response.status).toBe(409);
    expect(wrongAnchor.body.code).toBe('BOARD_LIFECYCLE_STALE');
    const allowed = await status('2');
    expect(allowed.response.status).toBe(201);
    expect(allowed.body.ok).toBe(true);
    expect(
      (
        await f.pool.query<{ status: string }>(
          'SELECT status FROM action_items WHERE id=$1',
          [tb],
        )
      ).rows[0].status,
    ).toBe('done');
  });

  it.each([
    ['purge', 'continue-first'],
    ['purge', 'lifecycle-first'],
    ['restore', 'continue-first'],
    ['restore', 'lifecycle-first'],
  ] as const)(
    'serializes continue versus %s (%s) across visible A and hidden tail B without a board/series deadlock',
    async (operation, order) => {
      const owner = await f.user('google'),
        a = await f.board(owner, 'closed'),
        b = await child(a.id, owner);
      await trash(b, owner);
      const input = childInput(await continuation(a.id, owner)),
        row = (await list(owner)).items.find((item) => item.id === b)!;
      const purgeInput = {
        ...commandIntent(),
        expectedLifecycleGeneration: row.lifecycleGeneration,
        expectedRevision: row.revision,
        confirmed: true,
      };
      const blocker = await f.pool.connect();
      let queuedContinue: ReturnType<typeof request<Reply>> | undefined,
        queuedPurge: ReturnType<typeof request<Reply>> | undefined;
      try {
        await blocker.query('BEGIN');
        const series = (
          await blocker.query<{ series_id: string }>(
            'SELECT series_id FROM boards WHERE id=$1',
            [a.id],
          )
        ).rows[0].series_id;
        const pid = (
          await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        ).rows[0].pid;
        await blocker.query(
          'SELECT id FROM retro_series WHERE id=$1 FOR UPDATE',
          [series],
        );
        const waits = async (count: number) => {
          const until = Date.now() + 1400;
          while (true) {
            const seen = await f.observer.query<{ n: number }>(
              'SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)) OR EXISTS(SELECT 1 FROM pg_stat_activity first WHERE $1=ANY(pg_blocking_pids(first.pid)) AND first.pid=ANY(pg_blocking_pids(pg_stat_activity.pid)))',
              [pid],
            );
            if (seen.rows[0].n >= count) break;
            if (Date.now() > until)
              throw new Error('Missing actual PostgreSQL series-lock wait');
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        };
        const startContinue = () =>
          request<Reply>(`/api/boards/${a.id}/continue`, owner, input);
        const startPurge = () =>
          operation === 'purge'
            ? request<Reply>(
                `/api/boards/trash/${b}`,
                owner,
                purgeInput,
                'DELETE',
              )
            : request<Reply>(`/api/boards/${b}/restore`, owner, purgeInput);
        if (order === 'continue-first') queuedContinue = startContinue();
        else queuedPurge = startPurge();
        await waits(1);
        if (order === 'continue-first') queuedPurge = startPurge();
        else queuedContinue = startContinue();
        await waits(2);
        await blocker.query('COMMIT');
        const [continued, purged] = await Promise.all([
          queuedContinue!,
          queuedPurge!,
        ]);
        expect(purged.response.status).toBe(200);
        expect(purged.body.lifecycle?.state).toBe(
          operation === 'purge' ? 'purged' : 'active',
        );
        if (continued.response.status === 409) {
          expect(order).toBe('lifecycle-first');
          expect(continued.body.code).toBe('SERIES_CONTINUATION_STALE');
        } else expect(continued.response.status).toBe(201);
        if (operation === 'restore' && order === 'lifecycle-first') {
          expect(continued.response.status).toBe(409);
          expect(
            (await continuation(a.id, owner)).continuation.existingBoard?.id,
          ).toBe(b);
          expect(
            (
              await f.pool.query<{ n: number }>(
                'SELECT count(*)::int AS n FROM retro_series_nodes WHERE series_id=$1',
                [series],
              )
            ).rows[0].n,
          ).toBe(2);
          return;
        }
        const c =
          continued.response.status === 201
            ? continued.body.result?.refs.boardId
            : await child(a.id, owner);
        expect(c).toBeDefined();
        expect(
          (
            await f.pool.query<{ previous_node_id: string }>(
              'SELECT previous_node_id FROM retro_series_nodes WHERE id=$1',
              [c],
            )
          ).rows[0].previous_node_id,
        ).toBe(b);
        expect(
          (await f.pool.query('SELECT 1 FROM boards WHERE id=$1', [b]))
            .rowCount,
        ).toBe(operation === 'purge' ? 0 : 1);
        expect(
          (await continuation(a.id, owner)).continuation.existingBoard?.id,
        ).toBe(operation === 'purge' ? c : b);
        if (operation === 'restore')
          expect(
            (await continuation(b, owner)).continuation.existingBoard?.id,
          ).toBe(c);
      } finally {
        await blocker.query('ROLLBACK');
        blocker.release();
        await Promise.allSettled([
          queuedContinue ?? Promise.resolve(),
          queuedPurge ?? Promise.resolve(),
        ]);
      }
    },
  );

  it('enforces owner/guest visibility and confirmations, preserving the existing DELETE envelope', async () => {
    const owner = await f.user('google'),
      moderator = await f.user('google'),
      stranger = await f.user('google'),
      guest = await f.user('guest');
    const made = await f.board(owner, 'closed');
    await f.boards.roleSet(made.id, moderator.sub, 'moderator', 'public');
    const view = await request<View>(`/api/boards/${made.id}/view`, owner);
    expect(view.response.status).toBe(200);
    expect(view.body.lifecycleGeneration).toBe('0');
    expect(view.body.board.lifecycleGeneration).toBe('0');
    const original = await boardRow(made.id);
    const deniedDelete = await request<Reply>(
      `/api/boards/${made.id}`,
      moderator,
      { ...commandIntent(), expectedLifecycleGeneration: '0' },
      'DELETE',
    );
    expect(deniedDelete.response.status).toBe(403);
    const deleted = await trash(made.id, owner);
    expect(deleted.lifecycleGeneration).toBe('1');
    expect(deleted.result?.refs.boardId).toBe(made.id);
    expect((await list(owner)).items.map((item) => item.id)).toEqual([made.id]);
    expect((await list(moderator)).pagination.total).toBe(0);
    expect((await list(stranger)).pagination.total).toBe(0);
    expect(
      (await request<Reply>('/api/boards/trash', guest)).response.status,
    ).toBe(403);
    const row = (await list(owner)).items[0];
    const body = {
      ...commandIntent(),
      expectedRevision: row.revision,
      expectedLifecycleGeneration: row.lifecycleGeneration,
      confirmed: true,
    };
    expect(
      (
        await request<Reply>(`/api/boards/${made.id}/restore`, owner, {
          ...body,
          confirmed: false,
        })
      ).response.status,
    ).toBe(400);
    expect(
      (await request<Reply>(`/api/boards/${made.id}/restore`, moderator, body))
        .response.status,
    ).toBe(404);
    const restored = await request<Reply>(
      `/api/boards/${made.id}/restore`,
      owner,
      body,
    );
    expect(restored.response.status).toBe(200);
    expect(restored.body.lifecycleGeneration).toBe('2');
    expect(
      (await request<Reply>(`/api/boards/${made.id}/restore`, owner, body)).body
        .replayed,
    ).toBe(true);
    const current = (await boardRow(made.id)) as Record<string, unknown>;
    const prior = original as Record<string, unknown>;
    for (const key of [
      'id',
      'created_at',
      'name',
      'phase',
      'password_hash',
      'anonymous',
    ])
      expect(current[key]).toEqual(prior[key]);
    await trash(made.id, owner);
    const staleReplay = await request<Reply>(
      `/api/boards/${made.id}/restore`,
      owner,
      body,
    );
    expect(staleReplay.response.status).toBe(409);
    expect(staleReplay.body.result?.refs).toBeUndefined();
    const last = (await list(owner)).items[0];
    const purge = {
      ...commandIntent(),
      expectedRevision: last.revision,
      expectedLifecycleGeneration: last.lifecycleGeneration,
      confirmed: true,
    };
    expect(
      (
        await request<Reply>(
          `/api/boards/trash/${made.id}`,
          owner,
          { ...purge, confirmed: false },
          'DELETE',
        )
      ).response.status,
    ).toBe(400);
    expect(
      (
        await request<Reply>(
          `/api/boards/trash/${made.id}`,
          stranger,
          purge,
          'DELETE',
        )
      ).response.status,
    ).toBe(404);
    const gone = await request<Reply>(
      `/api/boards/trash/${made.id}`,
      owner,
      purge,
      'DELETE',
    );
    expect(gone.response.status).toBe(200);
    expect(gone.body).toMatchObject({
      ok: true,
      message: 'BOARD_PURGED',
      result: { refs: {}, resourceGone: true },
    });
    expect(await boardRow(made.id)).toBeUndefined();
  });

  it('rejects an unseen old HTTP intent, ordinary old receipt and missing generation after the same UUID is restored', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    const unseen = { ...commandIntent(), expectedLifecycleGeneration: '0' };
    const delivered = { ...commandIntent(), expectedLifecycleGeneration: '0' };
    expect(
      (await request<Reply>(`/api/boards/${made.id}/reopen`, owner, delivered))
        .response.status,
    ).toBe(201);
    expect(
      (
        await request<Reply>(`/api/boards/${made.id}/close`, owner, {
          ...commandIntent(),
          expectedLifecycleGeneration: '0',
        })
      ).response.status,
    ).toBe(201);
    await trash(made.id, owner);
    await restore(made.id, owner);
    const before = await boardRow(made.id);
    for (const body of [unseen, delivered, commandIntent()]) {
      const rejected = await request<Reply>(
        `/api/boards/${made.id}/reopen`,
        owner,
        body,
      );
      expect(rejected.response.status).toBe(409);
      expect(rejected.body.code).toBe('BOARD_LIFECYCLE_STALE');
      expect(rejected.body.result?.refs).toBeUndefined();
    }
    expect(await boardRow(made.id)).toEqual(before);
    const allowed = await request<Reply>(
      `/api/boards/${made.id}/reopen`,
      owner,
      { ...commandIntent(), expectedLifecycleGeneration: '2' },
    );
    expect(allowed.response.status).toBe(201);
    expect(
      (await request<View>(`/api/boards/${made.id}/view`, owner)).body
        .lifecycleGeneration,
    ).toBe('2');
    expect(
      (
        await f.pool.query<{ phase: string }>(
          'SELECT phase FROM boards WHERE id=$1',
          [made.id],
        )
      ).rows[0].phase,
    ).toBe('created');
  });

  it('does not revive a global create receipt or expose its result refs across trash, restore and purge', async () => {
    const owner = await f.user('google');
    const body = {
      ...commandIntent(),
      board_name: 'Synthetic QA global create',
      columns: ['0', '1'],
      column_names: ['Good', 'Improve'],
    };
    const created = await request<{ boardId: string }>(
      '/api/boards',
      owner,
      body,
    );
    expect(created.response.status).toBe(201);
    const id = created.body.boardId;
    expect(typeof id).toBe('string');
    await trash(id, owner);
    for (const state of ['trashed', 'restored', 'purged']) {
      if (state === 'restored') await restore(id, owner);
      if (state === 'purged') {
        await trash(id, owner);
        const row = (await list(owner)).items.find((item) => item.id === id)!;
        await request<Reply>(
          `/api/boards/trash/${id}`,
          owner,
          {
            ...commandIntent(),
            expectedRevision: row.revision,
            expectedLifecycleGeneration: row.lifecycleGeneration,
            confirmed: true,
          },
          'DELETE',
        );
      }
      const count = (
        await f.pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM boards',
        )
      ).rows[0].count;
      const replay = await request<Reply>('/api/boards', owner, body);
      expect(replay.body).toMatchObject({
        replayed: true,
        result: { resourceGone: true, refs: {} },
      });
      expect(replay.body.boardId).toBeUndefined();
      expect(JSON.stringify(replay.body)).not.toContain(id);
      expect(
        (
          await f.pool.query<{ count: string }>(
            'SELECT count(*)::text AS count FROM boards',
          )
        ).rows[0].count,
      ).toBe(count);
    }
  });

  it('hides tasks, summaries, search counts, direct reads and exports while preserving allowed reads after restore', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    const marker = 'QAPrivateRetainedContent';
    await f.pool.query('UPDATE boards SET name=$2 WHERE id=$1', [
      made.id,
      marker,
    ]);
    const card = await f.cards.createCard(owner, made.columns[0], marker);
    const task = await f.sessions.read(owner, (db) =>
      f.actionItems.repo.create(
        made.id,
        card.id,
        {
          title: marker,
          description: marker,
          assigneeId: owner.sub,
          dueDate: null,
        },
        db,
      ),
    );
    const db = await f.pool.connect();
    try {
      const context = await captureContext(db, made.id);
      await db.query(
        `INSERT INTO board_ai_summaries(board_id,generation_id,source_digest,digest_version,prompt_version,result_schema_version,text,generated_at,provider,model)
        VALUES($1,$2,$3,'cards-counts-v2','summary-markdown-v4','limited-markdown-v1',$4,clock_timestamp(),'synthetic','synthetic')`,
        [made.id, randomUUID(), context.digest, marker],
      );
    } finally {
      db.release();
    }
    expect(
      (await request<unknown>(`/api/boards/${made.id}/ai-summary`, owner))
        .response.status,
    ).toBe(200);
    await trash(made.id, owner);
    for (const suffix of [
      'view',
      'action-items',
      'action-items/assignee-candidates',
      `action-items/${task.id}`,
      'delete-confirmation',
      'continuation',
      'series/history',
      'series/action-items',
      'ai-summary',
      `ai-summary/commands/${encodeURIComponent(commandIntent().commandId)}`,
      'export/status',
    ]) {
      const result = await request<unknown>(
        `/api/boards/${made.id}/${suffix}`,
        owner,
      );
      expect({ suffix, status: result.response.status }).toEqual({
        suffix,
        status: 404,
      });
      expect(JSON.stringify(result.body)).not.toContain(marker);
    }
    const personal = await request<unknown>(
      `/api/action-items/my/${task.id}`,
      owner,
    );
    expect(personal.response.status).toBe(404);
    for (const path of [
      '/api/boards/my?view=all',
      '/api/boards/my?view=all&aiSummary=any',
      '/api/boards/my?view=all&aiSummary=none',
      '/api/action-items/my?view=sections&tasksFilter=all',
    ]) {
      const result = await request<unknown>(path, owner);
      expect(result.response.status).toBe(200);
      expect(JSON.stringify(result.body)).not.toContain(marker);
      expect(JSON.stringify(result.body)).not.toContain(made.id);
    }
    const exported = await fetch(`${base}/api/boards/${made.id}/export`, {
      method: 'POST',
      headers: headers(owner),
      body: JSON.stringify({
        format: 'markdown',
        includeAuthors: false,
        locale: 'en',
        expectedLifecycleGeneration: '1',
      }),
    });
    expect(exported.status).toBe(404);
    expect(await exported.text()).not.toContain(marker);
    expect(
      (
        await request<Reply>('/api/boards/auth', owner, {
          ...commandIntent(),
          boardId: made.id,
          password: 'synthetic-password',
          expectedLifecycleGeneration: '1',
        })
      ).response.status,
    ).toBe(404);
    await restore(made.id, owner);
    expect(
      (await request<View>(`/api/boards/${made.id}/view`, owner)).body
        .lifecycleGeneration,
    ).toBe('2');
    const taskAgain = await request<{ lifecycleGeneration: string }>(
      `/api/boards/${made.id}/action-items/${task.id}`,
      owner,
    );
    expect(taskAgain.response.status).toBe(200);
    expect(taskAgain.body.lifecycleGeneration).toBe('2');
    expect(
      JSON.stringify(
        (await request<unknown>(`/api/boards/${made.id}/ai-summary`, owner))
          .body,
      ),
    ).toContain(marker);
    const allowedExport = await fetch(`${base}/api/boards/${made.id}/export`, {
      method: 'POST',
      headers: headers(owner),
      body: JSON.stringify({
        format: 'markdown',
        includeAuthors: false,
        locale: 'en',
        expectedLifecycleGeneration: '2',
      }),
    });
    expect(allowedExport.status).toBe(200);
    expect(await allowedExport.text()).toContain(marker);
    expect(
      (
        await f.pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM ai_summary_jobs WHERE board_id=$1',
          [made.id],
        )
      ).rows[0].count,
    ).toBe('0');
  });

  it('checks the current session before restore and allows a fresh session of the same owner', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'closed');
    await trash(made.id, owner);
    const row = (await list(owner)).items[0],
      oldHeaders = headers(owner);
    const body = {
      ...commandIntent(),
      expectedRevision: row.revision,
      expectedLifecycleGeneration: row.lifecycleGeneration,
      confirmed: true,
    };
    const sessions = app.get(SessionService);
    const principal = await sessions.authenticate(registeredToken(owner));
    if (!principal) throw new Error('Expected current owner principal');
    await sessions.revoke(principal.session);
    const rejected = await request<Reply>(
      `/api/boards/${made.id}/restore`,
      owner,
      body,
      'POST',
      oldHeaders,
    );
    expect([401, 409]).toContain(rejected.response.status);
    expect(
      (
        await f.pool.query<{ trashed: boolean }>(
          'SELECT trashed_at IS NOT NULL AS trashed FROM boards WHERE id=$1',
          [made.id],
        )
      ).rows[0].trashed,
    ).toBe(true);
    await registerPrincipal(owner, f.pool, f.sessions);
    expect(
      (
        await request<Reply>(`/api/boards/${made.id}/restore`, owner, {
          ...body,
          ...commandIntent(),
        })
      ).response.status,
    ).toBe(200);
  });

  it('fences two native socket leases and old commands across restore without reviving an old edit ID', async () => {
    const owner = await f.user('google'),
      moderator = await f.user('google'),
      made = await f.board(owner, 'brainstorm');
    await f.boards.roleSet(made.id, moderator.sub, 'moderator', 'public');
    const ownCard = await f.cards.createCard(
      owner,
      made.columns[0],
      'Synthetic own draft',
    );
    const foreignCard = await f.cards.createCard(
      owner,
      made.columns[0],
      'Synthetic foreign draft',
    );
    const first = await connect(owner),
      second = await connect(moderator);
    const one = await join(first, made.id, '0'),
      two = await join(second, made.id, '0');
    const own = await ws(first, 'card:edit:start', one.binding, '0', {
      cardId: ownCard.id,
    });
    const foreign = await ws(second, 'card:edit:start', two.binding, '0', {
      cardId: foreignCard.id,
    });
    expect(own.ok).toBe(true);
    expect(foreign.ok).toBe(true);
    if (!own.edit || !foreign.edit)
      throw new Error('Expected both native edit leases');
    const events: Frame[] = [];
    first.on('board:event', (frame: Frame) => events.push(frame));
    await trash(made.id, owner);
    for (
      let i = 0;
      i < 100 &&
      !events.some((frame) =>
        frame.changes?.some((change) => change.event === 'event:board:delete'),
      );
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      events.some((frame) =>
        frame.changes?.some((change) => change.event === 'event:board:delete'),
      ),
    ).toBe(true);
    expect(
      events
        .flatMap((frame) => frame.changes ?? [])
        .find((change) => change.event === 'event:board:delete')?.payload,
    ).toMatchObject({
      boardId: made.id,
      reason: 'trashed',
      lifecycleGeneration: '1',
    });
    await restore(made.id, owner);
    for (const [socket, binding, cardId, editId] of [
      [first, one.binding, ownCard.id, own.edit.editId],
      [second, two.binding, foreignCard.id, foreign.edit.editId],
    ] as const) {
      if (!socket.connected) continue;
      expect(
        (
          await ws(socket, 'card:edit:heartbeat', binding, '0', {
            cardId,
            editId,
          })
        ).ok,
      ).toBe(false);
      expect(
        (
          await ws(socket, 'card:edit:save', binding, '0', {
            cardId,
            editId,
            text: 'SHOULD_NOT_APPLY',
          })
        ).ok,
      ).toBe(false);
    }
    const fresh = await connect(owner);
    const renewed = await join(fresh, made.id, '2');
    expect(renewed.snapshot.edits).toEqual([]);
    expect(renewed.snapshot.ownEdit).toBeNull();
    expect(
      (
        await ws(fresh, 'card:edit:save', renewed.binding, '2', {
          cardId: ownCard.id,
          editId: own.edit.editId,
          text: 'SHOULD_NOT_APPLY',
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await f.pool.query<{ text: string }>(
          'SELECT text FROM column_cards WHERE id=$1',
          [ownCard.id],
        )
      ).rows[0].text,
    ).toBe('Synthetic own draft');
    const start = await ws(fresh, 'card:edit:start', renewed.binding, '2', {
      cardId: ownCard.id,
    });
    expect(start.ok).toBe(true);
    expect(start.edit?.editId).not.toBe(own.edit.editId);
    if (!start.edit) throw new Error('Expected fresh authorized lease');
    expect(
      (
        await ws(fresh, 'card:edit:save', renewed.binding, '2', {
          cardId: ownCard.id,
          editId: start.edit.editId,
          text: 'Synthetic explicit fresh save',
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await f.pool.query<{ text: string }>(
          'SELECT text FROM column_cards WHERE id=$1',
          [ownCard.id],
        )
      ).rows[0].text,
    ).toBe('Synthetic explicit fresh save');
  });

  it('rolls back a native trash fault without publishing delete or renewing/dropping the existing lease', async () => {
    const owner = await f.user('google'),
      made = await f.board(owner, 'brainstorm');
    const card = await f.cards.createCard(
      owner,
      made.columns[0],
      'Synthetic rollback edit',
    );
    await f.timers.start(made.id, 10);
    const socket = await connect(owner),
      joined = await join(socket, made.id, '0');
    const start = await ws(socket, 'card:edit:start', joined.binding, '0', {
      cardId: card.id,
    });
    if (!start.ok || !start.edit || !socket.id)
      throw new Error('Expected current native lease');
    const edits = app.get(BoardCoordinator).edits;
    const expiry = edits.assertOwner(
      made.id,
      card.id,
      start.edit.editId,
      socket.id,
    ).expiresAt;
    const snapshot = async () =>
      (
        await f.pool.query<{ row: unknown }>(
          `SELECT jsonb_build_object(
      'board',(SELECT to_jsonb(b) FROM boards b WHERE id=$1),
      'timer',(SELECT to_jsonb(t) FROM board_timer t WHERE board_id=$1),
      'card',(SELECT to_jsonb(c) FROM column_cards c WHERE id=$2),
      'receipts',(SELECT count(*) FROM board_command_receipts WHERE board_id=$1)) AS row`,
          [made.id, card.id],
        )
      ).rows[0].row;
    const before = await snapshot();
    const confirmation = await request<{
      commitRevision: string;
      actionItemsTotal: number;
      lifecycleGeneration: string;
    }>(`/api/boards/${made.id}/delete-confirmation`, owner);
    const events: Frame[] = [];
    socket.on('board:event', (frame: Frame) => events.push(frame));
    const repository = app.get<BoardTrashRepository>(BoardTrashRepository),
      original = repository.markTrashed.bind(
        repository,
      ) as BoardTrashRepository['markTrashed'];
    const fail = jest
      .spyOn(repository, 'markTrashed')
      .mockImplementation(async (db, board, actor) => {
        await original(db, board, actor);
        throw new Error('QA_TRASH_FAULT_AFTER_SQL');
      });
    const rejected = await request<Reply>(
      `/api/boards/${made.id}`,
      owner,
      {
        ...commandIntent(),
        expectedRevision: confirmation.body.commitRevision,
        confirmedActionItemsTotal: confirmation.body.actionItemsTotal,
        expectedLifecycleGeneration: '0',
      },
      'DELETE',
    );
    expect(rejected.response.status).toBe(500);
    fail.mockRestore();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(await snapshot()).toEqual(before);
    expect(
      events.some((frame) =>
        frame.changes?.some((change) => change.event === 'event:board:delete'),
      ),
    ).toBe(false);
    expect(
      edits.assertOwner(made.id, card.id, start.edit.editId, socket.id)
        .expiresAt,
    ).toBe(expiry);
    expect(
      (
        await ws(socket, 'card:edit:save', joined.binding, '0', {
          cardId: card.id,
          editId: start.edit.editId,
          text: 'Synthetic permitted continuation after rollback',
        })
      ).ok,
    ).toBe(true);
  });
});
