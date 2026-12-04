<script setup>
import {
  computed,
  ref,
  nextTick,
  onBeforeUnmount,
  onMounted,
  watch,
} from 'vue';
import { RouterLink } from 'vue-router';
import { captureSession, isSessionCurrent } from '../lib/session';
import { createSeriesResource } from '../lib/retro-series';
import { isUuid } from '../lib/action-items';
import { t } from '../lib/i18n';
import Icon from './Icon.vue';
const props = defineProps({
  boardId: { type: String, required: true },
  isCurrent: { type: Function, default: () => true },
  menuOnly: Boolean,
  disabled: Boolean,
  refreshKey: [String, Number],
  quietLoading: Boolean,
});
const emit = defineEmits(['continue']);
const actionButton = ref(null),
  dataBoardId = ref(null);
let refreshSequence = 0;
const actor = captureSession();
const current = () => props.isCurrent() && isSessionCurrent(actor);
const context = createSeriesResource({ isCurrent: current });
const continuation = computed(() =>
  current() && dataBoardId.value === props.boardId
    ? context.state.data?.continuation
    : null,
);
const nextBoard = computed(() => {
  const board = continuation.value?.existingBoard;
  return isUuid(board?.id) && board.url === `/board/${board.id}` ? board : null;
});
async function refresh() {
  if (props.disabled || !current()) return;
  const sequence = ++refreshSequence;
  const boardId = props.boardId;
  const data = await context.read(`/api/boards/${boardId}/continuation`);
  if (!current() || sequence !== refreshSequence || boardId !== props.boardId)
    return;
  if (data) dataBoardId.value = boardId;
  await nextTick();
  if (
    !props.menuOnly ||
    props.disabled ||
    !current() ||
    sequence !== refreshSequence ||
    context.state.loading
  )
    return;
  const button = actionButton.value;
  const menu = button?.closest('[role="menu"]');
  const trigger = document.activeElement;
  // The asynchronous first item may arrive after Dropdown's initial focus pass.
  // Move only from this menu's trigger, never from another chosen menu action.
  if (
    menu?.id &&
    trigger?.getAttribute('aria-controls') === menu.id &&
    trigger.getAttribute('aria-expanded') === 'true'
  )
    button.focus({ preventScroll: true });
}
function continueSeries() {
  if (
    current() &&
    !props.disabled &&
    !context.state.loading &&
    !context.state.error &&
    continuation.value?.canContinue
  )
    emit('continue');
}
function foreground() {
  if (!props.menuOnly && document.visibilityState !== 'hidden') refresh();
}
watch(() => [props.boardId, props.disabled, props.refreshKey], refresh);
onMounted(() => {
  refresh();
  if (!props.menuOnly) {
    window.addEventListener('focus', foreground);
    window.addEventListener('online', foreground);
    document.addEventListener('visibilitychange', foreground);
  }
});
onBeforeUnmount(() => {
  ++refreshSequence;
  context.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <p
    v-if="context.state.loading && !(quietLoading && nextBoard)"
    class="hint"
    :class="{
      'visually-hidden':
        quietLoading && !continuation?.canContinue && !nextBoard,
    }"
    role="status"
  >
    {{ t('app.loading') }}
  </p>
  <template v-else-if="context.state.error">
    <button
      ref="actionButton"
      type="button"
      :role="menuOnly ? 'menuitem' : undefined"
      :class="menuOnly ? undefined : 'button secondary full-width'"
      :disabled="disabled"
      @click="refresh"
    >
      {{ t('app.retry') }}
    </button>
  </template>
  <button
    v-else-if="continuation?.canContinue"
    ref="actionButton"
    type="button"
    :role="menuOnly ? 'menuitem' : undefined"
    :class="menuOnly ? undefined : 'button primary full-width'"
    :disabled="disabled"
    @click="continueSeries"
  >
    <Icon name="plus" :size="16" />{{ t('app.series.continue') }}
  </button>
  <RouterLink
    v-else-if="!menuOnly && nextBoard && !disabled"
    :to="nextBoard.url"
    class="button secondary full-width"
    :title="nextBoard.name"
    >{{ t('app.series.nextMeeting') }}</RouterLink
  >
</template>
