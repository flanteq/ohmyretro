<script setup>
import { useId } from 'vue';
import { t } from '../lib/i18n';
defineProps({ disabled: Boolean });
const blindMode = defineModel({ type: Boolean, default: false });
const hintId = useId();
</script>
<template>
  <div class="visibility-options">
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
    <p :id="hintId" class="hint">{{ t('app.visibility.creationHint') }}</p>
  </div>
</template>
