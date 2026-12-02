<script setup>
import { computed } from 'vue';
import Icon from './Icon.vue';
import { t } from '../lib/i18n';
const props = defineProps({
  soundEnabled: Boolean,
  soundState: String,
  menuItem: Boolean,
});
defineEmits(['toggle']);
const soundDescription = computed(() =>
  t(
    `app.${
      !props.soundEnabled
        ? 'timerSoundEnable'
        : props.soundState === 'unavailable'
          ? 'timerSoundUnavailable'
          : props.soundState === 'locked'
            ? 'timerSoundUnlock'
            : 'timerSoundMute'
    }`,
  ),
);
</script>
<template>
  <button
    type="button"
    class="timer-sound-toggle"
    :class="{
      'icon-button': !menuItem,
      'is-locked': soundEnabled && soundState !== 'ready',
    }"
    :role="menuItem ? 'menuitemcheckbox' : undefined"
    :aria-checked="menuItem ? soundEnabled : undefined"
    :aria-pressed="menuItem ? undefined : soundEnabled"
    :aria-label="menuItem ? t('app.timerSoundPersonal') : soundDescription"
    :aria-description="menuItem ? soundDescription : undefined"
    :title="soundDescription"
    :data-sound-state="!soundEnabled ? 'muted' : soundState"
    @click="$emit('toggle', $event)"
  >
    <Icon :name="soundEnabled ? 'volume' : 'volume-off'" :size="16" />
    <span v-if="menuItem">
      {{ t('app.timerSoundPersonal') }}
      <small
        v-if="soundEnabled && soundState !== 'ready'"
        class="timer-sound-note"
        >{{
          t(
            soundState === 'locked'
              ? 'app.timerSoundWaiting'
              : 'app.timerSoundUnsupported',
          )
        }}</small
      >
    </span>
    <Icon v-if="menuItem && soundEnabled" name="check" :size="14" />
    <span
      v-if="!menuItem && soundEnabled && soundState !== 'ready'"
      class="timer-sound-lock"
      aria-hidden="true"
      >·</span
    >
  </button>
</template>
