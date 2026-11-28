import { afterEach, describe, expect, it, vi } from 'vitest';
const identity = vi.hoisted(() => ({ generation: 0 }));
vi.mock('../src/lib/session', () => ({
  captureSession: () => ({
    actorId: 'actor',
    sessionId: 'sid',
    generation: identity.generation,
  }),
  isSessionCurrent: (actor) => actor.generation === identity.generation,
}));
import {
  AI_DELETE_OPERATION,
  aiCommandStorage,
  aiPublicSnapshot,
  createAiSummaryResource,
  validAiDeleteReply,
  validAiSnapshot,
  newerAiMetadata,
} from '../src/lib/ai-summary';
import { createBoardIntent } from '../src/lib/board-command';

const boardId = '22222222-2222-4222-8222-222222222222';
const g1 = '44444444-4444-4444-8444-444444444444';
const g2 = '77777777-7777-4777-8777-777777777777';
const commandId = '1795750000000:11111111-1111-4111-8111-111111111111';
const snapshot = (revision = '10', generationId = g1, active = false) => ({
  protocol: 'ai-summary-v1',
  boardId,
  revision,
  status: active ? 'queued' : generationId ? 'complete' : null,
  activeJob: active ? { id: 'job', status: 'queued' } : null,
  savedResult: generationId
    ? { generationId, state: 'complete', text: 'Same synthetic summary' }
    : null,
  capabilities: {
    canGenerate: !active,
    canCancel: active,
    canDeleteResult: Boolean(generationId) && !active,
    reopenBlocked: active,
  },
});
const ack = (
  id = commandId,
  revision = '11',
  generationId = g1,
  status = 'applied',
  replayed = false,
) => ({
  protocol: 'ai-summary-v1',
  ok: true,
  operation: AI_DELETE_OPERATION,
  status,
  boardId,
  revision,
  commandId: id,
  replayed,
  receipt: { generationId, acceptedRevision: revision, status },
});
function memory() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) || null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
    text: () => [...data.values()].join(''),
  };
}
function fixture(options = {}) {
  const request = vi.fn(async () => snapshot('11', null));
  const mutate = vi.fn(async (_path, { intent }) => ack(intent.commandId));
  const storage = options.storage || memory();
  const onChange = vi.fn();
  const resource = createAiSummaryResource({
    boardId,
    request,
    mutate,
    storage,
    onChange,
    ...options,
  });
  return { resource, request, mutate, storage, onChange };
}
afterEach(() => {
  identity.generation = 0;
  vi.restoreAllMocks();
});

describe('AI result deletion identity and receipt validation', () => {
  it.each(['applied', 'noop'])(
    'accepts the minimal %s receipt with decimal revisions beyond Number precision',
    (status) => {
      expect(
        validAiDeleteReply(
          ack(commandId, '9007199254740999', g1, status),
          boardId,
          commandId,
          g1,
        ),
      ).toBe(true);
    },
  );
  it.each([
    (value) => ({ ...value, operation: 'ai:enqueue' }),
    (value) => ({ ...value, protocol: 'future-ai' }),
    (value) => ({ ...value, boardId: g2 }),
    (value) => ({ ...value, commandId: 'different' }),
    (value) => ({ ...value, replayed: 'true' }),
    (value) => ({ ...value, revision: 11 }),
    (value) => ({ ...value, aiSummary: snapshot() }),
    (value) => ({ ...value, receipt: { ...value.receipt, generationId: g2 } }),
    (value) => ({ ...value, receipt: { ...value.receipt, status: 'noop' } }),
    (value) => ({
      ...value,
      receipt: { ...value.receipt, acceptedRevision: '12' },
    }),
    (value) => ({
      ...value,
      receipt: {
        jobId: 'not-a-generation',
        status: 'applied',
        acceptedRevision: '11',
      },
    }),
  ])(
    'rejects wrong identity, snapshot payload and invalid receipt %#',
    (change) => {
      expect(validAiDeleteReply(change(ack()), boardId, commandId, g1)).toBe(
        false,
      );
    },
  );
  it('stores only immutable deletion identity and preserves old enqueue/cancel storage', () => {
    const storage = memory();
    const own = aiCommandStorage('actor', boardId, storage);
    const intent = createBoardIntent('actor', boardId, AI_DELETE_OPERATION, {
      generationId: g1,
      confirmed: true,
    });
    own.write(intent);
    expect(Object.keys(own.read()).sort()).toEqual(
      [
        'actorId',
        'boardId',
        'operation',
        'commandId',
        'issuedAt',
        'generationId',
      ].sort(),
    );
    expect(own.read().generationId).toBe(g1);
    expect(aiCommandStorage('other-actor', boardId, storage).read()).toBe(null);
    expect(aiCommandStorage('actor', g2, storage).read()).toBe(null);
    for (const operation of ['ai:enqueue', 'ai:cancel']) {
      own.write(
        createBoardIntent('actor', boardId, operation),
        operation === 'ai:cancel' ? 'job' : undefined,
      );
      expect(own.read().operation).toBe(operation);
    }
    const newer = createBoardIntent('actor', boardId, AI_DELETE_OPERATION, {
      generationId: g2,
      confirmed: true,
    });
    own.write(newer);
    own.clear({
      operation: AI_DELETE_OPERATION,
      commandId: intent.commandId,
      generationId: g1,
    });
    expect(own.read().commandId).toBe(newer.commandId);
    own.clear({
      operation: AI_DELETE_OPERATION,
      commandId: newer.commandId,
      generationId: g2,
    });
    expect(own.read()).toBe(null);
    own.write(intent);
    const poisoned = { ...own.read(), jobId: 'invalid' };
    storage.setItem(
      `retro-ai-command:actor:${boardId}`,
      JSON.stringify(poisoned),
    );
    expect(own.read()).toBe(null);
  });
  it('demotion removes deletion capability while legacy snapshots remain compatible', () => {
    const value = snapshot();
    expect(aiPublicSnapshot(value).capabilities.canDeleteResult).toBe(false);
    delete value.capabilities.canDeleteResult;
    expect(validAiSnapshot(value, boardId)).toBe(true);
    value.capabilities.canDeleteResult = 'true';
    expect(validAiSnapshot(value, boardId)).toBe(false);
  });
});

