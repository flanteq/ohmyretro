<script setup>
import { ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { captureSession, isSessionCurrent, session } from '../lib/session';
import { createHttpActionItems } from '../lib/http-action-items';
import ActionItemsDialog from './ActionItemsDialog.vue';
const props = defineProps({
  boardId: { type: String, required: true },
  series: Object,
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
  dialog.value.openList();
  board.refresh();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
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
    offboard
    @close="emit('close')"
    @board-denied="board.deny"
    @changed="(id) => emit('changed', id)"
    @source-denied="(id) => emit('denied', id)"
  />
</template>
