<script setup>
import { inject, ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import Modal from './Modal.vue';
import Icon from './Icon.vue';
import Pagination from './Pagination.vue';
import { t, locale } from '../lib/i18n';
import { session, captureSession, isSessionCurrent } from '../lib/session';
import { mySeriesKey } from '../lib/my-series';
import { createSeriesResource } from '../lib/retro-series';
import { formatCreatedDate } from '../lib/my-boards-search';
const props = defineProps({
  boardId: { type: String, required: true },
  currentBoard: Boolean,
});
const emit = defineEmits(['close', 'denied']);
const actor = captureSession(),
  page = ref(1),
  list = ref(null);
const resource = createSeriesResource({
  isCurrent: () => isSessionCurrent(actor),
  onDenied: () => emit('denied'),
});
const seriesName = computed(() => resource.state.data?.series?.name?.trim());
const meetingCount = computed(() => {
  const total = resource.state.data?.pagination?.total;
  if (!Number.isSafeInteger(total)) return '';
  const form = new Intl.PluralRules(locale.value).select(total);
  return total + ' ' + t('app.analytics.meetingNoun')[form];
});
watch(
  () => resource.state.data?.pagination?.page,
  () => list.value?.scrollTo(0, 0),
  { flush: 'post' },
);
const mySeries = inject(mySeriesKey);
const analyticsAvailable = computed(
  () =>
    session.config?.aiAnalyticsAvailable === true &&
    mySeries.state.rows?.some(
      (row) => row.id === resource.state.data?.series?.id,
    ) &&
    isSessionCurrent(actor),
);
async function read(next = page.value) {
  page.value = next;
  const result = await resource.read(
    `/api/boards/${props.boardId}/series/history?page=${next}`,
  );
  if (result) page.value = result.pagination.page;
}
function foreground() {
  if (document.visibilityState !== 'hidden') read();
}
onMounted(() => {
  read();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
});
onBeforeUnmount(() => {
  resource.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <Modal
    :title="t('app.series.history')"
    class="series-history-dialog"
    @close="emit('close')"
  >
    <div class="series-history-heading">
      <div v-if="seriesName || meetingCount" class="series-history-caption">
        <span v-if="seriesName" class="series-history-name">{{
          seriesName
        }}</span>
        <span v-if="meetingCount" class="series-history-count">{{
          meetingCount
        }}</span>
      </div>
      <div class="series-history-actions">
        <RouterLink
          v-if="analyticsAvailable && resource.state.data?.series?.id"
          :to="{
            name: 'my-series',
            params: { seriesId: resource.state.data.series.id },
          }"
          class="button secondary"
        >
          <Icon name="sparkles" :size="16" />{{ t('app.series.analytics') }}
        </RouterLink>
        <button
          type="button"
          class="button secondary series-history-refresh"
          :disabled="resource.state.loading"
          @click="read()"
        >
          <Icon name="refresh" :size="16" />{{ t('app.refreshData') }}
        </button>
      </div>
    </div>
    <p
      v-if="resource.state.loading"
      :class="{ 'visually-hidden': resource.state.data }"
      role="status"
    >
      {{ t('app.loading') }}
    </p>
    <p v-if="resource.state.error" role="status">
      {{ t('app.unavailable') }}
    </p>
    <ul
      v-if="resource.state.data?.items.length"
      ref="list"
      class="series-history-list board-dialog-list dashboard-list"
      :aria-label="t('app.series.history')"
      tabindex="0"
    >
      <li
        v-for="board in resource.state.data.items"
        :key="board.id"
        class="dashboard-row"
        :aria-current="board.id === boardId ? 'true' : undefined"
      >
        <div class="dashboard-row-body">
          <strong class="history-meeting-title">{{ board.name }}</strong>
          <time class="history-date" :datetime="board.createdAt">{{
            formatCreatedDate(board.createdAt, locale)
          }}</time>
          <div class="history-meeting-state dashboard-badges">
            <span
              class="phase-label status-badge"
              :class="{ 'status-badge-muted': board.phase === 'closed' }"
              >{{ t(`ui.phase.${board.phase}`) }}</span
            >
            <span
              v-if="board.anonymous"
              class="status-badge status-badge-muted"
              >{{ t('app.anonymity.label') }}</span
            >
            <span
              v-if="board.id === boardId"
              class="status-badge history-current"
              >{{
                t(
                  currentBoard
                    ? 'app.series.currentMeeting'
                    : 'app.series.selectedMeeting',
                )
              }}</span
            >
          </div>
        </div>
        <RouterLink
          v-if="!currentBoard || board.id !== boardId"
          class="button secondary history-open-board"
          :to="`/board/${board.id}`"
          :aria-label="`${t('ui.tooltips.btnToBoard')}: ${board.name}`"
          >{{ t('ui.tooltips.btnToBoard') }}<Icon name="next" :size="16"
        /></RouterLink>
      </li>
    </ul>
    <p
      v-else-if="!resource.state.loading && !resource.state.error"
      class="hint"
    >
      {{ t('app.series.noHistory') }}
    </p>
    <footer
      v-if="resource.state.data?.pagination.pages > 1"
      class="series-history-footer"
    >
      <Pagination
        :label="t('app.meetingPages')"
        :page="resource.state.data.pagination.page"
        :pages="resource.state.data.pagination.pages"
        :disabled="resource.state.loading"
        @change="read"
      />
    </footer>
  </Modal>
</template>
<style scoped>
:global(.modal.series-history-dialog[open]) {
  display: flex;
  flex-direction: column;
  width: min(744px, calc(100vw - var(--space-8)));
  max-width: none;
}
:global(.series-history-dialog .modal-header) {
  margin-bottom: var(--space-1);
}
:global(.series-history-dialog .modal-header h2) {
  min-width: 0;
  overflow-wrap: anywhere;
}
.series-history-heading,
.series-history-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.series-history-heading {
  gap: var(--space-4);
  margin-bottom: var(--space-3);
}
.series-history-caption {
  flex: 1 1 180px;
  min-width: 0;
  display: grid;
  gap: var(--space-1);
  overflow-wrap: anywhere;
  line-height: 1.55;
}
.series-history-name {
  font-size: 15px;
  font-weight: 500;
}
.series-history-count,
.history-date {
  color: var(--muted);
  font-size: var(--font-support-size);
}
.series-history-actions {
  justify-content: flex-end;
  margin-inline-start: auto;
}
.series-history-list {
  min-height: 120px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.series-history-list:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.dashboard-row {
  position: relative;
}
.dashboard-row:not(:last-child, [aria-current], :has(+ [aria-current]))::after {
  content: '';
  position: absolute;
  bottom: calc(-1 * var(--space-1) / 2 - var(--border-width));
  inset-inline: var(--board-dialog-row-inset);
  height: var(--border-width);
  background: var(--line);
}
.dashboard-row-body:only-child {
  grid-column: 1 / -1;
}
.history-meeting-state {
  margin-top: var(--space-1);
  column-gap: var(--space-2);
}
.history-current {
  border-color: color-mix(in srgb, var(--primary) 36%, var(--line));
  background-color: var(--surface);
}
.history-open-board {
  white-space: nowrap;
}
@media (max-width: 610px) {
  .series-history-list .dashboard-row {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-3);
  }
  .history-open-board {
    justify-self: end;
  }
  .series-history-actions .button {
    padding-inline: var(--space-3);
  }
  .series-history-name {
    font-size: 14px;
  }
}
@media (max-width: 375px) {
  :global(.modal.series-history-dialog[open]) {
    width: calc(100vw - var(--space-5));
  }
  :global(.series-history-dialog .modal-header) {
    gap: var(--space-1);
  }
  .series-history-actions .button {
    padding-inline: var(--space-2);
  }
  .history-meeting-state {
    column-gap: var(--space-1);
  }
}
@media (max-height: 460px) {
  :global(.modal.series-history-dialog[open]) {
    display: block;
  }
}
</style>
