import { describe, expect, it, vi } from 'vitest';
import {
  createModelCatalog,
  modelTarget,
  validateModelCatalog,
  validModelId,
} from '../src/lib/ai-models';
const response = (revision = '1') => ({
  profileRevision: revision,
  models: [{ id: 'manual/alias', label: 'Alias' }],
  complete: true,
  cached: false,
});
function setup(request) {
  let live = true,
    ready = true,
    saved = { revision: '1' };
  const catalog = createModelCatalog({
    request,
    current: () => live,
    eligible: () => ready,
    profile: () => saved,
  });
  return {
    catalog,
    revoke: () => {
      live = false;
    },
    dirty: () => {
      ready = false;
      catalog.invalidate();
    },
    revision: (value) => {
      saved = { revision: value };
    },
  };
}
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};
describe('saved model catalog', () => {
  it('makes one saved-profile GET, does not auto-select or fetch again on opening', async () => {
    const request = vi.fn().mockResolvedValue(response());
    const { catalog } = setup(request);
    expect(request).not.toHaveBeenCalled();
    await catalog.read();
    await catalog.read();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe(
      '/api/preferences/ai-summary/models?expectedRevision=1',
    );
    expect(catalog.state.models[0].id).toBe('manual/alias');
    await catalog.read(true);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('invalidates and aborts a held request when the connection becomes dirty', async () => {
    const hold = deferred(),
      request = vi.fn().mockReturnValue(hold.promise),
      s = setup(request);
    const work = s.catalog.read();
    s.dirty();
    expect(request.mock.calls[0][1].signal.aborted).toBe(true);
    hold.resolve(response());
    await work;
    expect(s.catalog.state.models).toEqual([]);
    expect(s.catalog.state.loaded).toBe(false);
  });
  it('does not apply data from another actor/session or profile revision', async () => {
    for (const fence of ['revoke', 'revision']) {
      const hold = deferred(),
        s = setup(() => hold.promise);
      const work = s.catalog.read();
      s[fence]('2');
      hold.resolve(response());
      await work;
      expect(s.catalog.state.models).toEqual([]);
      expect(s.catalog.state.loading).toBe(false);
    }
  });
  it('an old completion cannot reset the next request loading state', async () => {
    const a = deferred(),
      b = deferred(),
      request = vi
        .fn()
        .mockReturnValueOnce(a.promise)
        .mockReturnValueOnce(b.promise),
      s = setup(request);
    const first = s.catalog.read();
    s.catalog.invalidate();
    s.revision('2');
    const second = s.catalog.read();
    a.resolve(response());
    await first;
    expect(s.catalog.state.loading).toBe(true);
    b.resolve(response('2'));
    await second;
    expect(s.catalog.state.models).toHaveLength(1);
  });
  it('keeps failure stable until an explicit refresh, without retry loops', async () => {
    const request = vi
        .fn()
        .mockRejectedValue(new Error('AI_CATALOG_RATE_LIMITED')),
      { catalog } = setup(request);
    await catalog.read();
    await catalog.read();
    expect(request).toHaveBeenCalledTimes(1);
    expect(catalog.state.loaded).toBe(true);
    expect(catalog.state.error).toBe('AI_CATALOG_RATE_LIMITED');
  });
  it('retains an already bounded list for model-only save while aborting pending work', async () => {
    const { catalog } = setup(async () => response());
    await catalog.read();
    catalog.invalidate(true);
    expect(catalog.state.models).toEqual(response().models);
    expect(catalog.state.loaded).toBe(true);
  });
  it('matches target independently from model, credentials and transport, and uses CF account', () => {
    const route = {
      provider: 'openai-compatible',
      baseUrl: 'https://own.example/v1',
    };
    expect(modelTarget({ ...route, model: 'a' })).toBe(
      modelTarget({ ...route, model: 'b', authMode: 'none' }),
    );
    expect(
      modelTarget({
        provider: 'cloudflare-workers-ai',
        accountId: 'a',
        baseUrl: 'ignored',
      }),
    ).not.toBe(
      modelTarget({ provider: 'cloudflare-workers-ai', accountId: 'b' }),
    );
  });
});
describe('literal bounded IDs and catalog protocol', () => {
  it('accepts optional paid metadata without altering the literal model ID', () => {
    const paid = {
      ...response(),
      models: [{ id: '@cf/model/example', requiresPaid: true }],
    };
    expect(validateModelCatalog(paid, '1').models[0]).toEqual(paid.models[0]);
  });
  it('uses the existing UTF-8 byte cap for IDs and permits aliases', () => {
    expect(validModelId('@own/alias:latest')).toBe(true);
    expect(validModelId('я'.repeat(128))).toBe(true);
    expect(validModelId('я'.repeat(129))).toBe(false);
    expect(validModelId('  ')).toBe(false);
  });
  for (const invalid of [
    null,
    { ...response(), profileRevision: '2' },
    { ...response(), models: Array(501).fill({ id: 'a' }) },
    { ...response(), models: [{ id: 'a' }, { id: 'a' }] },
    { ...response(), models: [{ id: 'bad\nID' }] },
    { ...response(), models: [{ id: 'a', label: 'x'.repeat(257) }] },
    { ...response(), models: [{ id: 'a', label: 'C1\u0085control' }] },
    { ...response(), cached: 'false' },
    { ...response(), models: [{ id: 'a', requiresPaid: 'true' }] },
  ])
    it('rejects malformed/foreign-revision responses', () =>
      expect(() => validateModelCatalog(invalid, '1')).toThrow(
        'PROTOCOL_MISMATCH',
      ));
});
