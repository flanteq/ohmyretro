<script setup>
import SeriesAnalyticsRange from './SeriesAnalyticsRange.vue';
import FilteredEmptyState from './FilteredEmptyState.vue';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from 'vue';
import SeriesAnalyticsFilters from './SeriesAnalyticsFilters.vue';
import SeriesAnalyticsTopicInspector from './SeriesAnalyticsTopicInspector.vue';
import SeriesAnalyticsRecurrenceEvidence from './SeriesAnalyticsRecurrenceEvidence.vue';
import SeriesAnalyticsMatch from './SeriesAnalyticsMatch.vue';
import HintTooltip from './HintTooltip.vue';
import Icon from './Icon.vue';
import { formatCreatedDate } from '../lib/my-boards-search';
import { t, locale } from '../lib/i18n';
const props = defineProps({
  resource: { type: Object, required: true },
  report: { type: Object, required: true },
  staleReasons: { type: Array, required: true },
  moderatedTopics: Array,
  selected: { type: String, required: true },
  attentionGroups: { type: Map, required: true },
  recurringTopicIds: { type: Set, required: true },
  analyzing: Boolean,
  canModerate: Boolean,
  moderationReady: Boolean,
});
const emit = defineEmits(['edit', 'status', 'update:selected']);
const moderated = computed(
  () => new Map(props.moderatedTopics?.map((topic) => [topic.id, topic])),
);
const filters = ref(null);
const shortlistHintId = useId();
const m = (key) => t('app.analytics.' + key);
const matchDrafts = ref(new Map());
watch(
  [
    () => props.resource.state.moderation?.revision,
    () => props.report.generationId,
    () => props.moderationReady,
  ],
  () => matchDrafts.value.clear(),
  { flush: 'sync' },
);
watch(
  () => props.resource.state.error,
  (error) => {
    if (['moderationChanged', 'moderationSourceChanged'].includes(error))
      matchDrafts.value.clear();
  },
);

const published = computed(() => {
  const seen = new Set();
  return props.report.topics.filter((topic) => {
    if (!topic.id) return true; // Older reports have no topic IDs.
    if (seen.has(topic.id)) return false;
    seen.add(topic.id);
    return true;
  });
});
const resolved = computed(() =>
  published.value.filter((topic) => topic.status === 'resolved'),
);
const outside = computed(() =>
  Array.from(moderated.value.values()).filter((topic) => !topic.published),
);
const options = computed(() => {
  const all = published.value.length;
  const items = [
    { key: 'all', label: 'filterAll', icon: 'checklist', count: all },
    {
      key: 'active',
      label: 'filterActive',
      icon: 'cards',
      count: all - resolved.value.length,
    },
    {
      key: 'resolved',
      label: 'filterResolved',
      icon: 'check',
      count: resolved.value.length,
    },
  ];
  if (props.canModerate)
    items.push(
      {
        key: 'attention',
        label: 'filterAttention',
        icon: 'warning',
        count: props.moderationReady ? props.attentionGroups.size : null,
      },
      {
        key: 'outside',
        label: 'filterOutside',
        icon: 'eye-off',
        count: props.moderationReady ? outside.value.length : null,
      },
    );
  return items;
});
const rows = computed(() => {
  if (props.selected === 'outside') return outside.value;
  if (props.selected === 'attention') {
    const topics = new Map(published.value.map((topic) => [topic.id, topic]));
    let unnamed = 0;
    return Array.from(props.attentionGroups, ([key, group]) => {
      const attentionKey = 'attention-' + key;
      if (group.match) {
        const { match } = group;
        return {
          attentionKey,
          match,
          title: match.title || m('unnamedProposal').replace('{n}', ++unnamed),
          cardCount: match.cardCount,
        };
      }
      const current = topics.get(key);
      const reviewed = moderated.value.get(key);
      const proposal = group.proposals[0];
      return {
        attentionKey,
        id: proposal.topicId,
        proposals: group.proposals,
        title: current?.title || reviewed?.title || proposal.title,
        summary: current?.summary ?? reviewed?.observation,
        observationStale:
          current?.observationStale ?? reviewed?.observationStale,
        status: reviewed?.status ?? proposal.status ?? current?.status,
        resolvedAt:
          reviewed?.resolvedAt ?? proposal.resolvedAt ?? current?.resolvedAt,
        hasRecurrence: true,
      };
    });
  }
  if (props.selected === 'resolved') return resolved.value;
  if (props.selected === 'active')
    return published.value.filter((topic) => topic.status !== 'resolved');
  return published.value;
});
const list = ref(null);
const inspector = ref(null);
const selectedKey = ref(null);
const media = window.matchMedia('(max-width: 760px)');
const narrow = ref(media.matches);
const mobileDetail = ref(false);
const topicKey = (topic) =>
  topic.attentionKey ?? topic.cardKey ?? 'outside-' + topic.id;
