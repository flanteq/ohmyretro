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
  validAiSource,
  AI_EDIT_OPERATION,
} from '../src/lib/ai-summary';
const boardId = '22222222-2222-4222-8222-222222222222',
  generationId = '44444444-4444-4444-8444-444444444444';
const source = () => ({
  protocol: 'ai-summary-v1',
  boardId,
  revision: '10',
  lifecycleGeneration: '2',
  generationId,
  contentRevision: '9007199254740993',
  sourceText: '## Exact\r\n  **raw** &copy;',
  sourceFormat: 'limited_markdown_v1',
  edited: false,
  editedAt: null,
  freshnessConfirmationVersion: 1,
  currentSourceDigest: 'a'.repeat(64),
});
const snapshot = (contentRevision = '9007199254740993') => ({
  protocol: 'ai-summary-v1',
  boardId,
  revision: '10',
  lifecycleGeneration: '2',
  status: 'complete',
  activeJob: null,
  savedResult: {
    generationId,
    contentRevision,
    state: 'stale',
    text: 'Different plain projection',
    edited: false,
  },
  capabilities: {
    canGenerate: true,
    canCancel: false,
    canDeleteResult: true,
    canEditResult: true,
    canRevertResult: false,
    reopenBlocked: false,
  },
});
const ack = (intent) => ({
  protocol: 'ai-summary-v1',
  ok: true,
  operation: AI_EDIT_OPERATION,
  status: 'applied',
  boardId,
  revision: '11',
  lifecycleGeneration: '2',
  commandId: intent.commandId,
  replayed: true,
  receipt: {
    generationId,
    contentRevision: '9007199254740994',
    acceptedRevision: '11',
    status: 'applied',
  },
});
function fixture(options = {}) {
  const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
  const request = vi.fn(async (path) =>
    path.endsWith('/source') ? source() : snapshot(),
  );
  const mutate = vi.fn(async (_path, { intent }) => ack(intent));
  const resource = createAiSummaryResource({
    boardId,
    storage,
    request,
    mutate,
    ...options,
  });
  resource.apply(snapshot());
  return { resource, storage, request, mutate };
}
describe('manual summary source and exact in-memory mutation recovery', () => {
  it('rejects late source after the current saved result disappears', async () => {
    let resolve;
    const request = vi.fn((path) =>
      path.endsWith('/source')
        ? new Promise((done) => (resolve = done))
        : Promise.resolve({ ...snapshot(), savedResult: null }),
    );
    const { resource } = fixture({ request });
    const pending = resource.readSource();
    resource.apply({ ...snapshot(), savedResult: null });
    resolve(source());
    expect(await pending).toBeNull();
    expect(resource.state.source).toBeNull();
    expect(resource.state.error).toBe('AI_RESULT_CHANGED');
    resource.dispose();
  });
  it('explicitly discards an unknown command without resubmitting or persisting its text', async () => {
    const mutate = vi.fn(async () => ({
      status: 'unknown',
      code: 'COMMIT_UNKNOWN',
    }));
    const { resource, storage } = fixture({ mutate });
    await resource.editResult({
      ...source(),
      sourceText: 'Unknown private body',
    });
    expect(resource.state.editorRecovery).not.toBeNull();
    expect(resource.discardEditorRecovery()).toBe(true);
    expect(resource.state.editorRecovery).toBeNull();
    expect(await resource.retryEditor()).toBe(false);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(storage.setItem).not.toHaveBeenCalled();
    resource.dispose();
  });
  it('uses owner source raw text and sends exact generation/CAS/G without browser storage', async () => {
    const { resource, mutate, storage } = fixture();
    const value = await resource.readSource();
    expect(value.sourceText).toBe(source().sourceText);
    expect(
      await resource.editResult({ ...value, sourceText: 'Changed text' }),
    ).toBe(true);
    expect(mutate.mock.calls[0][0]).toMatch(/\/result\/edit$/);
    expect(mutate.mock.calls[0][1].intent.payload).toEqual({
      expectedLifecycleGeneration: '2',
      generationId,
      expectedContentRevision: '9007199254740993',
      sourceText: 'Changed text',
      sourceFormat: 'limited_markdown_v1',
      expectedSourceDigest: 'a'.repeat(64),
    });
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(resource.state.data.savedResult.state).toBe('stale');
    resource.dispose();
  });
  it('freezes a lost-ACK payload and does not retarget retry to newer content', async () => {
    let first = true;
    const mutate = vi.fn(async (_path, { intent }) => {
      if (first) {
        first = false;
        return { status: 'unknown', code: 'COMMIT_UNKNOWN' };
      }
      return ack(intent);
    });
    const { resource, storage } = fixture({ mutate });
    const value = await resource.readSource();
    await resource.editResult({ ...value, sourceText: 'Private draft' });
    const frozen = resource.state.editorRecovery;
    resource.apply(snapshot('9007199254740995'));
    expect(await resource.retryEditor()).toBe(true);
    expect(mutate.mock.calls[1][1].intent).toEqual(frozen);
    expect(mutate.mock.calls[1][1].intent.payload.expectedContentRevision).toBe(
      '9007199254740993',
    );
    expect(storage.setItem).not.toHaveBeenCalled();
    resource.dispose();
  });
  it('rejects new writes during active work and a role change invalidates late source', async () => {
    let resolve,
      role = 'owner';
    const { resource, mutate } = fixture({
      role: () => role,
      request: () => new Promise((done) => (resolve = done)),
    });
    const pending = resource.readSource();
    role = 'moderator';
    resource.authorityChanged();
    resolve(source());
    expect(await pending).toBeNull();
    expect(resource.state.source).toBeNull();
    expect(await resource.editResult(source())).toBe(false);
    expect(mutate).not.toHaveBeenCalled();
    resource.dispose();
  });
  it('validates source format and decimal revisions without numeric conversion', () => {
    expect(validAiSource(source(), boardId)).toBe(true);
    expect(validAiSource({ ...source(), sourceFormat: 'html' }, boardId)).toBe(
      false,
    );
    expect(validAiSource({ ...source(), contentRevision: 2 }, boardId)).toBe(
      false,
    );
  });
});
