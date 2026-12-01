<script setup>
import { useId } from 'vue';
import { t } from '../lib/i18n';
import HintTooltip from './HintTooltip.vue';
defineProps({ disabled: Boolean });
const anonymous = defineModel({ type: Boolean, default: false });
const hintId = useId();
</script>
<template>
  <div class="visibility-options form-visibility-option">
    <label
      ><input
        v-model="anonymous"
        type="checkbox"
        role="switch"
        class="blind-switch"
        :disabled="disabled"
        :aria-describedby="hintId"
      />{{ t('app.anonymity.label') }}</label
    >
    <HintTooltip
      :id="hintId"
      :label="t('app.anonymity.label')"
      :text="t('app.anonymity.creationHint')"
      :disabled="disabled"
    />
  </div>
</template>
