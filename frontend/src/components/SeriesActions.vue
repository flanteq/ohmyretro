<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../lib/i18n';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';

const props = defineProps({
  canRename: Boolean,
  reportActions: { type: Array, default: () => [] },
});
const emit = defineEmits(['rename']);
const media = window.matchMedia('(max-width: 860px)');
const compact = ref(media.matches);
const menu = ref(null);
function resize() {
  compact.value = media.matches;
}
media.addEventListener('change', resize);
onBeforeUnmount(() => media.removeEventListener('change', resize));

const actions = computed(() => {
  if (!props.canRename) return props.reportActions;
  return [
    {
      key: 'rename',
      label: t('app.renameSeries'),
      text: t('app.rename'),
      icon: 'edit',
      tone: 'secondary',
      invoke: () => emit('rename'),
    },
    ...props.reportActions,
  ];
});

// A polling update can replace Cancel with Recalculate while the menu is open.
watch(
  () => actions.value.map((action) => action.key).join(),
  () => menu.value?.close(true),
);
function choose(action, close) {
  close(true);
  action.invoke(document.activeElement);
}
</script>
<template>
  <template v-if="actions.length">
    <Dropdown
      v-if="compact"
      ref="menu"
      class="series-more"
      :label="t('app.series.seriesActions')"
      trigger-class="icon-button"
      align="end"
      action-menu
    >
      <template #trigger><Icon name="more" :size="20" /></template>
      <template #default="{ close }">
        <button
          v-for="action in actions"
          :key="action.key"
          type="button"
          role="menuitem"
          :class="{ 'danger-text': action.tone === 'danger-outline' }"
          :aria-label="action.label"
          :disabled="action.disabled"
          @click="choose(action, close)"
        >
          <Icon :name="action.icon" :size="16" />{{
            action.text || action.label
          }}
        </button>
      </template>
    </Dropdown>
    <div v-else class="analytics-actions">
      <button
        v-for="action in actions"
        :key="action.key"
        type="button"
        class="button"
        :class="action.tone"
        :aria-label="action.label"
        :disabled="action.disabled"
        @click="action.invoke($event.currentTarget)"
      >
        <Icon
          v-if="action.key === 'rename' || action.key === 'delete'"
          :name="action.icon"
          :size="16"
        />
        {{ action.text || action.label }}
      </button>
    </div>
  </template>
</template>
<style scoped>
.analytics-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.analytics-actions .button {
  padding-inline: var(--space-3);
}
.series-more {
  display: flex;
}
.series-more :deep(.icon-button) {
  width: var(--action-height);
  height: var(--action-height);
  margin-block: calc((var(--control-size) - var(--action-height)) / 2);
}
.series-more :deep(.icon-button[aria-expanded='true']) {
  background: var(--primary-soft);
  color: var(--primary);
}
</style>
