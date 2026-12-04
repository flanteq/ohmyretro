<script setup>
import Icon from './Icon.vue';
import { t } from '../lib/i18n';

defineProps({ title: String, icon: String });
defineEmits(['close']);
</script>
<template>
  <div class="presentation-panel-heading">
    <h2 tabindex="-1"><Icon :name="icon" />{{ title }}</h2>
    <button
      type="button"
      class="icon-button board-panel-close"
      :aria-label="t('app.closePanel')"
      @click="$emit('close')"
    >
      <Icon name="close" />
    </button>
  </div>
</template>
