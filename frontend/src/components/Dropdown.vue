<script setup>
import { ref, nextTick, watch, onBeforeUnmount, useId } from 'vue';
import Icon from './Icon.vue';
const props = defineProps({
  label: String,
  triggerClass: { type: String, default: 'dropdown-trigger' },
  disabled: Boolean,
  actionMenu: Boolean,
  preserveFocus: Boolean,
  align: { type: String, default: 'start' },
  beforeOpen: Function,
  initialFocus: String,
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
const scrollPositions = new Map();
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
  const viewportTop = props.initialFocus
    ? window.visualViewport?.offsetTop || 0
    : 0;
  const viewportBottom = props.initialFocus
    ? viewportTop + (window.visualViewport?.height || window.innerHeight)
    : window.innerHeight;
  const below = Math.max(0, viewportBottom - box.bottom - 14),
    above = Math.max(
      0,
      (props.initialFocus
        ? Math.min(box.top, viewportBottom) - viewportTop
        : box.top) - 14,
    );
  const height = Math.min(menu.value.scrollHeight, 360);
  const flip = below < height && above > below;
  const maxHeight = Math.min(360, flip ? above : below);
  const top = flip ? box.top - Math.min(height, maxHeight) - 6 : box.bottom + 6;
  position.value = {
    width: `${width}px`,
    maxHeight: `${maxHeight}px`,
    left: `${Math.max(8, Math.min(props.align === 'end' ? box.right - width : box.left, window.innerWidth - width - 8))}px`,
    top: `${props.initialFocus ? Math.max(viewportTop + 8, Math.min(top, viewportBottom - Math.min(height, maxHeight) - 8)) : top}px`,
  };
}
function focusFirst() {
  const intent = openIntent;
  nextTick(() => {
    if (!open.value || props.disabled || intent !== openIntent) return;
    place();
    (
      (props.initialFocus && menu.value?.querySelector(props.initialFocus)) ||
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
function scrollOffset(source) {
  if (source === document) return [window.scrollX, window.scrollY];
  if (source === window.visualViewport)
    return [source.pageLeft, source.pageTop];
  return [source.scrollLeft, source.scrollTop];
}
function rememberScroll() {
  scrollPositions.clear();
  scrollPositions.set(document, scrollOffset(document));
  for (
    let parent = trigger.value.parentElement;
    parent;
    parent = parent.parentElement
  )
    scrollPositions.set(parent, scrollOffset(parent));
  if (window.visualViewport)
    scrollPositions.set(
      window.visualViewport,
      scrollOffset(window.visualViewport),
    );
}
function scrollMoved(source) {
  const previous = scrollPositions.get(source);
  if (!previous) return true;
  const offset = scrollOffset(source);
  if (offset[0] === previous[0] && offset[1] === previous[1]) return false;
  scrollPositions.set(source, offset);
  return true;
}
async function toggle() {
  if (open.value) return close();
  if (props.disabled || pending.value) return;
  // Focus can scroll before the browser delivers the corresponding event.
  rememberScroll();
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
  // Blurring a long text input can scroll its text back to the start.
  // This late event from a sibling does not move the menu's anchor.
  if (
    event.target instanceof HTMLInputElement &&
    !scrollPositions.has(event.target)
  )
    return;
  if (!menu.value?.contains(event.target) && scrollMoved(event.target)) close();
}
function triggerEscape(event) {
  if (!open.value && !pending.value) return;
  event.preventDefault();
  event.stopPropagation();
  close(true);
}
function keyboard(event) {
  const editing = event.target instanceof HTMLInputElement;
  if (editing && event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  if (editing && ['Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const options = items(),
    index = options.indexOf(document.activeElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? options.length - 1
        : editing && index < 0
          ? event.key === 'ArrowDown'
            ? 0
            : options.length - 1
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
  window.visualViewport?.removeEventListener('resize', closeOnResize);
  window.visualViewport?.removeEventListener('scroll', viewportScroll);
}
function closeOnResize() {
  if (props.initialFocus && menu.value?.contains(document.activeElement))
    place();
  else close();
}
function viewportScroll(event) {
  if (scrollMoved(event.target)) closeOnResize();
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
    if (props.initialFocus) {
      window.visualViewport?.addEventListener('resize', closeOnResize);
      window.visualViewport?.addEventListener('scroll', viewportScroll);
    }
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
        :class="{ 'dropdown-actions': actionMenu }"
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
