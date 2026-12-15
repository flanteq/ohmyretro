<script setup>
import { personalSourceItem, sourceRead } from '../lib/board-privacy';
import {
  boardGeneration,
  capturedLifecycle,
  createBoardLifecycle,
  assertLifecycle,
} from '../lib/board-lifecycle';
import {
  ref,
  computed,
  watch,
  onMounted,
  onBeforeUnmount,
  nextTick,
} from 'vue';
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router';
import { api, createBoardApiScope, cancelledRequest } from '../lib/api';
import { createActionItemDeletion } from '../lib/action-item-deletion';
import {
  captureSession,
  isSessionCurrent,
  session,
  report,
} from '../lib/session';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import {
  isUuid,
  formatActionDate,
  actionItemOverdue,
  actionItemRowProjection,
} from '../lib/action-items';
import { t, locale } from '../lib/i18n';
import { onCalendarChange } from '../lib/display-time';
import Icon from '../components/Icon.vue';
import Pagination from '../components/Pagination.vue';
import DashboardBack from '../components/DashboardBack.vue';
import Dropdown from '../components/Dropdown.vue';
import ActionItemDetails from '../components/ActionItemDetails.vue';
import ActionItemStatus from '../components/ActionItemStatus.vue';
import BoardActionItemsDialog from '../components/BoardActionItemsDialog.vue';
import FilterCards from '../components/SeriesAnalyticsFilters.vue';
import FilteredEmptyState from '../components/FilteredEmptyState.vue';
import SourceCards from '../components/SeriesAnalyticsCards.vue';
const m = (key) => t('app.actionItems.' + key);
const route = useRoute(),
  router = useRouter(),
  actor = captureSession();
const items = ref([]),
  pagination = ref({ page: 1, pages: 1, total: 0 }),
  counts = ref(null),
  loading = ref(true),
  loaded = ref(false),
  failed = ref(false),
  stale = ref(false),
  page = ref(1),
  filter = ref('all'),
  today = ref('');
const activeTotal = computed(() =>
  counts.value ? counts.value.open + counts.value.in_progress : null,
);
const waitingForItems = computed(
  () =>
    loading.value &&
    counts.value === null &&
    !items.value.length &&
    !selected.value &&
    !unavailable.value,
);
const filteredEmpty = computed(
  () =>
    loaded.value &&
    !loading.value &&
    !stale.value &&
    !items.value.length &&
    (filter.value !== 'all' ||
      (counts.value?.all === 0 && !selected.value && !unavailable.value)),
);
const queryKey = computed(() => [filter.value, page.value].join(':'));
const filters = computed(() =>
  [
    ['all', 'checklist'],
    ['open', 'cards'],
    ['in_progress', 'play'],
    ['done', 'check'],
    ['overdue', 'warning'],
    ['cancelled', 'circle-minus'],
  ].map(([key, icon]) => ({
    key,
    text: m('dashboardFilter.' + key),
    icon,
    count: stale.value ? null : counts.value?.[key],
  })),
);
const isOverdue = (item) => actionItemOverdue(item, today.value);
const matchesTasks = (item, day = today.value) =>
  filter.value === 'all' ||
  (filter.value === 'overdue'
    ? actionItemOverdue(item, day)
    : item.status === filter.value);
const media = window.matchMedia('(max-width: 760px)');
const narrow = ref(media.matches),
  mobileDetail = ref(false),
  returnedRow = ref(null),
  dashboard = ref(null),
  frame = ref(null),
  heading = ref(null),
  filterCards = ref(null),
  detailPane = ref(null);
