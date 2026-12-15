<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import ChoiceDropdown from './ChoiceDropdown.vue';
import Dropdown from './Dropdown.vue';
import AiConsentActions from './AiConsentActions.vue';
import Icon from './Icon.vue';
import Modal from './Modal.vue';
import { t, locale } from '../lib/i18n';
import { aiRouteProviderLabel, newAiProfileHash } from '../lib/ai-profiles';
import { formatCreatedDate } from '../lib/my-boards-search';

const props = defineProps({
  routes: { type: Object, required: true },
  scope: Object,
  preview: Object,
  busy: Boolean,
  confirming: Boolean,
  active: Boolean,
  expired: Boolean,
  error: String,
  canRequest: Boolean,
  returnFocus: Object,
});
const emit = defineEmits([
  'prepare',
  'confirm',
  'change',
  'back',
  'request',
  'reload-scope',
]);
const stages = ['embedding', 'generative'];
const choices = ref({ embedding: '', generative: '' });
const meetingIds = ref([]);
const m = (key) => t('app.analytics.' + key);
const aiLabel = (key) => t('app.aiSummary.' + key);
const routeRows = [
  {
    label: 'routeOwner',
    value: (route, source) => {
      if (source === 'profile') return aiLabel('ownerYou');
      if (source === 'system') return aiLabel('ownerSystem');
      return route.owner;
    },
  },
  { label: 'provider', value: aiRouteProviderLabel },
  { label: 'recipient', value: (route) => route.recipient },
  { label: 'model', value: (route) => route.model },
  {
    label: 'connection',
    value: (route) =>
      route.transportMode ? aiLabel(route.transportMode) : '—',
  },
];
const selected = computed(() =>
  Object.fromEntries(
    stages.map((stage) => [
      stage,
      props.routes[stage].find(
        (item) => item.value === choices.value[stage] && !item.disabled,
      ),
    ]),
  ),
);
watch(
  () => props.routes,
  () => {
    for (const stage of stages) {
      if (!selected.value[stage])
        choices.value[stage] =
          props.routes[stage].find((item) => !item.disabled)?.value ?? '';
    }
  },
  { immediate: true },
);

