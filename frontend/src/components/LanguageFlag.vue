<script setup>
defineProps({ code: String });
</script>
<template>
  <svg
    class="language-flag"
    :data-flag="code"
    viewBox="0 0 24 16"
    aria-hidden="true"
  >
    <template v-if="code === 'ru'">
      <path fill="#fff" d="M0 0h24v16H0z" />
      <path fill="#0039a6" d="M0 5.333h24v5.334H0z" />
      <path fill="#d52b1e" d="M0 10.667h24V16H0z" />
    </template>
    <template v-else>
      <path fill="#012169" d="M0 0h24v16H0z" />
      <path stroke="#fff" stroke-width="4" d="m0 0 24 16M24 0 0 16" />
      <path stroke="#c8102e" stroke-width="1.5" d="m0 0 24 16M24 0 0 16" />
      <path fill="#fff" d="M9 0h6v16H9zM0 5h24v6H0z" />
      <path fill="#c8102e" d="M10.5 0h3v16h-3zM0 6.5h24v3H0z" />
    </template>
  </svg>
</template>
