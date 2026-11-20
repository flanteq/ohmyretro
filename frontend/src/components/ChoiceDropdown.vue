<script setup>
import { computed, ref } from 'vue';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';
const model = defineModel({ type: String, default: '' });
const props = defineProps({
  label: { type: String, required: true },
  options: { type: Array, required: true },
  disabled: Boolean,
  showLabel: Boolean,
  icon: String,
});
const dropdown = ref(null);
const selected = computed(() =>
  props.options.find((option) => option.value === model.value),
);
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
    preserve-focus
  >
    <template #trigger
      ><Icon v-if="icon" :name="icon" :size="15" /><span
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
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="choice-option"
      role="menuitemradio"
      :aria-checked="model === option.value"
      :disabled="option.disabled"
      @click="choose(option)"
    >
      <span>{{ option.label }}</span
      ><Icon v-if="model === option.value" name="check" :size="15" />
    </button>
  </Dropdown>
</template>