const current = computed(() =>
  rows.value.find((topic) => topicKey(topic) === selectedKey.value),
);
const tab = ref('trend');
let navigationVersion = 0;
let pendingMatch;
function focusTopic() {
  const button = list.value?.querySelector('[aria-pressed="true"]');
  if (narrow.value && mobileDetail.value && inspector.value)
    inspector.value.focusTitle();
  else if (button) button.focus({ preventScroll: true });
  else filters.value?.focusSelected();
}
defineExpose({ focusFilter: () => filters.value?.focusSelected(), focusTopic });
watch(
  rows,
  (topics, previous) => {
    if (
      ['outside', 'attention'].includes(props.selected) &&
      !props.moderationReady
    )
      return;
    if (topics.some((topic) => topicKey(topic) === selectedKey.value)) return;
    const wasFocused =
      list.value?.contains(document.activeElement) ||
      inspector.value?.$el.contains(document.activeElement);
    const index =
      previous?.findIndex((topic) => topicKey(topic) === selectedKey.value) ??
      0;
    const next = topics[Math.max(0, Math.min(index, topics.length - 1))];
    const continueMatch =
      pendingMatch?.key === selectedKey.value &&
      pendingMatch.navigation === navigationVersion &&
      next;
    selectedKey.value = next ? topicKey(next) : null;
    if (!continueMatch) mobileDetail.value = false;
    tab.value = 'trend';
    if (wasFocused && !continueMatch)
      nextTick(() => {
        if (document.activeElement === document.body) focusTopic();
      });
  },
  { immediate: true },
);
function resize() {
  const focusInDetails = inspector.value?.$el.contains(document.activeElement);
  narrow.value = media.matches;
  if (narrow.value && focusInDetails) mobileDetail.value = true;
}
media.addEventListener('change', resize);
onBeforeUnmount(() => media.removeEventListener('change', resize));
const article = ref(null);
const height = ref(null);
let observer;
function measureFrame() {
  const frame = article.value?.querySelector(':scope > .topic-frame');
  const workspace = article.value?.closest('.workspace-page');
  if (!frame || !workspace || narrow.value) return;
  const rect = frame.getBoundingClientRect();
  const top = rect.top + window.scrollY;
  // Include the real trailing workspace padding and notices.
  const trailing = workspace.getBoundingClientRect().bottom - rect.bottom;
  height.value = Math.max(256, Math.floor(window.innerHeight - top - trailing));
}
onMounted(() => {
  observer = new ResizeObserver(measureFrame);
  for (
    let node = filters.value?.$el;
    node && node !== document.body;
    node = node.parentElement
  ) {
    for (
      let sibling = node.previousElementSibling;
      sibling;
      sibling = sibling.previousElementSibling
    )
      observer.observe(sibling);
    observer.observe(node);
  }
  window.addEventListener('resize', measureFrame);
  measureFrame();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener('resize', measureFrame);
});
async function decide(action, rowIndex) {
  const { state } = props.resource;
  if (
    props.selected !== 'attention' ||
    !props.moderationReady ||
    !props.canModerate ||
    state.busy
  )
    return;
  const key = selectedKey.value;
  const navigation = navigationVersion;
  const origin = document.activeElement;
  if (action.kind === 'decide_match') pendingMatch = { key, navigation };
  try {
    await props.resource.moderate(action, state.moderation.revision);
  } finally {
    pendingMatch = undefined;
  }
  await nextTick();
  if (
    navigation !== navigationVersion ||
    props.selected !== 'attention' ||
    !props.canModerate ||
    !article.value?.isConnected
  )
    return;
  if (
    document.activeElement !== document.body &&
    document.activeElement !== origin
  )
    return;
  if (
    action.kind === 'decide_match' &&
    origin instanceof HTMLButtonElement &&
    !origin.disabled &&
    inspector.value?.$el.contains(origin)
  ) {
    origin.focus();
    return;
  }
  if (selectedKey.value === key && inspector.value)
    inspector.value.focusDecision(action, rowIndex);
  else focusTopic();
}
function choose(topic) {
  ++navigationVersion;
  const key = topicKey(topic);
  if (selectedKey.value !== key) tab.value = 'trend';
  selectedKey.value = key;
  if (narrow.value) {
    mobileDetail.value = true;
    nextTick(() => inspector.value?.focusTitle());
  }
}
function back() {
  ++navigationVersion;
  mobileDetail.value = false;
  nextTick(() => list.value?.querySelector('[aria-pressed="true"]')?.focus());
}
function changeFilter(value) {
  ++navigationVersion;
  mobileDetail.value = false;
  emit('update:selected', value);
}
const pluralRules = computed(() => new Intl.PluralRules(locale.value));
function counted(key, number) {
  return `${number}\u00a0${m(key)[pluralRules.value.select(number)]}`;
}
</script>
<template>
  <article
    ref="article"
    class="analytics-report"
    :style="height ? { '--topic-height': height + 'px' } : undefined"
  >
    <header class="report-header">
      <div class="report-summary">
        <span role="status" :class="{ 'visually-hidden': !analyzing }"
          ><span v-if="analyzing" class="status-badge">{{
            m('analysisInProgress')
          }}</span></span
        >
        <div class="report-meta">
          <SeriesAnalyticsRange
            v-if="report.range"
            :range="report.range"
            :meeting-count="report.meetingCount"
            :coverage="report.coverage"
          />
          <span v-else>{{ counted('meetingNoun', report.meetingCount) }}</span>
          <span v-if="report.cardCount !== null">{{
            ' ·\u00a0' + counted('cardNoun', report.cardCount)
          }}</span>
          <span
            v-if="report.createdAt || report.meetingCount === 2"
            :class="{ 'report-prepared': report.meetingCount === 2 }"
          >
            <span v-if="report.createdAt">{{
              ' ·\u00a0' +
              m('outputDate').replace(
                '{date}',
                formatCreatedDate(report.createdAt, locale),
              )
            }}</span>
            <HintTooltip
              v-if="report.meetingCount === 2"
              :id="shortlistHintId"
              :label="m('shortlistHint')"
              :text="m('shortlist')"
            />
          </span>
        </div>
      </div>
      <p
        v-for="reason in staleReasons"
        :key="reason"
        class="report-note"
        role="status"
      >
        <Icon name="info" :size="16" />{{ m(reason) }}
      </p>
    </header>
    <SeriesAnalyticsFilters
      ref="filters"
      :selected="selected"
      :options="options"
      @select="changeFilter"
    />
    <template
      v-if="['outside', 'attention'].includes(selected) && !moderationReady"
    >
      <div
        v-if="resource.state.loading"
        class="empty-state compact dashboard-frame topic-frame"
        role="status"
      >
        {{ t('app.loading') }}
      </div>
    </template>
    <FilteredEmptyState
      v-else-if="!rows.length"
      class="dashboard-frame topic-frame"
      :message="m(selected === 'all' ? 'topicsEmpty' : 'filterEmpty')"
    />
    <div
      v-else
      class="report-topics topic-frame dashboard-frame dashboard-split dashboard-panels"
    >
      <nav
        v-show="!narrow || !mobileDetail"
        ref="list"
        class="report-topic-list dashboard-list panel"
        :aria-label="m('topicList')"
      >
        <button
          v-for="topic in rows"
          :key="topicKey(topic)"
          type="button"
          class="report-topic dashboard-row"
          :aria-pressed="topic === current"
          @click="choose(topic)"
        >
          <span class="dashboard-row-body"
            ><strong class="topic-list-heading">{{
              topic.title || m('exampleTopic')
            }}</strong>
            <span class="topic-list-meta dashboard-badges">
              <span
                v-if="topic.status === 'open' || topic.status === 'resolved'"
                class="status-badge"
                :data-tone="topic.status === 'resolved' ? 'resolved' : 'active'"
                >{{
                  m(topic.status === 'resolved' ? 'topicResolved' : 'topicOpen')
                }}</span
              >
              <span
                v-if="Number.isSafeInteger(topic.meetingCount)"
                class="topic-frequency status-badge status-badge-muted"
                >{{ counted('meetingNoun', topic.meetingCount) }}</span
              >
              <span
                v-if="topic.match && Number.isSafeInteger(topic.cardCount)"
                class="topic-frequency status-badge status-badge-muted"
                >{{ counted('cardNoun', topic.cardCount) }}</span
              >
              <span
                v-if="topic.match"
                class="status-badge status-badge-muted"
                >{{ m('possibleMatch') }}</span
              >
              <span
                v-if="topic.hasRecurrence"
                class="status-badge"
                data-tone="recurrences"
                >{{ m('possibleRecurrence') }}</span
              >
            </span> </span
          ><Icon name="right" class="topic-chevron" :size="16" />
        </button>
      </nav>
      <SeriesAnalyticsTopicInspector
        v-if="current && (!narrow || mobileDetail)"
        :key="topicKey(current)"
        ref="inspector"
        class="panel"
        v-model:tab="tab"
        :topic="current"
        :outside="selected === 'outside'"
        :report="report"
        :moderated="
          current.attentionKey ? undefined : moderated.get(current.id)
        "
        :recurring="current.hasRecurrence ?? recurringTopicIds.has(current.id)"
        :resource="resource"
        :narrow="narrow"
        :restore-focus="focusTopic"
        @back="back"
        @edit="(...args) => emit('edit', ...args)"
        @status="(...args) => emit('status', ...args)"
      >
        <template v-if="current.attentionKey" #evidence>
          <SeriesAnalyticsMatch
            v-if="current.match"
            :item="current.match"
            :busy="resource.state.busy"
            :draft="matchDrafts.get(current.match.id)"
            @update:draft="matchDrafts.set(current.match.id, $event)"
            @decide="decide"
          />
          <SeriesAnalyticsRecurrenceEvidence
            v-else
            :proposals="current.proposals"
            :busy="resource.state.busy"
            @decide="decide"
          />
        </template>
      </SeriesAnalyticsTopicInspector>
    </div>
  </article>
</template>
<style scoped>
.analytics-report,
.report-header {
  display: grid;
  min-width: 0;
  gap: var(--space-2);
}
.analytics-report {
  gap: var(--space-3);
  overflow-wrap: anywhere;
}
.analytics-report :is(p, h3, h4),
.report-header :deep(p) {
  margin: 0;
}
.report-summary,
.report-note {
  display: flex;
  align-items: start;
  gap: var(--space-2);
}
.report-summary {
  align-items: center;
  flex-wrap: wrap;
}
.report-summary > [role='status'] {
  display: flex;
}
.report-meta,
.report-note {
  font-size: var(--font-support-size);
  line-height: 1.5;
}
.report-meta {
  color: var(--muted);
}
.report-prepared :deep(.hint-tooltip-trigger) {
  margin-inline-start: var(--space-1);
  vertical-align: middle;
}
@media (pointer: coarse) {
  .report-prepared :deep(.hint-tooltip-trigger) {
    width: var(--action-height);
    height: var(--action-height);
  }
}
.report-note svg {
  margin-block-start: 2px;
}
.topic-frame {
  height: var(--topic-height, 60dvh);
  min-height: 0;
}
@media (max-width: 760px) {
  .topic-frame {
    height: auto;
  }
}
</style>
