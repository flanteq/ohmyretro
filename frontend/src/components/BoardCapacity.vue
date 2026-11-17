<script setup>
import { computed } from 'vue';
import { t, locale } from '../lib/i18n';
const props = defineProps({
  state: { type: Object, required: true },
  compact: Boolean,
});
defineEmits(['refresh']);
const text = (key, values = {}) =>
  t(`app.capacity.${key}`).replace(
    /\{(\w+)\}/g,
    (_, name) => values[name] ?? '',
  );
const summary = computed(() => {
  const { snapshot, loading, stale, failed } = props.state;
  if (!snapshot) return text(loading ? 'loading' : 'unknown');
  if (stale || failed || loading) return text('stale', snapshot);
  return text(
    snapshot.free === 0 ? 'full' : props.compact ? 'formSummary' : 'summary',
    snapshot,
  );
});
const asOf = computed(() =>
  props.state.snapshot
    ? new Intl.DateTimeFormat(locale.value, { timeStyle: 'medium' }).format(
        new Date(props.state.snapshot.asOf),
      )
    : '',
);
</script>
<template>
  <section
    class="board-capacity"
    :class="{
      'board-capacity-form': compact,
      'board-capacity-full': state.snapshot?.free === 0,
    }"
    :aria-label="text('label')"
  >
    <div class="capacity-top">
      <p role="status" aria-live="polite">{{ summary }}</p>
      <button
        type="button"
        class="text-button"
        :disabled="state.loading"
        @click="$emit('refresh')"
      >
        {{ text(state.loading ? 'refreshing' : 'refresh') }}
      </button>
    </div>
    <p class="hint">
      {{
        text(
          state.snapshot?.free === 0
            ? compact
              ? 'formFull'
              : 'fullHint'
            : compact
              ? 'formHint'
              : 'hint',
        )
      }}
    </p>
    <p v-if="state.failed && state.snapshot" class="hint">
      {{ text('refreshFailed') }}
    </p>
    <details class="capacity-details">
      <summary>{{ text('details') }}</summary>
      <p>{{ text('counting') }}</p>
      <p v-if="state.snapshot">{{ text('perBoard', state.snapshot) }}</p>
      <p v-if="asOf">{{ text('asOf', { time: asOf }) }}</p>
    </details>
  </section>
</template>
<style scoped>
.board-capacity {
  margin: -14px 0 30px;
  padding: 0 0 18px;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  line-height: 1.6;
}
.board-capacity-form {
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface-soft);
}
.board-capacity-full {
  border-color: var(--muted);
}
.capacity-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 16px;
}
.capacity-top p {
  flex: 1 1 220px;
  min-width: 0;
}
p {
  margin: 0;
  overflow-wrap: anywhere;
}
.capacity-top button {
  flex-shrink: 0;
}
.capacity-details {
  margin-top: 6px;
  color: var(--muted);
  font-size: 12px;
}
.capacity-details summary {
  cursor: pointer;
  width: fit-content;
}
.capacity-details p {
  margin-top: 6px;
}
</style>
