<script setup>
import { computed, useId } from 'vue';
import { locale, t } from '../lib/i18n';
import HintTooltip from './HintTooltip.vue';
import Icon from './Icon.vue';

const props = defineProps({
  seriesTotals: { type: Object, default: null },
  eligibleMeetingCount: { type: Number, default: null },
});
const meetingCount = computed(
  () => props.seriesTotals?.meetingCount ?? props.eligibleMeetingCount,
);
const hintId = useId();
const m = (key) => t('app.analytics.' + key);
const pluralRules = computed(() => new Intl.PluralRules(locale.value));
function counted(key, number) {
  return number + ' ' + m(key)[pluralRules.value.select(number)];
}
const benefits = [
  ['group', 'emptyTopicsLabel', 'emptyTopics'],
  ['columns', 'emptyFrequencyLabel', 'emptyFrequency'],
  ['cards', 'emptySourcesLabel', 'emptySources'],
];
</script>

<template>
  <div class="analytics-empty">
    <div class="empty-intro">
      <svg
        class="empty-illustration"
        aria-hidden="true"
        focusable="false"
        viewBox="0 0 140 112"
        width="140"
        height="112"
      >
        <path
          fill="var(--primary-soft)"
          d="M25 51c9-7 11-22 26-28 15-7 23-10 38-1 8 5 9 14 19 21 17 12 20 24 11 36-8 12-18 10-28 17-11 9-23 13-38 6-14-6-21-4-27-15-9-13-15-23-1-36Z"
        />
        <g transform="rotate(-9 68 61)" stroke-linejoin="round">
          <path
            fill="var(--line)"
            opacity=".35"
            d="M41 26h43l13 14v54q0 3-3 3H41q-3 0-3-3V29q0-3 3-3Z"
          />
          <path
            fill="var(--surface)"
            stroke="var(--line)"
            d="M40 23h43l13 14v54q0 3-3 3H40q-3 0-3-3V26q0-3 3-3Z"
          />
          <path
            fill="var(--surface-soft)"
            stroke="var(--line)"
            d="m83 23 13 14H86q-3 0-3-3Z"
          />
          <path
            d="M46 37h21m-21 5h14"
            stroke="var(--muted)"
            stroke-width="2"
            stroke-linecap="round"
            opacity=".55"
          />
          <g fill="var(--primary)">
            <rect x="46" y="68" width="10" height="14" rx="2" opacity=".45" />
            <rect x="61" y="58" width="10" height="24" rx="2" opacity=".72" />
            <rect x="76" y="48" width="10" height="34" rx="2" />
          </g>
        </g>
        <path
          d="m94 16 3-9m4 14 6-5m-2 12 6-1"
          stroke="var(--primary)"
          stroke-width="3.5"
          stroke-linecap="round"
        />
      </svg>
      <div class="empty-opening">
        <h3>{{ m('none') }}</h3>
        <p>{{ m('emptyBenefit') }}</p>
      </div>
      <div class="empty-eligible">
        <div v-if="meetingCount !== null" class="empty-counts">
          <span
            :title="
              seriesTotals
                ? undefined
                : m('eligible').replace('{count}', meetingCount)
            "
          >
            <Icon name="boards" :size="16" />
            <strong>{{ counted('meetingNoun', meetingCount) }}</strong>
          </span>
          <span v-if="seriesTotals?.cardCount != null">
            <Icon name="cards" :size="16" />
            <strong>{{ counted('cardNoun', seriesTotals.cardCount) }}</strong>
          </span>
        </div>
        <span v-else>{{ m('requirementsLabel') }}</span>
        <HintTooltip
          :id="hintId"
          :label="m('requirementsLabel')"
          :text="m('requirementsHint')"
        />
      </div>
      <div class="empty-action"><slot /></div>
    </div>
    <ul class="empty-benefits">
      <li v-for="[icon, label, description] in benefits" :key="label">
        <Icon :name="icon" :size="22" />
        <div>
          <h4>{{ m(label) }}</h4>
          <p>{{ m(description) }}</p>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.analytics-empty {
  display: grid;
  justify-items: center;
  gap: var(--space-8);
  padding-block-start: var(--space-6);
  overflow-wrap: anywhere;
}
.empty-intro,
.empty-action {
  display: grid;
  justify-items: center;
  gap: var(--space-4);
  text-align: center;
}
.empty-action {
  gap: var(--space-2);
}
.empty-illustration {
  width: clamp(6rem, 10vw, 9rem);
  height: auto;
}
.empty-opening h3 {
  font-size: var(--heading-section-size);
  line-height: 1.35;
  text-wrap: balance;
}
.empty-opening p {
  max-width: 64ch;
  margin-top: var(--space-2);
  color: var(--muted);
  font-size: 0.9375rem;
  line-height: 1.5;
  text-wrap: balance;
}
.empty-eligible,
.empty-counts,
.empty-counts > span {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
}
.empty-eligible {
  color: var(--muted);
  font-size: var(--font-support-size);
  line-height: 1.5;
}
.empty-counts {
  flex-wrap: wrap;
}
.empty-counts > span {
  gap: var(--space-1);
  border: var(--border-width) solid var(--line);
  border-radius: var(--radius-control);
  padding: var(--space-1) var(--space-2);
}
.empty-eligible strong {
  color: var(--text);
  font-weight: 600;
}
.empty-benefits {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-4);
  width: min(100%, 66rem);
  margin: 0;
  padding: 0;
  list-style: none;
}
.empty-benefits li {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  padding: var(--space-5);
  border: var(--border-width) solid var(--line);
  border-radius: var(--radius-panel);
  background: var(--surface);
}
.empty-benefits svg {
  box-sizing: content-box;
  padding: var(--space-2);
  border-radius: var(--radius-card);
  color: var(--primary-on-soft);
  background: var(--primary-soft);
}
.empty-benefits h4 {
  margin: 0;
  font-size: 0.9375rem;
  line-height: 1.4;
}
.empty-benefits p {
  margin-top: var(--space-1);
  color: var(--muted);
  font-size: var(--font-support-size);
  line-height: 1.5;
}
@media (max-width: 960px) {
  .empty-benefits {
    gap: var(--space-3);
  }
  .empty-benefits li {
    padding: var(--space-4);
  }
}
@media (max-width: 760px) {
  .analytics-empty {
    padding-block-start: var(--space-4);
    gap: var(--space-6);
  }
  .empty-intro {
    gap: var(--space-3);
  }
  .empty-benefits {
    grid-template-columns: minmax(0, 1fr);
    max-width: 32rem;
  }
}
@media (max-width: 360px) {
  .empty-eligible,
  .empty-counts {
    gap: var(--space-1);
  }
  .empty-counts > span {
    padding-inline: var(--space-1);
  }
}
@media (pointer: coarse) {
  .empty-eligible :deep(.hint-tooltip-trigger) {
    flex-basis: var(--action-height);
    height: var(--action-height);
  }
}
</style>
