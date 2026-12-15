<script setup>
import Icon from './Icon.vue';
import { t } from '../lib/i18n';

defineProps({
  page: { type: Number, required: true },
  pages: { type: Number, required: true },
  label: { type: String, required: true },
  disabled: Boolean,
  live: Boolean,
  jumpMax: Number,
});
const target = defineModel('target', { type: [String, Number] });
const emit = defineEmits(['change', 'jump']);
</script>
<template>
  <nav class="pagination" :aria-label="label">
    <button
      type="button"
      class="button secondary field-control pagination-arrow"
      :disabled="disabled || page <= 1"
      :aria-label="t('app.previousPage')"
      @click="emit('change', page - 1)"
    >
      <Icon name="back" />
    </button>
    <form
      v-if="target !== undefined"
      class="pagination-position"
      @submit.prevent="!disabled && emit('jump')"
    >
      <input
        v-model="target"
        type="number"
        min="1"
        :max="jumpMax"
        step="1"
        inputmode="numeric"
        enterkeyhint="go"
        :style="{ '--page-extra-digits': Math.max(0, String(pages).length - 3) }"
        required
        :disabled="disabled"
        :aria-label="t('app.series.pageNumber')"
        :aria-description="t('app.series.pageNumberHint')"
        :title="t('app.series.pageNumberHint')"
      />
      <span>/ {{ pages }}</span>
      <span v-if="live" class="visually-hidden" aria-live="polite"
        >{{ page }} / {{ pages }}</span
      >
    </form>
    <span
      v-else
      class="pagination-position"
      :aria-live="live ? 'polite' : undefined"
      >{{ page }} / {{ pages }}</span
    >
    <button
      type="button"
      class="button secondary field-control pagination-arrow"
      :disabled="disabled || page >= pages"
      :aria-label="t('app.nextPage')"
      @click="emit('change', page + 1)"
    >
      <Icon name="next" />
    </button>
  </nav>
</template>
