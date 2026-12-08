import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  createAiSummaryResource,
  aiCommandStorage,
  validAiSnapshot,
  newerAiMetadata,
} from '../src/lib/ai-summary';
const boardId = '22222222-2222-4222-8222-222222222222';
const saved = {
  generationId: 'saved',
  state: 'complete',
  generatedAt: '2026-11-26T00:00:00Z',
  text: 'Saved result',
  provider: 'fixture',
  model: 'fixture-model',
};
const snapshot = (revision = '1', active = false) => ({
  protocol: 'ai-summary-v1',
  boardId,
  revision,
  status: active ? 'queued' : 'complete',
  activeJob: active
    ? {
        id: 'job',
        status: 'queued',
        createdAt: new Date().toISOString(),
        deadlineAt: new Date(Date.now() + 86400000).toISOString(),
      }
    : null,
  savedResult: { ...saved },
  capabilities: {
    canGenerate: !active,
    canCancel: active,
    reopenBlocked: active,
    unavailableReason: null,
  },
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
  const storage = options.storage || memory();
  const request = vi.fn(async (path, config) =>
    path.endsWith('/preview')
      ? {
          protocol: 'ai-summary-v1',
          boardId,
          ...config.body,
          previewToken: 'opaque-preview-secret',
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          route: { source: 'server_default' },
        }
      : snapshot(),
  );
  const mutate = vi.fn();
  const resource = createAiSummaryResource({
    boardId,
    request,
    mutate,
    storage,
    ...options,
  });
  return { resource, request, mutate, storage };
}
beforeEach(() => {
  identity.generation = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('AI current projections and consent identity', () => {
  it('retains additive Markdown presentation through demotion without exposing owner metadata', () => {
    let role = 'owner';
    const { resource } = fixture({ role: () => role });
    const value = snapshot();
    value.savedResult.contentFormat = 'markdown';
    value.savedResult.document = {
      version: 'summary-document-v1',
      blocks: [
        { type: 'paragraph', runs: [{ type: 'strong', text: 'Synthetic' }] },
      ],
    };
    expect(validAiSnapshot(value, boardId)).toBe(true);
    resource.apply(value);
    role = 'readonly';
    resource.authorityChanged();
    expect(resource.state.data.savedResult.document).toEqual(
      value.savedResult.document,
    );
    expect(resource.state.data.savedResult.contentFormat).toBe('markdown');
    expect(resource.state.data.savedResult).not.toHaveProperty('provider');
    expect(resource.state.data.savedResult).not.toHaveProperty('model');
    resource.dispose();
  });
  it('binds a named preview to the explicitly selected profile and never sends its name or credentials with the job', async () => {
    const { resource, request, mutate } = fixture();
    const value = snapshot();
    value.capabilities.canGenerate = false;
    value.routeOptions = {
      unavailableReason: null,
      profiles: [],
      defaultProfileId: null,
    };
    resource.apply(value);
    await resource.prepare();
    expect(request).not.toHaveBeenCalled();
    const selection = { source: 'profile', profileId: 'selected-profile' };
    await resource.prepare(selection);
    expect(request.mock.calls[0][1].body.selection).toEqual(selection);
    expect(resource.state.preview.selection).toEqual(selection);
    mutate.mockResolvedValue({
      ok: false,
      code: 'AI_CONFIRMATION_CHANGED',
      status: 'rejected',
    });
    await resource.confirm();
    expect(mutate.mock.calls[0][1].intent.payload).toEqual({
      previewToken: 'opaque-preview-secret',
      confirmed: true,
    });
    resource.apply(value);
    resource.authorityChanged();
    expect(resource.state.data).not.toHaveProperty('routeOptions');
    resource.dispose();
  });
  it.each([
    'wrong grant',
    'missing destination',
    'missing owner',
    'zero allowance',
  ])(
    'requires the selected grant and its consent details: %s',
    async (problem) => {
      const { resource, request, mutate } = fixture();
      resource.apply(snapshot());
      const selection = { source: 'shared', grantId: 'approved-grant' };
      request.mockImplementationOnce(async (_path, { body }) => ({
        protocol: 'ai-summary-v1',
        boardId,
        ...body,
        previewToken: 'test-token',
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        selection: {
          ...selection,
          grantId:
            problem === 'wrong grant' ? 'other-grant' : selection.grantId,
        },
        profileName: 'Selected connection',
        profileOwnerName: problem === 'missing owner' ? '' : 'Owner',
        remaining: problem === 'zero allowance' ? 0 : 1,
        route: {
          model: 'shared-model',
          recipient: {
            origin:
              problem === 'missing destination' ? '' : 'https://shared.example',
            basePath: '/v1',
          },
        },
      }));
      await resource.prepare(selection);
      expect(resource.state.preview).toBeNull();
      expect(resource.state.error).toBe('PROTOCOL_MISMATCH');
      await resource.confirm();
      expect(mutate).not.toHaveBeenCalled();
      resource.dispose();
    },
  );
  it('accepts a readable snapshot with an unknown document for local literal fallback', () => {
    const value = snapshot();
    Object.assign(value.savedResult, {
      contentFormat: 'markdown',
      document: { version: 'future-version', blocks: [{ type: 'image' }] },
    });
    expect(validAiSnapshot(value, boardId)).toBe(true);
  });
  it('releases local busy after a response during disconnect and keeps the command for recovery', async () => {
    let connected = true,
      finish;
    const { resource, mutate, request } = fixture({
      isCurrent: () => connected,
    });
    await resource.read();
    await resource.prepare();
    mutate.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const pending = resource.confirm();
    const commandId = resource.state.recovery.commandId;
    connected = false;
    finish({
      ok: true,
      status: 'applied',
      commandId,
      receipt: { jobId: 'job' },
      aiSummary: snapshot('2', true),
    });
    await pending;
    expect(resource.state.busy).toBe(false);
    expect(resource.state.recovery.commandId).toBe(commandId);
    connected = true;
    resource.authorityChanged();
    request.mockResolvedValue({
      commandId,
      receipt: { jobId: 'job' },
      aiSummary: snapshot('2', true),
    });
    await resource.recover();
    expect(resource.state.recovery).toBe(null);
    expect(mutate).toHaveBeenCalledTimes(1);
    resource.dispose();
  });
  it('does not republish text from a late lookup after a newer read denies access', async () => {
    const storage = memory(),
      issuedAt = Date.now();
    aiCommandStorage('actor', boardId, storage).write({
      operation: 'ai:enqueue',
      commandId: `${issuedAt}:11111111-1111-4111-8111-111111111111`,
      issuedAt,
    });
    const { resource, request } = fixture({ storage });
    let finish;
    request.mockImplementation((path) =>
      path.includes('/commands/')
        ? new Promise((resolve) => (finish = resolve))
        : Promise.reject(
            Object.assign(new Error('ACCESS_DENIED'), { status: 403 }),
          ),
    );
    const pending = resource.recover();
    await resource.read();
    expect(resource.state.data).toBe(null);
    finish({
      commandId: resource.state.recovery.commandId,
      receipt: { jobId: 'old' },
      aiSummary: snapshot('3'),
    });
    await pending;
    expect(resource.state.data).toBe(null);
    expect(resource.state.recovery).not.toBe(null);
    resource.dispose();
  });
  it('keeps old complete text during a replacement and compares decimal revisions exactly', async () => {
    const { resource } = fixture();
    resource.apply(snapshot('9007199254740993'));
    expect(resource.apply(snapshot('9007199254740992', true))).toBe(false);
    resource.apply(snapshot('9007199254740994', true));
    expect(resource.state.data.savedResult.text).toBe(saved.text);
    expect(resource.state.data.status).toBe('queued');
    expect(
      newerAiMetadata(
        snapshot('9007199254740994'),
        snapshot('9007199254740993'),
      ).revision,
    ).toBe('9007199254740994');
    expect(
      validAiSnapshot({ ...snapshot(), protocol: 'future' }, boardId),
    ).toBe(false);
    resource.dispose();
  });
  it('allocates identity before preview and keeps consent across an unrelated higher revision', async () => {
    const { resource, request, mutate } = fixture();
    await resource.read();
    await resource.prepare();
    const preview = request.mock.calls.find(([path]) =>
      path.endsWith('/preview'),
    )[1].body;
    resource.apply(snapshot('2'));
    expect(resource.state.preview.previewToken).toBe('opaque-preview-secret');
    mutate.mockImplementation(async (_path, { intent }) => ({
      ok: true,
      status: 'applied',
      commandId: intent.commandId,
      receipt: { jobId: 'job', acceptedRevision: '3' },
      aiSummary: snapshot('3', true),
    }));
    await resource.confirm();
    expect(mutate.mock.calls[0][1].intent.commandId).toBe(preview.commandId);
    expect(mutate.mock.calls[0][1].intent.issuedAt).toBe(preview.issuedAt);
    expect(Object.isFrozen(mutate.mock.calls[0][1].intent.payload)).toBe(true);
    expect(resource.state.data.savedResult.text).toBe(saved.text);
    resource.dispose();
  });
  it('retries the exact unknown envelope and stores only recovery identity', async () => {
    const { resource, mutate, storage } = fixture();
    await resource.read();
    await resource.prepare();
    mutate.mockImplementationOnce(async (_path, { intent }) => ({
      ok: false,
      status: 'unknown',
      code: 'COMMIT_UNKNOWN',
      intent,
      autoAttempts: 2,
    }));
    await resource.confirm();
    const original = mutate.mock.calls[0][1].intent;
    const stored = JSON.parse(storage.text());
    expect(Object.keys(stored).sort()).toEqual(
      ['actorId', 'boardId', 'commandId', 'issuedAt', 'operation'].sort(),
    );
    expect(storage.text()).not.toContain('opaque-preview-secret');
    mutate.mockImplementationOnce(async (_path, { intent }) => ({
      ok: true,
      status: 'applied',
      commandId: intent.commandId,
      receipt: { jobId: 'job' },
      aiSummary: snapshot('2', true),
    }));
    await resource.retry();
    expect(mutate.mock.calls[1][1].intent).toBe(original);
    expect(storage.text()).toBe('');
    resource.dispose();
  });
  it('reload recovery 404 never creates a new command or job', async () => {
    const storage = memory();
    const issuedAt = Date.now();
    aiCommandStorage('actor', boardId, storage).write({
      operation: 'ai:enqueue',
      commandId: `${issuedAt}:11111111-1111-4111-8111-111111111111`,
      issuedAt,
    });
    const { resource, request, mutate } = fixture({ storage });
    request.mockImplementation(async (path) => {
      if (path.includes('/commands/'))
        throw Object.assign(new Error('AI_COMMAND_NOT_FOUND'), {
          code: 'AI_COMMAND_NOT_FOUND',
          status: 404,
        });
      return snapshot();
    });
    await resource.recover();
    await resource.prepare();
    expect(resource.state.recovery.commandId).toContain(`${issuedAt}:`);
    expect(mutate).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([path]) => path.endsWith('/preview'))).toBe(
      false,
    );
    resource.dispose();
  });
  it('late GET cannot overwrite a newer ACK and actor change prevents publication', async () => {
    let finish;
    const { resource, request } = fixture();
    resource.apply(snapshot('5', true));
    request.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const pending = resource.read();
    resource.apply(snapshot('6'));
    finish(snapshot('4', true));
    await pending;
    expect(resource.state.data.revision).toBe('6');
    const other = resource.read();
    identity.generation++;
    finish(snapshot('7'));
    await other;
    expect(resource.state.data.revision).toBe('6');
    resource.dispose();
    expect(resource.state.data).toBe(null);
  });
  it('demotion clears owner-only fields immediately while preserving readable text', async () => {
    let role = 'owner';
    const { resource } = fixture({ role: () => role });
    resource.apply({
      ...snapshot(),
      quota: { kind: 'system_daily' },
      lastJobOutcome: { errorCode: 'AI_GENERATION_FAILED' },
    });
    role = 'readonly';
    resource.authorityChanged();
    expect(resource.state.data.savedResult.text).toBe(saved.text);
    expect(resource.state.data.savedResult).not.toHaveProperty('provider');
    expect(resource.state.data).not.toHaveProperty('quota');
    expect(resource.state.data).not.toHaveProperty('lastJobOutcome');
    expect(resource.state.fresh).toBe(false);
    resource.dispose();
  });
  it('one visible timer stops when the job becomes idle', async () => {
    vi.useFakeTimers();
    const { resource, request } = fixture();
    request
      .mockResolvedValueOnce(snapshot('1', true))
      .mockResolvedValue(snapshot('2'));
    resource.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8000);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(32000);
    expect(request).toHaveBeenCalledTimes(2);
    resource.dispose();
  });
});
