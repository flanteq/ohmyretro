<script setup>
import { computed, ref, useId } from 'vue';
import { t, locale } from '../lib/i18n';
import { formatCreatedDate } from '../lib/my-boards-search';
import { COLUMN_COLORS } from '../../../src/columns/column-colors';
const props = defineProps({
  rows: { type: Array, required: true },
  fullText: Boolean,
  cardLayout: Boolean,
});
const m = (key) => t('app.analytics.' + key);
const showAsCards = computed(() => props.fullText || props.cardLayout);
const id = useId();
const expanded = ref(new Set());
const entries = computed(() =>
  props.rows.map((row) => {
    const full = row.text ?? m('cardUnavailable');
    const firstLines = full.split('\n', 3).join('\n');
    const preview = props.fullText
      ? Array.from(firstLines).slice(0, 220).join('')
      : full;
    const meeting =
      row.meetingName ||
      (row.order == null
        ? ''
        : m('meetingNumber').replace('{meeting}', row.order));
    const date =
      row.meetingDate && Number.isFinite(Date.parse(row.meetingDate))
        ? formatCreatedDate(row.meetingDate, locale.value)
        : '';
    const color = COLUMN_COLORS.includes(row.columnColor)
      ? row.columnColor
      : undefined;
    return {
      row,
      full,
      preview,
      long: preview.length < full.length,
      meeting,
      date,
      color,
    };
  }),
);
function toggle(cardId) {
  if (expanded.value.has(cardId)) expanded.value.delete(cardId);
  else expanded.value.add(cardId);
}
</script>
<template>
  <p
    v-if="entries.length && !showAsCards"
    :id="id + '-caption'"
    class="excerpt-caption hint"
  >
    {{ m('cardExcerpts') }}
  </p>
  <ul
    v-if="entries.length"
    class="analytics-cards"
    :class="{ 'full-cards': showAsCards }"
    :aria-labelledby="showAsCards ? undefined : id + '-caption'"
  >
    <li
      v-for="{ row, full, preview, long, meeting, date, color } in entries"
      :key="row.cardId"
      class="analytics-source-card"
      :class="{ 'is-excluded': row.excluded }"
      :data-color="color"
    >
      <div class="analytics-card-sheet" :class="{ 'card-face': showAsCards }">
        <div class="analytics-card-header">
          <div class="analytics-card-source">
            <div v-if="meeting || date" class="analytics-card-meeting">
              <strong v-if="meeting">{{ meeting }}</strong>
              <span v-if="meeting && date" aria-hidden="true"> · </span>
              <time v-if="date" :datetime="row.meetingDate">{{ date }}</time>
            </div>
            <div v-if="row.columnName" class="analytics-card-column">
              <i
                v-if="color"
                class="analytics-column-marker column-dot"
                aria-hidden="true"
              />
              <span>{{ row.columnName }}</span>
            </div>
            <span v-if="row.excluded" class="visually-hidden">{{
              m('excludedCard')
            }}</span>
          </div>
          <slot :row="row" />
        </div>
        <p :id="id + '-' + row.cardId" class="analytics-card-text">
          {{
            long && !expanded.has(row.cardId) ? preview.trimEnd() + '…' : full
          }}
        </p>
        <button
          v-if="long"
          type="button"
          class="text-button analytics-card-expand"
          :aria-controls="id + '-' + row.cardId"
          :aria-expanded="expanded.has(row.cardId)"
          @click="toggle(row.cardId)"
        >
          {{ m(expanded.has(row.cardId) ? 'collapseText' : 'readFullText') }}
        </button>
      </div>
    </li>
  </ul>
</template>
<style scoped>
.excerpt-caption {
  margin: var(--space-2) 0 var(--space-1);
}
.analytics-cards {
  display: grid;
  list-style: none;
  padding: 0;
  margin: 0;
  gap: var(--space-2);
}
.analytics-source-card {
  min-width: 0;
  border-radius: var(--radius-card);
}
.analytics-card-sheet {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  align-items: baseline;
  gap: var(--space-1) var(--space-2);
  overflow-wrap: anywhere;
}
.full-cards .analytics-card-sheet {
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--card-border, var(--line));
  border-inline-start: 2px solid var(--column-accent, var(--line));
  background-color: var(--card-bg, var(--surface));
}
[data-visual-style='folio'] .full-cards .analytics-card-sheet {
  border-inline-start-width: 3px;
  border-inline-start-color: var(--folio-pigment, var(--line));
  background-image: var(--folio-fiber);
  background-size: 218px 218px;
}
.analytics-cards:not(.full-cards) .analytics-card-sheet {
  padding-block: var(--space-2);
  border-block-start: 1px solid var(--line);
}
.analytics-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-2);
}
.analytics-card-source {
  display: grid;
  min-width: 0;
  gap: var(--space-1);
}
.analytics-card-meeting,
.analytics-card-column {
  grid-column: 1;
  font-size: var(--font-support-size);
  line-height: 1.4;
}
.analytics-card-meeting {
  color: var(--text-on-soft);
}
.analytics-card-meeting strong {
  font-weight: 600;
}
.analytics-card-meeting time,
.analytics-card-column {
  color: var(--muted);
}
.analytics-card-column {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}
.analytics-column-marker {
  align-self: flex-start;
  margin-top: 0.3em;
}
.analytics-card-text {
  grid-column: 1/-1;
  margin: var(--space-1) 0 0;
  white-space: pre-wrap;
  line-height: 1.45;
}
.analytics-card-expand {
  justify-self: start;
  min-height: 32px;
  color: var(--primary-on-soft);
  text-decoration: underline;
  text-underline-offset: 0.16em;
}
.full-cards .is-excluded .analytics-card-sheet {
  color: var(--muted);
  background: color-mix(in srgb, var(--surface) 95%, var(--surface-soft));
  border-color: color-mix(in srgb, var(--line) 75%, var(--surface));
  border-inline-start-width: 1px;
  box-shadow: none;
}
.is-excluded .analytics-column-marker {
  opacity: 0.55;
}
@media (max-width: 760px) {
  .full-cards .analytics-card-sheet {
    padding: var(--space-2) var(--space-3);
  }
  .analytics-card-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: var(--space-1);
  }
  .analytics-card-source {
    display: contents;
  }
  .analytics-card-meeting {
    grid-column: 1/-1;
  }
  .analytics-card-header:has(button) .analytics-card-meeting {
    grid-column: 1;
  }
  .analytics-card-header :deep(button) {
    grid-column: 2;
    grid-row: 1;
    justify-self: end;
  }
  .analytics-card-column {
    grid-column: 1/-1;
  }
}
@media (pointer: coarse) {
  .analytics-card-expand {
    min-height: 44px;
  }
}
</style>
