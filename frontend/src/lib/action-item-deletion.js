import { ref, shallowRef } from 'vue';
import { confirmAction, dismissConfirmation } from './confirmation';
import {
  boardCommandApplied,
  boardCommandError,
  boardCommandFailure,
} from './board-command';
import { t } from './i18n';
import {
  boardGeneration,
  capturedLifecycle,
  sameLifecycle,
} from './board-lifecycle';

// A confirmed immutable target belongs to this mounted identity. An unrelated
// selection/read cannot redirect it or settle a lost command acknowledgement.
export function createActionItemDeletion({
  command,
  readCurrent,
  forget,
  isCurrent,
  onReadError,
  report,
  confirm = confirmAction,
  getGeneration = (item) => boardGeneration(item?.board),
}) {
  const pending = shallowRef(null),
    unknown = ref(false),
    expired = ref(false),
    busy = ref(false),
    confirming = ref(false);
  let generation = 0;
  let confirmationId;
  const current = (epoch) => epoch === generation && isCurrent();
  function clear() {
    generation++;
    if (confirming.value) dismissConfirmation();
    confirming.value = false;
    pending.value = null;
    unknown.value = false;
    expired.value = false;
    busy.value = false;
  }
  function noticeDeleted(id) {
    if (confirming.value && confirmationId === id) dismissConfirmation();
  }
  async function read(id, epoch) {
    try {
      return await readCurrent(id);
    } catch (error) {
      if (current(epoch)) {
        onReadError?.(error, id);
        report?.(error);
      }
      return null;
    }
  }
  async function retry() {
    if (!pending.value || busy.value || expired.value || !isCurrent())
      return null;
    const intent = pending.value,
      epoch = generation;
    busy.value = true;
    let outcome;
    try {
      try {
        outcome = await command('action-item:delete', intent);
      } catch {
        outcome = boardCommandFailure('COMMIT_UNKNOWN', 'unknown');
      }
      if (!current(epoch)) return null;
      expired.value = outcome.code === 'COMMAND_EXPIRED';
      unknown.value = outcome.status === 'unknown' || expired.value;
      if (!unknown.value) pending.value = null;
      if (
        boardCommandApplied(outcome) ||
        outcome.code === 'ACTION_ITEM_NOT_FOUND'
      )
        forget(intent.actionItemId);
      if (!boardCommandApplied(outcome) && outcome.status !== 'cancelled')
        report?.(boardCommandError(outcome));
      return outcome;
    } finally {
      if (current(epoch)) busy.value = false;
    }
  }
  async function remove(item) {
    if (
      pending.value ||
      busy.value ||
      confirming.value ||
      !isCurrent() ||
      !item?.capabilities?.canDelete
    )
      return null;
    const epoch = generation;
    let candidate = item;
    while (current(epoch) && candidate?.capabilities?.canDelete) {
      const target = {
        id: candidate.id,
        boardId: candidate.boardId,
        version: candidate.version,
        title: candidate.title,
        ...capturedLifecycle(getGeneration(candidate)),
      };
      confirming.value = true;
      confirmationId = target.id;
      const accepted = await confirm(t('app.actionItems.deleteTitle'), {
        cancelLabel: t('app.doNotDelete'),
        message: t('app.actionItems.deleteItemMessage').replace(
          '{title}',
          target.title,
        ),
        confirmLabel: t('app.delete'),
        danger: true,
      });
      if (!current(epoch)) return null;
      confirming.value = false;
      confirmationId = null;
      if (!accepted) return null;
      const latest = await read(target.id, epoch);
      if (!current(epoch) || !latest) return null;
      if (
        !sameLifecycle(
          target.expectedLifecycleGeneration,
          getGeneration(latest),
        )
      ) {
        const outcome = boardCommandFailure('BOARD_LIFECYCLE_STALE');
        report?.(boardCommandError(outcome));
        return outcome;
      }
      if (!latest.capabilities?.canDelete) {
        report?.(
          boardCommandError(
            boardCommandFailure('ACTION_ITEM_DELETE_FORBIDDEN'),
          ),
        );
        return null;
      }
      if (latest.version !== target.version) {
        candidate = latest;
        continue;
      }
      pending.value = Object.freeze({
        boardId: target.boardId,
        actionItemId: target.id,
        expectedVersion: target.version,
        confirmed: true,
        ...capturedLifecycle(target.expectedLifecycleGeneration),
      });
      const outcome = await retry();
      if (!current(epoch) || outcome?.code !== 'ACTION_ITEM_VERSION_CONFLICT')
        return outcome;
      candidate = await read(target.id, epoch);
    }
    return null;
  }
  return {
    pending,
    unknown,
    expired,
    busy,
    confirming,
    remove,
    retry,
    clear,
    noticeDeleted,
  };
}
