<script setup>
import { computed, useId } from 'vue';
import { t, locale } from '../lib/i18n';
import ChoiceDropdown from './ChoiceDropdown.vue';
import SeriesAnalyticsCards from './SeriesAnalyticsCards.vue';

const props = defineProps({
  item: { type: Object, required: true },
  busy: Boolean,
  draft: Object,
});
const emit = defineEmits(['update:draft', 'decide']);
const id = useId();
const m = (key) => t('app.analytics.' + key);
const routes = [
  { value: 'existing', label: 'matchExisting' },
  { value: 'new', label: 'matchNew' },
  { value: 'omit', label: 'omitTopic' },
];
const resolutions = [
  { value: 'keep', label: 'matchKeep' },
  { value: 'reopen', label: 'matchReopen' },
];
const countKnown = (n) => Number.isSafeInteger(n) && n >= 0;
const statusLabel = (status) =>
  status === 'resolved'
    ? m('topicResolved')
    : status === 'open'
      ? m('topicOpen')
      : '';
const available = (candidate) =>
  candidate.kind === 'new' ||
  (candidate.topicId && ['open', 'resolved'].includes(candidate.topicStatus));
const selection = computed(() =>
  props.item.choices.filter((c) => c.kind === props.draft?.route),
);
const selected = computed(() =>
  selection.value.find((c) => c.id === props.draft?.choiceId && available(c)),
);
const needsResolution = computed(
  () =>
    selected.value?.kind === 'existing' &&
    selected.value.topicStatus === 'resolved',
);
const ready = computed(
  () =>
    !props.busy &&
    (props.draft?.route === 'omit' ||
      (selected.value &&
        (!needsResolution.value ||
          resolutions.some(
            (r) => r.value === props.draft?.resolutionDecision,
          )))),
);
function chooseRoute(route) {
  const candidates = props.item.choices.filter((c) => c.kind === route);
  emit('update:draft', {
    route,
    choiceId:
      candidates.length === 1 && available(candidates[0])
        ? candidates[0].id
        : null,
  });
}
function chooseTarget(choiceId) {
  emit('update:draft', { route: props.draft.route, choiceId });
}
const options = computed(() =>
  selection.value.map((choice, index) => {
    const title = choice.title || m('unnamedVariant').replace('{n}', index + 1);
    if (choice.kind === 'existing') {
      const status = statusLabel(choice.topicStatus);
      return {
        value: choice.id,
        label: status ? title + ' (' + status + ')' : title,
        disabled: !available(choice),
      };
    }
    const duplicateTitle =
      choice.title &&
      selection.value.filter((c) => c.title === choice.title).length > 1;
    const counts =
      countKnown(choice.meetingCount) && countKnown(choice.cardCount)
        ? m('topicCounts')
            .replace('{meetings}', choice.meetingCount)
            .replace('{cards}', choice.cardCount)
        : '';
    return {
      value: choice.id,
      label: [
        title,
        duplicateTitle ? m('unnamedVariant').replace('{n}', index + 1) : '',
        counts,
      ]
        .filter(Boolean)
        .join(' · '),
    };
  }),
);
const fixedGroup = computed(
  () => countKnown(props.item.cardCount) || props.item.evidence?.length > 0,
);
const samples = computed(() => {
  if (fixedGroup.value) return props.item.evidence ?? [];
  const choice = selected.value;
  if (!choice) return [];
  const cards = new Map();
  const recurrence =
    needsResolution.value && props.draft?.resolutionDecision
      ? (choice.recurrenceEvidence ?? [])
      : [];
  for (const row of [...(choice.proposedEvidence ?? []), ...recurrence]) {
    if (!row?.cardId) continue;
    if (typeof row.text !== 'string')
      cards.set(row.cardId, { cardId: row.cardId, text: null });
    else if (!cards.has(row.cardId)) cards.set(row.cardId, row);
  }
  return Array.from(cards.values());
});
const plurals = computed(() => new Intl.PluralRules(locale.value));
const sampleMeta = computed(() => {
  if (!fixedGroup.value) return m('exampleCards');
  const { cardCount, meetingCount } = props.item;
  const meta = [];
  if (countKnown(cardCount)) {
    const category = plurals.value.select(cardCount);
    if (samples.value.length > 0 && samples.value.length < cardCount) {
      const patterns = m('matchCardSample');
      meta.push(
        (patterns[category] ?? patterns.other)
          .replace('{shown}', samples.value.length)
          .replace('{total}', cardCount),
      );
    } else meta.push(cardCount + ' ' + m('cardNoun')[category]);
  } else if (samples.value.length) meta.push(m('exampleCards'));
  if (countKnown(meetingCount))
    meta.push(
      meetingCount + ' ' + m('meetingNoun')[plurals.value.select(meetingCount)],
    );
  return meta.join(' · ');
});
function submit() {
  if (!ready.value) return;
  emit('decide', {
    kind: 'decide_match',
    proposalId: props.item.id,
    choiceId: selected.value?.id ?? null,
    ...(needsResolution.value && {
      resolutionDecision: props.draft.resolutionDecision,
    }),
  });
}
</script>
<template>
  <form class="review-entry" @submit.prevent="submit">
    <section
      v-if="fixedGroup || samples.length"
      class="match-cards"
      :aria-labelledby="id + '-cards'"
    >
      <div class="match-cards-head">
        <h6 :id="id + '-cards'">
          {{ m(fixedGroup ? 'foundCards' : 'variantCards') }}
        </h6>
        <small v-if="sampleMeta" class="hint">{{ sampleMeta }}</small>
      </div>
      <SeriesAnalyticsCards v-if="samples.length" :rows="samples" card-layout />
    </section>
    <fieldset class="match-routes" :disabled="busy">
      <legend>{{ m('matchDecision') }}</legend>
      <div class="match-route" v-for="route in routes" :key="route.value">
        <label class="match-radio"
          ><input
            type="radio"
            :name="id + '-route'"
            :value="route.value"
            :checked="draft?.route === route.value"
            :disabled="
              route.value !== 'omit' &&
              !item.choices.some((c) => c.kind === route.value && available(c))
            "
            @change="chooseRoute(route.value)"
          /><span>{{ m(route.label) }}</span></label
        >
        <div
          v-if="draft?.route === route.value && selection.length"
          class="match-target"
        >
          <ChoiceDropdown
            v-if="selection.length > 1"
            :label="
              m(route.value === 'new' ? 'chooseVariant' : 'chooseMatchTarget')
            "
            :model-value="draft.choiceId || ''"
            :options="options"
            :disabled="busy"
            @update:model-value="chooseTarget"
          >
            <template #selection="{ option }"
              ><span v-if="!option" class="match-placeholder">{{
                m(route.value === 'new' ? 'chooseVariant' : 'chooseMatchTarget')
              }}</span></template
            >
            <template #option="{ option }"
              ><span class="match-option-name">{{
                option.label
              }}</span></template
            >
          </ChoiceDropdown>
          <div
            v-else-if="selected?.kind === 'existing'"
            class="match-target-title"
          >
            <strong>{{ selected.title || m('exampleTopic') }}</strong
            ><span
              class="status-badge"
              :data-tone="
                selected.topicStatus === 'resolved' ? 'resolved' : 'active'
              "
              >{{ statusLabel(selected.topicStatus) }}</span
            >
          </div>
          <strong
            v-else-if="selected?.title && selected.title !== item.title"
            >{{ selected.title }}</strong
          >
          <fieldset v-if="needsResolution" class="match-resolution">
            <legend>{{ m('matchResolvedDecision') }}</legend>
            <div class="match-status-options">
              <label
                v-for="status in resolutions"
                :key="status.value"
                class="match-radio"
                ><input
                  type="radio"
                  :name="id + '-resolution'"
                  :value="status.value"
                  :checked="draft.resolutionDecision === status.value"
                  @change="
                    emit('update:draft', {
                      ...draft,
                      resolutionDecision: status.value,
                    })
                  "
                /><span>{{ m(status.label) }}</span></label
              >
            </div>
          </fieldset>
        </div>
      </div>
    </fieldset>
    <div class="match-footer">
      <button type="submit" class="button primary" :disabled="!ready">
        {{ m('saveDecision') }}
      </button>
    </div>
  </form>
