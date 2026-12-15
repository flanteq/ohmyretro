<script setup>
import {
  computed,
  inject,
  nextTick,
  onMounted,
  ref,
  watch,
  watchEffect,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { locale, t } from '../lib/i18n';
import { captureSession, isSessionCurrent, session } from '../lib/session';
import { mySeriesKey } from '../lib/my-series';
import Dropdown from '../components/Dropdown.vue';
import FilteredEmptyState from '../components/FilteredEmptyState.vue';
import Icon from '../components/Icon.vue';
import RenameDialog from '../components/RenameDialog.vue';
import SeriesActions from '../components/SeriesActions.vue';
import SeriesAnalyticsPanel from '../components/SeriesAnalyticsPanel.vue';

const route = useRoute(),
  router = useRouter();
const { state, refresh, setAnalyticsStatus } = inject(mySeriesKey);
const heading = ref(null);
const picker = ref(null);
const panel = ref(null);
const actor = captureSession();
const requested = computed(() => route.params.seriesId?.toLowerCase());
const rows = computed(() => (state.verifyingEntry ? null : state.rows));
const selected = computed(() =>
  rows.value?.find((row) => row.id === requested.value),
);
const boardId = computed(() => selected.value?.boardId);
const renaming = ref(false);
const ownsSeries = computed(() => selected.value?.isOwner === true);
watch([requested, ownsSeries], () => {
  renaming.value = false;
});
function finishRename(saved) {
  renaming.value = false;
  if (!isSessionCurrent(actor)) return;
  if (saved && selected.value?.id === saved.id && ownsSeries.value)
    selected.value.name = saved.name;
  // Supersede any catalogue read that predates the rename.
  if (!saved || state.loading) refresh();
}
const enabled = computed(() => session.config?.aiAnalyticsAvailable === true);
const plurals = computed(() => new Intl.PluralRules(locale.value));
function meetingCount(row) {
  const count = row.accessibleMeetingCount;
  return (
    count + ' ' + t('app.analytics.meetingNoun')[plurals.value.select(count)]
  );
}
function seriesLabel(row) {
  return row.name + ' · ' + meetingCount(row);
}
async function refreshPage() {
  const opened = panel.value;
  await refresh();
  // A changed anchor mounts a new panel that performs its own initial read.
  if (opened && opened === panel.value) opened.refresh();
}
function refreshSeriesAfterDelete() {
  if (isSessionCurrent(actor)) refresh();
}
function isPanelCurrent(id, anchor) {
  return (
    isSessionCurrent(actor) &&
    selected.value?.id === id &&
    boardId.value === anchor &&
    enabled.value
  );
}
const panelContext = computed(() => {
  if (!selected.value) return null;
  const { id, boardId } = selected.value;
  const current = () => isPanelCurrent(id, boardId);
  return {
    current,
    syncStatus(value) {
      if (current()) setAnalyticsStatus(id, boardId, value);
    },
    denied() {
      if (current()) refresh();
    },
  };
});
function selectSeries(id, close) {
  close(true);
  if (requested.value !== id)
    router.push({ name: 'my-series', params: { seriesId: id } });
}
function focusSelected() {
  (
    picker.value?.querySelector('[aria-haspopup="menu"]') ?? heading.value
  )?.focus({ preventScroll: true });
}
let automaticId;
onMounted(() => {
  if (!requested.value) heading.value?.focus();
});
watchEffect(() => {
  document.title = `${t('app.series.myTitle')} · OhMyRetro`;
});
watch(
  [
    requested,
    () => selected.value?.id,
    () => !!rows.value,
    () => !requested.value && rows.value?.[0]?.id,
  ],
  async ([id, found, loaded, first]) => {
    if (!loaded || route.name !== 'my-series') return;
    if (!id) {
      if (first) {
        automaticId = first;
        await router.replace({
          name: 'my-series',
          params: { seriesId: first },
        });
      }
      return;
    }
    const automatic = id === automaticId;
    automaticId = null;
    if (automatic && found) return;
    await nextTick();
    if (requested.value === id && route.name === 'my-series') focusSelected();
  },
  { immediate: true },
);
</script>

<template>
  <div
    class="workspace-page workspace-dashboard my-series-page my-action-items-page"
  >
    <div class="page-heading workspace-collection-heading">
      <div>
        <span class="eyebrow">{{ t('app.series.teamHistory') }}</span>
        <div class="workspace-title-row">
          <h1 ref="heading" tabindex="-1">{{ t('app.series.myTitle') }}</h1>
          <span
            v-if="rows && !state.failed"
            class="count"
            role="status"
            :aria-label="t('app.series.total').replace('{count}', rows.length)"
            >{{ rows.length }}</span
          >
        </div>
        <p class="muted">{{ t('app.series.myIntro') }}</p>
      </div>
      <button
        type="button"
        class="button secondary workspace-heading-button"
        :disabled="state.loading"
        :aria-label="t('app.series.refresh')"
        @click="refreshPage"
      >
        <Icon name="refresh" :size="16" /><span>{{
          t('app.refreshData')
        }}</span>
      </button>
    </div>
    <p v-if="state.failed" class="empty-state" role="alert">
      {{ t('app.unavailable') }}
    </p>
    <p v-else-if="!rows" role="status">{{ t('app.loading') }}</p>
    <template v-else>
      <p v-if="requested && !selected" class="action-item-notice" role="status">
        {{ t('app.series.missing') }}
      </p>
      <FilteredEmptyState
        v-else-if="!rows.length"
        :message="t('app.series.myEmpty')"
      />
      <header v-if="rows.length" class="series-toolbar">
        <div ref="picker" class="series-picker">
          <span class="series-picker-label">{{ t('app.series.series') }}</span>
          <Dropdown
            :label="
              selected
                ? t('app.series.chooseSeries') + ': ' + seriesLabel(selected)
                : t('app.series.chooseSeries')
            "
            trigger-class="choice-trigger"
            preserve-focus
          >
            <template #trigger>
              <span class="series-name" :title="selected?.name">{{
                selected?.name || '—'
              }}</span>
              <span v-if="selected" class="series-count"
                >· {{ meetingCount(selected) }}</span
              >
              <Icon name="down" :size="16" />
            </template>
            <template #default="{ close }">
              <button
                v-for="row in rows"
                :key="row.id"
                type="button"
                class="choice-option series-option"
                role="menuitemradio"
                :aria-checked="selected?.id === row.id"
                :aria-label="seriesLabel(row)"
                @click="selectSeries(row.id, close)"
              >
                <span class="series-name" :title="row.name">{{
                  row.name
                }}</span>
                <span class="series-count">· {{ meetingCount(row) }}</span>
                <Icon v-if="selected?.id === row.id" name="check" :size="15" />
              </button>
            </template>
          </Dropdown>
        </div>
        <SeriesActions
          v-if="selected"
          :key="selected.id"
          :can-rename="ownsSeries"
          :report-actions="panel?.actions"
          @rename="renaming = true"
        />
      </header>
      <section
        v-if="selected"
        class="series-details"
        role="region"
        :aria-label="selected.name"
      >
        <SeriesAnalyticsPanel
          v-if="enabled"
          ref="panel"
          :key="selected.id + ':' + selected.boardId"
          :board-id="selected.boardId"
          :is-current="panelContext.current"
          :refresh-series-after-delete="refreshSeriesAfterDelete"
          @analytics-status="panelContext.syncStatus"
          @focus-series="focusSelected"
          @denied="panelContext.denied"
        />
        <template v-else>
          <p class="hint">{{ t('app.analytics.noReportAccess') }}</p>
          <RouterLink
            class="button secondary"
            :to="`/board/${selected.boardId}`"
            >{{ t('app.series.openMeeting') }}<Icon name="right" :size="16"
          /></RouterLink>
        </template>
        <RenameDialog
          v-if="renaming && ownsSeries"
          :key="selected.id"
          :entity="selected"
          series
          @close="renaming = false"
          @saved="finishRename"
          @denied="finishRename()"
        />
      </section>
    </template>
  </div>
</template>
<style scoped>
.series-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-2);
}
.series-picker {
  flex: 1;
  min-width: 0;
  max-width: 32rem;
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  gap: var(--space-1) var(--space-3);
}
.series-picker-label {
  font-size: var(--font-support-size);
  font-weight: 600;
}
.series-picker :deep(.dropdown) {
  min-width: 0;
}
.series-picker :deep(.choice-trigger) {
  width: 100%;
  justify-content: start;
}
.series-picker .series-name,
.series-option > .series-name {
  flex: 0 1 auto;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.series-picker .series-count,
.series-option > .series-count {
  flex: none;
  white-space: nowrap;
  color: var(--muted);
}
.series-picker :deep(.choice-trigger > svg),
.series-option > svg {
  margin-inline-start: auto;
}
@media (max-width: 860px) {
  .series-toolbar {
    align-items: flex-end;
    gap: var(--space-2);
  }
  .series-picker {
    max-width: none;
  }
}
@media (max-width: 600px) {
  .series-picker .series-count {
    display: none;
  }
  .series-picker {
    grid-template-columns: minmax(0, 1fr);
  }
}
.series-details {
  min-width: 0;
}
.series-details > p {
  margin-top: 0;
}
</style>
