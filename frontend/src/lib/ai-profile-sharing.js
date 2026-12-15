import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { api } from './api';
import { session, captureSession, isSessionCurrent } from './session';
import { requestErrorCode } from './request-error';

export const sharingKey = Symbol('ai-profile-sharing');
export const sharingPath = '/api/preferences/ai-profile-sharing';
export const sharingRequestsHash = '#ai-access-requests';
const operations = {
  summary: { profileType: 'generative', label: 'operationSummary' },
  analytics_embedding: {
    profileType: 'embedding',
    label: 'operationEmbedding',
  },
  analytics_generative: {
    profileType: 'generative',
    label: 'operationGenerative',
  },
};
export function sharingPurpose(row) {
  const operation = row?.operation === undefined ? 'summary' : row.operation;
  if (!Object.hasOwn(operations, operation)) return null;
  const purpose = operations[operation];
  return row?.profileType !== undefined &&
    row.profileType !== purpose.profileType
    ? null
    : { operation, ...purpose };
}
export function isRevocableGrant(grant) {
  return grant.status === 'accepted' && grant.used < grant.limit;
}
export const sharingEnabled = computed(
  () =>
    Boolean(session.user) &&
    session.user.type !== 'guest' &&
    !session.suspended &&
    (session.config?.features?.aiSummary?.profileSharing === true ||
      session.config?.aiAnalyticsAvailable === true),
);

// The header count and profile inbox share one actor-scoped read.
export function useSharingInbox() {
  const data = ref(null),
    error = ref(''),
    loading = ref(false);
  let controller, interval, stop;
  async function refresh() {
    if (!sharingEnabled.value) return;
    controller?.abort();
    const own = (controller = new AbortController());
    const actor = captureSession();
    const current = () =>
      controller === own && !own.signal.aborted && isSessionCurrent(actor);
    loading.value = true;
    try {
      const result = await api(sharingPath, {
        cache: 'no-store',
        signal: own.signal,
        isCurrent: current,
      });
      if (!current()) return;
      if (
        !Array.isArray(result?.incoming) ||
        !Array.isArray(result.outgoing) ||
        !Number.isSafeInteger(result.pendingIncomingCount)
      )
        throw new Error('PROTOCOL_MISMATCH');
      data.value = result;
      error.value = '';
    } catch (failure) {
      if (current()) error.value = requestErrorCode(failure);
    } finally {
      if (current()) loading.value = false;
    }
  }
  function foreground() {
    if (
      sharingEnabled.value &&
      document.visibilityState !== 'hidden' &&
      navigator.onLine !== false
    )
      refresh();
  }
  onMounted(() => {
    stop = watch(
      [
        sharingEnabled,
        () => session.generation,
        () => session.user?.id,
        () => session.sessionId,
      ],
      () => {
        controller?.abort();
        clearInterval(interval);
        data.value = null;
        error.value = '';
        loading.value = false;
        if (sharingEnabled.value) {
          foreground();
          interval = setInterval(foreground, 60000);
        }
      },
      { immediate: true, flush: 'sync' },
    );
    window.addEventListener('focus', foreground);
    window.addEventListener('online', foreground);
    document.addEventListener('visibilitychange', foreground);
  });
  onBeforeUnmount(() => {
    stop?.();
    controller?.abort();
    clearInterval(interval);
    window.removeEventListener('focus', foreground);
    window.removeEventListener('online', foreground);
    document.removeEventListener('visibilitychange', foreground);
  });
  return { data, error, loading, refresh };
}
