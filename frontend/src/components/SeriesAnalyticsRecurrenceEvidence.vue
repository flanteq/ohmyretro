<script setup>
import { computed } from 'vue';
import { t } from '../lib/i18n';
import SeriesAnalyticsCardAction from './SeriesAnalyticsCardAction.vue';
import SeriesAnalyticsCards from './SeriesAnalyticsCards.vue';
const props = defineProps({
  proposals: { type: Array, required: true },
  busy: Boolean,
});
const emit = defineEmits(['decide']);
const m = (key) => t('app.analytics.' + key);
const rows = computed(() => {
  const unique = new Map();
  for (const proposal of props.proposals) {
    for (const card of proposal.evidence) {
      // Keep the first display position and a stable proposal for duplicate evidence.
      const existing = unique.get(card.cardId);
      const proposalId =
        existing && existing.proposalId < proposal.id
          ? existing.proposalId
          : proposal.id;
      // A redacted copy must never borrow readable text or controls from another proposal.
      if (typeof card.text !== 'string' || existing?.text === null) {
        unique.set(card.cardId, {
          cardId: card.cardId,
          text: null,
          proposalId,
        });
      } else if (!existing || proposal.id < existing.proposalId) {
        unique.set(card.cardId, { ...card, proposalId });
      }
    }
  }
  return Array.from(unique.values());
});
function decide(row, decision) {
  const index = rows.value.indexOf(row);
  if (props.busy || index < 0 || row.text === null) return;
  emit(
    'decide',
    {
      kind: 'decide_recurrence_card',
      proposalId: row.proposalId,
      cardId: row.cardId,
      decision,
    },
    index,
  );
}
</script>
<template>
  <div class="recurrence-evidence">
    <p class="hint">{{ m('recurrenceHint') }}</p>
    <SeriesAnalyticsCards :rows="rows" card-layout v-slot="{ row }">
      <div class="recurrence-card-actions" :data-proposal-id="row.proposalId">
        <SeriesAnalyticsCardAction
          v-for="decision in ['exclude', 'include', 'confirm']"
          :key="decision"
          :card-id="row.cardId"
          :action="decision"
          :disabled="busy || row.text === null"
          @activate="decide(row, decision)"
        />
      </div>
    </SeriesAnalyticsCards>
  </div>
</template>
<style scoped>
.recurrence-evidence {
  display: grid;
  min-width: 0;
  gap: var(--space-2);
}
.recurrence-evidence > p {
  margin: 0;
}
.recurrence-card-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  grid-row: 1;
  grid-column: 2;
  justify-self: end;
}
@media (max-width: 480px) {
  .recurrence-evidence
    :deep(.analytics-card-header:has(button) .analytics-card-meeting) {
    grid-column: 1/-1;
  }
  .recurrence-card-actions {
    grid-column: 1/-1;
    grid-row: auto;
  }
}
</style>
