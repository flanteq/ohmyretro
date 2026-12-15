<script setup>
import { ref, useId } from 'vue';
import Icon from './Icon.vue';
import { t } from '../lib/i18n';
defineProps({
  label: String,
  disabled: Boolean,
  selected: { type: String, required: true },
  options: { type: Array, required: true },
});
const emit = defineEmits(['select']);
const id = useId();
const group = ref(null);
function focusSelected() {
  group.value?.querySelector(':checked')?.focus({ preventScroll: true });
}
defineExpose({ focusSelected });
function jump(event) {
  const inputs = group.value.querySelectorAll('input');
  const input = event.key === 'Home' ? inputs[0] : inputs[inputs.length - 1];
  input.focus();
  input.click();
}
</script>
<template>
  <div
    ref="group"
    class="topic-filters"
    role="radiogroup"
    :aria-label="label || t('app.analytics.topicFilter')"
    @keydown.home.prevent="jump"
    @keydown.end.prevent="jump"
  >
    <label
      v-for="option in options"
      :key="option.key"
      class="filter-card"
      :data-tone="option.key"
    >
      <input
        type="radio"
        :name="id"
        :value="option.key"
        :checked="selected === option.key"
        :disabled="disabled"
        @change="emit('select', option.key)"
      />
      <span class="filter-value"
        ><b>{{ option.count ?? '…' }}</b
        ><Icon :name="option.icon" :size="16"
      /></span>
      <Icon
        v-if="selected === option.key"
        class="filter-check"
        name="check"
        :size="16"
      />
      <span class="filter-label">{{
        option.text || t('app.analytics.' + option.label)
      }}</span>
    </label>
  </div>
</template>
<style scoped>
.topic-filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(0, 1fr));
  grid-auto-rows: 1fr;
  gap: var(--space-2);
  margin-block: var(--space-2);
}
.filter-card {
  position: relative;
  display: grid;
  grid-template-columns: 1fr auto;
  align-content: space-between;
  align-items: start;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--space-3) var(--space-4);
  border: 1px solid color-mix(in srgb, var(--filter-ink) 32%, var(--surface));
  border-radius: var(--radius-card);
  background: var(--filter-bg);
  box-shadow: var(--shadow-card);
  cursor: pointer;
}
.filter-card input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.filter-card:hover,
.filter-card:has(:checked) {
  border-color: var(--filter-ink);
}
.filter-card:has(:checked) {
  box-shadow: inset 0 0 0 1px var(--filter-ink);
}
.filter-card:has(:focus-visible) {
  outline: 3px solid var(--focus);
  outline-offset: 3px;
}
.filter-check,
.filter-value {
  color: var(--filter-ink);
}
.filter-value {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.filter-value b {
  font-size: 1.75rem;
  line-height: 1;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.filter-check {
  justify-self: end;
}
.filter-label {
  grid-column: 1/-1;
  font-size: 0.875rem;
  line-height: 1.35;
  font-weight: 600;
  overflow-wrap: anywhere;
}
@media (max-width: 760px) {
  .topic-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .filter-card {
    padding: var(--space-2) var(--space-3);
  }
  .filter-value b {
    font-size: 1.5rem;
  }
}
@media (min-width: 561px) and (max-width: 860px) {
  .topic-filters:has(> .filter-card:nth-child(6)) {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
/* Allow two lines for longer labels in both dashboards at compact widths. */
@media (max-width: 440px), (min-width: 761px) and (max-width: 1100px) {
  .filter-card {
    padding: var(--space-2);
    row-gap: var(--space-1);
  }
  .filter-label {
    display: flex;
    align-items: center;
    min-height: 2lh;
    font-size: var(--font-support-size);
  }
}
@media (forced-colors: active) {
  .filter-card:has(:checked) {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
}
</style>