const exceedsLimit = computed(
  () =>
    !!props.scope &&
    props.scope.meetings.reduce((n, item) => n + item.cardCount, 0) >
      props.scope.cardLimit,
);
watch(
  () => props.scope,
  (scope) => {
    meetingIds.value =
      scope && !exceedsLimit.value ? scope.meetings.map((item) => item.id) : [];
  },
  { immediate: true },
);
const selection = computed(() => {
  const ids = new Set(meetingIds.value);
  return props.scope?.meetings.filter((item) => ids.has(item.id)) ?? [];
});
const newestMeetingsFirst = computed(
  () => props.scope?.meetings.slice().reverse() ?? [],
);
const cards = computed(() =>
  selection.value.reduce((n, item) => n + item.cardCount, 0),
);
const countLabel = computed(() =>
  m('selectedCounts')
    .replace('{meetings}', selection.value.length)
    .replace('{cards}', cards.value),
);
const scopeHint = computed(() => {
  if (!props.scope) return '';
  if (cards.value > props.scope.cardLimit)
    return m('reduceSelection').replace('{limit}', props.scope.cardLimit);
  if (selection.value.length < props.scope.minimumMeetings)
    return m('selectMinimum').replace('{count}', props.scope.minimumMeetings);
  return '';
});
function toggleMeeting(id) {
  meetingIds.value = meetingIds.value.includes(id)
    ? meetingIds.value.filter((previous) => previous !== id)
    : [...meetingIds.value, id];
}
const payload = computed(() => {
  if (
    props.active ||
    !props.scope ||
    scopeHint.value ||
    !selected.value.embedding ||
    !selected.value.generative
  )
    return null;
  return {
    embeddingSelection: selected.value.embedding.selection,
    generativeSelection: selected.value.generative.selection,
    ...(selection.value.length !== props.scope.meetings.length
      ? { meetingIds: selection.value.map((item) => item.id) }
      : {}),
  };
});
let timer;
function prepare() {
  if (payload.value && !props.confirming) emit('prepare', payload.value);
}
watch(
  () => JSON.stringify(payload.value),
  () => {
    clearTimeout(timer);
    emit('change');
    if (payload.value) timer = setTimeout(prepare, 180);
  },
  { immediate: true, flush: 'sync' },
);
onBeforeUnmount(() => clearTimeout(timer));
const quotaBlocked = computed(
  () =>
    props.error === 'quota' ||
    stages.some(
      (stage) =>
        selected.value[stage]?.selection.source !== 'profile' &&
        props.preview?.stages[stage].remaining === 0,
    ),
);
const ready = computed(() =>
  Boolean(
    payload.value &&
    props.preview &&
    !props.busy &&
    !props.error &&
    !props.expired &&
    !quotaBlocked.value,
  ),
);
const canRetry = computed(
  () =>
    !props.active &&
    !props.confirming &&
    !quotaBlocked.value &&
    (payload.value || !props.scope) &&
    props.error !== 'permissionChanged' &&
    (props.expired || props.error),
);
const notice = computed(() => {
  if (props.active) return m('preparingReport');
  if (quotaBlocked.value) return m('quota');
  if (props.error) return m(props.error);
  return props.expired ? aiLabel('previewExpired') : '';
});
function stageQuota(stage) {
  const source = selected.value[stage]?.selection.source;
  const remaining = props.preview.stages[stage].remaining;
  if (source === 'profile') return aiLabel('quotaNotApplicable');
  if (remaining == null) return m('noLimit');
  return source === 'system'
    ? aiLabel('quotaRemaining').replace('{remaining}', remaining)
    : remaining;
}
function requestStage(stage, close) {
  close(true);
  emit('request', stage, document.activeElement);
}
function retry() {
  if (
    props.scope &&
    props.error !== 'sourceLimit' &&
    props.error !== 'changed' &&
    props.error !== 'selectionChanged' &&
    props.error !== 'minimum'
  )
    prepare();
  else emit('reload-scope');
}
</script>
<template>
  <Modal
    class="ai-summary-dialog ai-consent-dialog analytics-consent"
    :title="m('titleConsent')"
    :return-focus="returnFocus"
    :close-disabled="confirming"
    @close="emit('back')"
  >
    <div class="ai-summary-content">
      <div v-if="scope" class="profile-preference-field analytics-scope">
        <span>{{ m('scopeField') }}</span>
        <Dropdown
          class="choice-dropdown"
          trigger-class="choice-trigger"
          :label="m('scopeField') + ': ' + countLabel"
          :disabled="confirming"
          preserve-focus
        >
          <template #trigger>
            <span class="choice-label">{{ countLabel }}</span
            ><Icon name="down" :size="14" />
          </template>
          <button
            v-for="meeting in newestMeetingsFirst"
            :key="meeting.id"
            type="button"
            class="choice-option analytics-meeting-option"
            role="menuitemcheckbox"
            :aria-checked="meetingIds.includes(meeting.id)"
            @click="toggleMeeting(meeting.id)"
          >
            <span
              ><span>{{ meeting.name }}</span
              ><small class="hint"
                >{{ formatCreatedDate(meeting.createdAt, locale) }} ·
                {{ m('cards').replace('{count}', meeting.cardCount) }}</small
              ></span
            >
            <Icon
              v-if="meetingIds.includes(meeting.id)"
              name="check"
              :size="15"
            />
          </button>
        </Dropdown>
        <p v-if="exceedsLimit" class="hint">
          {{ m('selectionLimit').replace('{limit}', scope.cardLimit) }}
        </p>
      </div>
      <table
        role="table"
        class="ai-consent-table analytics-stage-table"
        :aria-label="m('consent')"
      >
        <thead role="rowgroup">
          <tr role="row">
            <td role="cell"></td>
            <th
              role="columnheader"
              v-for="stage in stages"
              :key="stage"
              scope="col"
            >
              {{
                m(
                  stage === 'embedding'
                    ? 'embeddingHeading'
                    : 'generativeHeading',
                )
              }}
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          <tr role="row">
            <th role="rowheader" scope="row">{{ t('app.profile') }}</th>
            <td role="cell" v-for="stage in stages" :key="stage">
              <ChoiceDropdown
                :label="t('app.profile') + ' · ' + m(stage)"
                v-model="choices[stage]"
                :options="routes[stage]"
                :disabled="confirming || !routes[stage].length"
              >
                <template #selection="{ option }"
                  ><span v-if="!option">{{ m('select') }}</span></template
                >
              </ChoiceDropdown>
              <p v-if="!selected[stage]" class="hint">{{ m('missing') }}</p>
              <p v-else-if="!preview" class="hint">
                {{
                  m(
                    { system: 'system', profile: 'own', shared: 'shared' }[
                      selected[stage].selection.source
                    ],
                  )
                }}<template v-if="selected[stage].ownerLabel">
                  · {{ selected[stage].ownerLabel }}</template
                >
              </p>
            </td>
          </tr>
          <template v-if="preview">
            <tr role="row" v-for="row in routeRows" :key="row.label">
              <th role="rowheader" scope="row">{{ aiLabel(row.label) }}</th>
              <td role="cell" v-for="stage in stages" :key="stage">
                {{
                  row.value(
                    preview.stages[stage],
                    selected[stage]?.selection.source,
                  )
                }}
              </td>
            </tr>
            <tr role="row">
              <th role="rowheader" scope="row">{{ aiLabel('data') }}</th>
              <td role="cell" v-for="stage in stages" :key="stage">
                {{ m(stage === 'embedding' ? 'inputCards' : 'inputTopics') }}:
                <span>{{
                  preview.stages[stage].inputCount ?? m('afterClustering')
                }}</span>
              </td>
            </tr>
            <tr role="row">
              <th role="rowheader" scope="row">
                {{ aiLabel('quotaLabel') }}
              </th>
              <td role="cell" v-for="stage in stages" :key="stage">
                {{ stageQuota(stage) }}
                <span
                  v-if="selected[stage]?.selection.source === 'system'"
                  class="hint"
                >
                  {{ m(stage === 'embedding' ? 'systemicEmb' : 'systemicGen') }}
                </span>
              </td>
            </tr>
          </template>
          <tr role="row">
            <th role="rowheader" scope="row">
              {{ aiLabel('profilesTitle') }}
            </th>
            <td colspan="2" role="cell">
              <div class="ai-profile-setup-actions">
                <RouterLink
                  class="text-button"
                  :to="{
                    path: '/profile',
                    query: { tab: 'ai' },
                    hash: newAiProfileHash,
                  }"
                >
                  {{ aiLabel('createAiProfileLink') }}
                </RouterLink>
                <Dropdown
                  v-if="canRequest"
                  trigger-class="text-button"
                  :label="aiLabel('requestConnection')"
                  :disabled="confirming"
                  v-slot="{ close }"
                >
                  <button
                    v-for="stage in stages"
                    :key="stage"
                    type="button"
                    class="choice-option"
                    role="menuitem"
                    @click="requestStage(stage, close)"
                  >
                    {{ m(stage) }}
                  </button>
                </Dropdown>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <p class="ai-notice ai-disclosure">{{ m('disclosure') }}</p>
      <p class="hint">{{ m('charges') }}</p>
      <p v-if="selection.length === 2" class="hint">{{ m('shortlist') }}</p>
      <p v-if="busy && !confirming" role="status" class="hint">
        {{ t('app.loading') }}
      </p>
      <AiConsentActions
        :retry="!!canRetry"
        :disabled="canRetry ? busy : !ready"
        :cancel-disabled="confirming"
        :notice="notice"
        :hint="scopeHint"
        @cancel="emit('back')"
        @retry="retry"
        @confirm="ready && emit('confirm')"
      />
    </div>
  </Modal>
</template>
<style scoped>
.analytics-consent .profile-preference-field {
  grid-template-columns: minmax(0, 1fr);
  max-width: none;
}
.analytics-scope :deep(.choice-trigger > .choice-label) {
  white-space: normal;
}
@media (min-width: 541px) {
  :global(.modal.ai-summary-dialog.ai-consent-dialog.analytics-consent) {
    width: min(820px, calc(100vw - 32px));
  }
}
.analytics-scope .hint,
.analytics-consent .ai-summary-content > .hint {
  margin: 0;
}
.analytics-meeting-option small {
  display: block;
}
</style>
