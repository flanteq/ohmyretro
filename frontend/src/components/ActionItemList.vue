<script setup>
import { t } from '../lib/i18n';
import { actionItemOverdue, assigneeLabel } from '../lib/action-items';
import Icon from './Icon.vue';
import ActionItemDueDate from './ActionItemDueDate.vue';
import ActionItemStatus from './ActionItemStatus.vue';

defineProps({
  items: { type: Array, required: true },
  people: Array,
  isExpanded: { type: Function, required: true },
  hideHeading: Boolean,
});
const emit = defineEmits(['toggle']);
</script>
<template>
  <div class="action-item-group">
    <div
      v-if="!hideHeading"
      class="action-items-columns action-item-group-heading"
      aria-hidden="true"
    >
      <span>{{ t('app.actionItems.taskColumn') }}</span
      ><span>{{ t('app.actionItems.statusLabel') }}</span
      ><span>{{ t('app.actionItems.assignee') }}</span
      ><span>{{ t('app.actionItems.dueDate') }}</span>
    </div>
    <ul class="action-item-list">
      <li
        v-for="item in items"
        :key="item.id"
        :class="{ 'is-overdue': actionItemOverdue(item) }"
      >
        <button
          type="button"
          class="action-item-row"
          :aria-expanded="isExpanded(item)"
          @click="emit('toggle', item)"
        >
          <Icon :name="isExpanded(item) ? 'down' : 'right'" :size="16" />
          <span v-if="$slots.context" class="action-item-title">
            <strong>{{ item.title }}</strong>
            <slot name="context" :item="item" />
          </span>
          <strong v-else>{{ item.title }}</strong>
          <ActionItemStatus :status="item.status" />
          <span :class="{ 'action-item-placeholder': !item.assignee }">{{
            item.assignee
              ? assigneeLabel(item.assignee, people)
              : t('app.actionItems.unassigned')
          }}</span
          ><ActionItemDueDate
            :item="item"
            :class="{ 'action-item-placeholder': !item.dueDate }"
          />
        </button>
        <slot :item="item" />
      </li>
    </ul>
  </div>
</template>
<style scoped>
.action-item-title {
  display: grid;
  gap: var(--space-1);
}
</style>
