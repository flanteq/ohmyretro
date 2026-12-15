<script setup>
import { computed, nextTick, ref, useId } from 'vue';
import { locale, t } from '../lib/i18n';
import { formatCreatedDate } from '../lib/my-boards-search';
import { formatInstant } from '../lib/display-time';
import HintTooltip from './HintTooltip.vue';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';
import DashboardBack from './DashboardBack.vue';
import SeriesAnalyticsTopicCards from './SeriesAnalyticsTopicCards.vue';
import SeriesAnalyticsTopicTasks from './SeriesAnalyticsTopicTasks.vue';
const props = defineProps({
  topic: { type: Object, required: true },
  report: { type: Object, required: true },
  resource: { type: Object, required: true },
  moderated: Object,
  recurring: Boolean,
  narrow: Boolean,
  outside: Boolean,
  tab: { type: String, required: true },
  restoreFocus: { type: Function, required: true },
});
const emit = defineEmits(['update:tab', 'back', 'edit', 'status']);
const m = (key) => t('app.analytics.' + key);
const id = useId();
const title = ref(null);
const header = ref(null);
const tabs = ref(null);
const evidence = ref(null);
const busy = computed(() => props.resource.state.busy);
const resolved = computed(() => props.topic.status === 'resolved');
const plural = computed(() => new Intl.PluralRules(locale.value));
function countedCards(number) {
  return `${number} ${m('cardNoun')[plural.value.select(number)]}`;
}
const countValid = (count) => Number.isSafeInteger(count) && count >= 0;
const taskCount = ref(null);
const taskPanel = ref(null);
const taskList = ref(null);
const tabNames = computed(() => {
  const names = props.outside ? ['cards'] : ['trend', 'cards'];
  if (taskCount.value) names.push('tasks');
  return names;
});
const activeTab = computed(() =>
  tabNames.value.includes(props.tab) ? props.tab : tabNames.value[0],
);
function focusTab() {
  tabs.value?.querySelector('[aria-selected="true"]')?.focus();
}
function updateTaskCount(count) {
  taskCount.value = count;
  if (count || props.tab !== 'tasks') return;
  const restore =
    tabs.value?.contains(document.activeElement) ||
    taskPanel.value?.contains(document.activeElement);
  emit('update:tab', tabNames.value[0]);
  if (restore) nextTick(focusTab);
}
function openLinkedTask(row, signal) {
  return taskList.value?.openLinkedTask(row, signal);
}
const summary = computed(() =>
  props.outside ? props.topic.observation : props.topic.summary,
);
const total = computed(() => {
  if (props.outside)
    return countValid(props.topic.cardCount) ? props.topic.cardCount : null;
  const counts = props.topic.counts;
  return counts.length && counts.every((entry) => countValid(entry.cardCount))
    ? counts.reduce((sum, entry) => sum + entry.cardCount, 0)
    : null;
});
function tabLabel(name) {
  if (name === 'trend') return m('trendTab');
  if (name === 'tasks')
    return `${t('app.actionItems.title')} (${taskCount.value})`;
  return total.value === null
    ? m('metricCards')
    : `${m('metricCards')} (${total.value})`;
}
const meetings = computed(() => {
  const counts = new Map(
    props.topic.counts.map(({ order, cardCount }) => [order, cardCount]),
  );
  // Only a published coverage list can establish zeroes for absent meetings.
  const scope = props.report.coverage?.meetings ?? props.topic.counts;
  return scope
    .map(({ order, createdAt, name }) => {
      const n = counts.has(order) ? counts.get(order) : 0;
      return {
        order,
        createdAt,
        name: typeof name === 'string' ? name.trim() : '',
        count: countValid(n) ? n : null,
      };
    })
    .sort((a, b) => a.order - b.order);
});
const maximum = computed(() =>
  Math.max(1, ...meetings.value.map((entry) => entry.count ?? 0)),
);
function tabKey(event) {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  const names = tabNames.value;
  if (names.length < 2 || !keys.includes(event.key)) return;
  event.preventDefault();
  const step = event.key === 'ArrowLeft' ? -1 : 1;
  let index =
    (names.indexOf(activeTab.value) + step + names.length) % names.length;
  if (event.key === 'Home') index = 0;
  if (event.key === 'End') index = names.length - 1;
  emit('update:tab', names[index]);
  nextTick(focusTab);
}
function action(kind, close) {
  const trigger = header.value?.querySelector('[aria-haspopup="menu"]');
  close(true);
  if (!busy.value && props.moderated) emit(kind, props.moderated, trigger);
}
function focusDecision(action, index) {
  if (action.kind === 'decide_match') {
    (
      evidence.value?.querySelector('input[type=radio]:not(:disabled)') ??
      title.value
    )?.focus();
    return;
  }
  const buttons = Array.from(
    evidence.value?.querySelectorAll(
      '[data-decision="' + action.decision + '"]',
    ) ?? [],
  );
  const same = buttons.find(
    (button) => !button.disabled && button.dataset.actionCard === action.cardId,
  );
  (
    same ??
    buttons.slice(index).find((button) => !button.disabled) ??
    buttons
      .slice(0, index)
      .reverse()
      .find((button) => !button.disabled) ??
    title.value
  )?.focus();
}
defineExpose({ focusTitle: () => title.value?.focus(), focusDecision });
</script>
<template>
  <section class="topic-inspector" :aria-labelledby="id + '-title'">
    <header
      ref="header"
      class="topic-heading dashboard-heading"
      :tabindex="narrow ? undefined : 0"
      :aria-labelledby="id + '-title'"
    >
      <DashboardBack
        v-if="narrow"
        class="topic-back"
        :label="m('backTopics')"
        @click="emit('back')"
      />
      <div class="topic-title-line dashboard-title-line">
        <h5 :id="id + '-title'" tabindex="-1" ref="title">
          {{ topic.title || m('exampleTopic') }}
        </h5>
        <span
          v-if="topic.status || recurring || topic.match"
          class="topic-labels dashboard-badges"
        >
          <span
            v-if="topic.status"
            class="status-badge"
            :data-tone="resolved ? 'resolved' : 'active'"
          >
            <span>{{ m(resolved ? 'topicResolved' : 'topicOpen') }}</span>
            <template v-if="resolved && topic.resolvedAt">
              · {{ formatCreatedDate(topic.resolvedAt, locale) }}</template
            >
          </span>
          <span v-if="topic.match" class="status-badge status-badge-muted">{{
            m('possibleMatch')
          }}</span>
          <span v-if="recurring" class="status-badge" data-tone="recurrences">
            <Icon name="refresh" :size="12" />{{ m('possibleRecurrence') }}
          </span>
        </span>
      </div>
      <Dropdown
        v-if="moderated"
        class="topic-menu"
        :label="m('topicMenu')"
        trigger-class="icon-button"
        align="end"
        action-menu
        :disabled="busy"
        preserve-focus
      >
        <template #trigger><Icon name="more" :size="18" /></template>
        <template #default="{ close }">
          <button
            v-if="moderated.published || moderated.compositionAvailable"
            type="button"
            role="menuitem"
            :disabled="busy"
            @click="action('edit', close)"
          >
            <Icon name="edit" :size="16" />{{ t('app.edit') }}
          </button>
          <button
            type="button"
            role="menuitem"
            :disabled="busy"
            @click="action('status', close)"
          >
            <Icon :name="resolved ? 'refresh' : 'check'" :size="16" />{{
              m(resolved ? 'reopenTopic' : 'resolveTopic')
            }}
          </button>
        </template>
      </Dropdown>
      <p v-if="summary" class="topic-summary">{{ summary }}</p>
      <p v-if="topic.observationStale" class="topic-stale">
        <Icon name="info" :size="16" />{{ m('observationStale') }}
      </p>
    </header>
    <div
      v-if="$slots.evidence"
      ref="evidence"
      class="topic-tab-body"
      tabindex="0"
    >
      <slot name="evidence" />
    </div>
    <template v-else>
      <div
        ref="tabs"
        role="tablist"
        :aria-label="m('topicTabs')"
        class="topic-tabs"
        @keydown="tabKey"
      >
        <button
          v-for="name in tabNames"
          :key="name"
          role="tab"
          type="button"
          :id="id + '-' + name"
          :aria-selected="activeTab === name"
          :tabindex="activeTab === name ? 0 : -1"
          :aria-controls="id + '-panel-' + name"
          @click="emit('update:tab', name)"
        >
          {{ tabLabel(name) }}
        </button>
      </div>
      <div
        v-if="!outside"
        v-show="activeTab === 'trend'"
        role="tabpanel"
        class="topic-tab-body"
        :id="id + '-panel-trend'"
        :aria-labelledby="id + '-trend'"
        tabindex="0"
      >
        <dl class="topic-metrics">
          <div>
            <dt>{{ m('metricCards') }}</dt>
            <dd>{{ total ?? '—' }}</dd>
          </div>
          <div>
            <dt>{{ m('topicMeetingMetric') }}</dt>
            <dd>
              {{ topic.meetingCount }}
              <small>/ {{ report.meetingCount }}</small>
            </dd>
          </div>
        </dl>
        <h6 v-if="meetings.length">{{ m('evidence') }}</h6>
        <ul
          v-if="meetings.length"
          class="topic-trend"
          :aria-label="m('evidence')"
        >
          <li v-for="meeting in meetings" :key="meeting.order">
            <HintTooltip
              :id="id + '-meeting-' + meeting.order"
              :label="meeting.name"
              :text="meeting.name"
              :disabled="!meeting.name"
            >
              <template
                #trigger="{
                  setTrigger,
                  describedBy,
                  onPointerEnter,
                  onPointerLeave,
                  onFocus,
                  onBlur,
                }"
              >
                <component
                  :is="meeting.name ? 'button' : 'div'"
                  :ref="setTrigger"
                  :type="meeting.name ? 'button' : undefined"
                  class="plot-point"
                  :class="{ 'plot-meeting': meeting.name }"
                  :aria-describedby="describedBy"
                  @pointerenter="onPointerEnter"
                  @pointerleave="onPointerLeave"
                  @focus="onFocus"
                  @blur="onBlur"
                  @click="onFocus"
                >
                  <span class="visually-hidden"
                    >{{ m('meetingNumber').replace('{meeting}', meeting.order)
                    }}{{
                      meeting.createdAt
                        ? ' · ' + formatCreatedDate(meeting.createdAt, locale)
                        : ''
                    }}
                    ·
                    {{
                      meeting.count == null
                        ? m('unknownCardCount')
                        : countedCards(meeting.count)
                    }}</span
                  >
                  <span class="plot-column" aria-hidden="true">
                    <b>{{ meeting.count ?? '—' }}</b>
                    <i
                      :style="{
                        height: ((meeting.count ?? 0) / maximum) * 3.5 + 'rem',
                      }"
                    />
                  </span>
                  <time
                    v-if="meeting.createdAt"
                    class="plot-label"
                    aria-hidden="true"
                    :datetime="meeting.createdAt"
                    >{{
                      formatInstant(meeting.createdAt, locale, {
                        month: 'short',
                        day: 'numeric',
                      })
                    }}</time
                  >
                </component>
              </template>
            </HintTooltip>
          </li>
        </ul>
      </div>
      <div
        v-show="activeTab === 'cards'"
        role="tabpanel"
        class="topic-tab-body"
        :id="id + '-panel-cards'"
        :aria-labelledby="id + '-cards'"
        tabindex="0"
      >
        <SeriesAnalyticsTopicCards
          v-if="activeTab === 'cards'"
          :open-task="openLinkedTask"
          :resource="resource"
          :card-key="outside ? undefined : topic.cardKey"
          :topic="moderated"
          :restore-focus="restoreFocus"
        />
      </div>
      <div
        ref="taskPanel"
        v-show="activeTab === 'tasks'"
        :role="taskCount ? 'tabpanel' : undefined"
        class="topic-tab-body"
        :id="id + '-panel-tasks'"
        :aria-labelledby="taskCount ? id + '-tasks' : undefined"
        tabindex="0"
      >
        <SeriesAnalyticsTopicTasks
          ref="taskList"
          :resource="resource"
          :topic-key="outside ? topic.id : topic.cardKey"
          :outside="outside"
          :active="activeTab === 'tasks'"
          @count="updateTaskCount"
          @open="emit('update:tab', 'tasks')"
        />
      </div>
    </template>
  </section>
