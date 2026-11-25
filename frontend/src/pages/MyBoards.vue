<script setup>
import {
  ref,
  reactive,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
  useId,
} from 'vue';
import { api, createBoardApiScope, cancelledRequest } from '../lib/api';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import {
  session,
  report,
  notify,
  captureSession,
  isSessionCurrent,
  reloadPreferences,
} from '../lib/session';
import { t, formatDate, locale } from '../lib/i18n';
import {
  displayTimeZone,
  displayContextEpoch,
  refreshDeviceTimeZone,
  onCalendarChange,
} from '../lib/display-time';
import { preferences } from '../lib/preferences';
import Icon from '../components/Icon.vue';
import HintTooltip from '../components/HintTooltip.vue';
import CreateBoard from '../components/CreateBoard.vue';
import BoardCapacity from '../components/BoardCapacity.vue';
import DateRangePicker from '../components/DateRangePicker.vue';
import { createBoardCapacity } from '../lib/board-capacity';
import {
  createdBoardNotice,
  dismissCreatedBoardNotice,
} from '../lib/board-creation';
import MyBoardsActionsMenu from '../components/MyBoardsActionsMenu.vue';
import ExportMenu from '../components/ExportMenu.vue';
import ContinueRetro from '../components/ContinueRetro.vue';
import SeriesHistoryDialog from '../components/SeriesHistoryDialog.vue';
import {
  emptyBoardSearch,
  normalizeBoardDateRange,
  validBoardSearchDates,
  myBoardsPath,
  formatBoardTileDate,
} from '../lib/my-boards-search';
import { confirmAction } from '../lib/confirmation';
import { ideasHidden } from '../lib/board-visibility';
import { boardNotice, dismissBoardNotice } from '../lib/board-notice';
import { createBoardDeletion } from '../lib/board-delete';
import ChoiceDropdown from '../components/ChoiceDropdown.vue';
import BoardActionItemsDialog from '../components/BoardActionItemsDialog.vue';
import { actionItemSummaryCounts } from '../lib/action-items';
const groups = ref([]),
  loading = ref(true),
  loaded = ref(false),
  failed = ref(false),
  creating = ref(false),
  actionId = ref(null);
const actionItemsBoard = ref(null),
  actionItemsSeries = ref(null),
  continuingBoard = ref(null),
  historyBoard = ref(null);
const filtersOpen = ref(false),
  filtersButton = ref(null),
  filtersId = useId(),
  sortOrder = ref('newest'),
  pageTarget = ref('1'),
  actionItemsFilter = ref('all');
const search = reactive(emptyBoardSearch()),
  appliedSearch = ref(emptyBoardSearch()),
  seriesOptions = ref([]);
let searchTimer;
const validDates = computed(() => validBoardSearchDates(search));
const calendarLabel = (key) =>
  t(`app.series.${key}`).replace('{timeZone}', displayTimeZone.value || '');
const hasFilters = computed(
  () =>
    Object.values(search).some(Boolean) || actionItemsFilter.value !== 'all',
);
const phaseOptions = computed(() => [
  { value: '', label: t('app.series.allStates') },
  ...['created', 'brainstorm', 'voting', 'discussion', 'closed'].map(
    (value) => ({
      value,
      label:
        value === 'closed'
          ? t('app.series.closedPhase')
          : t(`ui.phase.${value}`),
    }),
  ),
]);
const sortChoices = computed(() => [
  { value: 'newest', label: t('app.series.newest') },
  { value: 'oldest', label: t('app.series.oldest') },
]);
const roleLabel = (role) =>
  role === 'readonly' ? t('app.series.observer') : t(`ui.roles.${role}`);
