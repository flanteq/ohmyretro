<script setup>
import { computed, ref, watch, nextTick, onBeforeUnmount, useId } from 'vue';
import { t } from '../lib/i18n';
import { boardSearchGroups } from '../lib/board-search';
import { columnColor } from '../../../src/columns/column-colors';
import Modal from './Modal.vue';
import Icon from './Icon.vue';

const props = defineProps({
  view: { type: Object, required: true },
  sort: String,
  ready: Boolean,
  available: Boolean,
  dragging: Boolean,
  resetKey: String,
});
const emit = defineEmits(['select']);
const id = useId();
const trigger = ref(null),
  input = ref(null),
  opened = ref(false),
  query = ref(''),
  position = ref({});
const groups = computed(() =>
  opened.value && props.ready && props.available
    ? boardSearchGroups(props.view, query.value, props.sort)
    : [],
);
const resultCount = computed(() =>
  groups.value.reduce((total, group) => total + group.items.length, 0),
);
function close() {
  query.value = '';
  opened.value = false;
}
function place() {
  if (!opened.value || !trigger.value) return;
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft || 0,
    top = viewport?.offsetTop || 0;
  const width = Math.min(384, (viewport?.width || window.innerWidth) - 32);
  const height = viewport?.height || window.innerHeight;
  const bounds = trigger.value.getBoundingClientRect();
  const y = Math.max(
    top + 12,
    Math.min(bounds.bottom + 8, top + height - Math.min(300, height - 24)),
  );
  position.value = {
    width: `${width}px`,
    left: `${Math.max(left + 16, Math.min(bounds.left, left + (viewport?.width || window.innerWidth) - width - 16))}px`,
    top: `${y}px`,
    maxHeight: `${Math.max(0, top + height - y - 12)}px`,
  };
}
async function open() {
  if (!props.ready || !props.available || props.dragging) return;
  opened.value = true;
  place();
  await nextTick();
  input.value?.focus({ preventScroll: true });
}
async function choose(item) {
  if (
    !props.ready ||
    !props.available ||
    !groups.value.some((group) =>
      group.items.some(
        (current) =>
          current.rootId === item.rootId && current.targetId === item.targetId,
      ),
    )
  )
    return;
  const selection = {
    rootId: item.rootId,
    targetId: item.targetId,
    resetKey: props.resetKey,
  };
  close();
  // Modal first restores its trigger; the board then owns destination focus.
  await nextTick();
  emit('select', selection);
}
watch(() => [props.resetKey, props.available], close, { flush: 'sync' });
watch(
  opened,
  (value, _, onCleanup) => {
    if (!value) return;
    const viewport = window.visualViewport;
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    onCleanup(() => {
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    });
  },
  { flush: 'sync' },
);
onBeforeUnmount(close);
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="button secondary board-search-trigger"
    :class="{ active: opened }"
    :aria-label="t('app.boardSearch.title')"
    :title="t('app.boardSearch.title')"
    aria-haspopup="dialog"
    :aria-expanded="opened"
    :aria-controls="opened ? id : undefined"
    :disabled="!ready || !available || dragging"
    @click="open"
  >
    <Icon name="search" :size="16" />
  </button>
  <Modal
    v-if="opened"
    :id="id"
    :title="t('app.boardSearch.title')"
    class="compact-popover board-search-popover"
    dismiss-on-backdrop
    :style="position"
    @keydown.esc.prevent.stop="close"
    @close="close"
  >
    <form
      role="search"
      @submit.prevent="groups[0]?.items[0] && choose(groups[0].items[0])"
    >
      <label :for="`${id}-input`" class="board-search-label">{{
        t('app.boardSearch.label')
      }}</label>
      <input
        :id="`${id}-input`"
        ref="input"
        v-model="query"
        type="search"
        autofocus
        autocomplete="off"
        :disabled="!ready || !available"
        :maxlength="200"
        :placeholder="t('app.boardSearch.placeholder')"
      />
    </form>
    <p
      class="hint board-search-status"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <template v-if="!ready">{{ t('app.serverConnecting') }}</template>
      <template v-else-if="!query.trim()">{{
        t('app.boardSearch.hint')
      }}</template>
      <template v-else-if="!resultCount">{{
        t('app.boardSearch.noMatches')
      }}</template>
      <template v-else
        >{{ t('app.boardSearch.found') }} {{ resultCount }}</template
      >
    </p>
    <div class="board-search-results">
      <section
        v-for="group in groups"
        :key="group.column.id"
        class="board-search-group"
        :data-color="columnColor(group.column.style, group.index)"
      >
        <h3><span class="column-dot"></span>{{ group.column.name }}</h3>
        <button
          v-for="item in group.items"
          :key="item.rootId"
          type="button"
          class="board-search-result"
          @click="choose(item)"
        >
          <span>{{ item.text }}</span
          ><span v-if="item.childMatch" class="hint">{{
            t('app.boardSearch.childMatch')
          }}</span>
        </button>
      </section>
    </div>
  </Modal>
</template>
