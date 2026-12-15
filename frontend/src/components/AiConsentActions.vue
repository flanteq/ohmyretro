<script setup>
import { computed, ref, useId, watch } from 'vue';
import HintTooltip from './HintTooltip.vue';
import { t } from '../lib/i18n';
const props = defineProps({
  retry: Boolean,
  disabled: Boolean,
  cancelDisabled: Boolean,
  notice: String,
  hint: { type: String, default: '' },
});
const emit = defineEmits(['cancel', 'retry', 'confirm']);
const hintId = useId();
const primary = ref(null);
const label = computed(() =>
  t(props.retry ? 'app.retry' : 'app.aiSummary.confirm'),
);
let restoreFocus = false;
function activate(event) {
  // A double-click on Retry must not also confirm the newly prepared request.
  if (props.disabled || event.detail > 1) return;
  if (props.retry) {
    restoreFocus = document.activeElement === primary.value;
    emit('retry');
  } else emit('confirm');
}
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled || !restoreFocus) return;
    restoreFocus = false;
    const active = document.activeElement;
    if (active === document.body || active === primary.value?.closest('dialog'))
      primary.value?.focus({ preventScroll: true });
  },
  { flush: 'post' },
);
</script>
<template>
  <p v-if="notice" class="ai-notice consent-notice" role="status">
    {{ notice }}
  </p>
  <div class="ai-actions modal-actions consent-actions">
    <button
      class="button secondary"
      type="button"
      :disabled="cancelDisabled"
      @click="emit('cancel')"
    >
      {{ t('app.cancel') }}
    </button>
    <HintTooltip :id="hintId" :label="label" :text="hint" :disabled="!hint">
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
          class="consent-primary"
          :tabindex="hint ? 0 : undefined"
          :role="hint ? 'button' : undefined"
          :aria-label="hint ? label : undefined"
          :aria-disabled="hint ? true : undefined"
          :aria-describedby="describedBy"
          @pointerenter="onPointerEnter"
          @pointerleave="onPointerLeave"
          @focus="onFocus"
          @blur="onBlur"
          @pointerdown="
            (event) => {
              if (hint && event.pointerType === 'touch') {
                event.currentTarget.focus();
                onFocus();
              }
            }
          "
        >
          <button
            ref="primary"
            type="button"
            class="button primary"
            :disabled="disabled"
            :aria-hidden="hint ? true : undefined"
            @keydown.enter="$event.repeat && $event.preventDefault()"
            @click="activate"
          >
            {{ label }}
          </button>
        </span>
      </template>
    </HintTooltip>
  </div>
</template>
<style scoped>
.consent-notice {
  margin: 0;
  font-size: var(--font-support-size);
  line-height: 1.5;
}
.consent-primary {
  display: inline-flex;
  min-width: 0;
}
.consent-actions .button {
  padding-inline: var(--space-3);
}
.consent-primary .button {
  width: 100%;
}
.consent-primary[aria-disabled='true'] .button {
  pointer-events: none;
}
@media (max-width: 540px) {
  .consent-primary {
    flex: 1 1 auto;
  }
  .consent-actions .button {
    padding-inline: var(--space-2);
  }
}
</style>
