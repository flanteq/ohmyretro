<script setup>
import { ref, onBeforeUnmount, useId } from 'vue';
import Modal from './Modal.vue';
const props = defineProps({
  label: { type: String, required: true },
  title: String,
  triggerClass: { type: String, default: 'button secondary' },
  width: { type: Number, default: 480 },
});
const trigger = ref(null),
  opened = ref(false),
  position = ref({});
const id = useId();
function close() {
  opened.value = false;
}
function place() {
  const bounds = trigger.value.getBoundingClientRect();
  const width = Math.min(props.width, window.innerWidth - 32);
  const top = Math.max(
    12,
    Math.min(bounds.bottom + 8, window.innerHeight - 240),
  );
  position.value = {
    width: `${width}px`,
    left: `${Math.max(16, Math.min(bounds.right - width, window.innerWidth - width - 16))}px`,
    top: `${top}px`,
    maxHeight: `calc(100dvh - ${top + 12}px)`,
  };
}
function open() {
  place();
  opened.value = true;
}
function resize() {
  if (opened.value) place();
}
window.addEventListener('resize', resize);
onBeforeUnmount(() => window.removeEventListener('resize', resize));
</script>
<template>
  <button
    ref="trigger"
    type="button"
    :class="triggerClass"
    :aria-label="label"
    aria-haspopup="dialog"
    :aria-expanded="opened"
    :aria-controls="opened ? id : undefined"
    @click="open"
  >
    <slot name="trigger">{{ label }}</slot>
  </button>
  <Modal
    v-if="opened"
    :id="id"
    :title="title || label"
    class="compact-popover"
    :style="position"
    @close="close"
    ><slot :close="close"
  /></Modal>
</template>