</template>
<style scoped>
.topic-inspector {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  max-height: var(--topic-height);
}
.topic-heading {
  align-content: start;
  grid-auto-rows: max-content;
  min-height: 0;
  flex: none;
  max-height: calc(var(--topic-height) * 0.5);
  overflow-y: auto;
  scrollbar-width: thin;
  padding: var(--space-4) var(--dashboard-panel-inset) var(--space-3);
}
.topic-heading :is(h5, p),
.topic-tab-body :is(h6, p, dl, dd, ul) {
  margin: 0;
}
.topic-summary,
.topic-stale {
  grid-column: 1/-1;
  font-size: var(--font-support-size);
  line-height: 1.55;
  white-space: pre-line;
}
.topic-summary {
  color: var(--text-on-soft);
}
.topic-stale {
  display: flex;
  gap: var(--space-1);
}
.topic-stale svg {
  flex: none;
  margin-top: 2px;
}
.topic-tabs {
  --tab-inset: var(--space-1);
  display: flex;
  flex: none;
  gap: 0 var(--space-4);
  flex-wrap: wrap;
  padding-inline: calc(var(--dashboard-panel-inset) - var(--tab-inset));
  border-bottom: 1px solid var(--line);
}
.topic-tabs button {
  overflow-wrap: normal;
  position: relative;
  padding: var(--space-2) var(--tab-inset);
  min-height: var(--action-height);
  border: 0;
  border-bottom: 2px solid transparent;
  background: none;
  color: var(--muted);
  cursor: pointer;
  font: inherit;
  font-weight: 600;
  font-size: var(--font-support-size);
}
.topic-tabs button[aria-selected='true'] {
  border-bottom-color: var(--primary);
  color: var(--primary-on-soft);
}
.topic-tab-body {
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: var(--space-4) var(--dashboard-panel-inset);
}
.topic-heading:focus-visible,
.topic-tab-body:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -3px;
}
.topic-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3) var(--space-8);
}
.topic-metrics dt,
.plot-label {
  font-size: var(--font-support-size);
  color: var(--muted);
}
.topic-metrics dd {
  font-size: 1.65rem;
  line-height: 1.35;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}
