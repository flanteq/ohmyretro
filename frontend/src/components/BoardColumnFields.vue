<script setup>
import { computed, nextTick, ref } from 'vue';
import { COLUMN_COLORS } from '../../../src/columns/column-colors';
import { t } from '../lib/i18n';
import { INPUT_LIMITS } from '../lib/input-validation';
import FormError from './FormError.vue';
import Icon from './Icon.vue';
import ChoiceDropdown from './ChoiceDropdown.vue';

const props = defineProps({
  errors: { type: Object, required: true },
  nameField: { type: Function, required: true },
  disabled: Boolean,
});
const columns = defineModel({ type: Array, required: true });
const group = ref(null);
const colorOptions = computed(() =>
  COLUMN_COLORS.map((color) => ({
    value: color,
    label: t(`app.colors.${color}`),
  })),
);

async function focusName(index) {
  await nextTick();
  group.value?.querySelectorAll('input')[index]?.focus();
}
function addColumn() {
  const index = columns.value.length;
  if (props.disabled || index >= 5) return;
  columns.value = [...columns.value, { name: '', color: COLUMN_COLORS[index] }];
  if (props.errors.state.field === 'columns') props.errors.clear();
  focusName(index);
}
function removeColumn(index) {
  if (props.disabled || columns.value.length <= 2) return;
  props.errors.clear();
  columns.value.splice(index, 1);
  focusName(Math.min(index, columns.value.length - 1));
}
</script>

<template>
  <fieldset
    ref="group"
    tabindex="-1"
    v-bind="errors.attributes('columns')"
    :disabled="disabled"
  >
    <legend>{{ t('app.columns') }}</legend>
    <FormError :error="errors.state" field="columns" />
    <template v-for="(column, index) in columns" :key="index">
      <div class="column-input">
        <input
          v-model="column.name"
          v-bind="errors.attributes(nameField(index))"
          :aria-label="`${t('ui.placeholders.columnName')} ${index + 1}`"
          :placeholder="t('ui.placeholders.columnName')"
          :maxlength="INPUT_LIMITS.columnName"
          required
        />
        <ChoiceDropdown
          v-model="column.color"
          class="column-color-select"
          :label="`${t('app.columnColor')} ${index + 1}`"
          :disabled="disabled"
          :options="colorOptions"
        >
          <template #selection>
            <span
              class="color-swatch"
              :data-color="column.color"
              aria-hidden="true"
            />
          </template>
          <template #option="{ option }">
            <span
              class="color-swatch"
              :data-color="option.value"
              aria-hidden="true"
            />
            <span>{{ option.label }}</span>
          </template>
        </ChoiceDropdown>
        <button
          type="button"
          class="icon-button"
          :aria-label="`${t('app.removeColumn')} ${index + 1}`"
          :disabled="columns.length <= 2"
          @click="removeColumn(index)"
        >
          <Icon name="close" :size="16" />
        </button>
      </div>
      <FormError :error="errors.state" :field="nameField(index)" />
    </template>
    <button
      v-if="columns.length < 5"
      type="button"
      class="text-button"
      @click="addColumn"
    >
      <Icon name="plus" :size="16" />{{ t('app.addColumn') }}
    </button>
  </fieldset>
</template>
