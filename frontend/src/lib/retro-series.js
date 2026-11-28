import { reactive } from 'vue';
import { api } from './api';
import { boardActionItemsReadDenied } from './http-action-items';
import { sourceRead } from './board-privacy';
import { createBoardLifecycle } from './board-lifecycle';

// Each mounted surface owns its reads; a stale page/session cannot publish data.
export function createSeriesResource({ isCurrent, onDenied, request = api }) {
  const state = reactive({ data: null, loading: false, error: null });
  let sequence = 0,
    disposed = false,
    controller;
  let anchor,
    lifecycle = createBoardLifecycle();
  const current = () => !disposed && isCurrent();
  async function read(path) {
    if (!current()) return null;
    const nextAnchor = path.match(/^\/api\/boards\/([^/]+)/)?.[1];
    if (nextAnchor !== anchor) {
      anchor = nextAnchor;
      lifecycle = createBoardLifecycle();
      state.data = null;
    }
    const id = ++sequence;
    controller?.abort();
    const pending = new AbortController();
    controller = pending;
    state.loading = true;
    state.error = null;
    try {
      const data = await request(path, {
        signal: pending.signal,
        cache: 'no-store',
      });
      if (!current() || id !== sequence || pending.signal.aborted) return null;
      lifecycle.observe(data);
      state.data = sourceRead(data);
      return state.data;
    } catch (error) {
      if (!current() || id !== sequence || pending.signal.aborted) return null;
      state.error = error;
      if (boardActionItemsReadDenied(error)) {
        state.data = null;
        onDenied?.(error);
      }
      return null;
    } finally {
      if (current() && id === sequence) state.loading = false;
    }
  }
  function dispose() {
    disposed = true;
    sequence++;
    controller?.abort();
    state.data = null;
    state.loading = false;
  }
  return {
    state,
    read,
    dispose,
    get lifecycleGeneration() {
      return lifecycle.generation;
    },
  };
}
