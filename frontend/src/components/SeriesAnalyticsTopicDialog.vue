<script setup>
import { computed, ref } from 'vue';
import { t } from '../lib/i18n';
import Modal from './Modal.vue';
import SeriesAnalyticsTopicCards from './SeriesAnalyticsTopicCards.vue';
const props = defineProps({
  resource: { type: Object, required: true },
  topic: { type: Object, required: true },
  mode: { type: String, required: true },
  returnFocus: Object,
});
const emit = defineEmits(['close']);
const { state } = props.resource;
const m = (key) => t('app.analytics.' + key);
const revision = computed(() => state.moderation?.revision);
const editRevision = ref(revision.value);
const title = ref(props.topic.title || '');
const observation = ref(props.topic.observation || '');
const changed = computed(() => editRevision.value !== revision.value);
const canSave = computed(
  () =>
    title.value.trim() &&
    observation.value.trim() &&
    !changed.value &&
    !state.busy &&
    (props.topic.observationStale ||
      title.value.trim() !== props.topic.title ||
      observation.value.trim() !== props.topic.observation),
);
function reloadText() {
  title.value = props.topic.title || '';
  observation.value = props.topic.observation || '';
  editRevision.value = revision.value;
  state.error = null;
}
async function save() {
  if (!canSave.value) return;
  const saved = await props.resource.moderate(
    {
      kind: 'edit',
      topicId: props.topic.id,
      title: title.value.trim(),
      observation: observation.value.trim(),
    },
    editRevision.value,
  );
  if (saved) emit('close');
}
</script>
<template>
  <Modal
    :title="m(mode === 'edit' ? 'editTopic' : 'topicCards')"
    :return-focus="returnFocus"
    :close-disabled="state.busy"
    @close="emit('close')"
  >
    <form v-if="mode === 'edit'" class="topic-form" @submit.prevent="save">
      <label class="form-field"
        >{{ m('topicName') }}
        <input
          v-model="title"
          type="text"
          required
          maxlength="200"
          :disabled="state.busy"
        />
      </label>
      <label class="form-field"
        >{{ m('topicDescription') }}
        <textarea
          v-model="observation"
          rows="5"
          required
          maxlength="4000"
          :disabled="state.busy"
        ></textarea>
      </label>
      <p v-if="topic.observationStale" class="hint">
        {{ m('observationStale') }}
      </p>
      <p v-if="changed || state.error" role="status">
        {{ m(changed ? 'moderationChanged' : state.error) }}
      </p>
      <button
        v-if="changed"
        class="button secondary"
        type="button"
        @click="reloadText"
      >
        {{ t('app.refreshData') }}
      </button>
      <div class="modal-actions">
        <button
          class="button secondary"
          type="button"
          :disabled="state.busy"
          @click="emit('close')"
        >
          {{ t('app.cancel') }}
        </button>
        <button class="button primary" type="submit" :disabled="!canSave">
          {{ t('app.save') }}
        </button>
      </div>
    </form>
    <div v-else class="topic-cards">
      <h3>{{ topic.title || m('exampleTopic') }}</h3>
      <p class="hint">
        {{
          m('topicCounts')
            .replace('{meetings}', topic.meetingCount)
            .replace('{cards}', topic.cardCount)
        }}
      </p>
      <SeriesAnalyticsTopicCards
        :topic="topic"
        :resource="resource"
        show-error
      />
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          :disabled="state.busy"
          @click="emit('close')"
        >
          {{ t('app.close') }}
        </button>
      </div>
    </div>
  </Modal>
</template>
<style scoped>
.topic-form,
.topic-cards {
  display: grid;
  min-width: 0;
  gap: var(--space-3);
}
.topic-form :is(input, textarea) {
  width: 100%;
  min-width: 0;
}
.topic-form textarea {
  resize: vertical;
}
.topic-form > .button,
.topic-cards > .button {
  justify-self: start;
}
.topic-cards :is(h3, p, ul),
.topic-form p {
  margin: 0;
}
.topic-cards h3 {
  font-size: 1rem;
  overflow-wrap: anywhere;
}
</style>
