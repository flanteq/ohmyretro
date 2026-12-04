<script setup>
import { computed, shallowRef, watch } from 'vue';
import { t, locale } from '../lib/i18n';
import {
  ACTION_ITEM_STATUSES,
  formatActionDate,
  actionItemOverdue,
  assigneeLabel,
} from '../lib/action-items';
import Icon from './Icon.vue';
import ChoiceDropdown from './ChoiceDropdown.vue';
const props = defineProps({
  item: Object,
  people: { type: Array, default: () => [] },
  disabled: Boolean,
  metadata: Boolean,
  source: Object,
  hideSource: Boolean,
  personal: Boolean,
  sourceInteractive: { type: Boolean, default: true },
  today: String,
  hiddenMetadata: { type: Array, default: () => [] },
});
const emit = defineEmits(['status', 'edit', 'source', 'delete']);
// Keep controls in place during an authority refresh. This is presentation only:
// every action still requires the current DTO's capabilities and enabled state.
const presentation = shallowRef(null);
let presentationItem;
watch(
  () => [props.item.id, props.item.capabilities],
  ([id, capabilities]) => {
    if (id !== presentationItem) {
      presentation.value = null;
      presentationItem = id;
    }
    if (capabilities) presentation.value = capabilities;
  },
  { immediate: true },
);
const allowed = computed(() => presentation.value?.allowedStatuses || []);
const options = computed(() =>
  ACTION_ITEM_STATUSES.filter(
    (status) => allowed.value.includes(status) || status === props.item.status,
  ).map((status) => ({
    value: status,
    label: t(`app.actionItems.status.${status}`),
    disabled: !allowed.value.includes(status),
  })),
);
const inactive = computed(() => props.disabled || !props.item.capabilities);
const preview = computed(() => {
  if (props.hideSource) return null;
  const value = props.source || props.item.sourceCard;
  return value && typeof value.text === 'string' ? value : null;
});
const hasMetadata = computed(() =>
  ['status', 'assignee', 'dueDate'].some(
    (key) => !props.hiddenMetadata.includes(key),
  ),
);
const overdue = computed(() => actionItemOverdue(props.item, props.today));
function changeStatus(status) {
  if (
    inactive.value ||
    !props.item.capabilities?.allowedStatuses.includes(status)
  )
    return;
  emit('status', status);
}
function edit() {
  if (!inactive.value && props.item.capabilities?.canEditMetadata) emit('edit');
}
function remove() {
  if (!inactive.value && props.item.capabilities?.canDelete)
    emit('delete', props.item);
}
</script>
<template>
  <div class="action-item-detail" :data-action-item-id="item.id">
    <div
      v-if="hasMetadata"
      class="action-item-meta"
      :class="{ 'action-item-meta-partial': hiddenMetadata.length }"
    >
      <span
        v-if="!hiddenMetadata.includes('status')"
        class="action-item-status"
        :data-status="item.status"
        >{{ t(`app.actionItems.status.${item.status}`) }}</span
      >
      <span v-if="!hiddenMetadata.includes('assignee')">{{
        item.assignee
          ? assigneeLabel(item.assignee, people)
          : t('app.actionItems.unassigned')
      }}</span>
      <template v-if="!hiddenMetadata.includes('dueDate')"
        ><time
          v-if="item.dueDate"
          :datetime="item.dueDate"
          :class="{ 'action-item-due-overdue': overdue }"
          ><span class="action-item-calendar-date">{{
            formatActionDate(item.dueDate, locale)
          }}</span
          ><span v-if="overdue" class="action-item-overdue-label">
            · {{ t('app.actionItems.overdue') }}</span
          ></time
        >
        <span v-else>{{ t('app.actionItems.noDue') }}</span></template
      >
    </div>
    <p v-if="item.description" class="action-item-description">
      {{ item.description }}
    </p>
    <section v-if="preview" class="action-item-source">
      <div class="action-item-source-heading">
        <Icon name="link" :size="16" /><strong>{{
          t('app.actionItems.linkedCard')
        }}</strong>
      </div>
      <button
        v-if="source && sourceInteractive"
        type="button"
        class="text-button action-item-source-text"
        @click="emit('source', source)"
      >
        {{ preview.text }}
      </button>
      <p v-else class="action-item-source-text">{{ preview.text }}</p>
    </section>
    <div class="action-item-controls action-item-edit-controls">
      <div v-if="allowed.length" class="action-item-status-control">
        <span>{{ t('app.actionItems.statusLabel') }}</span
        ><ChoiceDropdown
          :model-value="item.status"
          :label="t('app.actionItems.statusLabel')"
          :options="options"
          :disabled="inactive"
          @update:model-value="changeStatus"
        />
      </div>
      <button
        v-if="metadata && presentation?.canEditMetadata"
        type="button"
        class="text-button action-item-edit-button"
        :aria-label="t('app.actionItems.edit')"
        :aria-disabled="inactive || undefined"
        @click="edit"
      >
        <Icon name="edit" :size="16" />{{ t('app.edit') }}
      </button>
      <RouterLink
        v-if="personal && item.boardId"
        class="text-button action-item-open-board"
        :to="`/board/${item.boardId}?item=${item.id}`"
        >{{ t('app.actionItems.openBoard') }}<Icon name="next" :size="16"
      /></RouterLink>
      <button
        v-if="presentation?.canDelete"
        type="button"
        class="text-button danger-text action-item-edit-button"
        :aria-disabled="inactive || undefined"
        @click="remove"
      >
        <Icon name="delete" :size="16" />{{ t('app.delete') }}
      </button>
    </div>
  </div>
</template>
