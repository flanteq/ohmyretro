<script setup>
import {
  computed,
  ref,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount,
} from 'vue';
import { session } from '../lib/session';
import { t } from '../lib/i18n';
import Icon from './Icon.vue';

const props = defineProps({ board: Object });
const emit = defineEmits(['finish']);
const { state, ready, busy, myRole, can, command } = props.board;
const root = ref(null),
  trigger = ref(null),
  open = ref(false);
const flow = {
  created: 'brainstorm',
  brainstorm: 'voting',
  voting: 'discussion',
  discussion: 'closed',
};
const phases = computed(
  () => session.config.policies.transitions[state.board.phase] || [],
);
const nextPhase = computed(() => {
  const next = flow[state.board.phase];
  return phases.value.includes(next) ? next : null;
});
const alternatives = computed(() =>
  phases.value.filter(
    (phase) =>
      phase !== nextPhase.value &&
      (phase !== 'closed' || can('board:state:close')),
  ),
);
const label = (phase) =>
  phase === 'closed' ? t('app.finishRetro') : t(`ui.phase.${phase}`);
function close(restoreFocus = false) {
  open.value = false;
  if (restoreFocus) trigger.value?.focus();
}
async function toggle(last = false) {
  if (open.value) return close();
  open.value = true;
  await nextTick();
  const items = root.value?.querySelectorAll('[role="menuitem"]');
  items?.[last ? items.length - 1 : 0]?.focus();
}
async function choose(phase) {
  if (busy.value || !ready.value || !phases.value.includes(phase)) return;
  if (phase === 'closed' && !can('board:state:close')) return;
  close(open.value);
  if (phase === 'closed') emit('finish');
  else await command('phase:set', { targetPhase: phase });
}
function outside(event) {
  if (!root.value?.contains(event.target)) close();
}
function keyboard(event) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = [...root.value.querySelectorAll('[role="menuitem"]')];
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
watch(
  () => [state.board.phase, ready.value, myRole.value],
  () => close(),
);
onMounted(() => document.addEventListener('pointerdown', outside, true));
onBeforeUnmount(() =>
  document.removeEventListener('pointerdown', outside, true),
);
</script>

<template>
  <div
    v-if="can('board:manage:phase') && nextPhase"
    ref="root"
    class="phase-controls"
    @keydown.esc.prevent="close(true)"
    @focusout="
      (event) => {
        if (!root?.contains(event.relatedTarget)) close();
      }
    "
  >
    <div class="phase-split">
      <button
        type="button"
        class="button secondary phase-next"
        :disabled="
          busy || (nextPhase === 'closed' && !can('board:state:close'))
        "
        :title="
          nextPhase === 'closed' && !can('board:state:close')
            ? t('app.finishOwnerOnly')
            : undefined
        "
        @click="choose(nextPhase)"
      >
        <Icon :name="nextPhase === 'closed' ? 'check' : 'next'" :size="16" />{{
          label(nextPhase)
        }}
      </button>
      <button
        v-if="alternatives.length"
        ref="trigger"
        type="button"
        class="button secondary phase-menu-trigger"
        :disabled="busy"
        :aria-label="t('app.otherTransitions')"
        aria-haspopup="menu"
        :aria-expanded="open"
        @click="toggle()"
        @keydown.down.prevent="!open && toggle()"
        @keydown.up.prevent="!open && toggle(true)"
      >
        <Icon name="down" :size="16" />
      </button>
    </div>
    <div
      v-if="open"
      class="phase-menu"
      role="menu"
      :aria-label="t('app.otherTransitions')"
      @keydown="keyboard"
    >
      <button
        v-for="phase in alternatives"
        :key="phase"
        type="button"
        role="menuitem"
        :class="{ 'danger-text': phase === 'closed' }"
        :disabled="busy"
        @click="choose(phase)"
      >
        {{ label(phase) }}
      </button>
    </div>
  </div>
</template>
