<script setup>
import { computed, ref, nextTick } from 'vue';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';
const model = defineModel({ type: String, default: '' });
const emit = defineEmits(['open']);
const props = defineProps({
  label: { type: String, required: true },
  options: { type: Array, required: true },
  disabled: Boolean,
  showLabel: Boolean,
  icon: String,
  searchable: Boolean,
  searchLabel: String,
  searchPlaceholder: String,
  emptyLabel: String,
});
const dropdown = ref(null),
  searchField = ref(null),
  query = ref('');
const selected = computed(() =>
  props.options.find((option) => option.value === model.value),
);
const filteredOptions = computed(() => {
  const term = query.value.trim().toLowerCase();
  return props.searchable && term
    ? props.options.filter((option) =>
        `${option.label} ${option.value}`.toLowerCase().includes(term),
      )
    : props.options;
});
function searchKeyboard(event) {
  if (event.isComposing || event.key !== 'Enter') return;
  event.preventDefault();
  event.stopPropagation();
  const first = filteredOptions.value.find((option) => !option.disabled);
  if (first) choose(first);
}
function optionKeyboard(event) {
  if (
    !props.searchable ||
    event.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey
  )
    return;
  if (
    event.key === ' ' ||
    (event.key.length !== 1 && event.key !== 'Backspace')
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  query.value =
    event.key === 'Backspace'
      ? query.value.slice(0, -1)
      : query.value + event.key;
  nextTick(() => searchField.value?.focus({ preventScroll: true }));
}
function choose(option) {
  if (props.disabled || option.disabled) return;
  dropdown.value.close(true);
  if (option.value !== model.value) model.value = option.value;
}
</script>
<template>
  <Dropdown
    ref="dropdown"
    class="choice-dropdown"
    :class="{ 'choice-with-label': showLabel }"
    trigger-class="choice-trigger"
    :label="`${label}: ${selected?.label || model}`"
    :disabled="disabled"
    :initial-focus="searchable ? '[data-choice-search]' : undefined"
    preserve-focus
    @open="
      query = '';
      emit('open');
    "
  >
    <template #trigger
      ><Icon v-if="icon" :name="icon" :size="15" /><slot
        name="selection"
        :option="selected" /><span
        class="choice-label"
        :title="
          showLabel
            ? `${label}: ${selected?.label || model}`
            : selected?.label || model
        "
        ><template v-if="showLabel"
          ><strong>{{ label }}:</strong>{{ ' ' }}</template
        >{{ selected?.label || model }}</span
      ><Icon name="down" :size="14"
    /></template>
    <div v-if="searchable" class="choice-search" role="none">
      <input
        ref="searchField"
        v-model="query"
        data-choice-search
        type="search"
        :aria-label="searchLabel || label"
        :placeholder="searchPlaceholder"
        autocomplete="off"
        spellcheck="false"
        @keydown="searchKeyboard"
      />
    </div>
    <p
      v-if="searchable && !filteredOptions.length"
      class="choice-empty-state"
      role="status"
    >
      {{ emptyLabel }}
    </p>
    <button
      v-for="option in filteredOptions"
      :key="option.value"
      type="button"
      class="choice-option"
      role="menuitemradio"
      :aria-checked="model === option.value"
      :disabled="option.disabled"
      @click="choose(option)"
      @keydown="optionKeyboard"
    >
      <slot name="option" :option="option"
        ><span>{{ option.label }}</span></slot
      ><Icon v-if="model === option.value" name="check" :size="15" />
    </button>
    <slot
      name="actions"
      :close="(restoreFocus) => dropdown.close(restoreFocus)"
    />
  </Dropdown>
</template>
