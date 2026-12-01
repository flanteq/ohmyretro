<script setup>
import { computed } from 'vue';
import Icon from './Icon.vue';
import { t } from '../lib/i18n';
import { timerDisplay } from '../lib/timer-display';
const props = defineProps({
  timer: [Object, Array],
  now: { type: Number, required: true },
  soundEnabled: { type: Boolean, default: true },
  soundState: { type: String, default: 'locked' },
});
defineEmits(['toggle-sound']);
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
const display = computed(() => timerDisplay(props.timer, props.now));
const description = computed(() =>
  t(
    `app.${
      display.value.warning
        ? 'timerLastMinute'
        : {
            idle: 'timerNotStarted',
            unavailable: 'timerUnavailable',
            running: 'timerRunning',
            expired: 'timerOver',
            stopped: 'timerStopped',
          }[display.value.state]
    }`,
  ),
);
</script>
<template>
  <span class="timer-indicator">
    <span
      class="timer-pill"
      :class="{
        'is-warning': display.warning,
        'is-stopped': display.marker === 'stop',
        'is-expired': display.state === 'expired',
      }"
      role="timer"
      aria-live="off"
      :data-timer-state="display.state"
      :title="description"
      :aria-label="`${t('app.timer')}: ${display.text}. ${description}`"
    >
      <span class="timer-icon" aria-hidden="true">
        <Icon name="clock" :size="16" />
        <Icon
          v-if="display.marker"
          :name="display.marker"
          :size="8"
          class="timer-state-marker"
        />
      </span>
      <span class="timer-value">{{ display.text }}</span>
    </span>
    <button
      type="button"
      class="icon-button timer-sound-toggle"
      :class="{ 'is-locked': soundEnabled && soundState !== 'ready' }"
      :aria-pressed="soundEnabled"
      :aria-label="soundDescription"
      :title="soundDescription"
      :data-sound-state="!soundEnabled ? 'muted' : soundState"
      @click="$emit('toggle-sound', $event)"
    >
      <Icon :name="soundEnabled ? 'volume' : 'volume-off'" :size="16" />
      <span
        v-if="soundEnabled && soundState !== 'ready'"
        class="timer-sound-lock"
        aria-hidden="true"
        >·</span
      >
    </button>
  </span>
</template>