describe('AI deletion races, recovery and local publication', () => {
  it('keeps definite expiry through failed reads and clears only expired identity on explicit GET-only escape', async () => {
    const storage = memory();
    const intent = createBoardIntent('actor', boardId, AI_DELETE_OPERATION, {
      generationId: g1,
      confirmed: true,
    });
    aiCommandStorage('actor', boardId, storage).write(intent);
    const { resource, request, mutate } = fixture({ storage });
    resource.apply(snapshot('20', g2));
    request.mockImplementation(async (path) => {
      if (path.includes('/commands/'))
        throw Object.assign(new Error('COMMAND_EXPIRED'), { status: 409 });
      throw new Error('NETWORK_ERROR');
    });
    await resource.recover();
    expect(resource.state.expiredDeleteCommandId).toBe(intent.commandId);
    await resource.read();
    resource.closeOverlay();
    expect(resource.state.expiredDeleteCommandId).toBe(intent.commandId);
    expect(resource.state.data.savedResult.generationId).toBe(g2);
    request.mockResolvedValue(snapshot('20', g2));
    await resource.showCurrentResult();
    expect(resource.state.recovery).toBe(null);
    expect(resource.state.expiredDeleteCommandId).toBe(null);
    expect(storage.text()).toBe('');
    expect(resource.state.data.savedResult.generationId).toBe(g2);
    expect(mutate).not.toHaveBeenCalled();
    expect(
      request.mock.calls.every(
        ([, options]) => !options.method || options.method === 'GET',
      ),
    ).toBe(true);
    resource.dispose();
  });
  it('does not allow an unresolved UNKNOWN deletion to be discarded', async () => {
    const { resource, request, mutate, storage } = fixture();
    resource.apply(snapshot());
    mutate.mockResolvedValue({ status: 'unknown', code: 'COMMIT_UNKNOWN' });
    await resource.deleteResult(g1);
    const before = storage.text();
    await resource.showCurrentResult();
    expect(resource.state.expiredDeleteCommandId).toBe(null);
    expect(storage.text()).toBe(before);
    expect(resource.state.recovery.operation).toBe(AI_DELETE_OPERATION);
    expect(request).not.toHaveBeenCalled();
    expect(mutate).toHaveBeenCalledTimes(1);
    resource.dispose();
  });
  it('definite send expiry can escape without retargeting G2 and fences an older read', async () => {
    const { resource, request, mutate } = fixture();
    resource.apply(snapshot());
    mutate.mockImplementation(async (_path, { intent }) => ({
      status: 'rejected',
      code: 'COMMAND_EXPIRED',
      commandId: intent.commandId,
    }));
    request.mockResolvedValue(snapshot('20', g2));
    await resource.deleteResult(g1);
    expect(resource.state.expiredDeleteCommandId).toBe(
      resource.state.recovery.commandId,
    );
    let release;
    request.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const old = resource.read();
    await resource.showCurrentResult();
    release(snapshot('30', g1));
    await old;
    expect(resource.state.data.savedResult.generationId).toBe(g2);
    expect(resource.state.recovery).toBe(null);
    expect(mutate).toHaveBeenCalledTimes(1);
    resource.dispose();
  });
  it('clears only the acknowledged target, preserves quota/notice, rejects late reads and never restores text after refresh failure', async () => {
    const { resource, request, mutate, onChange } = fixture();
    const value = {
      ...snapshot(),
      quota: { kind: 'system_daily', available: false },
      lastJobOutcome: { errorCode: 'AI_GENERATION_FAILED' },
    };
    resource.apply(value);
    let release;
    request
      .mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve)),
      )
      .mockRejectedValue(new Error('NETWORK_ERROR'));
    const oldRead = resource.read();
    await resource.deleteResult(g1);
    expect(mutate.mock.calls[0][0]).toBe(
      `/api/boards/${boardId}/ai-summary/result/delete`,
    );
    expect(mutate.mock.calls[0][1].intent.payload).toEqual({
      generationId: g1,
      confirmed: true,
    });
    expect(resource.state.data.savedResult).toBe(null);
    expect(resource.state.data.revision).toBe('11');
    expect(resource.state.data.quota).toEqual(value.quota);
    expect(resource.state.data.lastJobOutcome).toEqual(value.lastJobOutcome);
    expect(resource.state.error).toBe('NETWORK_ERROR');
    expect(resource.state.recovery).toBe(null);
    release(snapshot());
    await oldRead;
    expect(resource.state.data.savedResult).toBe(null);
    expect(resource.apply(snapshot('11'))).toBe(false);
    expect(resource.apply(snapshot('12', g2))).toBe(true);
    expect(resource.state.data.savedResult.generationId).toBe(g2);
    expect(
      onChange.mock.calls.some(([current]) => current.savedResult === null),
    ).toBe(true);
    resource.dispose();
  });
  it('a stale minimal ACK cannot clear an already read G2 or lower its revision floor', async () => {
    const { resource, request, mutate } = fixture();
    resource.apply(snapshot());
    let release;
    mutate.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    request.mockRejectedValue(new Error('NETWORK_ERROR'));
    const deleting = resource.deleteResult(g1);
    const intent = mutate.mock.calls[0][1].intent;
    resource.apply(snapshot('9007199254740999', g2));
    release(ack(intent.commandId, '11'));
    await deleting;
    expect(resource.state.data.savedResult.generationId).toBe(g2);
    expect(resource.state.data.revision).toBe('9007199254740999');
    expect(resource.apply(snapshot('9007199254740998', g2))).toBe(false);
    expect(resource.apply(snapshot('9007199254741000', g1))).toBe(false);
    resource.dispose();
  });
  it('historical deletion effect cannot overwrite newer parent metadata when the current GET fails', async () => {
    let parent = {
      protocol: 'ai-summary-v1',
      revision: '20',
      status: 'complete',
      generatedAt: 'G2 marker',
    };
    const onChange = (value) => {
      parent = newerAiMetadata(parent, {
        protocol: value.protocol,
        revision: value.revision,
        status: value.status,
      });
    };
    const { resource, mutate, request } = fixture({ onChange });
    resource.apply(snapshot('10'));
    request.mockRejectedValue(new Error('NETWORK_ERROR'));
    mutate.mockImplementation(async (_path, { intent }) => ({
      ...ack(intent.commandId, '30'),
      receipt: { generationId: g1, acceptedRevision: '11', status: 'applied' },
    }));
    await resource.deleteResult(g1);
    expect(resource.state.data.savedResult).toBe(null);
    expect(resource.state.data.revision).toBe('11');
    expect(parent).toEqual({
      protocol: 'ai-summary-v1',
      revision: '20',
      status: 'complete',
      generatedAt: 'G2 marker',
    });
    expect(resource.apply(snapshot('29', g2))).toBe(false);
    expect(resource.apply(snapshot('30', g2))).toBe(true);
    expect(parent.revision).toBe('30');
    resource.dispose();
  });
  it('a successful response carrying aiSummary is not accepted as a delete receipt', async () => {
    const { resource, mutate } = fixture();
    resource.apply(snapshot());
    mutate.mockImplementation(async (_path, { intent }) => ({
      ...ack(intent.commandId),
      aiSummary: snapshot('11', null),
    }));
    await resource.deleteResult(g1);
    expect(resource.state.error).toBe('PROTOCOL_MISMATCH');
    expect(resource.state.data.savedResult.generationId).toBe(g1);
    expect(resource.state.recovery.operation).toBe(AI_DELETE_OPERATION);
    resource.dispose();
  });
  it('lookup 404 keeps deletion identity; retry uses the same frozen request and never prepares a paid generation', async () => {
    const { resource, request, mutate, storage } = fixture();
    resource.apply(snapshot());
    mutate.mockResolvedValueOnce({
      status: 'unknown',
      code: 'COMMIT_UNKNOWN',
      autoAttempts: 2,
    });
    await resource.deleteResult(g1);
    const original = mutate.mock.calls[0][1].intent;
    request.mockImplementation(async (path) => {
      if (path.includes('/commands/'))
        throw Object.assign(new Error('AI_COMMAND_NOT_FOUND'), { status: 404 });
      return snapshot();
    });
    await resource.recover();
    await resource.prepare();
    await resource.newRequest();
    expect(resource.state.recovery.commandId).toBe(original.commandId);
    expect(request.mock.calls.some(([path]) => path.endsWith('/preview'))).toBe(
      false,
    );
    request.mockResolvedValue(snapshot('11', null));
    await resource.retry();
    expect(mutate.mock.calls[1][1].intent).toBe(original);
    expect(storage.text()).toBe('');
    expect(resource.state.data.savedResult).toBe(null);
    resource.dispose();
  });
  it('reload retry reconstructs only the original target, never a newer displayed result', async () => {
    const storage = memory();
    const intent = createBoardIntent('actor', boardId, AI_DELETE_OPERATION, {
      generationId: g1,
      confirmed: true,
    });
    aiCommandStorage('actor', boardId, storage).write(intent);
    const { resource, mutate, request } = fixture({ storage });
    resource.apply(snapshot('30', g2));
    request.mockRejectedValue(new Error('NETWORK_ERROR'));
    await resource.retry();
    expect(mutate.mock.calls[0][1].intent).toEqual(intent);
    expect(resource.state.data.savedResult.generationId).toBe(g2);
    resource.dispose();
  });
  it('late delete lookup cannot publish after a newer read denies access', async () => {
    const storage = memory();
    const intent = createBoardIntent('actor', boardId, AI_DELETE_OPERATION, {
      generationId: g1,
      confirmed: true,
    });
    aiCommandStorage('actor', boardId, storage).write(intent);
    const { resource, request } = fixture({ storage });
    resource.apply(snapshot());
    let release;
    request.mockImplementation((path) =>
      path.includes('/commands/')
        ? new Promise((resolve) => (release = resolve))
        : Promise.reject(
            Object.assign(new Error('ACCESS_DENIED'), { status: 403 }),
          ),
    );
    const lookup = resource.recover();
    await resource.read();
    release(ack(intent.commandId, '11', g1, 'applied', true));
    await lookup;
    expect(resource.state.data).toBe(null);
    expect(resource.state.denied).toBe(true);
    resource.dispose();
  });
  it('late mutation ACK is ignored after demotion and releases local busy state', async () => {
    let role = 'owner',
      release;
    const { resource, mutate, request } = fixture({ role: () => role });
    resource.apply(snapshot());
    mutate.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    const deleting = resource.deleteResult(g1);
    const intent = mutate.mock.calls[0][1].intent;
    role = 'readonly';
    resource.authorityChanged();
    release(ack(intent.commandId));
    await deleting;
    expect(resource.state.data.savedResult.generationId).toBe(g1);
    expect(resource.state.data.capabilities.canDeleteResult).toBe(false);
    expect(resource.state.busy).toBe(false);
    expect(request).not.toHaveBeenCalled();
    resource.dispose();
  });
  it('a late deletion response cannot publish into a changed actor session', async () => {
    const { resource, mutate, request, onChange } = fixture();
    resource.apply(snapshot());
    let release;
    mutate.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    const deleting = resource.deleteResult(g1);
    const intent = mutate.mock.calls[0][1].intent;
    identity.generation++;
    release(ack(intent.commandId));
    await deleting;
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
    expect(resource.state.busy).toBe(false);
    resource.dispose();
  });
  it('checks the current owner role even before the UI authority watcher runs', async () => {
    let role = 'owner',
      release;
    const { resource, mutate, request } = fixture({ role: () => role });
    resource.apply(snapshot());
    mutate.mockImplementation(
      () => new Promise((resolve) => (release = resolve)),
    );
    const deleting = resource.deleteResult(g1);
    const intent = mutate.mock.calls[0][1].intent;
    role = 'readonly';
    release(ack(intent.commandId));
    await deleting;
    expect(resource.state.data.savedResult.generationId).toBe(g1);
    expect(request).not.toHaveBeenCalled();
    resource.dispose();
  });
  it('deletion ignores canGenerate/OFF admission but blocks active jobs and missing delete capability', async () => {
    const { resource, mutate } = fixture();
    resource.apply(snapshot('10', g1, true));
    await resource.deleteResult(g1);
    resource.apply({
      ...snapshot(),
      capabilities: { ...snapshot().capabilities, canDeleteResult: false },
    });
    await resource.deleteResult(g1);
    expect(mutate).not.toHaveBeenCalled();
    resource.apply({
      ...snapshot(),
      capabilities: { ...snapshot().capabilities, canGenerate: false },
    });
    await resource.deleteResult(g1);
    expect(mutate).toHaveBeenCalledTimes(1);
    resource.dispose();
  });
});
