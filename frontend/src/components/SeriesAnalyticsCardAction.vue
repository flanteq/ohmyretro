<script setup>
import { computed, useId } from 'vue';
import { t } from '../lib/i18n';
import HintTooltip from './HintTooltip.vue';
import Icon from './Icon.vue';

const props = defineProps({
  cardId: String,
  action: { type: String, default: 'exclude' },
  disabled: Boolean,
});
const actions = {
  task: {
    label: 'openLinkedTask',
    hint: 'linkedTaskHint',
    icon: 'checklist',
  },
  exclude: {
    label: 'excludeCard',
    hint: 'excludeCardHint',
    icon: 'circle-minus',
  },
  restore: {
    label: 'restoreCard',
    hint: 'restoreCardHint',
    icon: 'circle-plus',
  },
  include: {
    label: 'includeCard',
    hint: 'includeCardHint',
    icon: 'circle-plus',
  },
  confirm: {
    label: 'confirmRecurrence',
    hint: 'confirmRecurrenceHint',
    icon: 'refresh',
  },
};
const control = computed(() => actions[props.action]);
const emit = defineEmits(['activate']);
const id = useId();
const m = (key) => t('app.analytics.' + key);
</script>
<template>
  <HintTooltip
    :id="id"
    :label="m(control.label)"
    :text="m(control.hint)"
    :disabled="disabled"
  >
    <template
      #trigger="{
        setTrigger,
        describedBy,
        onPointerEnter,
        onPointerLeave,
        onFocus,
        onBlur,
      }"
    >
      <button
        :ref="setTrigger"
        type="button"
        class="icon-button analytics-card-action"
        :data-action-card="cardId"
        :data-decision="action"
        :aria-label="m(control.label)"
        :aria-describedby="describedBy"
        :disabled="disabled"
        @pointerenter="onPointerEnter"
        @pointerleave="onPointerLeave"
        @focus="onFocus"
        @blur="onBlur"
        @click="emit('activate')"
      >
        <Icon :name="control.icon" :size="18" />
      </button>
    </template>
  </HintTooltip>
</template>
<style scoped>
.analytics-card-action {
  flex: none;
  padding: 0;
}
@media (pointer: coarse) {
  .analytics-card-action {
    min-width: 44px;
    min-height: 44px;
  }
}
</style>
