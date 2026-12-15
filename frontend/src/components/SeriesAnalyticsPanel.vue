<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import { t } from '../lib/i18n';
import { createSeriesAnalytics } from '../lib/series-analytics';
import {
  confirmAction,
  confirmation,
  dismissConfirmation,
} from '../lib/confirmation';
import SeriesAnalyticsTopicDialog from './SeriesAnalyticsTopicDialog.vue';
import SeriesAnalyticsReview from './SeriesAnalyticsReview.vue';
import { groupAnalyticsProposals } from '../lib/series-analytics-proposals';
import SeriesAnalyticsReport from './SeriesAnalyticsReport.vue';
import SeriesAnalyticsEmpty from './SeriesAnalyticsEmpty.vue';
import SeriesAnalyticsConsent from './SeriesAnalyticsConsent.vue';
import Icon from './Icon.vue';
import AiDisabledRequest from './AiDisabledRequest.vue';
import AiSharingRequest from './AiSharingRequest.vue';
import { sharingEnabled } from '../lib/ai-profile-sharing';
const props = defineProps({
  boardId: { type: String, required: true },
  isCurrent: { type: Function, required: true },
  refreshSeriesAfterDelete: { type: Function, required: true },
});
const emit = defineEmits(['focus-series', 'denied', 'analytics-status']);
const resource = createSeriesAnalytics({
  boardId: props.boardId,
  isCurrent: () => props.isCurrent(),
  onReportDeleted: props.refreshSeriesAfterDelete,
});
const { state } = resource;
const sharing = ref(null);
const opened = ref(null);
const openTopic = computed(() =>
  state.moderation?.topics.find((topic) => topic.id === opened.value?.topicId),
);
const preparing = ref(false),
  run = ref(null),
  reviewOrigin = ref(null),
  confirming = ref(false);
const m = (key) => t('app.analytics.' + key);
const data = computed(() => state.data);
const panel = ref(null);
const reportView = ref(null);
const selected = ref('all');
const moderation = computed(() =>
  data.value?.canModerate &&
  data.value.moderationRevision === state.moderation?.revision
    ? state.moderation
    : null,
);
const proposals = computed(() =>
  groupAnalyticsProposals(
    (data.value?.report && moderation.value?.proposals) || [],
  ),
);
function focusResults() {
  if (!props.isCurrent()) return;
  if (reportView.value) reportView.value.focusFilter();
  else emit('focus-series');
}
watch(
  [
    () => data.value?.canModerate,
    () => data.value?.report?.generationId,
    () => !!data.value?.report,
  ],
  ([allowed, generation, visible], previous) => {
    const lostFocus = panel.value?.contains(document.activeElement);
    if (
      !visible ||
      generation !== previous[1] ||
      (!allowed && ['attention', 'outside'].includes(selected.value))
    )
      selected.value = 'all';
    if (lostFocus)
      nextTick(() => {
        if (document.activeElement === document.body) focusResults();
      });
  },
);

