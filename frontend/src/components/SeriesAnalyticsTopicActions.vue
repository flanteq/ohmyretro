<script setup>
import { t } from '../lib/i18n';
defineProps({ topic: { type: Object, required: true }, busy: Boolean });
const emit = defineEmits(['edit', 'cards', 'status']);
const m = (key) => t('app.analytics.' + key);
</script>
<template>
  <div class="topic-actions">
    <button
      v-if="topic.published || topic.compositionAvailable"
      class="button secondary"
      type="button"
      :disabled="busy"
      @click="emit('edit', topic, $event.currentTarget)"
    >
      {{ t('app.edit') }}
    </button>
    <button
      v-if="topic.compositionAvailable || topic.excludedCount"
      class="button secondary"
      type="button"
      :disabled="busy"
      @click="emit('cards', topic, $event.currentTarget)"
    >
      {{ m('topicCards') }}
    </button>
    <button
      class="button secondary"
      type="button"
      :disabled="busy"
      @click="emit('status', topic, $event.currentTarget)"
    >
      {{ m(topic.status === 'resolved' ? 'reopenTopic' : 'resolveTopic') }}
    </button>
  </div>
</template>
<style scoped>
.topic-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
