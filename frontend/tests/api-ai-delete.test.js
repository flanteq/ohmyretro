import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/lib/session', () => ({
  captureSession: () => ({ actorId: 'actor', sessionId: 'sid', generation: 0 }),
  isSessionCurrent: () => true,
}));
import { boardApi } from '../src/lib/api';
import { createBoardIntent } from '../src/lib/board-command';
import {
  AI_DELETE_OPERATION,
  aiCommandStorage,
  createAiSummaryResource,
} from '../src/lib/ai-summary';
const boardId = '22222222-2222-4222-8222-222222222222';
const generationId = '44444444-4444-4444-8444-444444444444';
const snapshot = (saved = true) => ({
  protocol: 'ai-summary-v1',
  boardId,
  revision: saved ? '1' : '2',
  status: saved ? 'complete' : null,
  activeJob: null,
  savedResult: saved
    ? { generationId, state: 'complete', text: 'Synthetic saved result' }
    : null,
  capabilities: {
    canGenerate: true,
    canCancel: false,
    canDeleteResult: saved,
    reopenBlocked: false,
  },
});
const reply = (commandId) => ({
  protocol: 'ai-summary-v1',
  ok: true,
  operation: AI_DELETE_OPERATION,
  boardId,
  revision: '2',
  commandId,
  status: 'applied',
  replayed: false,
  receipt: { generationId, acceptedRevision: '2', status: 'applied' },
});
afterEach(() => vi.unstubAllGlobals());

describe('raw deletion reply validation before legacy HTTP normalization', () => {
  it.each([
    (value) => {
      const { ok, ...rest } = value;
      return rest;
    },
    (value) => {
      const { status, ...rest } = value;
      return rest;
    },
    (value) => ({ ...value, ok: false }),
    (value) => ({ ...value, ok: 'true' }),
    (value) => ({ ...value, status: '' }),
    (value) => ({ ...value, status: 'wrong-status' }),
  ])(
    'retains G1 and unknown identity for malformed raw success %#',
    async (change) => {
      const fetch = vi.fn(
        async (_path, options) =>
          new Response(
            JSON.stringify(change(reply(JSON.parse(options.body).commandId))),
            { status: 200 },
          ),
      );
      vi.stubGlobal('fetch', fetch);
      const request = vi.fn(async () => snapshot(false));
      const resource = createAiSummaryResource({
        boardId,
        request,
        storage: null,
      });
      resource.apply(snapshot());
      await resource.deleteResult(generationId);
      expect(resource.state.data.savedResult.generationId).toBe(generationId);
      expect(resource.state.recovery.operation).toBe(AI_DELETE_OPERATION);
      expect(resource.state.error).toBe('PROTOCOL_MISMATCH');
      expect(request).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[1][1].body);
      expect(fetch.mock.calls[0][1]).not.toHaveProperty('validateReply');
      resource.dispose();
    },
  );
  it('accepts a valid raw minimal receipt and refreshes normally without passing the callback to fetch', async () => {
    const fetch = vi.fn(
      async (_path, options) =>
        new Response(
          JSON.stringify(reply(JSON.parse(options.body).commandId)),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetch);
    const request = vi.fn(async () => snapshot(false));
    const resource = createAiSummaryResource({
      boardId,
      request,
      storage: null,
    });
    resource.apply(snapshot());
    await resource.deleteResult(generationId);
    expect(resource.state.data.savedResult).toBe(null);
    expect(request).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]).not.toHaveProperty('validateReply');
    resource.dispose();
  });
  it('keeps existing paid-command normalization unchanged when no validator is supplied', async () => {
    const intent = createBoardIntent('actor', boardId, 'ai:enqueue');
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              commandId: intent.commandId,
              receipt: { jobId: 'job' },
            }),
            { status: 200 },
          ),
      ),
    );
    const result = await boardApi(`/api/boards/${boardId}/ai-summary/jobs`, {
      actorId: 'actor',
      boardId,
      operation: 'ai:enqueue',
      intent,
    });
    expect(result.ok).toBe(true);
    expect(result.status).toBe('applied');
  });
  it('validates raw lookup replies without normalization and retains pending recovery on missing ok', async () => {
    const data = new Map();
    const storage = {
      getItem: (key) => data.get(key),
      setItem: (key, value) => data.set(key, value),
      removeItem: (key) => data.delete(key),
    };
    const intent = createBoardIntent('actor', boardId, AI_DELETE_OPERATION, {
      generationId,
      confirmed: true,
    });
    aiCommandStorage('actor', boardId, storage).write(intent);
    const request = vi.fn(async (path) => {
      if (!path.includes('/commands/')) return snapshot();
      const { ok, ...value } = reply(intent.commandId);
      return { ...value, replayed: true };
    });
    const resource = createAiSummaryResource({ boardId, storage, request });
    resource.apply(snapshot());
    await resource.recover();
    expect(resource.state.error).toBe('PROTOCOL_MISMATCH');
    expect(resource.state.recovery.commandId).toBe(intent.commandId);
    expect(resource.state.data.savedResult.generationId).toBe(generationId);
    resource.dispose();
  });
});