</template>
<style scoped>
.review-entry,
.match-cards,
.match-target {
  display: grid;
  min-width: 0;
  gap: var(--space-2);
}
.review-entry {
  gap: var(--space-3);
  overflow-wrap: anywhere;
}
.match-cards-head,
.match-target-title,
.match-status-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-2);
}
.match-cards-head h6,
.match-routes > legend {
  font-size: 0.9375rem;
  font-weight: 650;
  margin: 0;
}
.match-cards :deep(.analytics-cards) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.match-cards :deep(.analytics-card-sheet) {
  height: 100%;
}
.match-routes,
.match-resolution {
  min-width: 0;
  border: 0;
  padding: 0;
  margin: 0;
}
.match-routes legend,
.match-resolution legend {
  padding: 0;
}
.match-routes > legend {
  margin-bottom: var(--space-1);
}
.match-route {
  border-top: 1px solid var(--line);
  padding-block: var(--space-1);
}
.match-route:last-child {
  border-bottom: 1px solid var(--line);
}
.match-radio {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  justify-content: start;
  align-items: center;
  gap: var(--space-2);
  min-height: 32px;
  cursor: pointer;
  font-size: 0.875rem;
  font-weight: 550;
  line-height: 1.4;
}
.match-radio input {
  margin: 0;
  width: 16px;
  height: 16px;
  flex: none;
  accent-color: var(--primary);
}
.match-radio:has(:checked) {
  color: var(--primary-on-soft);
}
.match-radio:has(:disabled) {
  color: var(--muted);
  cursor: default;
}
.match-radio:has(:focus-visible) {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
  border-radius: var(--radius-control);
}
.match-target {
  padding: 0 0 var(--space-1) calc(16px + var(--space-2));
  font-size: 0.875rem;
}
.match-target:empty {
  display: none;
}
.match-target :deep(.choice-dropdown) {
  width: min(100%, 36rem);
  min-width: 0;
}
.match-target :deep(.choice-trigger > span) {
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: start;
}
.match-option-name {
  white-space: normal;
  overflow-wrap: anywhere;
}
.match-resolution > legend {
  color: var(--muted);
  font-size: var(--font-support-size);
  font-weight: 600;
}
.match-resolution .match-radio {
  font-weight: 400;
  font-size: var(--font-support-size);
}
.match-status-options {
  column-gap: var(--space-3);
}
.match-footer {
  display: flex;
  justify-content: flex-end;
}
@media (max-width: 760px) {
  .match-cards :deep(.analytics-cards) {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (pointer: coarse) {
  .match-radio {
    min-height: 44px;
  }
}
</style>
