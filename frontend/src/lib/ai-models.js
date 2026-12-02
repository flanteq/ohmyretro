import { reactive } from 'vue';
import { requestErrorCode } from './request-error';

export function modelTarget(route) {
  return JSON.stringify([
    route?.provider || '',
    route?.provider === 'cloudflare-workers-ai'
      ? route.accountId?.trim() || ''
      : route?.baseUrl?.trim() || '',
  ]);
}
export function validModelId(value) {
  return (
    typeof value === 'string' &&
    Boolean(value.trim()) &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    new TextEncoder().encode(value).length <= 256
  );
}
export function validateModelCatalog(value, revision) {
  if (
    !value ||
    value.profileRevision !== revision ||
    typeof value.complete !== 'boolean' ||
    typeof value.cached !== 'boolean' ||
    !Array.isArray(value.models) ||
    value.models.length > 500
  )
    throw new Error('PROTOCOL_MISMATCH');
  const ids = new Set();
  for (const item of value.models) {
    if (
      !item ||
      !validModelId(item.id) ||
      ids.has(item.id) ||
      (item.requiresPaid !== undefined &&
        typeof item.requiresPaid !== 'boolean') ||
      (item.label !== undefined &&
        (typeof item.label !== 'string' ||
          [...item.label].length > 256 ||
          /\p{Cc}/u.test(item.label)))
    )
      throw new Error('PROTOCOL_MISMATCH');
    ids.add(item.id);
  }
  return value;
}

export function createModelCatalog({
  request,
  current,
  profile,
  eligible,
  path = () => '/api/preferences/ai-summary/models',
}) {
  const state = reactive({
    loading: false,
    loaded: false,
    error: '',
    models: [],
    complete: true,
  });
  let sequence = 0,
    controller;
  function invalidate(keepModels = false) {
    ++sequence;
    controller?.abort();
    controller = null;
    state.loading = false;
    if (!keepModels)
      Object.assign(state, {
        loaded: false,
        error: '',
        models: [],
        complete: true,
      });
  }
  async function read(force = false) {
    if (!current() || !eligible() || state.loading || (state.loaded && !force))
      return;
    const revision = profile().revision,
      own = ++sequence;
    controller = new AbortController();
    Object.assign(state, { loading: true, error: '' });
    const fresh = () =>
      current() &&
      own === sequence &&
      eligible() &&
      profile()?.revision === revision;
    try {
      const value = validateModelCatalog(
        await request(
          `${path()}?expectedRevision=${encodeURIComponent(revision)}`,
          { cache: 'no-store', signal: controller.signal, isCurrent: fresh },
        ),
        revision,
      );
      if (fresh())
        Object.assign(state, {
          models: value.models,
          complete: value.complete,
          loaded: true,
        });
    } catch (failure) {
      if (fresh())
        Object.assign(state, {
          loaded: true,
          error: requestErrorCode(failure),
        });
    } finally {
      if (own === sequence) state.loading = false;
    }
  }
  return { state, read, invalidate };
}