const frameHeight = ref(null);
const submitting = computed(() => saving.value || deleting.value);
const writeLocked = computed(
  () =>
    submitting.value ||
    !!pendingStatus.value ||
    deleteUnknown.value ||
    !!taskToEdit.value,
);
const sourceCards = computed(() => {
  const item = detail.value;
  if (typeof item?.sourceCard?.text !== 'string') return [];
  return [
    {
      cardId: item.sourceCard.id,
      text: item.sourceCard.text,
      columnName: item.sourceCard.columnName,
      columnColor: item.sourceCard.columnColor,
      meetingName: item.board?.name,
      meetingDate: item.board?.createdAt,
    },
  ];
});
const projectedRow = (item) => actionItemRowProjection(item, detail.value);
const selected = ref(null),
  detail = ref(null),
  taskToEdit = ref(null),
  detailLoading = ref(false),
  detailFailed = ref(false),
  unavailable = ref(false),
  saving = ref(false),
  pendingStatus = ref(null),
  statusUnknown = ref(false),
  statusExpired = ref(false);
const previousDetail = computed(() =>
  Boolean(detail.value && detail.value.id !== selected.value),
);
let disposed = false,
  sequence = 0,
  detailSequence = 0,
  accessEpoch = 0;
const current = () => !disposed && isSessionCurrent(actor);
const taskLifecycles = new Map();
function taskLifecycle(item, authoritative = false) {
  const id = item.boardId || item.board?.id;
  let lifecycle = taskLifecycles.get(id);
  if (!lifecycle) {
    lifecycle = createBoardLifecycle();
    lifecycle.observe(item.board);
    taskLifecycles.set(id, lifecycle);
  } else if (authoritative) {
    if (lifecycle.observe(item.board)) {
      detailSequence++;
      if (detail.value?.boardId === id) detail.value = null;
    }
  } else assertLifecycle(lifecycle.generation, item.board);
  return lifecycle;
}
const mutate = createBoardApiScope(actor.actorId, current);
const deletion = createActionItemDeletion({
  isCurrent: current,
  command: (_operation, intent) => {
    const lifecycle = taskLifecycles.get(intent.boardId),
      ticket = lifecycle?.epoch;
    return mutate(
      `/api/boards/${intent.boardId}/action-items/${intent.actionItemId}`,
      {
        boardId: intent.boardId,
        operation: 'action-item:delete',
        method: 'DELETE',
        body: {
          ...capturedLifecycle(intent.expectedLifecycleGeneration),
          expectedVersion: intent.expectedVersion,
          confirmed: intent.confirmed,
        },
        isCurrent: () => current() && (!lifecycle || lifecycle.current(ticket)),
      },
    );
  },
  readCurrent: async (id) => {
    const epoch = accessEpoch;
    const result = await api(`/api/action-items/my/${id}`);
    if (!current() || epoch !== accessEpoch) throw cancelledRequest();
    taskLifecycle(result.actionItem);
    if (result.today) today.value = result.today;
    const item = personalSourceItem(result.actionItem);
    if (selected.value === id) detail.value = item;
    return item;
  },
  forget: forgetItem,
  onReadError: (error, id) => {
    if (error.status === 404) forgetItem(id);
    else if (error.status === 403 && error.code === 'ACCESS_DENIED') {
      pendingStatus.value = null;
      statusUnknown.value = false;
      deletion.clear();
      forgetItem(id);
    }
  },
  report,
});
const deleting = deletion.busy,
  deleteUnknown = deletion.unknown,
  deleteExpired = deletion.expired;
async function removeItem(item) {
  if (
    writeLocked.value ||
    stale.value ||
    loading.value ||
    detailLoading.value ||
    previousDetail.value ||
    !item?.capabilities?.canDelete
  )
    return;
  await deletion.remove(item);
  await refreshAfterDelete();
}
function editTask(item) {
  if (
    !item?.capabilities?.canEditMetadata ||
    writeLocked.value ||
    previousDetail.value
  )
    return;
  taskToEdit.value = { id: item.id, boardId: item.boardId };
}
function editorAccessDenied() {
  const task = taskToEdit.value;
  taskToEdit.value = null;
  if (task) forgetItem(task.id);
  load();
}
async function retryDelete() {
  if (saving.value) return;
  await deletion.retry();
  await refreshAfterDelete();
}
async function refreshAfterDelete() {
  if (!current()) return;
  await load();
  await nextTick();
  if (!items.value.length && document.activeElement === document.body)
    focusRow();
}
function forgetItem(id) {
  deletion.noticeDeleted(id);
  accessEpoch++;
  sequence++;
  detailSequence++;
  loading.value = false;
  detailLoading.value = false;
  stale.value = true;
  items.value = items.value.filter((item) => item.id !== id);
  if (detail.value?.id === id) detail.value = null;
  if (selected.value !== id) return;
  setSelection(null);
  mobileDetail.value = false;
  clearAddress();
  nextTick(() => focusRow());
}

