<script setup>
import { computed } from 'vue';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';
const model = defineModel();
const props = defineProps({ label: String, options: Array, disabled: Boolean });
const selected = computed(() =>
  props.options.find((option) => option.value === model.value),
);
</script>
<template>
  <Dropdown :label="label" :disabled="disabled">
    <template #trigger>
      <span
        v-if="selected?.color"
        class="color-swatch"
        :data-color="selected.color"
        aria-hidden="true"
      />
      <span class="dropdown-value">{{ selected?.label }}</span
      ><Icon name="down" :size="14" />
    </template>
    <template #default="{ close }"
      ><button
        v-for="option in options"
        :key="option.value"
        type="button"
        role="menuitemradio"
        :aria-checked="model === option.value"
        @click="
          model = option.value;
          close(true);
        "
      >
        <span
          v-if="option.color"
          class="color-swatch"
          :data-color="option.color"
          aria-hidden="true"
        />
        <span>{{ option.label }}</span
        ><Icon v-if="model === option.value" name="check" :size="14" /></button
    ></template>
  </Dropdown>
</template>
