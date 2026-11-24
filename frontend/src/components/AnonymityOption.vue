<script setup>
import { useId } from 'vue';
import { t } from '../lib/i18n';
defineProps({ disabled: Boolean });
const anonymous = defineModel({ type: Boolean, default: false });
const hintId = useId();
</script>
<template>
  <div class="visibility-options">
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
    <p :id="hintId" class="hint">{{ t('app.anonymity.creationHint') }}</p>
  </div>
</template>
