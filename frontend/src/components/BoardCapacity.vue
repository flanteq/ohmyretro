<script setup>
import { computed, useId } from 'vue';
import { t, locale } from '../lib/i18n';
import { formatInstant } from '../lib/display-time';
import HintTooltip from './HintTooltip.vue';
import Icon from './Icon.vue';
const props = defineProps({
  state: { type: Object, required: true },
  compact: Boolean,
  inlineSummary: Boolean,
  showRefresh: { type: Boolean, default: true },
});
defineEmits(['refresh']);
const detailsId = useId();
const text = (key, values = {}) =>
  t(`app.capacity.${key}`).replace(
    /\{(\w+)\}/g,
    (_, name) => values[name] ?? '',
  );
const summary = computed(() => {
  const { snapshot, loading, stale, failed } = props.state;
  if (props.compact)
    return text('formSummary', snapshot || { free: '--', max: '--' });
  if (props.inlineSummary) {
    if (!snapshot) return text(loading ? 'inlineLoading' : 'inlineUnknown');
    return text(
      failed
        ? 'inlineError'
        : stale || loading
          ? 'inlineStale'
          : snapshot.free === 0
            ? 'inlineFull'
            : 'inlineFresh',
      snapshot,
    );
  }
  if (!snapshot) return text(loading ? 'loading' : 'unknown');
  if (stale || failed || loading) return text('stale', snapshot);
  return text(
    snapshot.free === 0 ? 'full' : props.compact ? 'formSummary' : 'summary',
    snapshot,
  );
});
const asOf = computed(() =>
  props.state.snapshot
    ? formatInstant(props.state.snapshot.asOf, locale.value, {
        timeStyle: 'medium',
      })
    : '',
);
</script>
<template>
  <section
    class="board-capacity"
    :class="{
      'board-capacity-form': compact,
      'board-capacity-inline': inlineSummary,
      'board-capacity-full': !compact && state.snapshot?.free === 0,
    }"
    :aria-label="text('label')"
  >
    <div v-if="inlineSummary" class="capacity-inline-content">
      <div class="capacity-inline-row">
        <div class="capacity-inline-status">
          <p class="capacity-inline-summary" role="status" aria-live="polite">
            {{ summary }}
          </p>
          <HintTooltip
            :id="detailsId"
            :label="text('details')"
            :text="[text('slotsCounting'), text('slotsCreate')].join('\n\n')"
          />
        </div>
        <p class="capacity-inline-limits">
          {{
            state.snapshot
              ? text('slotsLimits', state.snapshot)
              : text('slotsPerBoardUnknown')
          }}
        </p>
      </div>
    </div>
    <template v-else>
      <div class="capacity-top">
        <p role="status" aria-live="polite">{{ summary }}</p>
        <button
          v-if="showRefresh"
          type="button"
          class="button secondary data-read-button"
          :disabled="state.loading"
          :aria-label="t('app.refreshData')"
          @click="$emit('refresh')"
        >
          <Icon name="refresh" :size="16" />
          <span class="capacity-refresh-label">{{ t('app.refreshData') }}</span>
        </button>
      </div>
      <p v-if="!compact" class="hint">
        {{ text(state.snapshot?.free === 0 ? 'fullHint' : 'hint') }}
      </p>
      <p
        v-if="state.failed && (compact || state.snapshot)"
        class="hint"
        role="status"
      >
        {{ text('refreshFailed') }}
      </p>
      <details v-if="!compact" class="capacity-details">
        <summary>{{ text('details') }}</summary>
        <p>{{ text('counting') }}</p>
        <p v-if="state.snapshot">{{ text('perBoard', state.snapshot) }}</p>
        <p v-if="asOf">{{ text('asOf', { time: asOf }) }}</p>
      </details>
    </template>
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
  padding: var(--space-3) 14px;
  border: var(--border-width) solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface-soft);
}
.board-capacity-full {
  border-color: var(--muted);
}
.capacity-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-4);
}
.capacity-top p {
  flex: 1 1 220px;
  min-width: 0;
}
.board-capacity-form .capacity-top {
  flex-wrap: nowrap;
}
.board-capacity-form .capacity-top p {
  flex: 1;
}
@media (max-width: 600px) {
  .board-capacity-form .capacity-top button {
    min-width: var(--action-height);
    min-height: var(--action-height);
    padding: 0;
  }
  .board-capacity-form .capacity-refresh-label {
    display: none;
  }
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
.board-capacity-inline {
  margin: -8px 0 22px;
  padding: var(--space-3) 0;
  border: 0;
  border-block: 1px solid var(--line);
  font-size: 12px;
}
.capacity-inline-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 18px;
}
.capacity-inline-status {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}
.capacity-inline-summary {
  font-weight: 600;
}
.capacity-inline-limits {
  color: var(--muted);
}
@media (max-width: 760px) {
  .capacity-inline-row {
    gap: 6px var(--space-3);
  }
  .capacity-inline-status {
    flex-basis: 100%;
  }
}
</style>
