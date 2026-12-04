<script setup>
import { sourceItem, sourceRead } from '../lib/board-privacy';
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
  actionItemMatchesFilter,
  actionItemRowProjection,
} from '../lib/action-items';
import { t, locale } from '../lib/i18n';
import { onCalendarChange } from '../lib/display-time';
import Icon from '../components/Icon.vue';
import ActionItemDetails from '../components/ActionItemDetails.vue';
import ChoiceDropdown from '../components/ChoiceDropdown.vue';
const route = useRoute(),
  router = useRouter(),
  actor = captureSession();
const emptySection = () => ({
  items: [],
  pagination: { total: 0, page: 1, pages: 1 },
});
const sections = ref({ overdue: emptySection(), tasks: emptySection() }),
  activeTotal = ref(null),
  items = computed(() => [
    ...sections.value.overdue.items,
    ...sections.value.tasks.items,
  ]),
  loading = ref(true),
  loaded = ref(false),
  failed = ref(false),
  stale = ref(false),
  overduePage = ref(1),
  tasksPage = ref(1);
const filter = ref('unfinished'),
  sort = ref('retro_date'),
  today = ref(''),
  displayedOverdue = ref(''),
  displayedTasks = ref('');
const overdueKey = computed(() => String(overduePage.value)),
  tasksKey = computed(() => `${filter.value}:${sort.value}:${tasksPage.value}`),
  queryKey = computed(() => `${overdueKey.value}:${tasksKey.value}`);
const filters = computed(() =>
  ['unfinished', 'all', 'open', 'in_progress', 'done', 'cancelled'].map(
    (value) => ({
      value,
      label: ['unfinished', 'all'].includes(value)
        ? t(`app.actionItems.personalFilter.${value}`)
        : t(`app.actionItems.status.${value}`),
    }),
  ),
);
const sorts = computed(() =>
  ['retro_date', 'deadline'].map((value) => ({
    value,
    label: t(`app.actionItems.personalSort.${value}`),
  })),
);
const isOverdue = (item) => actionItemOverdue(item, today.value);
const matchesTasks = (item, day = today.value) =>
  filter.value === 'all' ||
  (filter.value === 'unfinished'
    ? actionItemMatchesFilter(item, 'unfinished', day)
    : item.status === filter.value);
const visibleSections = computed(() => [
  ...(sections.value.overdue.pagination.total > 0
    ? [{ key: 'overdue', ...sections.value.overdue }]
    : []),
  { key: 'tasks', ...sections.value.tasks },
]);
const sectionCurrent = (key) =>
  key === 'overdue'
    ? displayedOverdue.value === overdueKey.value
    : displayedTasks.value === tasksKey.value;
