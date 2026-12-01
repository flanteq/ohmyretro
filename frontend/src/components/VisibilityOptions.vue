<script setup>
import { useId } from 'vue';
import { t } from '../lib/i18n';
import HintTooltip from './HintTooltip.vue';
defineProps({ disabled: Boolean });
const blindMode = defineModel({ type: Boolean, default: false });
const hintId = useId();
</script>
<template>
  <div class="visibility-options form-visibility-option">
    <label
      ><input
        v-model="blindMode"
        type="checkbox"
        role="switch"
        class="blind-switch"
        :disabled="disabled"
        :aria-describedby="hintId"
      />{{ t('app.visibility.creation') }}</label
    >
    <HintTooltip
      :id="hintId"
      :label="t('app.visibility.creation')"
      :text="t('app.visibility.creationHint')"
      :disabled="disabled"
    />
  </div>
</template>