const runningStatus = (status) => ['queued', 'running'].includes(status);
const active = computed(() => runningStatus(data.value?.job?.status));
const empty = computed(() => data.value && !data.value.report && !active.value);
const removableGeneration = computed(() =>
  data.value?.canRun && !active.value ? data.value.report?.generationId : null,
);
watch(data, (value) => {
  if (value && props.isCurrent())
    emit('analytics-status', {
      available: value.available ? !!value.report : undefined,
      jobStatus:
        value.available &&
        (runningStatus(value.job?.status) || value.job?.status === 'failed')
          ? value.job.status
          : null,
    });
});
// Only the mounted panel owns the report, job and generation guards.
const actions = computed(() => {
  const view = data.value;
  if (!props.isCurrent() || !view?.available || !view.canRun) return [];
  const result = [];
  if (active.value && view.job.canCancel) {
    result.push({
      key: 'cancel',
      label: m('cancelRun'),
      icon: 'close',
      tone: 'danger-outline',
      disabled: state.busy,
      invoke: cancelAnalysis,
    });
  } else if (!active.value && view.report) {
    result.push({
      key: 'recalculate',
      label: m('update'),
      text: m('recalculateShort'),
      icon: 'refresh',
      tone: 'primary',
      disabled: state.busy || view.eligibleMeetingCount < 2,
      invoke: review,
    });
  }
  if (view.report?.generationId)
    result.push({
      key: 'delete',
      label: m('remove'),
      icon: 'delete',
      tone: 'danger-outline',
      disabled: active.value || state.busy,
      invoke: askDelete,
    });
  return result;
});
defineExpose({
  actions,
  refresh() {
    if (!state.busy) return resource.refresh(true);
  },
});
async function cancelAnalysis(trigger) {
  if (state.busy || !props.isCurrent()) return;
  await resource.cancel();
  await nextTick();
  if (props.isCurrent() && document.activeElement === document.body) {
    if (trigger?.isConnected && !trigger.disabled)
      trigger.focus({ preventScroll: true });
    else await putFocus(run);
  }
}
let deleteConfirmation;
function dismissDelete() {
  if (deleteConfirmation && confirmation.value === deleteConfirmation)
    dismissConfirmation();
  deleteConfirmation = null;
}
watch(removableGeneration, dismissDelete);
async function askDelete() {
  const generation = removableGeneration.value;
  if (!generation || state.busy || !props.isCurrent()) return;
  const pending = confirmAction(m('removeTitle'), {
    message: m('removeMessage'),
    cancelLabel: t('app.doNotDelete'),
    confirmLabel: m('remove'),
    danger: true,
  });
  deleteConfirmation = confirmation.value;
  const accepted = await pending;
  deleteConfirmation = null;
  if (!accepted || !props.isCurrent()) return;
  await resource.deleteReport(generation);
  if (props.isCurrent() && document.activeElement === document.body)
    await putFocus(run);
}
const putFocus = async (el) => {
  await nextTick();
  if (el.value?.isConnected && !el.value.disabled)
    el.value.focus({ preventScroll: true });
  else emit('focus-series');
};
function review(trigger) {
  if (
    !props.isCurrent() ||
    state.busy ||
    preparing.value ||
    !data.value?.canRun ||
    active.value ||
    data.value.eligibleMeetingCount < 2
  )
    return;
  reviewOrigin.value = trigger;
  preparing.value = true;
  resource.loadScope();
}
function cancelReview(preserveError = false) {
  sharing.value = null;
  preparing.value = false;
  resource.closeReview(preserveError);
  if (props.isCurrent()) putFocus(reviewOrigin);
}
watch(
  () => data.value?.canRun,
  (allowed) => {
    if (preparing.value && !allowed) cancelReview(true);
  },
);
watch(
  () => state.error,
  (error) => {
    if (error === 'denied') emit('denied');
  },
);
async function confirm() {
  if (confirming.value || !preparing.value || !props.isCurrent()) return;
  confirming.value = true;
  try {
    if (await resource.confirm()) cancelReview();
  } finally {
    confirming.value = false;
  }
}
function openTopicDialog(mode, topic, trigger) {
  if (state.busy) return;
  state.error = null;
  opened.value = {
    mode,
    topicId: topic.id,
    trigger,
    published: !!trigger?.closest('.topic-inspector'),
  };
}
async function closeTopicDialog() {
  const dialog = opened.value;
  const trigger = dialog?.trigger;
  opened.value = null;
  await nextTick();
  if (
    !trigger?.isConnected &&
    props.isCurrent() &&
    document.activeElement === document.body
  ) {
    if (dialog?.published && reportView.value) reportView.value.focusTopic();
    else emit('focus-series');
  }
}
async function changeStatus(topic, trigger) {
  if (!moderation.value) return;
  await resource.moderate(
    {
      kind: topic.status === 'resolved' ? 'reopen' : 'resolve',
      topicId: topic.id,
    },
    moderation.value.revision,
  );
  await nextTick();
  if (props.isCurrent() && document.activeElement === document.body) {
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    else if (reportView.value) reportView.value.focusTopic();
    else focusResults();
  }
}
watch(openTopic, (topic) => {
  if (!topic && opened.value) closeTopicDialog();
});
onMounted(() => resource.start());
onBeforeUnmount(() => {
  dismissDelete();
  resource.dispose();
});
</script>
<template>
  <div ref="panel" class="analytics-panel">
    <p v-if="state.error && !preparing && !opened" role="status">
      {{ m(state.error) }}
    </p>
    <p v-if="!data && state.loading" role="status">{{ t('app.loading') }}</p>
    <template v-if="data?.available">
      <div v-if="active && !data.report" class="analytics-pending">
        <Icon name="clock" :size="28" />
        <span role="status">{{ m('preparingReport') }}</span>
      </div>
      <p v-else-if="data.job?.status === 'cancelled'" role="status">
        {{ m('cancelled') }}
      </p>
      <p v-else-if="data.job?.status === 'failed'" role="status">
        {{ m('failed') }}
      </p>
      <p
        v-if="empty && data.reportState === 'unavailable'"
        class="analytics-source-warning"
        role="status"
      >
        <Icon name="warning" :size="16" />
        <span>{{ m('unavailable') }}</span>
      </p>
      <SeriesAnalyticsReport
        v-if="data.report"
        :key="data.report.generationId"
        ref="reportView"
        :resource="resource"
        v-model:selected="selected"
        :can-moderate="data.canModerate"
        :attention-groups="proposals.groups"
        :recurring-topic-ids="proposals.recurringTopicIds"
        :moderation-ready="!!moderation"
        :report="data.report"
        :analyzing="active"
        :moderated-topics="moderation?.topics"
        :stale-reasons="data.staleReasons"
        @edit="(topic, trigger) => openTopicDialog('edit', topic, trigger)"
        @status="changeStatus"
      />
      <SeriesAnalyticsEmpty
        v-else-if="empty"
        :series-totals="data.seriesTotals"
        :eligible-meeting-count="data.eligibleMeetingCount"
      >
        <button
          v-if="data.canRun"
          ref="run"
          type="button"
          class="button primary"
          :disabled="data.eligibleMeetingCount < 2 || state.busy"
          @click="review($event.currentTarget)"
        >
          <Icon name="sparkles" :size="16" />{{ m('run') }}
        </button>
        <AiDisabledRequest v-else :label="m('run')" :text="m('ownerRunHint')">
          <Icon name="sparkles" :size="16" />
        </AiDisabledRequest>
        <p v-if="data.canRun && data.eligibleMeetingCount < 2" class="hint">
          {{ m('minimum') }}
        </p>
        <p v-else-if="!data.canRun && data.reportState === 'none'" class="hint">
          {{ m('unpublished') }}
        </p>
      </SeriesAnalyticsEmpty>
      <p
        v-if="data.report && data.canRun && data.eligibleMeetingCount < 2"
        class="hint"
      >
        {{ m('minimum') }}
      </p>
      <SeriesAnalyticsReview
        v-if="data.canModerate && !data.report"
        :moderation="moderation"
        :resource="resource"
        @edit="(topic, trigger) => openTopicDialog('edit', topic, trigger)"
        @cards="(topic, trigger) => openTopicDialog('cards', topic, trigger)"
        @status="changeStatus"
      />
    </template>
    <p v-else-if="data" role="status">{{ m('noReportAccess') }}</p>
    <button
      v-if="state.error && !preparing && !opened"
      class="button secondary analytics-refresh"
      type="button"
      :disabled="state.loading || state.busy"
      @click="resource.retry"
    >
      <Icon name="refresh" :size="16" />{{ t('app.refreshData') }}
    </button>
    <SeriesAnalyticsConsent
      v-if="preparing && data?.canRun"
      :routes="data.routes"
      :scope="state.scope"
      :can-request="sharingEnabled"
      :preview="state.preview"
      :expired="state.expired"
      :busy="state.busy"
      :error="state.error"
      :confirming="confirming"
      :active="active"
      :return-focus="reviewOrigin"
      @request="
        (stage, trigger) => {
          sharing = { stage, trigger };
        }
      "
      @reload-scope="resource.loadScope"
      @prepare="resource.prepare"
      @confirm="confirm"
      @change="resource.discardPreview"
      @back="!confirming && cancelReview()"
    />
    <SeriesAnalyticsTopicDialog
      v-if="opened && openTopic && data?.canModerate"
      :key="opened.topicId + opened.mode"
      :resource="resource"
      :topic="openTopic"
      :mode="opened.mode"
      :return-focus="opened.trigger"
      @close="closeTopicDialog"
    />
    <AiSharingRequest
      v-if="sharing && preparing && data?.canRun && sharingEnabled"
      :key="sharing.stage"
      :board-id="boardId"
      :operation="'analytics_' + sharing.stage"
      :return-focus="sharing.trigger"
      @close="sharing = null"
    />
  </div>
</template>
<style scoped>
.analytics-panel {
  display: grid;
  min-width: 0;
  gap: var(--space-3);
}
.analytics-panel > :is(p, h3) {
  margin: 0;
}
.analytics-source-warning {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--surface-soft);
  font-size: var(--font-support-size);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.analytics-source-warning svg {
  flex: none;
  margin-block-start: 0.125em;
  color: var(--primary);
}
.analytics-pending {
  display: grid;
  justify-items: center;
  gap: var(--space-2);
  padding: var(--space-5);
  color: var(--muted);
}
.analytics-refresh {
  justify-self: start;
}
</style>
