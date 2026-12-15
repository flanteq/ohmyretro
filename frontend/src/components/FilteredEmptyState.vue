<script setup>
defineProps({ message: { type: String, required: true }, hint: String });
</script>

<template>
  <div class="filtered-empty-state empty-state compact" role="status">
    <h3>{{ message }}</h3>
    <p v-if="hint">{{ hint }}</p>
  </div>
</template>

<style scoped>
.filtered-empty-state {
  min-width: 0;
  min-height: 0;
}
.filtered-empty-state h3 {
  margin: 0;
  font-size: 1rem;
}
</style>
