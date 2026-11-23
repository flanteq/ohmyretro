<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import { t } from '../lib/i18n';
import { boardTime } from '../lib/board-command';
import { REACTION_KEYS } from '../lib/presentation-state';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';
const props = defineProps({ board: Object, stageBounds: Object });
const PARTICLES_PER_REACTION = 12;
const MAX_VISIBLE_PARTICLES = 60;
const now = ref(boardTime()),
  hideEffects = ref(false);
const clock = setInterval(() => {
  now.value = boardTime();
}, 500);
onBeforeUnmount(() => clearInterval(clock));
const remaining = computed(() =>
  Math.max(0, Math.ceil((props.board.reactionUntil.value - now.value) / 1000)),
);
const disabled = computed(
  () =>
    !props.board.ready.value ||
    props.board.reactionPending.value ||
    Boolean(remaining.value),
);
const icon = (key) => (key === 'like' ? 'like' : key);
const staticReactions = computed(() =>
  REACTION_KEYS.map((key) => ({
    key,
    count: props.board.reactions.value.filter((event) => event.emoji === key)
      .length,
  })).filter((reaction) => reaction.count),
);
// One server event becomes a bounded local burst. Stable keys never restart an
// existing burst when another event arrives or the cooldown clock advances.
const particles = computed(() =>
  props.board.reactions.value
    .slice(-Math.floor(MAX_VISIBLE_PARTICLES / PARTICLES_PER_REACTION))
    .flatMap((event) => {
      const seed = [...event.eventId].reduce(
        (value, char) => (value * 31 + char.charCodeAt(0)) >>> 0,
        0,
      );
      return Array.from({ length: PARTICLES_PER_REACTION }, (_, index) => {
        const variation = (seed + index * 137) % 997;
        // One particle in each horizontal stratum, with event-specific jitter.
        const x =
          (index + 0.25 + (variation / 997) * 0.5) / PARTICLES_PER_REACTION;
        return {
          key: `${event.eventId}:${index}`,
          emoji: event.emoji,
          style: {
            left: `calc(${x * 100}% + ${18 - 36 * x}px)`,
            '--reaction-delay': `${variation % 281}ms`,
            '--reaction-duration': `${1600 + (variation % 701)}ms`,
            '--reaction-rise': `${-(120 + (variation % 111))}px`,
            '--reaction-drift': `${(variation % 65) - 32}px`,
            '--reaction-rotation': `${(variation % 41) - 20}deg`,
          },
        };
      });
    }),
);
function send(key, close) {
  close?.(true);
  props.board.sendPresentationReaction(key);
}
</script>
<template>
  <div class="presentation-participation">
    <div
      class="presentation-reactions-desktop"
      :aria-label="t('app.presentation.reactions')"
    >
      <button
        v-for="key in REACTION_KEYS"
        :key="key"
        type="button"
        class="icon-button"
        :disabled="disabled"
        :title="t(`app.presentation.reaction.${key}`)"
        :aria-label="t(`app.presentation.reaction.${key}`)"
        @click="send(key)"
      >
        <Icon :name="icon(key)" :size="24" />
      </button>
    </div>
    <Dropdown
      class="presentation-reactions-mobile"
      :label="t('app.presentation.reactions')"
      trigger-class="button secondary"
      :disabled="disabled"
      ><template #default="{ close }"
        ><button
          v-for="key in REACTION_KEYS"
          :key="key"
          type="button"
          role="menuitem"
          @click="send(key, close)"
        >
          <Icon :name="icon(key)" :size="21" />{{
            t(`app.presentation.reaction.${key}`)
          }}
        </button></template
      ></Dropdown
    >
    <button
      type="button"
      class="button secondary presentation-own-hand"
      :aria-pressed="board.state.presentationHands.ownHand?.raised || false"
      :disabled="!board.ready.value || board.handPending.value"
      @click="
        board.setPresentationHand(
          !board.state.presentationHands.ownHand?.raised,
        )
      "
    >
      <Icon name="hand" :size="17" />{{
        t(
          board.state.presentationHands.ownHand?.raised
            ? 'app.presentation.handDown'
            : 'app.presentation.handUp',
        )
      }}
    </button>
    <button
      type="button"
      class="icon-button presentation-effects-toggle"
      :class="{ active: !hideEffects }"
      :aria-label="t('app.presentation.effects')"
      :title="
        t(
          hideEffects
            ? 'app.presentation.showEffects'
            : 'app.presentation.hideEffects',
        )
      "
      :aria-pressed="!hideEffects"
      @click="hideEffects = !hideEffects"
    >
      <Icon :name="hideEffects ? 'eye-off' : 'eye'" :size="16" />
    </button>
    <div
      v-if="!hideEffects && stageBounds"
      class="presentation-reaction-layer"
      :style="{
        left: `${stageBounds.left}px`,
        top: `${stageBounds.top}px`,
        width: `${stageBounds.width}px`,
        height: `${stageBounds.height}px`,
      }"
      aria-hidden="true"
    >
      <span
        v-for="particle in particles"
        :key="particle.key"
        class="presentation-reaction-particle"
        :style="particle.style"
        ><Icon :name="icon(particle.emoji)" :size="36"
      /></span>
    </div>
    <div class="presentation-reaction-static" aria-hidden="true">
      <template v-if="!hideEffects">
        <span
          v-for="reaction in staticReactions"
          :key="reaction.key"
          class="presentation-reaction-summary"
        >
          <Icon :name="icon(reaction.key)" :size="18" />
          <span>{{ reaction.count }}</span>
        </span>
      </template>
    </div>
  </div>
</template>
