<script setup>
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { cueParticles } from '../lib/board-cue';
const props = defineProps({ cue: Object });
const reduced = ref(false);
let media;
const update = () => (reduced.value = media.matches);
onMounted(() => {
  media = window.matchMedia('(prefers-reduced-motion: reduce)');
  update();
  media.addEventListener('change', update);
});
onBeforeUnmount(() => media?.removeEventListener('change', update));
const particles = computed(() =>
  props.cue && !reduced.value ? cueParticles(props.cue.eventId) : [],
);
</script>
<template>
  <div
    v-if="cue"
    :key="cue.eventId"
    class="board-cue-layer"
    :class="{ 'is-reduced': reduced }"
    aria-hidden="true"
  >
    <i
      v-for="particle in particles"
      :key="particle.key"
      class="board-cue-confetti"
      :style="particle.style"
    />
    <div class="board-cue-award">
      <svg
        viewBox="0 0 360 286"
        class="board-cue-trophy"
        xmlns="http://www.w3.org/2000/svg"
        focusable="false"
      >
        <defs>
          <linearGradient id="board-cue-trophy-gold" x1="0" x2="1">
            <stop stop-color="#b47109" />
            <stop offset=".2" stop-color="#ffe480" />
            <stop offset=".36" stop-color="#fff4bb" />
            <stop offset=".58" stop-color="#ffc628" />
            <stop offset="1" stop-color="#ce8509" />
          </linearGradient>
          <linearGradient id="board-cue-trophy-red" x1="0" y1="0" x2="0" y2="1">
            <stop stop-color="#ff5148" />
            <stop offset=".4" stop-color="#e82435" />
            <stop offset="1" stop-color="#b80e27" />
          </linearGradient>
        </defs>
        <path
          d="M128 38H87v21c0 29 17 48 50 52M232 38h41v21c0 29-17 48-50 52"
          fill="none"
          stroke="#be8214"
          stroke-width="11"
        />
        <path
          d="M125 39H88v18c0 25 14 42 39 48m108-66h37v18c0 25-14 42-39 48"
          fill="none"
          stroke="#ffe38a"
          stroke-width="3"
        />
        <path
          d="M119 24h122l-9 57c-5 32-26 55-52 55s-47-23-52-55Z"
          fill="url(#board-cue-trophy-gold)"
          stroke="#a36309"
          stroke-width="2"
        />
        <path
          d="M114 18h132v14H114Z"
          fill="url(#board-cue-trophy-gold)"
          stroke="#a36309"
          stroke-width="2"
        />
        <path d="M116 19h128v4H116Z" fill="#fff4ba" />
        <path
          d="M138 41h7l6 36c3 17 10 31 18 42-18-7-28-28-31-49Z"
          fill="#fff8d5"
          opacity=".8"
        />
        <path
          d="m180 48 8 17 19 3-14 13 4 20-17-9-17 9 4-20-14-13 19-3Z"
          fill="#fff5c5"
          stroke="#d89816"
          stroke-width="1.5"
        />
        <path
          d="M173 136h14v27l13 13h-40l13-13Z"
          fill="url(#board-cue-trophy-gold)"
        />
        <path
          d="M144 176h72v13h-72Z"
          fill="url(#board-cue-trophy-gold)"
          stroke="#a36309"
          stroke-width="2"
        />
        <path d="M132 189h96v11h-96Z" fill="#4b301b" />
        <path
          d="M35 204H6l16 24-16 24h43v-43m276-5h29l-16 24 16 24h-43v-43"
          fill="#9d1029"
        />
        <path d="m32 244 17 8v-8m279 0-17 8v-8" fill="#630b20" />
        <path
          d="M32 200h296v45H32Z"
          fill="url(#board-cue-trophy-red)"
          stroke="#900e24"
          stroke-width="2"
        />
        <path
          d="M34 202h292"
          fill="none"
          stroke="#ffb3a4"
          stroke-width="2"
          opacity=".8"
        />
        <text
          x="180"
          y="228"
          text-anchor="middle"
          fill="#fff8df"
          font-family="system-ui,sans-serif"
          font-size="16"
          font-weight="900"
          textLength="258"
          lengthAdjust="spacingAndGlyphs"
        >
          QA 497 TESTS: PASS
        </text>
        <path
          d="m125 8 3 10 10 3-10 3-3 10-3-10-10-3 10-3Zm113 28 2 7 7 2-7 2-2 7-2-7-7-2 7-2ZM84 67l2 7 7 2-7 2-2 7-2-7-7-2 7-2Z"
          fill="#fff8d0"
        />
        <path
          d="m104 9-5-6m154 10 6-5m-71-2V0"
          fill="none"
          stroke="#f4bf34"
          stroke-width="3"
          stroke-linecap="round"
        />
      </svg>
    </div>
  </div>
