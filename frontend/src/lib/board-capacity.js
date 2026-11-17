import { reactive } from 'vue';

export const CAPACITY_FRESH_MS = 15000;
export function validCapacity(value) {
  return Boolean(
    value &&
    ['used', 'max', 'free', 'perBoardMax', 'asOf'].every((key) =>
      Number.isSafeInteger(value[key]),
    ) &&
    value.used >= 0 &&
    value.max > 0 &&
    value.perBoardMax > 0 &&
    value.used <= value.max &&
    value.free === value.max - value.used &&
    value.asOf > 0 &&
    value.asOf <= 8640000000000000,
  );
}

// One page owns the snapshot. Its form shares this state and these exact reads.
export function createBoardCapacity({
  request,
  isCurrent,
  now = () => performance.now(),
}) {
  const state = reactive({
    snapshot: null,
    loading: false,
    stale: false,
    failed: false,
  });
  const inflight = new Map();
  let disposed = false,
    sequence = 0,
    pending = 0,
    timer,
    receivedAt;
  const current = () => !disposed && isCurrent();
  function read(path) {
    if (!current()) return Promise.resolve(null);
    if (inflight.has(path)) return inflight.get(path);
    const id = ++sequence;
    state.loading = true;
    state.failed = false;
    if (state.snapshot) state.stale = true;
    pending++;
    const promise = Promise.resolve()
      .then(() => request(path))
      .then((result) => {
        if (!current()) return null;
        const value = result?.capacity;
        if (!validCapacity(value)) {
          if (id === sequence) {
            state.failed = true;
            state.stale = Boolean(state.snapshot);
          }
        } else if (!state.snapshot || value.asOf > state.snapshot.asOf) {
          state.snapshot = Object.fromEntries(
            ['used', 'max', 'free', 'perBoardMax', 'asOf'].map((key) => [
              key,
              value[key],
            ]),
          );
          state.failed = false;
          state.stale = false;
          clearTimeout(timer);
          receivedAt = now();
          const expire = () => {
            if (!current()) return;
            const remaining = CAPACITY_FRESH_MS - (now() - receivedAt);
            if (remaining > 0) timer = setTimeout(expire, remaining);
            else state.stale = true;
          };
          timer = setTimeout(expire, CAPACITY_FRESH_MS);
        } else if (id === sequence) {
          state.stale = now() - receivedAt >= CAPACITY_FRESH_MS;
        }
        return result;
      })
      .catch((error) => {
        if (current() && id === sequence) {
          state.failed = true;
          state.stale = Boolean(state.snapshot);
        }
        throw error;
      })
      .finally(() => {
        if (inflight.get(path) === promise) inflight.delete(path);
        pending--;
        if (current()) state.loading = pending > 0;
      });
    inflight.set(path, promise);
    return promise;
  }
  function dispose() {
    disposed = true;
    clearTimeout(timer);
    inflight.clear();
    state.snapshot = null;
    state.loading = false;
    state.stale = false;
    state.failed = false;
  }
  return { state, read, dispose };
}
