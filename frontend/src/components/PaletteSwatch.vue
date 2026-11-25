<script setup>
defineProps({ value: { type: String, required: true } });
</script>
<template>
  <span class="palette-swatch" :data-palette="value" aria-hidden="true">
    <span class="palette-swatch-header"></span>
    <span class="palette-swatch-paper"></span>
    <span class="palette-swatch-paper"></span>
  </span>
</template>
