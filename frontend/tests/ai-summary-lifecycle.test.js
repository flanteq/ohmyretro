import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/lib/session', () => ({
  captureSession: () => ({
    actorId: 'actor',
    sessionId: 'session',
    generation: 0,
  }),
  isSessionCurrent: () => true,
}));
import {
  createAiSummaryResource,
  aiCommandStorage,
  AI_DELETE_OPERATION,
} from '../src/lib/ai-summary';
import { createBoardIntent } from '../src/lib/board-command';
const boardId = '22222222-2222-4222-8222-222222222222';
const summaryId = '44444444-4444-4444-8444-444444444444';
const snapshot = (generation, revision = '1') => ({
  protocol: 'ai-summary-v1',
  boardId,
  revision,
  ...(generation === undefined ? {} : { lifecycleGeneration: generation }),
  status: 'complete',
  activeJob: null,
  savedResult: {
    generationId: summaryId,
    state: 'complete',
    generatedAt: new Date().toISOString(),
    text: 'Saved summary',
  },
  capabilities: {
    canGenerate: true,
    canCancel: false,
    canDeleteResult: true,
    reopenBlocked: false,
  },
});
const memory = () => {
  const values = new Map();
  return {
    getItem: (key) => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
};
describe('AI board lifecycle fencing', () => {
  it('freezes explicit zero through preview and enqueue, including persisted recovery identity', async () => {
    const storage = memory(),
      mutate = vi.fn(async () => ({ status: 'unknown' }));
    const request = vi.fn(async (path, options) =>
      path.endsWith('/preview')
        ? {
            ...options.body,
            protocol: 'ai-summary-v1',
            boardId,
            lifecycleGeneration: '0',
            route: { provider: 'fixture' },
            previewToken: 'synthetic',
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }
        : snapshot('0'),
    );
    const resource = createAiSummaryResource({
      boardId,
      storage,
      request,
      mutate,
    });
    await resource.read();
    await resource.prepare();
    expect(request.mock.calls[1][1].body.expectedLifecycleGeneration).toBe('0');
    await resource.confirm();
    expect(
      mutate.mock.calls[0][1].intent.payload.expectedLifecycleGeneration,
    ).toBe('0');
    expect(
      aiCommandStorage('actor', boardId, storage).read()
        .expectedLifecycleGeneration,
    ).toBe('0');
    resource.dispose();
  });
  it.each(['0', undefined])(
    'rejects the same summary ID when confirmation captured board generation %s before restore',
    async (generation) => {
      const mutate = vi.fn();
      const resource = createAiSummaryResource({
        boardId,
        storage: memory(),
        request: vi.fn(),
        mutate,
      });
      resource.apply(snapshot(generation));
      const captured = resource.lifecycleGeneration;
      resource.apply(snapshot('2', '2'));
      expect(resource.state.data.savedResult.generationId).toBe(summaryId);
      expect(await resource.deleteResult(summaryId, captured)).toBe(false);
      expect(mutate).not.toHaveBeenCalled();
      expect(resource.state.error).toBe('BOARD_LIFECYCLE_STALE');
      resource.dispose();
    },
  );
  it('does not retrofit legacy recovered deletion when a new server publishes generation zero', async () => {
    const storage = memory();
    const original = createBoardIntent('actor', boardId, AI_DELETE_OPERATION, {
      generationId: summaryId,
      confirmed: true,
    });
    aiCommandStorage('actor', boardId, storage).write(original);
    const mutate = vi.fn(async () => ({ status: 'unknown' }));
    const resource = createAiSummaryResource({
      boardId,
      storage,
      request: vi.fn(),
      mutate,
    });
    resource.apply(snapshot('0'));
    await resource.retry();
    expect(mutate.mock.calls[0][1].intent.commandId).toBe(original.commandId);
    expect(mutate.mock.calls[0][1].intent.payload).not.toHaveProperty(
      'expectedLifecycleGeneration',
    );
    resource.dispose();
  });
  it('rejects a late old read after a newer lifecycle projection without republishing old text', async () => {
    let finish;
    const request = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const resource = createAiSummaryResource({
      boardId,
      storage: memory(),
      request,
    });
    resource.apply(snapshot('0'));
    const pending = resource.read();
    resource.apply(snapshot('2', '2'));
    finish(snapshot('0'));
    await pending;
    expect(resource.state.data.lifecycleGeneration).toBe('2');
    expect(resource.apply(snapshot('0', '3'))).toBe(false);
    expect(resource.state.data.lifecycleGeneration).toBe('2');
    resource.dispose();
  });
  it('retires a preview when board generation changes before enqueue confirmation', async () => {
    const mutate = vi.fn();
    const resource = createAiSummaryResource({
      boardId,
      storage: memory(),
      mutate,
      request: vi.fn(async (_path, options) => ({
        ...options.body,
        protocol: 'ai-summary-v1',
        boardId,
        lifecycleGeneration: '0',
        previewToken: 'synthetic',
        route: { provider: 'fixture' },
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      })),
    });
    resource.apply(snapshot('0'));
    await resource.prepare();
    expect(resource.state.preview).toBeTruthy();
    resource.apply(snapshot('2', '2'));
    await resource.confirm();
    expect(mutate).not.toHaveBeenCalled();
    expect(resource.state.preview).toBe(null);
    resource.dispose();
  });
  it('rejects a job ACK from a different board incarnation before publishing its snapshot', async () => {
    const request = vi.fn(async (_path, options) => ({
      ...options.body,
      protocol: 'ai-summary-v1',
      boardId,
      lifecycleGeneration: '0',
      previewToken: 'synthetic',
      route: { provider: 'fixture' },
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }));
    const resource = createAiSummaryResource({
      boardId,
      storage: memory(),
      request,
      mutate: vi.fn(async (_path, options) => ({
        ok: true,
        status: 'applied',
        commandId: options.intent.commandId,
        lifecycleGeneration: '2',
        receipt: { jobId: 'synthetic-job' },
        aiSummary: snapshot('2', '2'),
      })),
    });
    resource.apply(snapshot('0'));
    await resource.prepare();
    await resource.confirm();
    expect(resource.state.error).toBe('BOARD_LIFECYCLE_STALE');
    expect(resource.state.data.lifecycleGeneration).toBe('0');
    resource.dispose();
  });
  it.each([undefined, '0'])(
    'does not recover a persisted old generation %s into a restored board',
    async (generation) => {
      const storage = memory(),
        mutate = vi.fn();
      const original = createBoardIntent(
        'actor',
        boardId,
        AI_DELETE_OPERATION,
        {
          generationId: summaryId,
          confirmed: true,
        },
        generation,
      );
      aiCommandStorage('actor', boardId, storage).write(original);
      const resource = createAiSummaryResource({
        boardId,
        storage,
        mutate,
        request: vi.fn(),
      });
      resource.apply(snapshot('2'));
      expect(await resource.retry()).toBe(false);
      expect(mutate).not.toHaveBeenCalled();
      expect(resource.state.error).toBe('BOARD_LIFECYCLE_STALE');
      resource.dispose();
    },
  );
});
