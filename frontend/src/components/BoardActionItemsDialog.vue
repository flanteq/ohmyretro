<script setup>
import { ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import {
  captureSession,
  isSessionCurrent,
  report,
  session,
} from '../lib/session';
import { createHttpActionItems } from '../lib/http-action-items';
import ActionItemsDialog from './ActionItemsDialog.vue';
const props = defineProps({
  boardId: { type: String, required: true },
  series: Object,
  editItemId: String,
});
const emit = defineEmits(['close', 'denied', 'changed']);
const actor = captureSession(),
  dialog = ref(null);
const board = createHttpActionItems(props.boardId, {
  actorId: actor.actorId,
  isCurrent: () => isSessionCurrent(actor),
  onDenied: (id) => emit('denied', id),
  onChanged: (id) => emit('changed', id),
});
function foreground() {
  if (board.isCurrent() && document.visibilityState !== 'hidden')
    board.refresh();
}
watch(
  () => [
    session.generation,
    session.sessionId,
    session.suspended,
    session.user?.id,
  ],
  () => {
    if (!isSessionCurrent(actor)) {
      board.dispose();
      emit('close');
    }
  },
  { flush: 'sync' },
);
onMounted(async () => {
  await nextTick();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
  if (!props.editItemId) {
    dialog.value.openList();
    board.refresh();
    return;
  }
  const ready = await board.refresh();
  if (!board.isCurrent()) return;
  if (ready && (await dialog.value?.openEditor(props.editItemId))) return;
  if (!board.isCurrent()) return;
  if (board.readFailure.value) report(board.readFailure.value);
  else if (ready) emit('changed', props.boardId);
  emit('close');
});
onBeforeUnmount(() => {
  board.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <ActionItemsDialog
    ref="dialog"
    :board="board"
    :series="series"
    :editor-only="Boolean(editItemId)"
    offboard
    @close="emit('close')"
    @board-denied="board.deny"
    @changed="(id) => emit('changed', id)"
    @source-denied="(id) => emit('denied', id)"
    @item-missing="editItemId && emit('close')"
  />
</template>
