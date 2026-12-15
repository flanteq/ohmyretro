<script setup>
import { computed, useId } from 'vue';
import { t, locale } from '../lib/i18n';
import { formatCreatedDate } from '../lib/my-boards-search';
import SeriesAnalyticsTopicActions from './SeriesAnalyticsTopicActions.vue';
const props = defineProps({
  resource: { type: Object, required: true },
  moderation: Object,
});
const emit = defineEmits(['edit', 'cards', 'status']);
const { state } = props.resource;
const m = (key) => t('app.analytics.' + key);
const id = useId();
const hidden = computed(
  () => props.moderation?.topics.filter((topic) => !topic.published) ?? [],
);
</script>
<template>
  <div v-if="hidden.length" class="series-review">
    <details>
      <summary>{{ m('outsideReport') }} ({{ hidden.length }})</summary>
      <section
        v-for="topic in hidden"
        :key="topic.id"
        class="review-entry"
        :aria-labelledby="id + topic.id"
      >
        <h4 :id="id + topic.id">{{ topic.title || m('exampleTopic') }}</h4>
        <p v-if="topic.observation">{{ topic.observation }}</p>
        <p v-if="topic.observationStale" class="hint">
          {{ m('observationStale') }}
        </p>
        <p class="hint">
          <span>{{
            m(topic.status === 'resolved' ? 'topicResolved' : 'topicOpen')
          }}</span
          ><template v-if="topic.status === 'resolved' && topic.resolvedAt">
            · {{ formatCreatedDate(topic.resolvedAt, locale) }}</template
          >
          ·
          {{
            m('topicCounts')
              .replace('{meetings}', topic.meetingCount)
              .replace('{cards}', topic.cardCount)
          }}
        </p>
        <SeriesAnalyticsTopicActions
          :topic="topic"
          :busy="state.busy"
          @edit="(...args) => emit('edit', ...args)"
          @cards="(...args) => emit('cards', ...args)"
          @status="(...args) => emit('status', ...args)"
        />
      </section>
    </details>
  </div>
</template>
<style scoped>
.series-review {
  display: grid;
  min-width: 0;
  gap: var(--space-3);
  overflow-wrap: anywhere;
}
.series-review :is(h4, p) {
  margin: 0;
}
.series-review summary {
  cursor: pointer;
  font-weight: 600;
}
.review-entry {
  display: grid;
  min-width: 0;
  justify-items: start;
  gap: var(--space-2);
  margin-block-start: var(--space-3);
  padding-block-start: var(--space-3);
  border-top: 1px solid var(--line);
}
.review-entry p {
  max-width: 75ch;
}
</style>
