<script setup>
import { ref, onMounted, onBeforeUnmount, useId, nextTick } from 'vue';
import { t } from '../lib/i18n';
import Icon from './Icon.vue';
const props = defineProps({
  title: String,
  dismissOnBackdrop: { type: Boolean, default: false },
  showClose: { type: Boolean, default: true },
  closeDisabled: { type: Boolean, default: false },
  returnFocus: Object,
});
defineOptions({ inheritAttrs: false });
const emit = defineEmits(['close']);
const dialog = ref(null);
const titleId = useId();
let previousFocus;
let backdropPress,
  backdropReleased = false;
function requestClose() {
  if (!props.closeDisabled) emit('close');
}
function outside(event) {
  const element = event.currentTarget;
  // An inner control may have unmounted the dialog before its click bubbles.
  if (!element || event.target !== element) return false;
  const box = element.getBoundingClientRect();
  return (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  );
}
function pointerDown(event) {
  backdropReleased = false;
  backdropPress =
    props.dismissOnBackdrop && event.button === 0 && outside(event)
      ? { id: event.pointerId, x: event.clientX, y: event.clientY }
      : null;
}
function pointerUp(event) {
  backdropReleased = Boolean(
    backdropPress &&
    backdropPress.id === event.pointerId &&
    Math.hypot(
      event.clientX - backdropPress.x,
      event.clientY - backdropPress.y,
    ) <= 4 &&
    outside(event),
  );
  backdropPress = null;
}
function backdropClick(event) {
  const dismiss = backdropReleased && props.dismissOnBackdrop && outside(event);
  backdropReleased = false;
  if (dismiss) requestClose();
}
function pointerCancel() {
  backdropPress = null;
  backdropReleased = false;
}
onMounted(() => {
  previousFocus = props.returnFocus || document.activeElement;
  dialog.value.showModal();
});
onBeforeUnmount(async () => {
  dialog.value?.close();
  // Resolving a confirmation also resumes its caller's pending guard. Let that
  // continuation and its DOM update enable the original close button first.
  await nextTick();
  await nextTick();
  if (!previousFocus?.isConnected) return;
  if (
    document.activeElement !== document.body &&
    document.activeElement !== previousFocus
  )
    return;
  const activeDialog = document.activeElement?.closest('dialog');
  if (activeDialog && !activeDialog.contains(previousFocus)) return;
  if (previousFocus.closest('dialog')?.open === false) return;
  previousFocus.focus({ preventScroll: true });
});
</script>
<template>
  <Teleport to="body"
    ><dialog
      ref="dialog"
      v-bind="$attrs"
      class="modal"
      :aria-labelledby="titleId"
      @cancel.prevent="requestClose"
      @pointerdown="pointerDown"
      @pointerup="pointerUp"
      @pointercancel="pointerCancel"
      @click="backdropClick"
    >
      <div class="modal-header">
        <h2 :id="titleId">{{ title }}</h2>
        <button
          v-if="showClose"
          type="button"
          class="icon-button"
          :aria-label="t('app.close')"
          :disabled="closeDisabled"
          @click="requestClose"
        >
          <Icon name="close" />
        </button>
      </div>
      <slot /></dialog
  ></Teleport>
</template>