const roleChoices = computed(() => [
  { value: '', label: t('app.series.allRoleFilters') },
  ...['owner', 'moderator', 'participant', 'readonly'].map((value) => ({
    value,
    label: roleLabel(value),
  })),
]);
const seriesChoices = computed(() => [
  { value: '', label: t('app.series.allSeries') },
  { value: 'none', label: t('app.series.noSeries') },
  ...seriesOptions.value.map((item) => ({
    value: item.id,
    label:
      seriesOptions.value.filter((other) => other.name === item.name).length > 1
        ? `${item.name} · ${item.id}`
        : item.name,
  })),
]);
function applySearch() {
  clearTimeout(searchTimer);
  if (!validDates.value) return;
  appliedSearch.value = { ...search, q: search.q.trim() };
  pages.all = 1;
  capacity.invalidateReads();
  load();
}
watch(
  () => [
    search.q,
    search.createdFrom,
    search.createdTo,
    search.phase,
    search.series,
    search.role,
    actionItemsFilter.value,
    sortOrder.value,
  ],
  (next, previous) => {
    clearTimeout(searchTimer);
    if (next.slice(1).some((value, index) => value !== previous[index + 1]))
      applySearch();
    else searchTimer = setTimeout(applySearch, 250);
  },
);
function resetSearch() {
  Object.assign(search, emptyBoardSearch());
  actionItemsFilter.value = 'all';
}
onBeforeUnmount(() => clearTimeout(searchTimer));
const pages = { all: 1 };
const actionItemFilters = computed(() => [
  { value: 'all', label: t('app.series.actionsAll') },
  { value: 'any', label: t('app.series.actionsAny') },
  { value: 'open', label: t('app.series.actionsOpen') },
]);
const activeFilterChips = computed(() => [
  ...(search.q.trim()
    ? [{ key: 'q', label: `${t('app.series.search')}: ${search.q.trim()}` }]
    : []),
  ...(search.phase
    ? [
        {
          key: 'phase',
          label: `${t('app.series.state')}: ${phaseOptions.value.find((option) => option.value === search.phase)?.label || search.phase}`,
        },
      ]
    : []),
  ...(search.series
    ? [
        {
          key: 'series',
          label: `${t('app.series.series')}: ${seriesChoices.value.find((option) => option.value === search.series)?.label || search.series}`,
        },
      ]
    : []),
  ...(search.role
    ? [
        {
          key: 'role',
          label: `${t('app.series.roleFilter')}: ${roleLabel(search.role)}`,
        },
      ]
    : []),
  ...['createdFrom', 'createdTo']
    .filter((key) => search[key])
    .map((key) => ({
      key,
      label: `${calendarLabel(key)}: ${search[key]}`,
    })),
  ...(actionItemsFilter.value !== 'all'
    ? [
        {
          key: 'actionItems',
          label: `${t('app.series.actions')}: ${actionItemFilters.value.find((option) => option.value === actionItemsFilter.value)?.label}`,
        },
      ]
    : []),
]);
function changeDateRange(key, value) {
  Object.assign(search, normalizeBoardDateRange({ ...search, [key]: value }));
}
function toggleFilters() {
  filtersOpen.value = !filtersOpen.value;
}
function filtersEscape(event) {
  if (event.key !== 'Escape' || event.defaultPrevented || !filtersOpen.value)
    return;
  event.preventDefault();
  event.stopPropagation();
  filtersOpen.value = false;
  filtersButton.value?.focus({ preventScroll: true });
}
function jumpToPage(group) {
  const page = Number(pageTarget.value);
  if (Number.isSafeInteger(page) && page > 0) load(group.id, page);
}
function removeFilter(key) {
  if (key === 'actionItems') actionItemsFilter.value = 'all';
  else if (key === 'createdFrom' || key === 'createdTo')
    changeDateRange(key, '');
  else search[key] = '';
}
const itemSummary = (board) => {
  const { done, total } = actionItemSummaryCounts(board);
  return `${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${done} / ${t('app.actionItems.total')} ${total}`;
};
function actionItemsChanged() {
  accessEpoch++;
  capacity.invalidateReads();
  load();
}
const actorId = session.user.id;
const boardNoticeText = computed(() => {
  const notice = boardNotice.value;
  if (notice?.actorId !== actorId) return '';
  if (notice.code === 'BOARD_CONNECTION_REPLACED' && notice.boardName)
    return t('errors.BOARD_CONNECTION_REPLACED_NAMED').replace(
      '{boardName}',
      () => notice.boardName,
    );
  return t(`errors.${notice.code}`);
});
const clippedTitles = ref(new Set());
function measureTitles() {
  if (!isCurrent()) return;
  const titles = [
    ...document.querySelectorAll('.myboards-page [data-board-title]'),
  ];
  const clipped = new Set(
    window.matchMedia('(max-width: 760px)').matches
      ? []
      : titles
          .filter((element) => element.scrollHeight > element.clientHeight + 1)
          .map((element) => element.dataset.boardTitle),
  );
  // The title link is the tooltip anchor at every width. Disabling the tooltip
  // on mobile closes it without unmounting or hiding the focused link.
  clippedTitles.value = clipped;
}
watch(
  [groups, locale],
  async () => {
    await nextTick();
    measureTitles();
  },
  { flush: 'post' },
);
onMounted(() => {
  window.addEventListener('resize', measureTitles);
  measureTitles();
});
onBeforeUnmount(() => window.removeEventListener('resize', measureTitles));
const actorSession = captureSession();
let disposed = false;
const isCurrent = () => !disposed && isSessionCurrent(actorSession);
const mutate = createBoardApiScope(actorId, isCurrent);
const deleteBoard = createBoardDeletion({ mutate, isCurrent });
async function requestBoards(path) {
  refreshDeviceTimeZone();
  const context = displayContextEpoch.value,
    revision = preferences.value?.revision,
    zone = displayTimeZone.value;
  const result = await api(path);
  if (
    !isCurrent() ||
    context !== displayContextEpoch.value ||
    revision !== preferences.value?.revision
  )
    throw cancelledRequest();
  if (
    (result.effectiveTimeZone !== undefined &&
      result.effectiveTimeZone !== zone) ||
    (result.preferencesRevision !== undefined &&
      result.preferencesRevision !== revision)
  ) {
    await reloadPreferences();
    throw cancelledRequest();
  }
  return result;
}
const capacity = createBoardCapacity({ request: requestBoards, isCurrent });
const boardsPath = () =>
  myBoardsPath(
    pages,
    actionItemsFilter.value,
    appliedSearch.value,
    sortOrder.value,
  );
