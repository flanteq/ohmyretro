<script setup>
import { computed } from 'vue';
const props = defineProps({ user: Object, large: Boolean });
const initials = computed(() =>
  (props.user?.name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0] || '')
    .join('')
    .toUpperCase(),
);
const color = computed(() => {
  const hash = [...(props.user?.id || props.user?.sub || '')].reduce(
    (n, c) => ((n << 5) - n + c.charCodeAt(0)) | 0,
    0,
  );
  return `hsl(${Math.abs(hash) % 360} 35% 82%)`;
});
</script>
<template>
  <span
    class="avatar"
    :class="{ 'avatar-large': large }"
    :style="{ background: color }"
    :title="user?.name"
    ><img v-if="user?.avatarUrl" :src="user.avatarUrl" :alt="user.name" /><span
      v-else
      >{{ initials }}</span
    ></span
  >
</template>
