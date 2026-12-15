import { computed, onBeforeUnmount, onMounted, reactive, watch } from 'vue';
import { api } from './api';
import { captureSession, isSessionCurrent, session } from './session';
import { isUuid } from './action-items';

export const mySeriesKey = Symbol('my-series');

// The header and personal collection share this session-scoped membership read.
export function useMySeries(route) {
  const state = reactive({
    rows: null,
    loading: false,
    failed: false,
    verifyingEntry: false,
  });
  const eligible = computed(
    () => !!session.user && session.user.type !== 'guest' && !session.suspended,
  );
  let controller;
  const panelUpdates = new Map();
  function clear() {
    controller?.abort();
    controller = null;
    panelUpdates.clear();
    state.rows = null;
    state.loading = false;
    state.failed = false;
    state.verifyingEntry = false;
  }
  async function refresh() {
    if (!eligible.value) return;
    const actor = captureSession();
    panelUpdates.clear();
    controller?.abort();
    const pending = (controller = new AbortController());
    const current = () => !pending.signal.aborted && isSessionCurrent(actor);
    state.loading = true;
    state.failed = false;
    try {
      const data = await api('/api/boards/series/mine', {
        signal: pending.signal,
        cache: 'no-store',
        isCurrent: current,
      });
      if (!current()) return;
      if (
        !Array.isArray(data?.series) ||
        !data.series.every(
          (row) =>
            isUuid(row?.id) &&
            isUuid(row.boardId) &&
            typeof row.name === 'string' &&
            Number.isSafeInteger(row.accessibleMeetingCount) &&
            row.accessibleMeetingCount > 0,
        )
      )
        throw new Error('INVALID_SERIES_LIST');
      // A newer detail read or submit acknowledgement can arrive while the
      // list request is in flight. Apply it only to the same accessible row.
      state.rows = data.series.map((row) => {
        const panel = panelUpdates.get(row.id);
        return panel?.boardId === row.boardId &&
          typeof row.analyticsReportAvailable === 'boolean'
          ? { ...row, ...panel.fields }
          : row;
      });
    } catch {
      if (current()) {
        state.rows = null;
        state.failed = true;
      }
    } finally {
      if (current()) {
        state.loading = false;
        state.verifyingEntry = false;
      }
    }
  }
  const routeScope = computed(() =>
    route.name === 'my-series' ? 'my-series' : route.path,
  );
  watch(
    [
      eligible,
      () => session.user?.id,
      () => session.sessionId,
      () => session.generation,
    ],
    clear,
    { flush: 'sync' },
  );
  watch(
    [
      eligible,
      () => session.user?.id,
      () => session.sessionId,
      () => session.generation,
      routeScope,
    ],
    () => {
      if (eligible.value && route.matched.length) {
        // A fresh read must authorize a deep link before starting its analytics.
        state.verifyingEntry = routeScope.value === 'my-series';
        refresh();
      }
    },
    { immediate: true },
  );
  function foreground() {
    if (document.visibilityState !== 'hidden' && !state.loading) refresh();
  }
  function setAnalyticsStatus(id, boardId, { available, jobStatus }) {
    const row = state.rows?.find(
      (row) => row.id === id && row.boardId === boardId,
    );
    if (!row) return;
    const fields = {
      analyticsReportAvailable: available,
      analyticsJobStatus: jobStatus,
    };
    Object.assign(row, fields);
    if (state.loading) panelUpdates.set(id, { boardId, fields });
  }
  onMounted(() => {
    window.addEventListener('focus', foreground);
    window.addEventListener('online', foreground);
    document.addEventListener('visibilitychange', foreground);
  });
  onBeforeUnmount(() => {
    clear();
    window.removeEventListener('focus', foreground);
    window.removeEventListener('online', foreground);
    document.removeEventListener('visibilitychange', foreground);
  });
  return { state, refresh, setAnalyticsStatus };
}
