<script setup>
import Icon from './Icon.vue';
defineProps({ label: { type: String, required: true } });
</script>

<template>
  <button type="button" class="icon-button dashboard-back" :aria-label="label">
    <Icon name="back" :size="18" />
  </button>
</template>

<style scoped>
.dashboard-back {
  width: 44px;
  height: 44px;
  margin: calc(-1 * var(--space-2)) 0 calc(-1 * var(--space-2))
    calc(-1 * var(--space-2));
}
</style>
