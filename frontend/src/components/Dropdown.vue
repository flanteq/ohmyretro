<script setup>
import { ref, nextTick, watch, onBeforeUnmount, useId } from 'vue';
import Icon from './Icon.vue';
const props = defineProps({
  label: String,
  triggerClass: { type: String, default: 'dropdown-trigger' },
  disabled: Boolean,
  preserveFocus: Boolean,
  align: { type: String, default: 'start' },
  beforeOpen: Function,
});
const emit = defineEmits(['open', 'close']);
const root = ref(null),
  trigger = ref(null),
  menu = ref(null),
  open = ref(false),
  pending = ref(false);
const target = ref('body'),
  position = ref({}),
  id = useId();
let observer,
  openIntent = 0;
function inside(node) {
  return (
    node instanceof Node &&
    (root.value?.contains(node) || menu.value?.contains(node))
  );
}
function close(restoreFocus = false) {
  if (!open.value && !pending.value) return;
  ++openIntent;
  pending.value = false;
  open.value = false;
  if (restoreFocus) trigger.value?.focus({ preventScroll: true });
  emit('close');
}
function place() {
  if (!menu.value || !trigger.value) return;
  const box = trigger.value.getBoundingClientRect();
  const width = Math.min(Math.max(box.width, 240), window.innerWidth - 16);
  const below = Math.max(0, window.innerHeight - box.bottom - 14),
    above = Math.max(0, box.top - 14);
  const height = Math.min(menu.value.scrollHeight, 360);
  const flip = below < height && above > below;
  const maxHeight = Math.min(360, flip ? above : below);
  position.value = {
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    left: `${Math.max(8, Math.min(props.align === 'end' ? box.right - width : box.left, window.innerWidth - width - 8))}px`,
    top: `${flip ? box.top - Math.min(height, maxHeight) - 6 : box.bottom + 6}px`,
  };
}
function focusFirst() {
  const intent = openIntent;
  nextTick(() => {
    if (!open.value || props.disabled || intent !== openIntent) return;
    place();
    (
      menu.value?.querySelector('[aria-checked="true"]:not(:disabled)') ||
      items()[0]
    )?.focus({ preventScroll: true });
  });
}
function items() {
  return [
    ...(menu.value?.querySelectorAll('[role^="menuitem"]:not(:disabled)') ||
      []),
  ];
}
async function toggle() {
  if (open.value) return close();
  if (props.disabled || pending.value) return;
  const intent = ++openIntent;
  if (props.beforeOpen) {
    pending.value = true;
    let prepared = false;
    try {
      prepared = await props.beforeOpen();
    } catch {
      /* Preparation owns its feedback. */
    }
    if (intent !== openIntent) return;
    pending.value = false;
    if (!prepared || props.disabled) return;
  }
  target.value = root.value.closest('dialog') || 'body';
  open.value = true;
  emit('open');
  await nextTick();
  if (!open.value || props.disabled || intent !== openIntent) return;
  place();
  focusFirst();
  observer = new ResizeObserver(place);
  observer.observe(menu.value);
}
function outside(event) {
  if (!inside(event.target)) close();
}
function scroll(event) {
  if (!menu.value?.contains(event.target)) close();
}
function triggerEscape(event) {
  if (!open.value && !pending.value) return;
  event.preventDefault();
  event.stopPropagation();
  close(true);
}
function keyboard(event) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const options = items(),
    index = options.indexOf(document.activeElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? options.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) %
          options.length;
  options[next]?.focus();
}
function cleanup() {
  observer?.disconnect();
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('focusin', outside, true);
  document.removeEventListener('scroll', scroll, true);
  window.removeEventListener('resize', closeOnResize);
}
function closeOnResize() {
  close();
}
watch(
  () => open.value || pending.value,
  (value) => {
    cleanup();
    if (!value) return;
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    document.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', closeOnResize);
  },
  { flush: 'sync' },
);
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) close(props.preserveFocus && inside(document.activeElement));
  },
);
onBeforeUnmount(() => {
  ++openIntent;
  cleanup();
});
defineExpose({ close, focusFirst });
</script>
<template>
  <div ref="root" class="dropdown" :class="{ 'dropdown-open': open }">
    <button
      ref="trigger"
      type="button"
      :class="triggerClass"
      :aria-label="label"
      :disabled="disabled && !preserveFocus"
      :aria-disabled="disabled || undefined"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-busy="pending || undefined"
      :aria-controls="open ? id : undefined"
      @click="toggle"
      @keydown.down.prevent="!open && toggle()"
      @keydown.up.prevent="!open && toggle()"
      @keydown.esc="triggerEscape"
    >
      <slot name="trigger"
        ><span>{{ label }}</span
        ><Icon name="down" :size="14"
      /></slot>
    </button>
    <Teleport :to="target">
      <div
        v-if="open"
        :id="id"
        ref="menu"
        class="dropdown-menu"
        role="menu"
        :aria-label="label"
        :style="position"
        @keydown="keyboard"
        @pointerdown.self.prevent
      >
        <slot :close="close" :focus-first="focusFirst" />
      </div>
    </Teleport>
  </div>
</template>
