<script setup>
import { useId } from 'vue';
import HintTooltip from './HintTooltip.vue';

defineOptions({ inheritAttrs: false });
defineProps({
  label: { type: String, required: true },
  text: { type: String, required: true },
});
const hintId = useId();
</script>

<template>
  <HintTooltip :id="hintId" :label="label" :text="text">
    <template
      #trigger="{
        setTrigger,
        describedBy,
        onPointerEnter,
        onPointerLeave,
        onFocus,
        onBlur,
      }"
    >
      <span
        :ref="setTrigger"
        class="ai-empty-request-hint"
        role="button"
        tabindex="0"
        aria-disabled="true"
        :aria-label="label"
        :aria-describedby="describedBy"
        @pointerenter="onPointerEnter"
        @pointerleave="onPointerLeave"
        @focus="onFocus"
        @blur="onBlur"
        @pointerdown="
          (event) => {
            if (event.pointerType === 'touch') {
              event.currentTarget.focus();
              onFocus();
            }
          }
        "
        @keydown.enter.prevent
        @keydown.space.prevent
        @click.prevent
      >
        <button
          v-bind="$attrs"
          type="button"
          class="button primary"
          aria-hidden="true"
          tabindex="-1"
          disabled
        >
          <slot />{{ label }}
        </button>
      </span>
    </template>
  </HintTooltip>
</template>