let loadSequence = 0,
  accessEpoch = 0;
async function closeActionItems() {
  const id = actionItemsBoard.value;
  actionItemsBoard.value = null;
  await nextTick();
  document
    .querySelector(`[data-action-items-board="${id}"]`)
    ?.focus({ preventScroll: true });
}
async function actionItemsDenied(id) {
  accessEpoch++;
  capacity.invalidateReads();
  groups.value = groups.value.map((group) => ({
    ...group,
    boards: group.boards.filter((board) => board.id !== id),
  }));
  if (actionItemsBoard.value === id) actionItemsBoard.value = null;
  notify(t('app.actionItems.unavailable'), true);
  await nextTick();
  if (document.activeElement === document.body)
    document
      .querySelector('.myboards-filters-trigger')
      ?.focus({ preventScroll: true });
}
async function refreshCapacity() {
  try {
    await capacity.read(boardsPath());
  } catch {
    /* The summary owns its error state. */
  }
}
watch(
  () => [
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
  ],
  () => {
    if (!isSessionCurrent(actorSession)) {
      capacity.dispose();
      groups.value = [];
      mutate.dispose();
      actionItemsBoard.value = null;
    }
  },
  { flush: 'sync' },
);
onBeforeUnmount(() => capacity.dispose());
onBeforeUnmount(() => mutate.dispose());
onBeforeUnmount(() => {
  disposed = true;
});
async function load(group, page) {
  if (group) pages[group] = page;
  const sequence = ++loadSequence,
    epoch = accessEpoch;
  loading.value = true;
  failed.value = false;
  try {
    const result = await capacity.read(boardsPath());
    if (isCurrent() && sequence === loadSequence && epoch === accessEpoch) {
      groups.value = result.columns;
      seriesOptions.value = result.seriesOptions || [];
      loaded.value = true;
      for (const column of result.columns)
        pages[column.id] = column.pagination.page;
      pageTarget.value = String(pages.all);
    }
  } catch (error) {
    if (!isCurrent() || sequence !== loadSequence) return;
    failed.value = !groups.value.length;
    report(error);
  } finally {
    if (isCurrent() && sequence === loadSequence) loading.value = false;
  }
}
async function action(board, kind) {
  if (kind === 'delete') {
    if (actionId.value) return;
    actionId.value = board.id;
    try {
      const outcome = await deleteBoard(board.id);
      if (outcome && !boardCommandApplied(outcome))
        report(boardCommandError(outcome));
      if (outcome && isCurrent()) await load();
    } catch (error) {
      report(error);
    } finally {
      actionId.value = null;
    }
    return;
  }
  if (
    !(await confirmAction(
      t(
        kind === 'delete'
          ? 'app.confirmDelete'
          : kind === 'close'
            ? 'app.confirmClose'
            : 'app.reopen',
      ),
      {
        confirmLabel: t(
          kind === 'delete'
            ? 'app.delete'
            : kind === 'close'
              ? 'app.finishRetro'
              : 'app.reopen',
        ),
        danger: kind === 'delete',
      },
    ))
  )
    return;
  actionId.value = board.id;
  try {
    const outcome = await mutate(
      `/api/boards/${board.id}${kind === 'delete' ? '' : `/${kind}`}`,
      {
        boardId: board.id,
        operation: `board:${kind}`,
        method: kind === 'delete' ? 'DELETE' : 'POST',
      },
    );
    if (!boardCommandApplied(outcome)) {
      if (outcome.status !== 'cancelled') report(boardCommandError(outcome));
      return;
    }
    await load();
  } catch (error) {
    report(error);
  } finally {
    actionId.value = null;
  }
}
onMounted(() => {
  document.title = `${t('app.boards')} · OhMyRetro`;
  load();
});
function foreground() {
  if (isCurrent() && document.visibilityState !== 'hidden') load();
}
onCalendarChange(() => {
  loadSequence++;
  capacity.invalidateReads();
  foreground();
});
watch(
  () => [displayContextEpoch.value, preferences.value?.revision],
  () => {
    loadSequence++;
    pages.all = 1;
    groups.value = [];
    loaded.value = false;
    capacity.invalidateReads();
    foreground();
  },
  { flush: 'sync' },
);
window.addEventListener('focus', foreground);
window.addEventListener('online', foreground);
document.addEventListener('visibilitychange', foreground);
onBeforeUnmount(() => {
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <div class="workspace-page myboards-page">
    <div
      v-if="boardNotice?.actorId === actorId"
      class="connection-banner board-exit-notice"
      role="status"
      aria-live="polite"
    >
      <span style="min-width: 0; overflow-wrap: anywhere">{{
        boardNoticeText
      }}</span>
      <button
        class="text-button"
        :aria-label="t('app.dismissNotice')"
        @click="dismissBoardNotice(actorId)"
      >
        {{ t('app.close') }}
      </button>
    </div>
    <div
      v-if="createdBoardNotice"
      class="connection-banner board-exit-notice"
      role="status"
      aria-live="polite"
    >
      <span>{{
        t(
          createdBoardNotice.capacityScope === 'concurrent-boards'
            ? 'app.capacity.createdFull'
            : 'app.capacity.createdPerBoard',
        )
      }}</span>
      <button
        class="text-button"
        :aria-label="t('app.dismissNotice')"
        @click="dismissCreatedBoardNotice"
      >
        {{ t('app.close') }}
      </button>
    </div>
    <div class="page-heading">
      <div>
        <span class="eyebrow">{{ t('app.identity.teamSpace') }}</span>
        <h1>{{ t('app.boards') }}</h1>
        <p class="muted">{{ t('ui.hints.appDescription') }}</p>
      </div>
      <div class="myboards-heading-actions">
        <button
          class="button secondary myboards-refresh"
          :disabled="loading"
          :aria-label="t('ui.buttons.refreshBoards')"
          @click="load()"
        >
          <Icon name="refresh" :size="16" /><span>{{
            t('app.capacity.refresh')
          }}</span>
        </button>
        <button class="button primary" @click="creating = true">
          <Icon name="plus" />{{ t('app.newBoard') }}
        </button>
      </div>
    </div>
    <BoardCapacity
      :state="capacity.state"
      :show-refresh="false"
      inline-summary
    />
    <section
      class="myboards-search-panel board-search-tools"
      :aria-label="t('app.series.searchPanel')"
      @keydown="filtersEscape"
    >
      <div class="myboards-search-row">
        <label class="myboards-title-search">
          <span class="visually-hidden">{{ t('app.series.search') }}</span>
          <Icon name="search" :size="16" />
          <input
            v-model="search.q"
            type="search"
            maxlength="150"
            :placeholder="t('app.series.searchPlaceholder')"
          />
        </label>
        <div
          class="myboards-primary-filters"
          :class="{ 'is-open': filtersOpen }"
        >
          <div class="form-field">
            <ChoiceDropdown
              v-model="search.role"
              show-label
              :icon="search.role || 'users'"
              :label="t('app.series.roleFilter')"
              :options="roleChoices"
            />
          </div>
          <div class="form-field">
            <ChoiceDropdown
              v-model="search.phase"
              show-label
              icon="clock"
              :label="t('app.series.state')"
              :options="phaseOptions"
            />
          </div>
        </div>
        <button
          ref="filtersButton"
          type="button"
          class="button secondary myboards-filters-trigger"
          :aria-expanded="filtersOpen"
          :aria-controls="filtersOpen ? filtersId : undefined"
          @click="toggleFilters"
        >
          <Icon name="filter" :size="16" />{{ t('app.series.moreFilters') }}
          <Icon
            name="down"
            :size="14"
            :class="{ 'filters-chevron-open': filtersOpen }"
          />
        </button>
      </div>
      <Transition
        name="myboards-filters"
        @before-leave="(element) => (element.inert = true)"
      >
        <div
          v-if="filtersOpen"
          :id="filtersId"
          class="myboards-filter-expansion"
        >
          <div class="myboards-filter-expansion-inner">
            <div class="myboards-advanced-filters">
              <div class="form-field myboards-action-item-filter">
                <ChoiceDropdown
                  v-model="actionItemsFilter"
                  show-label
                  icon="checklist"
                  :label="t('app.series.actions')"
                  :options="actionItemFilters"
                />
              </div>
              <div class="form-field">
                <ChoiceDropdown
                  v-model="search.series"
                  show-label
                  icon="link"
                  :label="t('app.series.series')"
                  :options="seriesChoices"
                />
              </div>
              <div class="form-field myboards-created-range">
                <DateRangePicker
                  :model-value="{
                    createdFrom: search.createdFrom,
                    createdTo: search.createdTo,
                  }"
                  :language="locale"
                  :compact-label="calendarLabel('dateFilter')"
                  :label="calendarLabel('createdRange')"
                  @update:model-value="
                    Object.assign(search, normalizeBoardDateRange($event))
                  "
                />
              </div>
            </div>
            <p v-if="!validDates" class="action-item-notice" role="alert">
              {{ t('app.series.invalidDates') }}
            </p>
          </div>
        </div>
      </Transition>
    </section>
    <div v-if="hasFilters" class="myboards-filter-chips">
      <button
        v-for="chip in activeFilterChips"
        :key="chip.key"
        type="button"
        class="myboards-filter-chip"
        :title="chip.label"
        :aria-label="`${t('app.series.removeFilter')}: ${chip.label}`"
        @click="removeFilter(chip.key)"
      >
        <span>{{ chip.label }}</span
        ><Icon name="close" :size="13" />
      </button>
      <button
        type="button"
        class="text-button board-search-reset"
        @click="resetSearch"
      >
        {{ t('app.series.reset') }}
      </button>
    </div>
    <p
      v-if="!validDates && !filtersOpen"
      class="action-item-notice"
      role="alert"
    >
      {{ t('app.series.invalidDates') }}
    </p>
    <div v-if="loading && !loaded" class="loading-state" role="status">
      {{ t('app.loading') }}
    </div>
    <div v-else-if="failed" class="empty-state">
      <h2>{{ t('app.unavailable') }}</h2>
      <button class="button secondary" @click="load()">
        {{ t('app.retry') }}
      </button>
    </div>
    <template v-else
      ><section v-for="group in groups" :key="group.id" class="board-section">
        <div class="section-heading myboards-results-heading">
          <h2>
            {{ t('app.series.boards') }}
            <span class="count">{{ group.pagination.total }}</span>
          </h2>
          <div class="myboards-sort">
            <ChoiceDropdown
              v-model="sortOrder"
              show-label
              icon="sort"
              :label="t('app.series.sort')"
              :options="sortChoices"
            />
          </div>
        </div>
        <div v-if="!group.boards.length" class="empty-state compact">
          <Icon name="boards" :size="32" />
          <p>
            {{ t(hasFilters ? 'app.series.noMatches' : 'app.empty') }}
          </p>
          <span v-if="!hasFilters" class="hint">{{ t('app.emptyHint') }}</span>
        </div>
        <div v-else class="boards-grid">
          <article
            v-for="(board, index) in group.boards"
            :key="board.id"
            class="board-tile"
            :class="`tone-${index % 4}`"
          >
            <div class="tile-top">
              <div class="tile-top-row">
                <span class="tile-badges">
                  <span
                    class="phase-label"
                    :class="{ 'phase-closed': board.phase === 'closed' }"
                    >{{ t(`ui.phase.${board.phase}`) }}</span
                  >
                  <span
                    class="board-tile-role"
                    :data-role="board.role"
                    :aria-label="`${t('app.series.roleFilter')}: ${roleLabel(board.role)}`"
                    ><Icon :name="board.role" :size="12" />{{
                      roleLabel(board.role)
                    }}</span
                  >
                </span>
                <span class="tile-status-icons">
                  <span
                    v-if="board.anonymous"
                    class="tile-anonymous-flag"
                    role="img"
                    :aria-label="t('app.anonymity.label')"
                    :title="t('app.anonymity.label')"
                    ><Icon name="anonymous" :size="20"
                  /></span>
                  <Icon
                    v-if="board.board_type === 'protected'"
                    name="lock"
                    :size="20"
                  />
                </span>
              </div>
            </div>
            <div class="tile-heading">
              <HintTooltip
                :id="`board-title-${board.id}`"
                :label="t('app.series.fullBoardName')"
                :text="board.name"
                :disabled="!clippedTitles.has(board.id)"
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
                  <RouterLink
                    :ref="setTrigger"
                    :to="`/board/${board.id}`"
                    class="board-tile-title"
                    :data-board-title="board.id"
                    :aria-describedby="describedBy"
                    @pointerenter="onPointerEnter"
                    @pointerleave="onPointerLeave"
                    @focus="onFocus"
                    @blur="onBlur"
                    >{{ board.name }}</RouterLink
                  >
                </template>
              </HintTooltip>
              <button
                v-if="board.series"
                type="button"
                class="text-button series-link"
                :title="board.series.name"
                :aria-label="`${t('app.series.history')}: ${board.series.name}`"
                @click="historyBoard = board.id"
              >
                {{ t('app.series.series') }}: {{ board.series.name }}
              </button>
            </div>
            <div class="tile-meta">
              <span
                class="tile-meta-slot tile-meta-members"
                :aria-label="`${t('app.series.members')}: ${board.members_count ?? '—'}`"
                :title="`${t('app.series.members')}: ${board.members_count ?? '—'}`"
              >
                <Icon name="users" :size="14" /><span>{{
                  board.members_count ?? '—'
                }}</span>
              </span>
              <span
                class="tile-meta-slot tile-meta-cards"
                :aria-label="
                  ideasHidden(board)
                    ? t('app.visibility.countHidden')
                    : `${t('app.series.cards')}: ${board.cards_count ?? '—'}`
                "
                :title="
                  ideasHidden(board)
                    ? t('app.visibility.countHidden')
                    : `${t('app.series.cards')}: ${board.cards_count ?? '—'}`
                "
              >
                <Icon name="cards" :size="14" /><span>{{
                  ideasHidden(board) ? '—' : (board.cards_count ?? '—')
                }}</span>
              </span>
              <span
                class="tile-meta-slot tile-meta-date"
                :aria-label="`${calendarLabel('createdRange')}: ${formatBoardTileDate(board.created_at, locale)}`"
                :title="`${calendarLabel('createdRange')}: ${formatBoardTileDate(board.created_at, locale)}`"
              >
                <Icon name="calendar" :size="14" /><time
                  :datetime="board.created_at"
                  >{{ formatBoardTileDate(board.created_at, locale) }}</time
                >
              </span>
              <span class="tile-meta-slot tile-meta-tasks">
                <button
                  v-if="board.actionItemsTotal > 0"
                  type="button"
                  :data-action-items-board="board.id"
                  class="board-item-summary"
                  aria-haspopup="dialog"
                  :aria-label="itemSummary(board)"
                  :title="itemSummary(board)"
                  @click="
                    actionItemsBoard = board.id;
                    actionItemsSeries = board.series;
                  "
                >
                  <Icon name="checklist" :size="14" /><span
                    >{{ actionItemSummaryCounts(board).done }}/{{
                      actionItemSummaryCounts(board).total
                    }}</span
                  >
                </button>
              </span>
            </div>
            <div class="tile-footer">
              <span>{{ board.owner_name || session.user.name }}</span>
              <div
                v-if="
                  board.phase === 'closed' ||
                  board.role === 'owner' ||
                  board.continuation?.canContinue
                "
                class="tile-actions"
              >
                <ExportMenu
                  :anonymous="board.anonymous"
                  v-if="board.phase === 'closed'"
                  :board-id="board.id"
                  :role="board.role"
                  :is-current="
                    () => isCurrent() && !loading && board.phase === 'closed'
                  "
                  lazy
                  compact
                />
                <MyBoardsActionsMenu
                  v-if="
                    board.role === 'owner' || board.continuation?.canContinue
                  "
                  :board-id="board.id"
                  :is-current="isCurrent"
                  :disabled="loading"
                  :continuation-eligible="
                    board.continuation?.canContinue && !board.isGuest
                  "
                  :has-other-actions="board.role === 'owner'"
                >
                  <template #default="{ close, canContinue }">
                    <button
                      v-if="canContinue"
                      type="button"
                      role="menuitem"
                      @click="
                        close(true);
                        continuingBoard = board.id;
                      "
                    >
                      {{ t('app.series.continue') }}
                    </button>
                    <button
                      v-if="board.role === 'owner'"
                      type="button"
                      role="menuitem"
                      :disabled="actionId === board.id"
                      @click="
                        close(true);
                        action(
                          board,
                          board.phase === 'closed' ? 'reopen' : 'close',
                        );
                      "
                    >
                      {{
                        board.phase === 'closed'
                          ? t('app.reopen')
                          : t('app.close')
                      }}</button
                    ><button
                      type="button"
                      role="menuitem"
                      v-if="board.role === 'owner'"
                      class="danger-text"
                      :disabled="actionId === board.id"
                      @click="
                        close(true);
                        action(board, 'delete');
                      "
                    >
                      <Icon name="delete" :size="16" />{{ t('app.delete') }}
                    </button>
                  </template>
                </MyBoardsActionsMenu>
              </div>
            </div>
            <p v-if="board.expires_at" class="hint">
              {{ t('pages.myboards.table.expires') }}:
              {{ formatDate(board.expires_at) }}
            </p>
          </article>
        </div>
        <nav
          v-if="group.pagination.pages > 1"
          class="pagination myboards-pagination"
          :aria-label="t('app.series.pagination')"
        >
          <button
            type="button"
            class="icon-button"
            :disabled="loading || group.pagination.page <= 1"
            :aria-label="t('app.back')"
            @click="load(group.id, group.pagination.page - 1)"
          >
            <Icon name="back" />
          </button>
          <span class="myboards-page-position"
            >{{ group.pagination.page }} / {{ group.pagination.pages }}</span
          >
          <button
            type="button"
            class="icon-button"
            :disabled="
              loading || group.pagination.page >= group.pagination.pages
            "
            :aria-label="t('app.continue')"
            @click="load(group.id, group.pagination.page + 1)"
          >
            <Icon name="next" />
          </button>
          <form class="myboards-page-jump" @submit.prevent="jumpToPage(group)">
            <label
              >{{ t('app.series.pageNumber')
              }}<input
                v-model="pageTarget"
                type="number"
                min="1"
                step="1"
                inputmode="numeric"
                required
                :disabled="loading"
            /></label>
            <button type="submit" class="button secondary" :disabled="loading">
              {{ t('app.series.goToPage') }}
            </button>
          </form>
        </nav>
      </section></template
    ><CreateBoard
      v-if="creating"
      :capacity="capacity.state"
      @refresh-capacity="refreshCapacity"
      @close="creating = false"
    />
    <BoardActionItemsDialog
      v-if="actionItemsBoard"
      :key="actionItemsBoard"
      :board-id="actionItemsBoard"
      :series="actionItemsSeries"
      @close="closeActionItems"
      @denied="actionItemsDenied"
      @changed="actionItemsChanged"
    />
    <ContinueRetro
      v-if="continuingBoard"
      :key="continuingBoard"
      :board-id="continuingBoard"
      @close="continuingBoard = null"
      @changed="load()"
      @denied="
        continuingBoard = null;
        load();
      "
    />
    <SeriesHistoryDialog
      v-if="historyBoard"
      :key="historyBoard"
      :board-id="historyBoard"
      @close="historyBoard = null"
      @denied="
        historyBoard = null;
        load();
      "
    />
  </div>
</template>

<style scoped>
.tile-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
}
</style>