.topic-metrics dd small {
  font-size: 1rem;
  font-weight: 500;
  color: var(--muted);
}
.topic-tab-body h6 {
  font: inherit;
  font-weight: 600;
  font-size: var(--font-support-size);
}
.topic-metrics + h6 {
  margin-block-start: var(--space-4);
}
.topic-trend {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(3.75rem, 100%), 1fr));
  gap: var(--space-2) 0;
  padding: 0;
  list-style: none;
}
.topic-trend li {
  min-width: 0;
}
.plot-point {
  display: block;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
}
.plot-meeting {
  cursor: help;
}
.plot-meeting:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
  border-radius: var(--radius-control);
}
.plot-column {
  display: flex;
  align-items: center;
  justify-content: end;
  flex-direction: column;
  height: 5.25rem;
  border-bottom: 1px solid var(--line);
}
.plot-column b {
  font-size: var(--font-support-size);
  font-variant-numeric: tabular-nums;
}
.plot-column i {
  width: min(44%, 3rem);
  background: var(--dashboard-blue);
  border-radius: var(--radius-marker) var(--radius-marker) 0 0;
}
.plot-label {
  display: grid;
  text-align: center;
  padding-top: var(--space-1);
  font-size: 0.75rem;
  line-height: 1.4;
}
@media (max-width: 760px) {
  .topic-inspector,
  .topic-heading {
    max-height: none;
  }
  .topic-heading,
  .topic-tab-body {
    overflow: visible;
    padding-block: var(--space-3);
  }
}
@media (max-width: 430px) {
  .topic-tabs:has(button:nth-child(3)) {
    column-gap: var(--space-2);
    flex-wrap: nowrap;
    padding-inline: var(--space-2);
    --tab-inset: 0px;
  }
  .topic-tabs button:first-child {
    flex-shrink: 0;
  }
}
@media (pointer: coarse) {
  .topic-tabs button {
    min-height: 44px;
  }
}
@media (forced-colors: active) {
  .plot-column i {
    background: CanvasText;
    forced-color-adjust: none;
  }
  .topic-tabs button[aria-selected='true'] {
    border-color: Highlight;
  }
}
</style>
