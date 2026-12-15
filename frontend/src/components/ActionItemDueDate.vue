<script setup>
import { computed } from 'vue';
import { t, locale } from '../lib/i18n';
import { actionItemOverdue, formatActionDate } from '../lib/action-items';

const props = defineProps({
  item: { type: Object, required: true },
  today: String,
  dashboard: Boolean,
});
const overdue = computed(() => actionItemOverdue(props.item, props.today));
</script>
<template>
  <time
    v-if="item.dueDate"
    :datetime="item.dueDate"
    :class="{ 'action-item-due-overdue': overdue }"
  >
    <span v-if="dashboard">{{ t('app.actionItems.dueDate') }}:</span>
    <span class="action-item-calendar-date">{{
      formatActionDate(item.dueDate, locale)
    }}</span>
    <span v-if="overdue" class="action-item-overdue-label"
      >· {{ t('app.actionItems.overdue') }}</span
    >
  </time>
  <span v-else-if="dashboard">{{ t('app.actionItems.dueDate') }}: —</span>
  <span v-else>{{ t('app.actionItems.noDue') }}</span>
</template>
