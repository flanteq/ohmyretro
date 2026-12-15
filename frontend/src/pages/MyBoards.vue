<script setup>
import {
  ref,
  reactive,
  inject,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
  useId,
  shallowRef,
} from 'vue';
import { mySeriesKey } from '../lib/my-series';
import { api, createBoardApiScope, cancelledRequest } from '../lib/api';
import { boardGeneration, sameLifecycle } from '../lib/board-lifecycle';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import {
  session,
  report,
  reportMessage,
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
import Pagination from '../components/Pagination.vue';
import HintTooltip from '../components/HintTooltip.vue';
import CreateBoard from '../components/CreateBoard.vue';
import RenameDialog from '../components/RenameDialog.vue';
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
import {
  createAiSummaryResource,
  aiActive,
  validAiMetadata,
  newerAiMetadata,
  aiCommandStorage,
  AI_DELETE_OPERATION,
} from '../lib/ai-summary';
import AiSummaryDialog from '../components/AiSummaryDialog.vue';
import BoardTrashDialog from '../components/BoardTrashDialog.vue';
const groups = ref([]),
  loading = ref(true),
  loaded = ref(false),
  failed = ref(false),
  creating = ref(false),
  actionId = ref(null);
const boardPagination = computed(
  () => groups.value.find((group) => group.id === 'all')?.pagination,
);
const actionItemsBoard = ref(null),
  actionItemsSeries = ref(null),
  renamingBoard = shallowRef(null),
  continuingBoard = ref(null),
  historyBoard = ref(null);
const trashOpen = ref(false),
  trashTotal = ref(null),
  trashFocusPending = ref(false);
const filtersOpen = ref(false),
  filtersButton = ref(null),
  filtersId = useId(),
  sortOrder = ref('newest'),
  pageTarget = ref('1'),
  actionItemsFilter = ref('all');
const filtersMedia = window.matchMedia('(max-width: 1149px)');
const stackedFiltersMedia = window.matchMedia('(max-width: 760px)');
const currentFilterLayout = () =>
  stackedFiltersMedia.matches
    ? 'stacked'
    : filtersMedia.matches
      ? 'below'
      : 'inline';
const filterLayout = ref(currentFilterLayout());
const filterOrder = computed(
  () =>
    ({
      stacked: ['sort', 'toggle', 'primary'],
      below: ['toggle', 'primary', 'sort'],
      inline: ['primary', 'sort', 'toggle'],
    })[filterLayout.value],
);
function syncFilterOrder() {
  const layout = currentFilterLayout();
  if (layout === filterLayout.value) return;
  const active = document.activeElement?.closest('.myboards-search-row button');
  filterLayout.value = layout;
  if (active) nextTick(() => active.focus({ preventScroll: true }));
}
filtersMedia.addEventListener('change', syncFilterOrder);
stackedFiltersMedia.addEventListener('change', syncFilterOrder);
onBeforeUnmount(() => {
  filtersMedia.removeEventListener('change', syncFilterOrder);
  stackedFiltersMedia.removeEventListener('change', syncFilterOrder);
});
function setFiltersButton(element) {
  filtersButton.value = element;
}
const search = reactive(emptyBoardSearch()),
  appliedSearch = ref(emptyBoardSearch()),
  resultsFiltered = ref(false),
  seriesOptions = ref([]);
let searchTimer;
const validDates = computed(() => validBoardSearchDates(search));
const summaryFiltersEnabled = computed(
  () => session.config?.features?.aiSummary?.enabled === true,
);
watch(summaryFiltersEnabled, (enabled) => {
  if (!enabled) search.aiSummary = '';
});
const calendarLabel = (key) =>
  t(`app.series.${key}`).replace('{timeZone}', displayTimeZone.value || '');
const filtersActive = (boardSearch, items) =>
  Object.values(boardSearch).some(Boolean) || items !== 'all';
const hasFilters = computed(() =>
  filtersActive(search, actionItemsFilter.value),
);
const resultsTotal = computed(
  () => groups.value.find((group) => group.id === 'all')?.pagination.total,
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
    search.aiSummary,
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
const aiSummaryFilters = computed(() => [
  { value: '', label: t('app.series.actionsAll') },
  { value: 'any', label: t('app.series.aiSummaryAny') },
  { value: 'none', label: t('app.series.aiSummaryNone') },
]);
const activeFilterChips = computed(() => [
  ...(search.aiSummary
    ? [
        {
          key: 'aiSummary',
          label: `${t('app.aiSummary.title')}: ${aiSummaryFilters.value.find((option) => option.value === search.aiSummary)?.label}`,
        },
      ]
    : []),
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
function jumpToPage() {
  const page = Number(pageTarget.value);
  if (Number.isSafeInteger(page) && page > 0) load('all', page);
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
watch(groups, () => {
  const target = renamingBoard.value;
  if (!target) return;
  const current = groups.value.some((group) =>
    group.boards.some(
      (board) =>
        board.id === target.id &&
        board.role === 'owner' &&
        sameLifecycle(boardGeneration(board), boardGeneration(target)),
    ),
  );
  if (!current) renamingBoard.value = null;
});
async function finishRename(saved) {
  renamingBoard.value = null;
  if (saved) {
    for (const group of groups.value) {
      const board = group.boards.find((row) => row.id === saved.id);
      if (board) board.name = saved.name;
    }
    nextTick(measureTitles);
  }
  // A rename can remove the tile from the current search. Do not reuse a read
  // that started before the change, even if its query was identical.
  capacity.invalidateReads();
  await load(undefined, undefined, true);
  await nextTick();
  if (isCurrent() && document.activeElement === document.body)
    filtersButton.value?.focus({ preventScroll: true });
}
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
const aiViewer = shallowRef(null),
  aiBoard = ref(null);
const aiBoardCurrent = computed(
  () =>
    groups.value
      .flatMap((group) => group.boards)
      .find((board) => board.id === aiBoard.value?.id) || aiBoard.value,
);
let aiPoll;
function aiTileStatus(board) {
  const metadata = board.aiSummary;
  if (!validAiMetadata(metadata)) return null;
  let state = metadata.status,
    warning = false,
    message;
  if (aiActive(metadata)) message = t(`app.aiSummary.${state}`);
  else if (board.role === 'owner' && metadata.ownerNotice) {
    state = metadata.ownerOutcome || 'failed';
    warning = state !== 'cancelled';
    message = t(
      `app.aiSummary.${
        state === 'cancelled'
          ? 'jobCancelled'
          : state === 'expired'
            ? 'jobExpired'
            : state === 'stopped'
              ? 'jobStopped'
              : 'jobFailed'
      }`,
    );
    if (metadata.savedResultState)
      message += ` · ${t('app.aiSummary.oldResult')}: ${t(`app.aiSummary.${metadata.savedResultState}`)}`;
  } else if (state) {
    message = t(`app.aiSummary.${state}`);
    if (state === 'stale') message += `. ${t('app.aiSummary.staleHint')}`;
  } else return null;
  return {
    state,
    indicator: warning
      ? 'warning'
      : ['queued', 'pending', 'stale'].includes(state)
        ? 'clock'
        : null,
    warning,
    label: `${t('app.aiSummary.title')}: ${message}`,
  };
}
function aiCanOpen(board) {
  return (
    validAiMetadata(board.aiSummary) &&
    Boolean(
      board.aiSummary.status ||
      board.aiSummary.ownerNotice ||
      (board.role === 'owner' &&
        !board.isGuest &&
        session.user?.type !== 'guest' &&
        aiCommandStorage(actorId, board.id).read()?.operation ===
          AI_DELETE_OPERATION) ||
      (board.role === 'owner' &&
        board.phase === 'closed' &&
        !board.isGuest &&
        session.user?.type !== 'guest' &&
        session.config?.features?.aiSummary?.enabled),
    )
  );
}
let aiFocusOrigin,
  aiFocusBoardId,
  aiFocusReturn,
  aiFocusFrame,
  aiFocusIntent = 0;
function cancelAiFocusReturn() {
  ++aiFocusIntent;
  if (aiFocusFrame) cancelAnimationFrame(aiFocusFrame);
  aiFocusFrame = aiFocusReturn = null;
  document.removeEventListener('focusin', aiFocusMoved);
}
function aiFocusMoved(event) {
  if (event.target !== document.body) cancelAiFocusReturn();
}
function restoreAiFocus() {
  if (!aiFocusReturn || aiFocusFrame) return;
  const intent = aiFocusIntent;
  aiFocusFrame = requestAnimationFrame(() => {
    aiFocusFrame = null;
    if (intent !== aiFocusIntent || !aiFocusReturn) return;
    if (
      !isCurrent() ||
      aiBoard.value ||
      document.activeElement !== document.body
    ) {
      cancelAiFocusReturn();
      return;
    }
    if (loading.value) return;
    const { origin, boardId } = aiFocusReturn;
    const title = document.querySelector(`[data-board-title="${boardId}"]`);
    const actions = document.querySelector(
      `[data-board-actions="${boardId}"] > button`,
    );
    const target =
      origin.isConnected && !origin.disabled
        ? origin
        : actions && !actions.disabled
          ? actions
          : title;
    if (target) {
      target.focus({ preventScroll: true });
      cancelAiFocusReturn();
    } else if (!loading.value) cancelAiFocusReturn();
  });
}
watch(
  loading,
  (value) => {
    if (!value) nextTick(restoreAiFocus);
  },
  { flush: 'post' },
);
function closeAi(restoreFocus = true) {
  const origin = aiFocusOrigin,
    boardId = aiFocusBoardId;
  cancelAiFocusReturn();
  aiViewer.value?.dispose();
  aiViewer.value = null;
  aiBoard.value = null;
  aiFocusOrigin = aiFocusBoardId = null;
  if (restoreFocus && origin && isCurrent()) {
    aiFocusReturn = { origin, boardId };
    document.addEventListener('focusin', aiFocusMoved);
    nextTick(restoreAiFocus);
  }
}
function openAi(board, trigger = document.activeElement) {
  closeAi(false);
  aiFocusOrigin = trigger !== document.body ? trigger : null;
  aiFocusBoardId = board.id;
  aiFocusOrigin?.focus({ preventScroll: true });
  aiBoard.value = board;
  aiViewer.value = createAiSummaryResource({
    boardId: board.id,
    isCurrent: () => isCurrent() && aiBoard.value?.id === board.id,
    role: () => aiBoardCurrent.value?.role,
    onDenied: () => {
      closeAi();
      load();
    },
    onChange: (snapshot) => {
      const row = groups.value
        .flatMap((group) => group.boards)
        .find((row) => row.id === board.id);
      if (
        row &&
        !sameLifecycle(boardGeneration(row), boardGeneration(snapshot))
      ) {
        load(undefined, undefined, true);
        return;
      }
      if (row)
        row.aiSummary = newerAiMetadata(row.aiSummary, {
          protocol: snapshot.protocol,
          revision: snapshot.revision,
          status: snapshot.status,
          savedResultState: snapshot.savedResult?.state || null,
          generatedAt: snapshot.savedResult?.generatedAt || null,
          ...(row.role === 'owner'
            ? {
                ownerNotice: Boolean(snapshot.lastJobOutcome),
                ownerOutcome: snapshot.lastJobOutcome?.outcome || null,
              }
            : {}),
        });
    },
  });
}
function scheduleAiPage() {
  if (
    !isCurrent() ||
    document.visibilityState === 'hidden' ||
    navigator.onLine === false ||
    !groups.value.some((group) =>
      group.boards.some((board) => aiActive(board.aiSummary)),
    )
  ) {
    clearTimeout(aiPoll);
    aiPoll = null;
    return;
  }
  if (!aiPoll)
    aiPoll = setTimeout(() => {
      aiPoll = null;
      if (document.visibilityState === 'hidden' || navigator.onLine === false) {
        scheduleAiPage();
        return;
      }
      if (!loading.value) load(undefined, undefined, true);
      else scheduleAiPage();
    }, 8000);
}
let disposed = false;
const isCurrent = () => !disposed && isSessionCurrent(actorSession);
const trashAvailable = computed(
  () => isCurrent() && session.user?.type !== 'guest' && trashTotal.value > 0,
);
let trashSequence = 0;
async function refreshTrashAvailability() {
  if (!isCurrent() || session.user?.type === 'guest' || trashOpen.value) return;
  const sequence = ++trashSequence;
  try {
    const result = await api('/api/boards/trash?page=1', {
      cache: 'no-store',
      isCurrent,
    });
    if (!isCurrent() || sequence !== trashSequence) return;
    const total = result?.pagination?.total;
    trashTotal.value = Number.isSafeInteger(total) && total >= 0 ? total : null;
  } catch {
    if (isCurrent() && sequence === trashSequence) trashTotal.value = null;
  }
}
function trashAvailability(total) {
  if (!isCurrent()) return;
  ++trashSequence;
  trashTotal.value = total;
}
function openTrash() {
  ++trashSequence;
  trashFocusPending.value = false;
  trashOpen.value = true;
}
function closeTrash() {
  trashOpen.value = false;
  trashFocusPending.value = true;
}
watch(
  [trashFocusPending, loading],
  ([pending, busy]) => {
    if (!pending) return;
    if (!isCurrent() || document.activeElement !== document.body) {
      trashFocusPending.value = false;
      return;
    }
    const entry = document.querySelector('.board-trash-entry');
    if (!entry && busy) return;
    trashFocusPending.value = false;
    (entry || document.querySelector('.myboards-refresh'))?.focus({
      preventScroll: true,
    });
  },
  { flush: 'post' },
);
const mySeries = inject(mySeriesKey);
function trashChanged() {
  mySeries.refresh();
  trashAvailability(null);
  actionItemsChanged();
}
function refreshBoards() {
  refreshTrashAvailability();
  return load();
}
const mutate = createBoardApiScope(actorId, isCurrent);
const deleteBoard = createBoardDeletion({
  mutate,
  isCurrent,
  isGuest: () => session.user?.type === 'guest',
});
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
      trashOpen.value = false;
      trashTotal.value = null;
      ++trashSequence;
      closeAi();
      clearTimeout(aiPoll);
    }
  },
  { flush: 'sync' },
);
onBeforeUnmount(() => capacity.dispose());
onBeforeUnmount(() => mutate.dispose());
let dismissRefreshError;
onBeforeUnmount(() => {
  disposed = true;
  dismissRefreshError?.();
  closeAi();
  clearTimeout(aiPoll);
});
async function load(group, page, quiet = false) {
  if (group) pages[group] = page;
  const sequence = ++loadSequence,
    epoch = accessEpoch,
    blocking = !quiet || loading.value;
  loading.value = blocking;
  failed.value = false;
  try {
    const filtered = filtersActive(
      appliedSearch.value,
      actionItemsFilter.value,
    );
    const result = await capacity.read(boardsPath());
    if (isCurrent() && sequence === loadSequence && epoch === accessEpoch) {
      const previous = new Map(
        groups.value.flatMap((column) =>
          column.boards.map((board) => [board.id, board]),
        ),
      );
      groups.value = result.columns.map((column) => ({
        ...column,
        boards: column.boards.map((board) => {
          const metadata = newerAiMetadata(
            sameLifecycle(
              boardGeneration(previous.get(board.id)),
              boardGeneration(board),
            )
              ? previous.get(board.id)?.aiSummary
              : null,
            board.aiSummary,
          );
          if (metadata && board.role !== 'owner') {
            const { ownerNotice, ownerOutcome, ...safe } = metadata;
            return { ...board, aiSummary: safe };
          }
          return { ...board, ...(metadata ? { aiSummary: metadata } : {}) };
        }),
      }));
      if (aiBoard.value) {
        const row = groups.value
          .flatMap((column) => column.boards)
          .find((row) => row.id === aiBoard.value.id);
        if (
          row &&
          !sameLifecycle(boardGeneration(aiBoard.value), boardGeneration(row))
        )
          closeAi();
      }
      if (
        aiBoard.value &&
        !groups.value.some((column) =>
          column.boards.some((board) => board.id === aiBoard.value.id),
        )
      )
        closeAi();
      seriesOptions.value = result.seriesOptions || [];
      resultsFiltered.value = filtered;
      loaded.value = true;
      dismissRefreshError?.();
      dismissRefreshError = undefined;
      for (const column of result.columns)
        pages[column.id] = column.pagination.page;
      pageTarget.value = String(pages.all);
    }
  } catch (error) {
    if (!isCurrent() || sequence !== loadSequence || epoch !== accessEpoch)
      return;
    if (blocking) {
      failed.value = !groups.value.length;
      dismissRefreshError?.();
      const message = !failed.value && reportMessage(error);
      dismissRefreshError = message ? notify(message, true) : undefined;
    }
  } finally {
    if (isCurrent() && sequence === loadSequence) {
      loading.value = false;
      scheduleAiPage();
    }
  }
}
async function action(board, kind) {
  const generation = boardGeneration(board);
  if (kind === 'reopen' && aiActive(board.aiSummary)) return;
  if (kind === 'delete') {
    if (actionId.value) return;
    actionId.value = board.id;
    try {
      const outcome = await deleteBoard(board.id);
      if (outcome && !boardCommandApplied(outcome))
        report(boardCommandError(outcome));
      if (outcome && isCurrent()) {
        refreshTrashAvailability();
        if (board.series) mySeries.refresh();
        await load();
      }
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
        lifecycleGeneration: generation,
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
  refreshBoards();
});
function foreground() {
  clearTimeout(aiPoll);
  aiPoll = null;
  if (
    isCurrent() &&
    document.visibilityState !== 'hidden' &&
    navigator.onLine !== false
  )
    refreshBoards();
}
watch(groups, scheduleAiPage, { deep: true });
onCalendarChange(() => {
  loadSequence++;
  capacity.invalidateReads();
  foreground();
});
watch(
  [displayContextEpoch, () => preferences.value?.revision],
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
window.addEventListener('offline', foreground);
document.addEventListener('visibilitychange', foreground);
onBeforeUnmount(() => {
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  window.removeEventListener('offline', foreground);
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
    <div class="page-heading workspace-collection-heading">
      <div>
        <span class="eyebrow">{{ t('app.identity.teamSpace') }}</span>
        <div class="myboards-title-row workspace-title-row">
          <h1>{{ t('app.boards') }}</h1>
          <span
            v-if="resultsTotal !== undefined && !failed"
            class="count"
            role="status"
          >
            {{
              resultsFiltered
                ? t('app.series.foundBoards').replace('{count}', resultsTotal)
                : resultsTotal
            }}
          </span>
        </div>
        <p class="muted">{{ t('ui.hints.appDescription') }}</p>
      </div>
      <div class="myboards-heading-actions">
        <button
          class="button secondary myboards-refresh workspace-heading-button"
          :disabled="loading"
          :aria-label="t('ui.buttons.refreshBoards')"
          @click="refreshBoards"
        >
          <Icon name="refresh" :size="16" /><span>{{
            t('app.refreshData')
          }}</span>
        </button>
        <button
          class="button primary workspace-heading-button"
          @click="creating = true"
        >
          <Icon name="plus" :size="16" />{{ t('app.newBoard') }}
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
        <template v-for="control in filterOrder" :key="control">
          <div
            v-if="control === 'primary'"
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
          <div v-else-if="control === 'sort'" class="form-field myboards-sort">
            <ChoiceDropdown
              v-model="sortOrder"
              show-label
              icon="sort"
              :label="t('app.series.sort')"
              :options="sortChoices"
            />
          </div>
          <button
            v-else
            :ref="setFiltersButton"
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
        </template>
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
              <div
                v-if="summaryFiltersEnabled"
                class="form-field myboards-ai-summary-filter"
              >
                <ChoiceDropdown
                  v-model="search.aiSummary"
                  show-label
                  icon="sparkles"
                  :label="t('app.aiSummary.title')"
                  :options="aiSummaryFilters"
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
    <p v-else-if="failed" class="empty-state" role="alert">
      {{ t('app.unavailable') }}
    </p>
    <template v-else
      ><section
        v-for="group in groups"
        :key="group.id"
        class="board-section"
        :aria-label="t('app.boards')"
      >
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
                    :title="roleLabel(board.role)"
                    ><Icon :name="board.role" :size="12" /><span
                      class="tile-role-label"
                      >{{ roleLabel(board.role) }}</span
                    ></span
                  >
                </span>
                <span class="tile-status-icons">
                  <span
                    v-if="aiTileStatus(board)"
                    class="tile-ai-status"
                    :class="{
                      'tile-ai-warning': aiTileStatus(board).warning,
                      'tile-ai-pending': aiActive(board.aiSummary),
                    }"
                    :data-ai-board="board.id"
                    :data-ai-state="aiTileStatus(board).state"
                    role="img"
                    :aria-label="aiTileStatus(board).label"
                    :title="aiTileStatus(board).label"
                  >
                    <Icon class="tile-ai-symbol" name="sparkles" :size="20" />
                    <Icon
                      v-if="aiTileStatus(board).indicator"
                      class="tile-ai-indicator"
                      :class="{
                        'tile-ai-stale-clock':
                          aiTileStatus(board).state === 'stale',
                      }"
                      :name="aiTileStatus(board).indicator"
                      :size="12"
                    />
                  </span>
                  <span
                    v-if="board.anonymous"
                    class="tile-anonymous-flag"
                    role="img"
                    :aria-label="t('app.anonymity.label')"
                    :title="t('app.anonymity.label')"
                    ><Icon name="anonymous" :size="20"
                  /></span>
                  <span
                    v-if="board.board_type === 'protected'"
                    class="tile-password-flag"
                    role="img"
                    :aria-label="t('app.locked')"
                    :title="t('app.locked')"
                    ><Icon name="lock" :size="20" />
                  </span>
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
                  board.continuation?.canContinue ||
                  aiCanOpen(board)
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
                    board.role === 'owner' ||
                    board.continuation?.canContinue ||
                    aiCanOpen(board)
                  "
                  :board-id="board.id"
                  :data-board-actions="board.id"
                  :is-current="isCurrent"
                  :disabled="loading"
                  :continuation-eligible="
                    board.continuation?.canContinue && !board.isGuest
                  "
                  :has-other-actions="
                    board.role === 'owner' || aiCanOpen(board)
                  "
                >
                  <template #default="{ close, canContinue }">
                    <button
                      v-if="aiCanOpen(board)"
                      type="button"
                      role="menuitem"
                      @click="
                        close(true);
                        openAi(board);
                      "
                    >
                      <Icon name="sparkles" :size="16" />{{
                        t('app.aiSummary.title')
                      }}
                    </button>
                    <button
                      v-if="canContinue"
                      type="button"
                      role="menuitem"
                      @click="
                        close(true);
                        continuingBoard = board.id;
                      "
                    >
                      <Icon name="series-continue" :size="16" />{{
                        t('app.series.continue')
                      }}
                    </button>
                    <button
                      v-if="board.role === 'owner'"
                      type="button"
                      role="menuitem"
                      :disabled="actionId === board.id"
                      @click="
                        close(true);
                        renamingBoard = board;
                      "
                    >
                      <Icon name="edit" :size="16" />{{ t('app.rename') }}
                    </button>
                    <button
                      v-if="board.role === 'owner'"
                      type="button"
                      role="menuitem"
                      :disabled="
                        actionId === board.id ||
                        (board.phase === 'closed' && aiActive(board.aiSummary))
                      "
                      :title="
                        board.phase === 'closed' && aiActive(board.aiSummary)
                          ? t('app.aiSummary.freezeHint')
                          : undefined
                      "
                      @click="
                        close(true);
                        action(
                          board,
                          board.phase === 'closed' ? 'reopen' : 'close',
                        );
                      "
                    >
                      <Icon
                        :name="
                          board.phase === 'closed'
                            ? 'board-reopen'
                            : 'board-finish'
                        "
                        :size="16"
                      />
                      {{
                        board.phase === 'closed'
                          ? t('app.reopen')
                          : t('app.finish')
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
      </section>
    </template>
    <footer
      v-if="trashAvailable || boardPagination?.pages > 1"
      class="myboards-list-footer"
    >
      <button
        v-if="trashAvailable"
        type="button"
        class="text-button board-trash-entry"
        @click="openTrash"
      >
        <Icon name="delete" :size="16" />{{ t('app.trash.title') }}
      </button>
      <Pagination
        v-if="boardPagination?.pages > 1"
        v-model:target="pageTarget"
        class="myboards-pagination"
        :label="t('app.series.pagination')"
        :page="boardPagination.page"
        :pages="boardPagination.pages"
        :disabled="loading"
        @change="load('all', $event)"
        @jump="jumpToPage"
      />
    </footer>
    <BoardTrashDialog
      v-if="trashOpen && session.user?.type !== 'guest'"
      @close="closeTrash"
      @changed="trashChanged"
      @availability="trashAvailability"
    />
    <CreateBoard
      v-if="creating"
      :capacity="capacity.state"
      @refresh-capacity="refreshCapacity"
      @close="creating = false"
    />
    <RenameDialog
      v-if="renamingBoard"
      :key="renamingBoard.id"
      :entity="renamingBoard"
      @close="renamingBoard = null"
      @saved="finishRename"
      @denied="finishRename()"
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
      :capacity="capacity.state"
      @refresh-capacity="refreshCapacity"
      @close="continuingBoard = null"
      @changed="load()"
      @denied="
        continuingBoard = null;
        load();
      "
    />
    <AiSummaryDialog
      v-if="aiViewer && aiBoardCurrent"
      :key="aiBoardCurrent.id"
      :resource="aiViewer"
      :board-name="aiBoardCurrent.name"
      :role="aiBoardCurrent.role"
      :phase="aiBoardCurrent.phase"
      @close="closeAi"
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
.myboards-search-row > .myboards-sort {
  width: 100%;
}
.myboards-page .tile-top {
  container-type: inline-size;
}
.tile-top-row {
  gap: 6px;
}
.tile-badges {
  flex-wrap: nowrap;
  gap: var(--space-1);
}
.tile-badges > .phase-label {
  flex-shrink: 0;
  white-space: nowrap;
}
.board-tile-role {
  min-width: 0;
  gap: var(--space-1);
}
.tile-role-label {
  overflow: hidden;
  text-overflow: ellipsis;
}
.tile-status-icons {
  gap: 6px;
}
.tile-password-flag {
  display: inline-flex;
  align-items: center;
}
@container (max-width: 300px) {
  .tile-top-row:has(.tile-status-icons > :nth-child(2)) .tile-badges > span {
    padding-inline: 4px;
    font-size: 10px;
  }
  .tile-top-row:has(.tile-status-icons > :nth-child(2))
    .board-tile-role
    > :deep(svg) {
    display: none;
  }
  .tile-status-icons {
    gap: 4px;
  }
  .tile-anonymous-flag > :deep(svg),
  .tile-password-flag > :deep(svg) {
    width: 16px;
    height: 16px;
  }
}
@media (min-width: 761px) and (max-width: 1149px) {
  .myboards-search-row {
    grid-template-columns: minmax(0, 1.4fr) minmax(300px, 1fr);
  }
  .myboards-primary-filters {
    grid-column: 1;
    grid-row: 2;
  }
  .myboards-filters-trigger {
    justify-self: end;
  }
}
@media (min-width: 1150px) {
  .myboards-search-row {
    grid-template-columns:
      minmax(180px, 1.3fr) repeat(2, minmax(0, 0.8fr))
      minmax(300px, 1.2fr) auto;
  }
  .myboards-primary-filters {
    grid-column: span 2;
  }
}
@media (max-width: 760px) {
  .myboards-search-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .myboards-primary-filters,
  .myboards-filters-trigger {
    grid-column: auto;
    grid-row: auto;
  }
  .myboards-filters-trigger {
    justify-content: flex-start;
  }
  .myboards-filters-trigger > :deep(svg:last-child) {
    display: block;
    margin-left: auto;
  }
}
@media (max-width: 375px) {
  .myboards-sort :deep(.choice-label) {
    font-size: 0.8125rem;
  }
}
.tile-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: var(--space-1);
}
</style>
