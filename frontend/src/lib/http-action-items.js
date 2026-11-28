import { reactive, ref } from 'vue';
import { api, createBoardApiScope } from './api';
import { boardCommandApplied, boardCommandFailure } from './board-command';
import { replaceById, applyBoardEvent } from './board-state';
import { sourceRead } from './board-privacy';
import { onCalendarChange } from './display-time';
import {
  createBoardLifecycle,
  capturedLifecycle,
  sameLifecycle,
} from './board-lifecycle';

export const boardActionItemsReadDenied = (error) =>
  (error?.status === 403 && error.code === 'ACCESS_DENIED') ||
  (error?.status === 404 && error.code === 'BOARD_NOT_FOUND');

// A mounted HTTP viewer shares the dialog's existing command interface, without
// a socket, admission, qualification or snapshot subscription.
export function createHttpActionItems(
  boardId,
  {
    actorId,
    isCurrent: actorCurrent,
    onDenied,
    onChanged,
    request = api,
    mutation,
  },
) {
  const state = reactive({
    board: { id: boardId },
    actionItems: [],
    cards: [],
  });
  const ready = ref(false),
    busy = ref(false),
    loading = ref(false),
    loaded = ref(false),
    readFailure = ref(null),
    myRole = ref(null);
  let disposed = false,
    denied = false,
    sequence = 0,
    activeRead;
  const isCurrent = () => !disposed && !denied && actorCurrent();
  const mutate = mutation || createBoardApiScope(actorId, isCurrent);
  const lifecycle = createBoardLifecycle();
  function clear() {
    ready.value = false;
    state.actionItems = [];
    state.cards = [];
    state.board = { id: boardId };
  }
  function deny() {
    if (!isCurrent()) return;
    denied = true;
    sequence++;
    loading.value = false;
    clear();
    mutate.dispose?.();
    onDenied?.(boardId);
  }
  async function read() {
    if (!isCurrent()) return false;
    const requestId = ++sequence;
    loading.value = true;
    ready.value = false;
    readFailure.value = null;
    try {
      const result = sourceRead(
        await request(`/api/boards/${boardId}/action-items`),
      );
      if (!isCurrent() || requestId !== sequence) return false;
      if (result.board?.id !== boardId || !Array.isArray(result.items))
        throw new Error('PROTOCOL_MISMATCH');
      lifecycle.observe(result);
      state.board = {
        ...result.board,
        ...(lifecycle.generation === undefined
          ? {}
          : { lifecycleGeneration: lifecycle.generation }),
      };
      state.today = result.today || '';
      state.timeZone = result.timeZone;
      state.actionItems = result.items;
      state.actionItemAuthority = (state.actionItemAuthority || 0) + 1;
      loaded.value = true;
      ready.value = true;
      return true;
    } catch (error) {
      if (!isCurrent() || requestId !== sequence) return false;
      if (boardActionItemsReadDenied(error)) deny();
      else readFailure.value = error;
      return false;
    } finally {
      if (requestId === sequence) loading.value = false;
    }
  }
  function refresh(force = false) {
    if (activeRead && !force) return activeRead;
    const promise = read();
    activeRead = promise;
    promise.finally(() => {
      if (activeRead === promise) activeRead = null;
    });
    return promise;
  }
  function forgetActionItem(id, readAgain = true) {
    if (!isCurrent()) return;
    sequence++;
    activeRead = null;
    loading.value = false;
    applyBoardEvent(state, 'event:action-item:delete', { id, boardId });
    if (readAgain) {
      onChanged?.(boardId);
      refresh(true);
    }
  }
  async function command(operation, payload) {
    if (
      ![
        'action-item:update',
        'action-item:status:set',
        'action-item:delete',
      ].includes(operation)
    )
      return boardCommandFailure('ACTION_ITEM_CREATE_FORBIDDEN');
    if (!isCurrent())
      return boardCommandFailure('COMMAND_CANCELLED', 'cancelled');
    if (busy.value || !ready.value) return boardCommandFailure('COMMAND_BUSY');
    if (
      Object.hasOwn(payload, 'expectedLifecycleGeneration') &&
      !sameLifecycle(payload.expectedLifecycleGeneration, lifecycle.generation)
    )
      return boardCommandFailure('BOARD_LIFECYCLE_STALE');
    busy.value = true;
    const ticket = lifecycle.epoch;
    try {
      const metadata = operation === 'action-item:update';
      const removing = operation === 'action-item:delete';
      const outcome = await mutate(
        `/api/boards/${boardId}/action-items/${payload.actionItemId}${metadata || removing ? '' : '/status'}`,
        {
          boardId,
          operation,
          method: removing ? 'DELETE' : metadata ? 'PATCH' : 'POST',
          body: {
            ...capturedLifecycle(
              Object.hasOwn(payload, 'expectedLifecycleGeneration')
                ? payload.expectedLifecycleGeneration
                : lifecycle.generation,
            ),
            expectedVersion: payload.expectedVersion,
            ...(removing
              ? { confirmed: payload.confirmed }
              : metadata
                ? { patch: payload.patch }
                : { status: payload.status }),
          },
          isCurrent: () => isCurrent() && lifecycle.current(ticket),
        },
      );
      if (!isCurrent() || !lifecycle.current(ticket))
        return boardCommandFailure('COMMAND_CANCELLED', 'cancelled');
      if (boardCommandApplied(outcome) && outcome.value) {
        const { sourceCard, ...common } = outcome.value;
        replaceById(state.actionItems, common);
      }
      if (
        (boardCommandApplied(outcome) && outcome.result?.resourceGone) ||
        outcome.code === 'ACTION_ITEM_NOT_FOUND'
      )
        forgetActionItem(payload.actionItemId, false);
      // Write-forbidden does not imply read denial. Fresh reads decide access.
      await refresh(true);
      if (!lifecycle.current(ticket))
        return boardCommandFailure('BOARD_LIFECYCLE_STALE', 'cancelled');
      if (
        (boardCommandApplied(outcome) ||
          outcome.code === 'ACTION_ITEM_NOT_FOUND') &&
        isCurrent()
      )
        onChanged?.(boardId);
      return outcome;
    } finally {
      busy.value = false;
    }
  }
  const stopCalendar = onCalendarChange(() => {
    if (isCurrent()) refresh(true);
  });
  function dispose() {
    stopCalendar();
    disposed = true;
    sequence++;
    clear();
    mutate.dispose?.();
  }
  return {
    state,
    ready,
    busy,
    loading,
    loaded,
    readFailure,
    myRole,
    isCurrent,
    command,
    refresh,
    forgetActionItem,
    deny,
    dispose,
    get lifecycleGeneration() {
      return lifecycle.generation;
    },
  };
}
