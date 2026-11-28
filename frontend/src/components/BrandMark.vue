<script setup>
defineProps({ size: { type: Number, default: 24 } });
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="retro-brand-mark"
    aria-hidden="true"
    focusable="false"
  >
    <path
      d="M3 4.5h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H9L5.5 17v-3.5H3A1.5 1.5 0 0 1 1.5 12V6A1.5 1.5 0 0 1 3 4.5Z"
    />
    <path
      d="M18.5 8.5H21a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5h-2.5V22L15 18.5h-3.5"
    />
    <path d="M5 7.75h7M5 10.25h4" />
  </svg>
</template>
