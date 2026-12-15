<script setup>
import { ref, watch, nextTick, onBeforeUnmount } from 'vue';
import Icon from './Icon.vue';
const props = defineProps({
  id: { type: String, required: true },
  label: { type: String, required: true },
  text: { type: String, required: true },
  triggerClass: { type: String, default: 'hint-tooltip-trigger' },
  disabled: Boolean,
});
const trigger = ref(null),
  tooltip = ref(null),
  open = ref(false);
const overlayTarget = ref('body');
const position = ref({ left: '8px', top: '8px', visibility: 'hidden' });
let pinned = false,
  focused = false,
  hovered = false,
  tipHovered = false,
  hideTimer;
function setTrigger(element) {
  trigger.value = element?.$el || element;
}
watch(
  trigger,
  (element) => {
    overlayTarget.value = element?.closest('dialog') || 'body';
  },
  { flush: 'post' },
);
function pointerEnter(event) {
  if (event.pointerType !== 'touch') {
    hovered = true;
    show();
  }
}
function pointerLeave() {
  hovered = false;
  leave();
}
function focus() {
  focused = true;
  show();
}
function blur() {
  focused = false;
  leave();
}
function stopHide() {
  clearTimeout(hideTimer);
}
function close() {
  stopHide();
  open.value = false;
  pinned = false;
}
function place() {
  if (!open.value || !trigger.value?.getClientRects().length || !tooltip.value)
    return;
  const anchor = trigger.value.getBoundingClientRect();
  const box = tooltip.value.getBoundingClientRect();
  const width = document.documentElement.clientWidth;
  const height = window.innerHeight;
  const below = anchor.bottom + 8;
  const top =
    below + box.height <= height - 8 ? below : anchor.top - box.height - 8;
  position.value = {
    left: `${Math.max(8, Math.min(anchor.right - box.width, width - box.width - 8))}px`,
    top: `${Math.max(8, Math.min(top, height - box.height - 8))}px`,
    visibility: 'visible',
  };
}
async function show() {
  if (props.disabled) return;
  overlayTarget.value = trigger.value?.closest('dialog') || 'body';
  stopHide();
  if (!open.value) position.value.visibility = 'hidden';
  open.value = true;
  await nextTick();
  place();
}
function leave() {
  stopHide();
  if (!pinned && !focused && !hovered && !tipHovered)
    hideTimer = setTimeout(close, 120);
}
function toggle() {
  if (pinned) close();
  else {
    pinned = true;
    show();
  }
}
function outside(event) {
  if (
    !trigger.value?.contains(event.target) &&
    !tooltip.value?.contains(event.target)
  )
    close();
}
function escape(event) {
  if (!open.value || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  close();
}
watch(open, (active, _, cleanup) => {
  if (!active) return;
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside, true);
  document.addEventListener('keydown', escape, true);
  document.addEventListener('scroll', place, true);
  window.addEventListener('resize', place);
  window.addEventListener('blur', close);
  cleanup(() => {
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('focusin', outside, true);
    document.removeEventListener('keydown', escape, true);
    document.removeEventListener('scroll', place, true);
    window.removeEventListener('resize', place);
    window.removeEventListener('blur', close);
  });
});
watch(
  () => props.text,
  () => {
    if (open.value) nextTick(place);
  },
);
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) close();
    else if (focused || hovered) show();
  },
);
onBeforeUnmount(stopHide);
</script>
<template>
  <slot
    v-if="$slots.trigger"
    name="trigger"
    v-bind="{
      setTrigger,
      describedBy: disabled ? undefined : id,
      onPointerEnter: pointerEnter,
      onPointerLeave: pointerLeave,
      onFocus: focus,
      onBlur: blur,
    }"
  />
  <button
    v-else
    ref="trigger"
    type="button"
    :class="triggerClass"
    :aria-label="label"
    :aria-describedby="disabled ? undefined : id"
    :aria-expanded="open"
    :aria-controls="id"
    :disabled="disabled"
    @pointerenter="pointerEnter"
    @pointerleave="pointerLeave"
    @focus="focus"
    @blur="blur"
    @click="toggle"
  >
    <slot><Icon name="info" :size="15" /></slot>
  </button>
  <Teleport :to="overlayTarget">
    <span
      v-show="open"
      :id="id"
      ref="tooltip"
      role="tooltip"
      class="hint-tooltip"
      :style="position"
      @pointerenter="
        tipHovered = true;
        stopHide();
      "
      @pointerleave="
        tipHovered = false;
        leave();
      "
      >{{ text }}</span
    >
  </Teleport>
</template>
