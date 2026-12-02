<script setup>
import { computed } from 'vue';
import Icon from './Icon.vue';
import TimerSoundToggle from './TimerSoundToggle.vue';
import { t } from '../lib/i18n';
import { timerDisplay } from '../lib/timer-display';
const props = defineProps({
  timer: [Object, Array],
  now: { type: Number, required: true },
  hideSoundToggle: Boolean,
  soundEnabled: { type: Boolean, default: true },
  soundState: { type: String, default: 'locked' },
});
defineEmits(['toggle-sound']);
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
    <TimerSoundToggle
      v-if="!hideSoundToggle"
      :sound-enabled="soundEnabled"
      :sound-state="soundState"
      @toggle="$emit('toggle-sound', $event)"
    />
  </span>
</template>
