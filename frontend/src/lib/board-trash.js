import { reactive } from 'vue';
import { api, boardApi } from './api';
import { createBoardIntent, boardCommandApplied } from './board-command';
import { createBoardLifecycle, lifecycleGeneration } from './board-lifecycle';
import {
  confirmAction,
  confirmation,
  dismissConfirmation,
} from './confirmation';
import { t } from './i18n';

function trashRow(row) {
  if (
    !row ||
    typeof row.id !== 'string' ||
    !row.id ||
    typeof row.name !== 'string' ||
    !['created', 'brainstorm', 'voting', 'discussion', 'closed'].includes(
      row.phase,
    ) ||
    lifecycleGeneration(row.lifecycleGeneration) === undefined ||
    lifecycleGeneration(row.revision) === undefined ||
    !Number.isFinite(Date.parse(row.trashedAt)) ||
    !Number.isFinite(Date.parse(row.purgeAfter)) ||
    typeof row.canRestore !== 'boolean'
  )
    throw new Error('PROTOCOL_MISMATCH');
  return Object.freeze({ ...row });
}
function trashList(value) {
  const page = value?.pagination;
  if (
    !Array.isArray(value?.items) ||
    value.items.length > 12 ||
    !page ||
    !Number.isSafeInteger(page.total) ||
    page.total < 0 ||
    !Number.isSafeInteger(page.pages) ||
    page.pages < 1 ||
    !Number.isSafeInteger(page.page) ||
    page.page < 1 ||
    page.page > page.pages
  )
    throw new Error('PROTOCOL_MISMATCH');
  return {
    items: value.items.map(trashRow),
    pagination: { ...page },
    snapshot:
      typeof value.snapshot === 'string' &&
      /^[a-f0-9]{64}$/.test(value.snapshot)
        ? value.snapshot
        : null,
  };
}