function clear() {
  items.value = [];
  counts.value = null;
  returnedRow.value = null;
  mobileDetail.value = false;
  detail.value = null;
  detailFailed.value = false;
  taskToEdit.value = null;
  selected.value = null;
  pendingStatus.value = null;
  statusUnknown.value = false;
  statusExpired.value = false;
  deletion.clear();
  sequence++;
  detailSequence++;
}
watch(
  () => [
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
  ],
  () => {
    if (!current()) {
      clear();
      mutate.dispose();
    }
  },
  { flush: 'sync' },
);
async function readDetail() {
  const id = selected.value;
  if (!current() || !id) return;
  const request = ++detailSequence,
    epoch = accessEpoch,
    query = queryKey.value;
  detailLoading.value = true;
  detailFailed.value = false;
  unavailable.value = false;
  if (detail.value) {
    detail.value = { ...detail.value, capabilities: null };
  }
  try {
    const result = await api(`/api/action-items/my/${id}`);
    if (
      current() &&
      request === detailSequence &&
      selected.value === id &&
      epoch === accessEpoch &&
      query === queryKey.value
    ) {
      taskLifecycle(result.actionItem);
      const day = result.today || today.value;
      if (!matchesTasks(result.actionItem, day)) {
        items.value = items.value.filter((item) => item.id !== id);
        setSelection(null);
        mobileDetail.value = false;
        await clearAddress();
        if (!narrow.value && items.value.length) chooseDefault();
        nextTick(() => focusRow());
        return;
      }
      detail.value = personalSourceItem(result.actionItem);
      if (result.today) today.value = result.today;
    }
  } catch (error) {
    if (!current() || request !== detailSequence) return;
    if ([403, 404].includes(error.status)) {
      deletion.noticeDeleted(id);
      if (error.code === 'ACCESS_DENIED') {
        pendingStatus.value = null;
        statusUnknown.value = false;
        statusExpired.value = false;
        deletion.clear();
      }
      // A read authorized before this denial must never restore any old rows.
      // A new post-denial read captures the new epoch and may show regranted access.
      accessEpoch++;
      detail.value = null;
      unavailable.value = true;
      stale.value = true;
      items.value = items.value.filter((item) => item.id !== id);
    } else if (detail.value?.id !== id) {
      detail.value = null;
      detailFailed.value = true;
    } else {
      stale.value = true;
      report(error);
    }
  } finally {
    if (request === detailSequence) detailLoading.value = false;
  }
}
function setSelection(id, keepPrevious = false) {
  if (selected.value === id) return;
  detailSequence++;
  detailLoading.value = false;
  if (!keepPrevious) detail.value = null;
  detailFailed.value = false;
  unavailable.value = false;
  selected.value = id;
}
function chooseDefault() {
  const id = items.value[0]?.id;
  if (!id || narrow.value || selected.value) return;
  setSelection(id);
  readDetail();
}
async function load() {
  if (!current()) return;
  const request = ++sequence,
    epoch = accessEpoch,
    query = queryKey.value;
  loading.value = true;
  failed.value = false;
  if (detail.value) detail.value = { ...detail.value, capabilities: null };
  try {
    const params = new URLSearchParams({
      view: 'dashboard',
      filter: filter.value,
      sort: 'deadline',
      page: String(page.value),
    });
    const result = await api('/api/action-items/my?' + params);
    if (
      !current() ||
      request !== sequence ||
      epoch !== accessEpoch ||
      query !== queryKey.value
    )
      return;
    for (const item of result.items) taskLifecycle(item, true);
    items.value = sourceRead(result).items;
    if (
      previousDetail.value &&
      !items.value.some((item) => item.id === detail.value.id)
    )
      detail.value = null;
    counts.value = result.counts;
    pagination.value = result.pagination;
    page.value = result.pagination.page;
    today.value = result.today || '';
    stale.value = false;
    // A strict detail read also covers a deep link to a different list page.
    if (selected.value) await readDetail();
    else chooseDefault();
  } catch (error) {
    if (!current() || request !== sequence || epoch !== accessEpoch) return;
    if ([401, 403].includes(error.status)) {
      ++accessEpoch;
      items.value = [];
      counts.value = null;
      setSelection(null);
      mobileDetail.value = false;
    }
    failed.value = !items.value.length;
    stale.value = true;
  } finally {
    if (request === sequence) {
      loading.value = false;
      loaded.value = true;
    }
  }
}
function clearAddress() {
  if (!route.query.item) return;
  const query = { ...route.query };
  delete query.item;
  return router.replace({ query });
}
function focusRow(id = selected.value) {
  if (!current()) return;
  const list = dashboard.value?.querySelector('.task-list');
  const target =
    list?.querySelector('[data-row-id="' + id + '"]') ||
    list?.querySelector('[data-row-id]');
  if (target) target.focus({ preventScroll: !narrow.value });
  else filterCards.value?.focusSelected();
}
function select(id) {
  if (submitting.value) return;
  if (route.query.item === id && !narrow.value && !detailFailed.value) return;
  mobileDetail.value = narrow.value;
  if (route.query.item !== id)
    router.push({ query: { ...route.query, item: id } });
  else activateAddress(id);
}
function activateAddress(id) {
  const previous = selected.value;
  const focusInDetails = detailPane.value?.contains(document.activeElement);
  const target = isUuid(id) ? id.toLowerCase() : null;
  setSelection(target, Boolean(target && !narrow.value));
  mobileDetail.value = narrow.value && !!target;
  if (target) {
    readDetail();
    if (narrow.value)
      nextTick(() => detailPane.value?.focus({ preventScroll: false }));
  } else if (narrow.value && focusInDetails) {
    returnedRow.value = previous;
    nextTick(() => focusRow(previous));
  } else chooseDefault();
}
watch(() => route.query.item, activateAddress);
watch(queryKey, () => {
  returnedRow.value = null;
});
async function back() {
  const old = selected.value;
  returnedRow.value = old;
  mobileDetail.value = false;
  setSelection(null);
  await clearAddress();
  await nextTick();
  focusRow(old);
}
async function changeFilter(nextFilter) {
  if (submitting.value || filter.value === nextFilter) return;
  ++sequence;
  ++detailSequence;
  loading.value = true;
  filter.value = nextFilter;
  page.value = 1;
  items.value = [];
  pagination.value = { page: 1, pages: 1, total: 0 };
  const keep =
    !narrow.value &&
    detail.value &&
    !previousDetail.value &&
    matchesTasks(detail.value);
  if (!keep) {
    setSelection(null);
    mobileDetail.value = false;
    await clearAddress();
  }
  load();
}
function changePage(value) {
  if (submitting.value || loading.value) return;
  page.value = value;
  load();
}
let observer;
function measureFrame() {
  if (!frame.value || narrow.value) return;
  const top = frame.value.getBoundingClientRect().top + window.scrollY;
  const padding = parseFloat(getComputedStyle(dashboard.value).paddingBottom);
  frameHeight.value = Math.max(
    256,
    Math.floor(window.innerHeight - top - padding),
  );
}
function resize() {
  if (media.matches !== narrow.value) {
    const focused = detailPane.value?.contains(document.activeElement);
    narrow.value = media.matches;
    mobileDetail.value = narrow.value && (focused || !!route.query.item);
    if (!narrow.value) chooseDefault();
  }
  measureFrame();
}
async function status(value) {
  if (
    writeLocked.value ||
    stale.value ||
    detailLoading.value ||
    previousDetail.value ||
    value === detail.value?.status ||
    !detail.value?.capabilities?.allowedStatuses.includes(value)
  )
    return;
  pendingStatus.value = {
    ...capturedLifecycle(boardGeneration(detail.value.board)),
    actionItemId: detail.value.id,
    boardId: detail.value.boardId,
    expectedVersion: detail.value.version,
    status: value,
  };
  await submitStatus();
}
async function submitStatus() {
  const intent = pendingStatus.value;
  if (!intent || saving.value || statusExpired.value || !current()) return;
  saving.value = true;
  const lifecycle = taskLifecycles.get(intent.boardId),
    ticket = lifecycle?.epoch;
  try {
    const outcome = await mutate(
      `/api/boards/${intent.boardId}/action-items/${intent.actionItemId}/status`,
      {
        boardId: intent.boardId,
        operation: 'action-item:status:set',
        body: {
          ...capturedLifecycle(intent.expectedLifecycleGeneration),
          expectedVersion: intent.expectedVersion,
          status: intent.status,
        },
        isCurrent: () => current() && (!lifecycle || lifecycle.current(ticket)),
      },
    );
    if (!current() || (lifecycle && !lifecycle.current(ticket))) return;
    statusExpired.value = outcome.code === 'COMMAND_EXPIRED';
    statusUnknown.value = outcome.status === 'unknown' || statusExpired.value;
    if (!statusUnknown.value) pendingStatus.value = null;
    if (!boardCommandApplied(outcome)) report(boardCommandError(outcome));
    if (
      outcome.result?.resourceGone ||
      outcome.code === 'ACTION_ITEM_NOT_FOUND'
    )
      forgetItem(intent.actionItemId);
    await load();
  } finally {
    saving.value = false;
    await nextTick();
    if (document.activeElement === document.body) focusRow();
  }
}
function foreground() {
  if (current() && document.visibilityState !== 'hidden') load();
}
onCalendarChange(() => {
  stale.value = true;
  foreground();
});
onBeforeRouteLeave(
  () =>
    !current() ||
    (!saving.value &&
      !deleting.value &&
      !deletion.confirming.value &&
      !statusUnknown.value &&
      !deleteUnknown.value),
);
onMounted(() => {
  document.title = `${t('app.actionItems.myTitle')} · OhMyRetro`;
  if (route.query.item) activateAddress(route.query.item);
  load();
  observer = new ResizeObserver(measureFrame);
  observer.observe(dashboard.value);
  observer.observe(heading.value);
  window.addEventListener('resize', resize);
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
});
onBeforeUnmount(() => {
  disposed = true;
  observer?.disconnect();
  window.removeEventListener('resize', resize);
  clear();
  mutate.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <div
    ref="dashboard"
    class="workspace-page workspace-dashboard my-action-items-page"
    :aria-busy="loading || detailLoading || saving"
  >
    <div ref="heading" class="page-heading workspace-collection-heading">
      <div>
        <span class="eyebrow">{{
          t('app.identity.conversationToAction')
        }}</span>
        <div class="personal-title-row workspace-title-row">
          <h1>{{ t('app.actionItems.myTitle') }}</h1>
          <span
            v-if="activeTotal !== null && !stale && !failed"
            class="count"
            role="status"
            :aria-label="
              t('app.actionItems.activeTotal').replace('{count}', activeTotal)
            "
            >{{ activeTotal }}</span
          >
        </div>
        <p class="muted">{{ t('app.actionItems.myIntro') }}</p>
      </div>
      <button
        type="button"
        class="button secondary personal-refresh workspace-heading-button"
        :disabled="loading || saving"
        :aria-label="t('app.actionItems.refresh')"
        @click="load"
      >
        <Icon name="refresh" :size="16" /><span>{{
          t('app.refreshData')
        }}</span>
      </button>
    </div>
    <p v-if="failed" role="alert" class="empty-state">
      {{ t('app.unavailable') }}
    </p>
    <template v-else>
      <p v-if="waitingForItems" role="status">{{ t('app.loading') }}</p>
      <p v-else-if="stale" role="status" class="connection-banner">
        {{ t('app.actionItems.stale') }}
      </p>
      <FilterCards
        ref="filterCards"
        :label="m('personalFilterLabel')"
        :selected="filter"
        :options="filters"
        :disabled="submitting"
        @select="changeFilter"
      />
      <div
        v-if="!waitingForItems"
        ref="frame"
        class="task-frame dashboard-frame"
        :class="{
          'task-split dashboard-split dashboard-panels': !filteredEmpty,
        }"
        :style="frameHeight && { '--task-frame-height': frameHeight + 'px' }"
      >
        <FilteredEmptyState
          v-if="filteredEmpty"
          :message="m(filter === 'all' ? 'myEmpty' : 'filteredItemsEmpty')"
          :hint="filter === 'all' ? m('myEmptyHint') : undefined"
        />
        <nav
          v-else-if="!narrow || !mobileDetail"
          class="task-list dashboard-list panel"
          :aria-label="m('allItems')"
        >
          <button
            v-for="item in items.map(projectedRow)"
            :key="item.id"
            type="button"
            class="action-item-row task-row dashboard-row"
            :data-row-id="item.id"
            :aria-pressed="(selected ?? (narrow && returnedRow)) === item.id"
            :disabled="submitting"
            @click="select(item.id)"
          >
            <span class="dashboard-row-body"
              ><strong>{{ item.title }}</strong>
              <span class="task-due">
                {{ m('dueDate') }}:
                <time v-if="item.dueDate" :datetime="item.dueDate">{{
                  formatActionDate(item.dueDate, locale)
                }}</time>
                <template v-else>—</template>
              </span>
              <span class="task-badges dashboard-badges"
                ><ActionItemStatus :status="item.status" />
                <span
                  v-if="isOverdue(item)"
                  class="action-item-status status-badge task-overdue"
                  data-tone="overdue"
                  >{{ m('overdue') }}</span
                ></span
              > </span
            ><Icon name="right" class="task-chevron" :size="16" />
          </button>
          <Pagination
            v-if="pagination.pages > 1"
            :label="t('app.taskPages')"
            :page="page"
            :pages="pagination.pages"
            :disabled="loading || submitting"
            @change="changePage"
          />
        </nav>
        <section
          v-if="
            !filteredEmpty &&
            (!narrow || mobileDetail) &&
            (selected || unavailable)
          "
          ref="detailPane"
          class="task-details panel"
          tabindex="-1"
          :aria-label="detail?.title || m('taskColumn')"
        >
          <header class="task-heading dashboard-heading">
            <DashboardBack
              v-if="narrow"
              class="task-back"
              :label="m('backToList')"
              :disabled="submitting"
              @click="back"
            />
            <p v-if="unavailable" class="action-item-notice" role="status">
              {{ m('unavailable') }}
            </p>
            <p v-else-if="detailFailed" class="action-item-notice" role="alert">
              {{ m('detailLoadFailed') }}
            </p>
            <p v-else-if="detailLoading && !detail" role="status">
              {{ m('loadingDetails') }}
            </p>
            <div v-if="detail" class="task-title-line dashboard-title-line">
              <h2>{{ detail.title }}</h2>
              <ActionItemStatus :status="detail.status" />
            </div>
            <Dropdown
              :key="detail.id"
              v-if="detail?.boardId"
              :label="m('taskActions')"
              trigger-class="icon-button"
              align="end"
              action-menu
              :disabled="previousDetail"
              preserve-focus
            >
              <template #trigger><Icon name="more" :size="18" /></template>
              <template #default="{ close }">
                <button
                  v-if="detail.capabilities?.canEditMetadata"
                  type="button"
                  role="menuitem"
                  :disabled="writeLocked || stale || loading || detailLoading"
                  @click="
                    close(true);
                    editTask(detail);
                  "
                >
                  <Icon name="edit" :size="16" />{{ t('app.edit') }}
                </button>
                <RouterLink
                  role="menuitem"
                  :to="`/board/${detail.boardId}?item=${detail.id}`"
                  @click="close(true)"
                  @keydown.space.prevent="$event.currentTarget.click()"
                  ><Icon name="boards" :size="16" />{{
                    m('goToBoard')
                  }}</RouterLink
                >
                <button
                  type="button"
                  role="menuitem"
                  class="danger-text"
                  v-if="detail.capabilities?.canDelete"
                  :disabled="writeLocked || stale || loading || detailLoading"
                  @click="
                    close(true);
                    removeItem(detail);
                  "
                >
                  <Icon name="delete" :size="16" />{{ t('app.delete') }}
                </button>
              </template>
            </Dropdown>
          </header>
          <template v-if="detail">
            <h3 v-if="detail.board?.name" class="task-retro">
              {{ detail.board.name }}
            </h3>
            <ActionItemDetails
              :key="detail.id"
              :item="detail"
              :hidden-metadata="['status', 'assignee']"
              :disabled="
                stale ||
                loading ||
                writeLocked ||
                detailLoading ||
                previousDetail
              "
              dashboard
              hide-source
              :today="today"
              @status="status"
            >
              <template #after-description>
                <section v-if="sourceCards.length" class="task-source">
                  <h3>{{ m('linkedCard') }}</h3>
                  <SourceCards :rows="sourceCards" full-text />
                </section>
              </template>
            </ActionItemDetails>
          </template>
        </section>
      </div>
    </template>
    <BoardActionItemsDialog
      v-if="taskToEdit"
      :board-id="taskToEdit.boardId"
      :edit-item-id="taskToEdit.id"
      @close="taskToEdit = null"
      @denied="editorAccessDenied"
      @changed="load"
    />
    <div v-if="statusUnknown" class="action-item-notice" role="status">
      <p>
        {{
          t(
            statusExpired
              ? 'errors.COMMAND_EXPIRED'
              : 'app.actionItems.unknown',
          )
        }}
      </p>
      <button
        type="button"
        class="button secondary"
        :disabled="saving || statusExpired"
        @click="submitStatus"
      >
        {{ t('app.actionItems.retrySave') }}
      </button>
    </div>
    <div v-if="deleteUnknown" class="action-item-notice" role="status">
      <p>
        {{
          t(
            deleteExpired
              ? 'errors.COMMAND_EXPIRED'
              : 'app.actionItems.deleteUnknown',
          )
        }}
      </p>
      <button
        type="button"
        class="button danger"
        :disabled="saving || deleting || deleteExpired"
        @click="retryDelete"
      >
        {{ t('app.actionItems.retryDelete') }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.task-frame {
  margin-block-start: var(--space-5);
  display: grid;
  height: var(--task-frame-height, 55dvh);
}
.task-due {
  color: var(--muted);
  font-size: var(--font-support-size);
  line-height: 1.4;
}
.task-details :deep(.action-item-status-control) {
  flex-direction: row;
  flex-wrap: wrap;
  width: 100%;
  align-items: center;
  gap: var(--space-2);
}
.task-details :deep(.action-item-controls:has(.action-item-status-control)) {
  margin-block-start: var(--space-4);
  padding-block-start: var(--space-3);
  border-block-start: var(--border-width) solid var(--line);
}
.task-details :deep(.action-item-status-control .choice-dropdown) {
  width: auto;
  min-width: 7rem;
  max-width: 100%;
}

.task-details {
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: var(--space-4) var(--dashboard-panel-inset);
  overflow-wrap: anywhere;
}
.task-retro,
.task-source h3 {
  margin: var(--space-2) 0;
  font-size: 0.875rem;
}
.task-source {
  margin-top: var(--space-3);
  font-size: 1rem;
}

.task-details :deep(.action-item-detail) {
  padding: 0;
}
.task-details :deep(.action-item-meta) {
  display: flex;
  flex-wrap: wrap;
}
.task-details :deep(.action-item-description) {
  font-size: 0.9375rem;
}
@media (max-width: 760px) {
  .task-frame {
    height: auto;
    grid-template-columns: minmax(0, 1fr);
  }
  .task-details {
    overflow: visible;
    padding-block: var(--space-3);
  }
}
</style>