const projectedRow = (item) => actionItemRowProjection(item, detail.value);
const selected = ref(null),
  detail = ref(null),
  detailLoading = ref(false),
  unavailable = ref(false),
  animateDetails = ref(false),
  saving = ref(false),
  pendingStatus = ref(null),
  statusUnknown = ref(false),
  statusExpired = ref(false);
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
    if (selected.value === id) detail.value = sourceItem(result.actionItem);
    return sourceItem(result.actionItem);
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
  if (saving.value || pendingStatus.value || deleting.value) return;
  await deletion.remove(item);
  if (current()) await load();
}
async function retryDelete() {
  if (saving.value) return;
  await deletion.retry();
  if (current()) await load();
}
function forgetItem(id) {
  deletion.noticeDeleted(id);
  accessEpoch++;
  sequence++;
  detailSequence++;
  loading.value = false;
  detailLoading.value = false;
  animateDetails.value = false;
  redactLeavingDetails(id);
  stale.value = true;
  for (const section of Object.values(sections.value))
    section.items = section.items.filter((item) => item.id !== id);
  if (detail.value?.id === id) detail.value = null;
  if (selected.value === id) {
    selected.value = null;
    const query = { ...route.query };
    delete query.item;
    router.replace({ query });
    nextTick(() => {
      if (document.activeElement === document.body)
        document
          .querySelector(
            '.personal-action-item-list .action-item-row, .my-action-items-page .page-heading button',
          )
          ?.focus({ preventScroll: true });
    });
  }
}
const people = computed(() =>
  items.value.map((item) => item.assignee).filter(Boolean),
);
function clear() {
  sections.value = { overdue: emptySection(), tasks: emptySection() };
  activeTotal.value = null;
  ++selectionIntent;
  afterDetailsLeave();
  detail.value = null;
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
  unavailable.value = false;
  if (detail.value) {
    animateDetails.value = false;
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
      if (
        !actionItemOverdue(result.actionItem, day) &&
        !matchesTasks(result.actionItem, day)
      ) {
        const nextQuery = { ...route.query };
        delete nextQuery.item;
        await router.replace({ query: nextQuery });
        return;
      }
      detail.value = sourceItem(result.actionItem);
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
      animateDetails.value = false;
      detail.value = null;
      unavailable.value = true;
      redactLeavingDetails(id);
      stale.value = true;
      for (const section of Object.values(sections.value))
        section.items = section.items.filter((item) => item.id !== id);
    } else {
      stale.value = true;
      report(error);
    }
  } finally {
    if (request === detailSequence) detailLoading.value = false;
  }
}
function readActiveTotal(result) {
  const valid = (count) => Number.isSafeInteger(count) && count >= 0;
  if (valid(result.activeTotal)) return result.activeTotal;
  if (filter.value !== 'unfinished') return null;
  const overdue = result.sections.overdue.pagination.total,
    tasks = result.sections.tasks.pagination.total;
  return valid(overdue) && valid(tasks) && valid(overdue + tasks)
    ? overdue + tasks
    : null;
}
async function load() {
  if (!current()) return;
  const request = ++sequence,
    epoch = accessEpoch,
    query = queryKey.value;
  loading.value = true;
  failed.value = false;
  if (detail.value) {
    animateDetails.value = false;
    detail.value = { ...detail.value, capabilities: null };
  }
  try {
    const result = await api(
      `/api/action-items/my?view=sections&tasksFilter=${filter.value}&sort=${sort.value}&overduePage=${overduePage.value}&tasksPage=${tasksPage.value}`,
    );
    if (
      !current() ||
      request !== sequence ||
      epoch !== accessEpoch ||
      query !== queryKey.value
    )
      return;
    const placement = (value, id) =>
      ['overdue', 'tasks'].find((key) =>
        value[key].items.some((item) => item.id === id),
      ) || 'fallback';
    const id = selected.value,
      intent = selectionIntent;
    const moved =
      id &&
      detail.value &&
      placement(sections.value, id) !== placement(result.sections, id);
    if (moved) await collapseDetails();
    if (
      !current() ||
      request !== sequence ||
      epoch !== accessEpoch ||
      query !== queryKey.value
    )
      return;
    for (const section of Object.values(result.sections))
      for (const item of section.items) taskLifecycle(item, true);
    sections.value = sourceRead(result).sections;
    activeTotal.value = readActiveTotal(result);
    overduePage.value = result.sections.overdue.pagination.page;
    tasksPage.value = result.sections.tasks.pagination.page;
    today.value = result.today || '';
    displayedOverdue.value = overdueKey.value;
    displayedTasks.value = tasksKey.value;
    if (moved && intent === selectionIntent) {
      selected.value = id;
      animateDetails.value = true;
    }
    stale.value = false;
    // An absent row can have moved to another page. Only strict personal detail
    // determines whether an open assignment is still available.
    if (selected.value) await readDetail();
  } catch (error) {
    if (!current() || request !== sequence) return;
    failed.value = !items.value.length;
    stale.value = true;
    report(error);
  } finally {
    if (request === sequence) {
      loading.value = false;
      loaded.value = true;
    }
  }
}
function select(id) {
  if (saving.value || deleting.value) return;
  const query = { ...route.query };
  if (selected.value === id) delete query.item;
  else query.item = id;
  router.push({ query });
}
watch([filter, sort], async () => {
  tasksPage.value = 1;
  const query = queryKey.value;
  ++sequence;
  const active =
    detail.value || items.value.find((item) => item.id === selected.value);
  // The lower section's criteria do not collapse an overdue assignment.
  if (selected.value && (!active || !isOverdue(active))) {
    const nextQuery = { ...route.query };
    delete nextQuery.item;
    if (route.query.item) await router.replace({ query: nextQuery });
    await collapseDetails();
  }
  if (current() && query === queryKey.value) load();
});
let selectionIntent = 0,
  collapsePromise = null,
  finishCollapse = null;
