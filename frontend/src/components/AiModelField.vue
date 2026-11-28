<script setup>
import { computed, nextTick, ref, useId } from 'vue';
import ChoiceDropdown from './ChoiceDropdown.vue';
import { t } from '../lib/i18n';
const model = defineModel({ type: String, default: '' });
const props = defineProps({
  disabled: Boolean,
  catalog: { type: Object, required: true },
});
const emit = defineEmits(['discover']);
const input = ref(null),
  id = useId();
const m = (key) => t(`app.aiSummary.${key}`);
const options = computed(() =>
  props.catalog.models.map(({ id, label, requiresPaid }) => ({
    value: id,
    label: `${label && label !== id ? `${label} · ${id}` : id}${requiresPaid === true ? ' ($$$)' : ''}`,
  })),
);
function manual(close) {
  close(false);
  nextTick(() => input.value?.focus({ preventScroll: true }));
}
</script>
<template>
  <div class="ai-model-field">
    <label :for="id">{{ m('model') }}</label>
    <div class="ai-model-entry">
      <input
        :id="id"
        ref="input"
        v-model="model"
        :disabled="disabled"
        required
        maxlength="256"
        autocomplete="off"
        :aria-describedby="`${id}-hint`"
      />
      <ChoiceDropdown
        v-model="model"
        class="ai-model-catalog"
        :label="m('modelCatalog')"
        :options="options"
        :disabled="disabled"
        searchable
        :search-label="m('searchModels')"
        :empty-label="
          catalog.loading
            ? m('loading')
            : catalog.error
              ? m(
                  catalog.error === 'AI_CATALOG_RATE_LIMITED'
                    ? 'catalogRateLimited'
                    : 'catalogUnavailable',
                )
              : m('noModels')
        "
        @open="emit('discover')"
      >
        <template #selection
          ><span>{{ m('modelCatalog') }}</span></template
        >
        <template #actions="{ close }">
          <p
            v-if="
              catalog.models.length &&
              (catalog.loading || catalog.error || !catalog.complete)
            "
            class="choice-empty-state"
            role="status"
          >
            {{
              m(
                catalog.loading
                  ? 'loadingModels'
                  : catalog.error
                    ? catalog.error === 'AI_CATALOG_RATE_LIMITED'
                      ? 'catalogRateLimited'
                      : 'catalogUnavailable'
                    : 'catalogPartial',
              )
            }}
          </p>
          <button
            type="button"
            role="menuitem"
            class="ai-model-manual"
            @click="manual(close)"
          >
            {{ m('manualModel') }}
          </button>
        </template>
      </ChoiceDropdown>
    </div>
    <p :id="`${id}-hint`" class="hint">{{ m('modelHint') }}</p>
  </div>
</template>
<style scoped>
.ai-model-entry {
  display: flex;
  gap: 8px;
  min-width: 0;
}
.ai-model-entry > input {
  min-width: 0;
  flex: 1;
}
.ai-model-catalog {
  min-width: 0;
  max-width: 45%;
}
.ai-model-catalog :deep(.choice-label) {
  display: none;
}
.ai-model-field label {
  display: block;
  margin-bottom: 8px;
}
.ai-model-field :deep(.choice-option) {
  overflow-wrap: anywhere;
}
</style>
