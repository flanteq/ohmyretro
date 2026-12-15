<script setup>
import { t } from '../lib/i18n';

defineProps({ status: { type: String, required: true } });
</script>
<template>
  <span
    class="action-item-status status-badge"
    :data-status="status"
    :data-tone="status"
    >{{ t(`app.actionItems.status.${status}`) }}</span
  >
</template>
