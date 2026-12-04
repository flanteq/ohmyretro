<script setup>
import {
  computed,
  ref,
  nextTick,
  onMounted,
  onBeforeUnmount,
  watch,
} from 'vue';
import { t } from '../lib/i18n';
import Icon from './Icon.vue';
const model = defineModel({ type: String, default: 'time' });
const props = defineProps({ hideVotes: Boolean });
const root = ref(null),
  trigger = ref(null),
  open = ref(false),
  menuOffset = ref(0);
const options = computed(() =>
  [
    { value: 'time', label: 'app.byTime', icon: 'clock' },
    { value: 'like', label: 'app.byLikes', icon: 'like' },
    { value: 'comments', label: 'app.byComments', icon: 'comments' },
  ].filter((option) => !props.hideVotes || option.value !== 'like'),
);
const selected = computed(
  () =>
    options.value.find((option) => option.value === model.value) ||
    options.value[0],
);
function close(restoreFocus = false) {
  open.value = false;
  if (restoreFocus) trigger.value?.focus();
}
watch(
  () => props.hideVotes,
  () => close(open.value),
);
async function toggle() {
  if (open.value) return close();
  menuOffset.value = 0;
  open.value = true;
  await nextTick();
  const bounds = root.value
    ?.querySelector('.sort-menu')
    ?.getBoundingClientRect();
  if (bounds)
    menuOffset.value = Math.min(0, window.innerWidth - 8 - bounds.right);
  await nextTick();
  root.value?.querySelector('[aria-checked="true"]')?.focus();
}
function choose(value) {
  model.value = value;
  close(true);
}
function outside(event) {
  if (!root.value?.contains(event.target)) close();
}
const resize = () => close();
function escape(event) {
  if (!open.value) return;
  event.preventDefault();
  event.stopPropagation();
  close(true);
}
function keyboard(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = [...root.value.querySelectorAll('[role="menuitemradio"]')];
  const index = items.indexOf(document.activeElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
          items.length;
  event.preventDefault();
  items[next]?.focus();
}
onMounted(() => {
  document.addEventListener('pointerdown', outside, true);
  window.addEventListener('resize', resize);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true);
  window.removeEventListener('resize', resize);
});
</script>
<template>
  <div
    ref="root"
    class="sort-dropdown"
    @keydown.esc="escape"
    @focusout="
      (event) => {
        if (!root?.contains(event.relatedTarget)) close();
      }
    "
  >
    <button
      ref="trigger"
      type="button"
      class="button secondary sort-trigger"
      :aria-label="`${t('app.sorting')}: ${t(selected.label)}`"
      :title="`${t('app.sorting')}: ${t(selected.label)}`"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="toggle"
      @keydown.down.prevent="!open && toggle()"
      @keydown.up.prevent="!open && toggle()"
    >
      <Icon name="sort" :size="16" />
      <Icon class="sort-trigger-criterion" :name="selected.icon" :size="14" />
      <span class="sort-trigger-label">{{ t(selected.label) }}</span>
      <Icon class="sort-trigger-chevron" name="down" :size="13" />
    </button>
    <div
      v-if="open"
      class="sort-menu"
      :style="{ transform: `translateX(${menuOffset}px)` }"
      role="menu"
      :aria-label="t('app.sorting')"
      @keydown="keyboard"
    >
      <button
        v-for="option in options"
        :key="option.value"
        type="button"
        role="menuitemradio"
        :aria-checked="selected.value === option.value"
        @click="choose(option.value)"
      >
        <Icon :name="option.icon" :size="16" />
        {{ t(option.label) }}
        <Icon
          v-if="selected.value === option.value"
          class="sort-option-check"
          name="check"
          :size="15"
        />
      </button>
    </div>
  </div>
</template>