</template>
<style scoped>
.board-cue-layer {
  position: fixed;
  inset: 0;
  z-index: 45;
  pointer-events: none;
  overflow: hidden;
  contain: strict;
}
.board-cue-award {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  animation: cue-award 4.5s ease both;
}
.board-cue-trophy {
  width: min(360px, 85vw);
  max-height: 70dvh;
  filter: drop-shadow(0 4px 5px #0004);
}
.board-cue-confetti {
  position: absolute;
  left: var(--cue-side);
  bottom: -12px;
  width: var(--cue-width);
  height: var(--cue-height);
  border-radius: var(--cue-radius);
  background: var(--cue-color);
  animation: cue-burst var(--cue-duration) linear var(--cue-delay) both;
}
@keyframes cue-burst {
  0% {
    opacity: 0;
    transform: translate(0, 0) rotate(var(--cue-tilt));
  }
  12.5% {
    opacity: 1;
    transform: translate(calc(var(--cue-x) * 0.125), var(--cue-y1))
      rotate(calc(var(--cue-tilt) + var(--cue-turn) * 0.125));
  }
  25% {
    transform: translate(calc(var(--cue-x) * 0.25), var(--cue-y2))
      rotate(calc(var(--cue-tilt) + var(--cue-turn) * 0.25));
  }
  37.5% {
    transform: translate(calc(var(--cue-x) * 0.375), var(--cue-y3))
      rotate(calc(var(--cue-tilt) + var(--cue-turn) * 0.375));
  }
  50% {
    transform: translate(calc(var(--cue-x) * 0.5), var(--cue-y4))
      rotate(calc(var(--cue-tilt) + var(--cue-turn) * 0.5));
  }
  62.5% {
    transform: translate(calc(var(--cue-x) * 0.625), var(--cue-y5))
      rotate(calc(var(--cue-tilt) + var(--cue-turn) * 0.625));
  }
  75% {
    opacity: 1;
    transform: translate(calc(var(--cue-x) * 0.75), var(--cue-y6))
      rotate(calc(var(--cue-tilt) + var(--cue-turn) * 0.75));
  }
  87.5% {
    transform: translate(calc(var(--cue-x) * 0.875), var(--cue-y7))
      rotate(calc(var(--cue-tilt) + var(--cue-turn) * 0.875));
  }
  100% {
    opacity: 0;
    transform: translate(var(--cue-x), var(--cue-y8))
      rotate(calc(var(--cue-tilt) + var(--cue-turn)));
  }
}
@keyframes cue-award {
  0% {
    opacity: 0;
    transform: translateY(12px) scale(0.94);
  }
  12%,
  78% {
    opacity: 1;
    transform: none;
  }
  100% {
    opacity: 0;
    transform: translateY(-5px);
  }
}
.is-reduced .board-cue-award {
  animation: cue-static 2s linear both;
}
@keyframes cue-static {
  0%,
  90% {
    opacity: 1;
  }
  100% {
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .board-cue-confetti {
    display: none;
  }
  .board-cue-award {
    animation: cue-static 2s linear both;
  }
}
</style>