// One mounted owner's trash view. No admission, preview or board subscription.
export function createBoardTrash({
  actorId,
  isCurrent,
  request = api,
  mutate = boardApi,
  confirm = confirmAction,
  onChanged,
}) {
  const state = reactive({
    items: [],
    pagination: { total: 0, page: 1, pages: 1 },
    snapshot: null,
    loading: false,
    loaded: false,
    fresh: false,
    busy: false,
    confirming: false,
    pending: null,
    expired: false,
    error: '',
    notice: '',
  });
  const lifecycles = new Map();
  let disposed = false,
    sequence = 0,
    attempts = 0,
    ownConfirmation;
  const current = () => !disposed && isCurrent();
  const locked = () => state.busy || state.confirming || Boolean(state.pending);
  const canClear = () =>
    state.fresh && state.pagination.total > 0 && Boolean(state.snapshot);
  async function read(page = state.pagination.page) {
    if (!current()) return false;
    const id = ++sequence;
    state.loading = true;
    state.fresh = false;
    state.error = '';
    try {
      const value = await request(`/api/boards/trash?page=${page}`, {
        cache: 'no-store',
        isCurrent: current,
      });
      if (!current() || id !== sequence) return false;
      const data = trashList(value);
      for (const row of data.items) {
        const lifecycle = lifecycles.get(row.id) || createBoardLifecycle();
        lifecycle.observe(row);
        lifecycles.set(row.id, lifecycle);
      }
      state.items = data.items;
      state.pagination = data.pagination;
      state.snapshot = data.snapshot;
      state.loaded = state.fresh = true;
      return true;
    } catch (error) {
      if (!current() || id !== sequence) return false;
      state.items = [];
      state.error = error.code || error.message || 'SERVER_ERROR';
      return false;
    } finally {
      if (id === sequence) state.loading = false;
    }
  }
  function forget() {
    state.pending = null;
    state.expired = false;
    attempts = 0;
  }
  function validReply(value, pending) {
    if (
      value.boardId !== pending.boardId ||
      value.commandId !== pending.intent.commandId
    )
      return false;
    if (pending.operation === 'purge')
      return (
        value.message === 'BOARD_PURGED' &&
        value.lifecycle?.state === 'purged' &&
        value.result?.resourceGone === true
      );
    try {
      return (
        value.message === 'BOARD_RESTORED' &&
        value.lifecycle?.state === 'active' &&
        lifecycleGeneration(value.lifecycleGeneration) ===
          value.lifecycle.generation &&
        BigInt(value.lifecycle.generation) ===
          BigInt(pending.intent.payload.expectedLifecycleGeneration) + 1n
      );
    } catch {
      return false;
    }
  }
  async function retry() {
    const pending = state.pending;
    if (!current() || !pending || state.busy || state.expired) return false;
    const lifecycle = lifecycles.get(pending.boardId);
    const valid = () => current() && lifecycle?.current(pending.ticket);
    if (!valid()) {
      forget();
      state.error = 'BOARD_LIFECYCLE_STALE';
      return false;
    }
    state.busy = true;
    state.error = '';
    try {
      const result = await mutate(
        pending.operation === 'restore'
          ? `/api/boards/${encodeURIComponent(pending.boardId)}/restore`
          : `/api/boards/trash/${encodeURIComponent(pending.boardId)}`,
        {
          actorId,
          boardId: pending.boardId,
          operation: `board:${pending.operation}`,
          method: pending.operation === 'restore' ? 'POST' : 'DELETE',
          intent: pending.intent,
          autoAttempts: attempts,
          isCurrent: valid,
          validateReply: (value) => validReply(value, pending),
        },
      );
      if (!current()) return false;
      if (!valid()) {
        forget();
        state.error = 'BOARD_LIFECYCLE_STALE';
        return false;
      }
      if (boardCommandApplied(result)) {
        if (!validReply(result, pending)) throw new Error('PROTOCOL_MISMATCH');
        forget();
        state.notice = pending.operation;
        state.fresh = false;
        state.items = state.items.filter((row) => row.id !== pending.boardId);
        onChanged?.(result);
        await read();
        return true;
      }
      attempts = result.autoAttempts || attempts;
      if (result.status === 'unknown' || result.code === 'COMMAND_EXPIRED') {
        state.expired = result.code === 'COMMAND_EXPIRED';
        state.error = result.code || 'COMMIT_UNKNOWN';
      } else {
        forget();
        await read();
        state.error = result.code || 'SERVER_ERROR';
      }
      return false;
    } catch (error) {
      if (current())
        state.error = error.code || error.message || 'COMMIT_UNKNOWN';
      // Keep the frozen identity on an unclassified transport/protocol failure.
      return false;
    } finally {
      state.busy = false;
    }
  }
  async function act(row, operation) {
    if (
      !current() ||
      locked() ||
      !state.fresh ||
      !['restore', 'purge'].includes(operation)
    )
      return false;
    const target = trashRow(row),
      lifecycle = lifecycles.get(target.id),
      ticket = lifecycle?.epoch;
    if (
      !lifecycle ||
      lifecycle.generation !== target.lifecycleGeneration ||
      !state.items.some(
        (item) =>
          item.id === target.id &&
          item.revision === target.revision &&
          item.lifecycleGeneration === target.lifecycleGeneration,
      )
    ) {
      state.error = 'BOARD_LIFECYCLE_STALE';
      return false;
    }
    if (operation === 'restore' && !target.canRestore) return false;
    // Both CAS values belong to the row seen BEFORE the asynchronous dialog.
    const body = Object.freeze({
      expectedRevision: target.revision,
      expectedLifecycleGeneration: target.lifecycleGeneration,
      confirmed: true,
    });
    state.confirming = true;
    state.notice = '';
    try {
      const pending = confirm(t(`app.trash.${operation}Title`), {
        message: t(`app.trash.${operation}Message`).replace(
          '{boardName}',
          () => target.name,
        ),
        confirmLabel: t(`app.trash.${operation}`),
        ...(operation === 'purge' ? { cancelLabel: t('app.doNotDelete') } : {}),
        danger: operation === 'purge',
      });
      ownConfirmation = confirmation.value;
      if (!(await pending) || !current()) return false;
      if (!lifecycle.current(ticket)) {
        state.error = 'BOARD_LIFECYCLE_STALE';
        return false;
      }
      state.pending = Object.freeze({
        boardId: target.id,
        name: target.name,
        operation,
        ticket,
        intent: createBoardIntent(
          actorId,
          target.id,
          `board:${operation}`,
          body,
        ),
      });
    } finally {
      state.confirming = false;
      ownConfirmation = null;
    }
    return retry();
  }
  async function clear() {
    if (!current() || locked() || !canClear()) return false;
    const snapshot = state.snapshot;
    const total = state.pagination.total;
    state.confirming = true;
    state.notice = '';
    try {
      const decision = confirm(t('app.trash.clearTitle'), {
        message: t('app.trash.clearMessage'),
        confirmLabel: t('app.trash.clear'),
        cancelLabel: t('app.doNotDelete'),
        danger: true,
      });
      ownConfirmation = confirmation.value;
      if (!(await decision) || !current()) return false;
      state.busy = true;
    } finally {
      state.confirming = false;
      ownConfirmation = null;
    }
    state.error = '';
    try {
      const result = await request('/api/boards/trash', {
        method: 'DELETE',
        body: { confirmed: true, snapshot },
        isCurrent: current,
      });
      if (!current()) return false;
      if (result?.message !== 'BOARD_TRASH_CLEARED' || result.deleted !== total)
        throw new Error('PROTOCOL_MISMATCH');
      state.notice = 'clear';
      state.items = [];
      onChanged?.(result);
      await read(1);
      return true;
    } catch (error) {
      if (!current()) return false;
      const code = error.code || error.message;
      const stale = code === 'BOARD_DELETE_CONFIRMATION_CHANGED';
      const refreshed = await read(1);
      if (!current()) return false;
      if (stale) state.error = 'BOARD_TRASH_CLEAR_CHANGED';
      else if (error.status >= 400 && error.status < 500) state.error = code;
      else {
        onChanged?.();
        if (!refreshed || state.pagination.total > 0)
          state.error = 'BOARD_TRASH_CLEAR_UNKNOWN';
      }
      return false;
    } finally {
      state.busy = false;
    }
  }
  function showCurrent() {
    if (!current() || state.busy || !state.expired) return;
    forget();
    return read();
  }
  function dispose() {
    disposed = true;
    sequence++;
    if (ownConfirmation && confirmation.value === ownConfirmation)
      dismissConfirmation();
    state.items = [];
  }
  return {
    state,
    read,
    act,
    clear,
    retry,
    showCurrent,
    dispose,
    locked,
    canClear,
  };
}
