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
  aiFreshnessTarget,
  aiPublicSnapshot,
  createAiSummaryResource,
  AI_CONFIRM_FRESHNESS_OPERATION,
} from '../src/lib/ai-summary';

const boardId = '22222222-2222-4222-8222-222222222222';
const generationId = '44444444-4444-4444-8444-444444444444';
const digest = 'a'.repeat(64),
  changedDigest = 'b'.repeat(64);
function snapshot(overrides = {}) {
  return {
    protocol: 'ai-summary-v1',
    boardId,
    revision: '10',
    lifecycleGeneration: '2',
    status: 'stale',
    activeJob: null,
    freshnessConfirmationVersion: 1,
    currentSourceDigest: digest,
    savedResult: {
      generationId,
      contentRevision: '1',
      text: 'Original',
      state: 'stale',
      edited: false,
    },
    capabilities: {
      canGenerate: true,
      canCancel: false,
      canEditResult: true,
      canRevertResult: false,
      canConfirmFreshness: true,
      reopenBlocked: false,
    },
    ...overrides,
  };
}
function source(overrides = {}) {
  return {
    ...snapshot(),
    savedResult: undefined,
    generationId,
    contentRevision: '1',
    sourceText: 'Original',
    sourceFormat: 'plain_text',
    edited: false,
    editedAt: null,
    ...overrides,
  };
}
function ack(intent, status = 'applied') {
  return {
    protocol: 'ai-summary-v1',
    ok: true,
    operation: intent.operation,
    status,
    boardId,
    revision: '11',
    lifecycleGeneration: '2',
    commandId: intent.commandId,
    replayed: false,
    receipt: {
      generationId,
      contentRevision: '2',
      acceptedRevision: '11',
      status,
    },
  };
}
function fixture(options = {}) {
  const request = vi.fn(async () => snapshot());
  const mutate = vi.fn(async (_path, { intent }) => ack(intent));
  const resource = createAiSummaryResource({
    boardId,
    request,
    mutate,
    storage: { getItem: () => null },
    ...options,
  });
  resource.apply(snapshot());
  return { resource, request, mutate };
}
describe('summary freshness snapshot binding', () => {
  it('keeps the acknowledged digest if a later board mutation is already visible in the follow-up read', async () => {
    const { resource } = fixture({
      request: async () =>
        snapshot({
          revision: '12',
          currentSourceDigest: changedDigest,
          savedResult: { ...snapshot().savedResult, contentRevision: '2' },
        }),
    });
    expect(await resource.confirmFreshness(aiFreshnessTarget(snapshot()))).toBe(
      true,
    );
    expect(resource.state.data.currentSourceDigest).toBe(changedDigest);
    expect(resource.state.acceptedResultBinding.currentSourceDigest).toBe(
      digest,
    );
    expect(resource.state.acceptedResultBinding.contentRevision).toBe('2');
    resource.dispose();
  });
  it('sends a separate confirmation with the exact seen digest and no source text or generation request', async () => {
    const { resource, mutate } = fixture();
    const target = aiFreshnessTarget(resource.state.data);
    resource.apply(
      snapshot({ revision: '11', currentSourceDigest: changedDigest }),
    );
    expect(await resource.confirmFreshness(target)).toBe(true);
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0][0]).toMatch(/\/result\/confirm-freshness$/);
    expect(mutate.mock.calls[0][1].intent.operation).toBe(
      AI_CONFIRM_FRESHNESS_OPERATION,
    );
    expect(mutate.mock.calls[0][1].intent.payload).toEqual({
      expectedLifecycleGeneration: '2',
      generationId,
      expectedContentRevision: '1',
      expectedSourceDigest: digest,
      confirmed: true,
    });
    resource.dispose();
  });
  it('fails closed on legacy or malformed freshness metadata without posting', async () => {
    const { resource, mutate } = fixture();
    for (const value of [
      source({ freshnessConfirmationVersion: undefined }),
      source({ currentSourceDigest: null }),
      source({ currentSourceDigest: 'invalid' }),
    ]) {
      expect(await resource.editResult(value)).toBe(false);
      expect(await resource.confirmFreshness(aiFreshnessTarget(value))).toBe(
        false,
      );
    }
    expect(mutate).not.toHaveBeenCalled();
    resource.dispose();
  });
  it('requires deliberate binding refresh and never modifies the original target', async () => {
    const request = vi.fn(async () =>
      snapshot({ revision: '11', currentSourceDigest: changedDigest }),
    );
    const { resource, mutate } = fixture({ request });
    const target = aiFreshnessTarget(resource.state.data);
    await resource.read();
    expect(target.currentSourceDigest).toBe(digest);
    const next = await resource.refreshFreshnessBinding(target);
    expect(next.currentSourceDigest).toBe(changedDigest);
    expect(target.currentSourceDigest).toBe(digest);
    expect(mutate).not.toHaveBeenCalled();
    resource.dispose();
  });
  it('does not rebind to a different saved result revision or lifecycle', async () => {
    const { resource } = fixture({
      request: async () =>
        snapshot({
          savedResult: { ...snapshot().savedResult, contentRevision: '2' },
        }),
    });
    const target = aiFreshnessTarget(resource.state.data);
    expect(await resource.refreshFreshnessBinding(target)).toBeNull();
    expect(resource.state.error).toBe('AI_RESULT_CHANGED');
    resource.dispose();
  });
  it('keeps the exact unknown confirmation payload across new board reads and same-command retry', async () => {
    let unknown = true;
    const mutate = vi.fn(async (_path, { intent }) =>
      unknown ? { status: 'unknown', code: 'COMMIT_UNKNOWN' } : ack(intent),
    );
    const { resource } = fixture({ mutate });
    expect(
      await resource.confirmFreshness(aiFreshnessTarget(resource.state.data)),
    ).toBe(false);
    const original = resource.state.editorRecovery;
    resource.apply(snapshot({ currentSourceDigest: changedDigest }));
    unknown = false;
    expect(await resource.retryEditor()).toBe(true);
    expect(mutate.mock.calls[1][1].intent).toEqual(original);
    expect(original.payload.expectedSourceDigest).toBe(digest);
    resource.dispose();
  });
  it('retains source-change rejection after refreshing metadata and permits no automatic retry', async () => {
    const mutate = vi.fn(async () => ({
      status: 'rejected',
      code: 'AI_SOURCE_CHANGED',
    }));
    const { resource } = fixture({ mutate });
    expect(
      await resource.editResult({ ...source(), sourceText: 'Private draft' }),
    ).toBe(false);
    expect(resource.state.error).toBe('AI_SOURCE_CHANGED');
    expect(resource.state.editorRecovery).toBeNull();
    expect(mutate).toHaveBeenCalledTimes(1);
    resource.dispose();
  });
  it('hides owner-only digest and confirmation capability after demotion', () => {
    const value = aiPublicSnapshot(snapshot());
    expect(value).not.toHaveProperty('currentSourceDigest');
    expect(value.capabilities.canConfirmFreshness).toBe(false);
  });
  it('blocks active jobs and nonowner confirmation', async () => {
    const { resource, mutate } = fixture({ role: () => 'moderator' });
    expect(await resource.confirmFreshness(aiFreshnessTarget(snapshot()))).toBe(
      false,
    );
    resource.dispose();
    const active = fixture();
    active.resource.apply(
      snapshot({ activeJob: { id: 'job', status: 'queued' } }),
    );
    expect(
      await active.resource.confirmFreshness(aiFreshnessTarget(snapshot())),
    ).toBe(false);
    expect(active.mutate).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
    active.resource.dispose();
  });
});