const leavingDetails = new Map();
function afterDetailsLeave(element) {
  if (!element) {
    finishCollapse?.();
    leavingDetails.clear();
    return;
  }
  const leaving = leavingDetails.get(element);
  leavingDetails.delete(element);
  leaving?.finish?.();
}
function redactLeavingDetails(id) {
  for (const [element, entry] of leavingDetails) {
    if (entry.id !== id) continue;
    leavingDetails.delete(element);
    element.remove();
    entry.finish?.();
  }
}
async function collapseDetails() {
  if (collapsePromise) return collapsePromise;
  const visible = Boolean(selected.value && detail.value);
  if (visible)
    collapsePromise = new Promise((resolve) => {
      finishCollapse = resolve;
    });
  animateDetails.value = true;
  selected.value = null;
  detail.value = null;
  ++detailSequence;
  detailLoading.value = false;
  if (!visible) return;
  await collapsePromise;
  collapsePromise = null;
  finishCollapse = null;
}
function enterDetails(element) {
  element.inert = false;
}
function leaveDetails(element) {
  if (element.contains(document.activeElement)) {
    const row = element.previousElementSibling;
    const target = row?.matches('.action-item-row')
      ? row
      : document.querySelector('.my-action-items-page .page-heading button');
    target?.focus({ preventScroll: true });
  }
  leavingDetails.set(element, {
    id: element.dataset.leavingItemId,
    finish: finishCollapse,
  });
  element.inert = true;
}
watch(
  () => route.query.item,
  async (id) => {
    const intent = ++selectionIntent;
    const target = isUuid(id) ? id.toLowerCase() : null;
    await collapseDetails();
    if (!current() || intent !== selectionIntent) return;
    unavailable.value = false;
    selected.value = target;
    if (selected.value) readDetail();
  },
  { immediate: true },
);
async function status(value) {
  if (
    saving.value ||
    deleting.value ||
    deleteUnknown.value ||
    stale.value ||
    detailLoading.value ||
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
    await nextTick();
    if (document.activeElement === document.body)
      document
        .querySelector('.personal-action-item-tools .choice-trigger')
        ?.focus({ preventScroll: true });
  } finally {
    saving.value = false;
  }
}
function foreground() {
  if (current() && document.visibilityState !== 'hidden') load();
}
onCalendarChange(() => {
  stale.value = true;
  foreground();
});
function changePage(section, value) {
  if (saving.value || deleting.value) return;
  if (section === 'overdue') overduePage.value = value;
  else tasksPage.value = value;
  load();
}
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
  load();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
});
onBeforeUnmount(() => {
  disposed = true;
  clear();
  mutate.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <div
    class="workspace-page my-action-items-page"
    :aria-busy="loading || detailLoading || saving"
  >
    <div class="page-heading workspace-collection-heading">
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
    <p v-if="stale" role="status" class="connection-banner">
      {{ t('app.actionItems.stale') }}
    </p>
    <p v-if="loading && !loaded" role="status">{{ t('app.loading') }}</p>
    <div v-if="failed && !items.length" class="empty-state">
      <h2>{{ t('app.unavailable') }}</h2>
      <button class="button secondary" @click="load">
        {{ t('app.retry') }}
      </button>
    </div>
    <template v-else>
      <section
        v-for="section in visibleSections"
        :key="section.key"
        class="personal-action-item-section"
        :class="`personal-section-${section.key}`"
        :aria-labelledby="`personal-${section.key}-heading`"
        :aria-busy="loading && !sectionCurrent(section.key)"
      >
        <div class="personal-section-heading">
          <h2 :id="`personal-${section.key}-heading`">
            {{
              t(
                section.key === 'overdue'
                  ? 'app.actionItems.overdueSection'
                  : 'app.actionItems.otherSection',
              )
            }}
          </h2>
          <div
            v-if="section.key === 'tasks'"
            class="personal-action-item-tools"
          >
            <ChoiceDropdown
              v-model="filter"
              :label="t('app.actionItems.statusLabel')"
              :options="filters"
              :disabled="saving || deleting"
              show-label
              icon="checklist"
            />
            <ChoiceDropdown
              v-model="sort"
              class="personal-sort"
              :label="t('app.sorting')"
              :options="sorts"
              :disabled="saving || deleting"
              show-label
              icon="sort"
            />
          </div>
        </div>
        <p
          v-if="loading && loaded && !sectionCurrent(section.key)"
          role="status"
        >
          {{ t('app.loading') }}
        </p>
        <template v-if="section.items.length">
          <div
            class="action-items-columns personal-action-items-columns"
            aria-hidden="true"
          >
            <span>{{ t('app.actionItems.taskColumn') }}</span
            ><span>{{ t('app.actionItems.statusLabel') }}</span
            ><span>{{ t('app.actionItems.retroColumn') }}</span
            ><span>{{ t('app.actionItems.dueDate') }}</span>
          </div>
          <ul class="action-item-list personal-action-item-list">
            <li
              v-for="item in section.items.map(projectedRow)"
              :key="item.id"
              :class="{
                'is-overdue': section.key === 'overdue' && isOverdue(item),
              }"
            >
              <button
                type="button"
                class="action-item-row"
                :aria-expanded="selected === item.id"
                @click="select(item.id)"
              >
                <Icon
                  :name="selected === item.id ? 'down' : 'right'"
                  :size="16"
                /><strong>{{ item.title }}</strong
                ><span class="action-item-status" :data-status="item.status">{{
                  t(`app.actionItems.status.${item.status}`)
                }}</span
                ><span class="action-item-retro" :title="item.board.name"
                  ><span class="personal-mobile-label"
                    >{{ t('app.actionItems.retroColumn') }}: </span
                  >{{ item.board.name }}</span
                ><time
                  v-if="item.dueDate"
                  :datetime="item.dueDate"
                  :class="{ 'action-item-due-overdue': isOverdue(item) }"
                  ><span class="personal-mobile-label"
                    >{{ t('app.actionItems.dueDate') }}: </span
                  ><span class="action-item-calendar-date">{{
                    formatActionDate(item.dueDate, locale)
                  }}</span></time
                ><span v-else>{{ t('app.actionItems.noDue') }}</span>
              </button>
              <Transition
                name="action-item-expansion"
                :css="animateDetails"
                @before-enter="enterDetails"
                @before-leave="leaveDetails"
                @after-leave="afterDetailsLeave"
              >
                <div
                  v-if="selected === item.id && detail"
                  class="action-item-expansion"
                  :data-leaving-item-id="item.id"
                >
                  <div class="action-item-expansion-content">
                    <ActionItemDetails
                      :item="detail"
                      :hidden-metadata="['status', 'assignee', 'dueDate']"
                      :people="people"
                      :disabled="
                        stale ||
                        saving ||
                        deleting ||
                        deleteUnknown ||
                        detailLoading ||
                        Boolean(pendingStatus)
                      "
                      personal
                      :source-interactive="false"
                      :today="today"
                      @status="status"
                      @delete="removeItem"
                    />
                  </div>
                </div>
              </Transition>
            </li>
          </ul>
        </template>
        <div
          v-else-if="
            loaded && !loading && !stale && sectionCurrent(section.key)
          "
          class="empty-state compact"
        >
          <h3>
            {{
              t(
                filter === 'all'
                  ? 'app.actionItems.myEmpty'
                  : 'app.actionItems.filteredItemsEmpty',
              )
            }}
          </h3>
          <p>{{ t('app.actionItems.myEmptyHint') }}</p>
        </div>
        <div
          v-if="section.pagination.pages > 1"
          class="pagination"
          :aria-label="
            t(
              section.key === 'overdue'
                ? 'app.actionItems.overdueSection'
                : 'app.actionItems.otherSection',
            )
          "
        >
          <button
            type="button"
            class="icon-button"
            :aria-label="t('app.back')"
            :disabled="
              section.pagination.page <= 1 || loading || saving || deleting
            "
            @click="changePage(section.key, section.pagination.page - 1)"
          >
            <Icon name="back" /></button
          ><span
            >{{ section.pagination.page }} /
            {{ section.pagination.pages }}</span
          ><button
            type="button"
            class="icon-button"
            :aria-label="t('app.continue')"
            :disabled="
              section.pagination.page >= section.pagination.pages ||
              loading ||
              saving ||
              deleting
            "
            @click="changePage(section.key, section.pagination.page + 1)"
          >
            <Icon name="next" />
          </button>
        </div>
      </section>
    </template>
    <p v-if="detailLoading && !detail" role="status" class="visually-hidden">
      {{ t('app.actionItems.loadingDetails') }}
    </p>
    <p v-if="unavailable" class="action-item-notice" role="status">
      {{ t('app.actionItems.unavailable') }}
    </p>
    <Transition
      name="action-item-expansion"
      :css="animateDetails"
      @before-enter="enterDetails"
      @before-leave="leaveDetails"
      @after-leave="afterDetailsLeave"
    >
      <section
        v-if="loaded && detail && !items.some((item) => item.id === selected)"
        class="action-item-expansion personal-action-item-fallback"
        :class="{ 'is-overdue': isOverdue(detail) }"
        :data-leaving-item-id="detail.id"
      >
        <div class="action-item-expansion-content">
          <p class="hint action-item-retro">{{ detail.board?.name }}</p>
          <button
            type="button"
            class="action-item-row action-item-fallback-row"
            aria-expanded="true"
            @click="select(detail.id)"
          >
            <Icon name="down" :size="16" /><strong>{{ detail.title }}</strong>
          </button>
          <ActionItemDetails
            :item="detail"
            :hidden-metadata="['assignee']"
            :people="people"
            :disabled="
              stale ||
              saving ||
              deleting ||
              deleteUnknown ||
              detailLoading ||
              Boolean(pendingStatus)
            "
            personal
            :source-interactive="false"
            :today="today"
            @status="status"
            @delete="removeItem"
          />
        </div>
      </section>
    </Transition>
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
.personal-action-item-section {
  margin-block: var(--space-5);
}
.personal-action-item-section + .personal-action-item-section {
  padding-top: var(--space-4);
}
.personal-section-heading {
  gap: var(--space-2) var(--space-4);
  margin-bottom: var(--space-2);
}
.personal-section-heading h2 {
  font-size: 17px;
  line-height: 24px;
}
.personal-action-item-list {
  margin: var(--space-1) 0 0;
}
@media (max-width: 760px) {
  .my-action-items-page > .page-heading {
    margin-bottom: var(--space-6);
  }
  .personal-refresh {
    justify-self: start;
  }
}
@media (max-width: 375px) {
  .personal-sort :deep(.choice-label) {
    font-size: 0.8125rem;
  }
}
</style>
