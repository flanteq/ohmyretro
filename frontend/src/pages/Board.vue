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
import { useRoute, useRouter } from 'vue-router';
import { api, createBoardApiScope } from '../lib/api';
import {
  boardCommandApplied,
  boardCommandError,
  boardTime,
} from '../lib/board-command';
import TimerIndicator from '../components/TimerIndicator.vue';
import TimerSoundToggle from '../components/TimerSoundToggle.vue';
import {
  createTimerSound,
  getTimerSoundStorage,
  readTimerSoundPreference,
  writeTimerSoundPreference,
} from '../lib/timer-sound';
import { confirmAction, confirmation } from '../lib/confirmation';
import { usePresentationPanels } from '../lib/usePresentationPanels';
import PresentationPicker from '../components/PresentationPicker.vue';
import PresentationParticipation from '../components/PresentationParticipation.vue';
import BoardCelebration from '../components/BoardCelebration.vue';
import { useBoard } from '../lib/useBoard';
import { session, notify, report } from '../lib/session';
import { t } from '../lib/i18n';
import {
  claimCreatedBoard,
  showCreatedBoardCapacity,
} from '../lib/board-creation';
import {
  INPUT_LIMITS,
  validateText,
  isIntegerInRange,
} from '../lib/input-validation';
import { useCardDrag } from '../lib/useCardDrag';
import { actionItemRatio, actionItemCounts } from '../lib/action-items';
import { useCardMotion } from '../lib/useCardMotion';
import { columnColor } from '../../../src/columns/column-colors';
import ParticipantsPanel from '../components/ParticipantsPanel.vue';
import BoardPanelHeading from '../components/BoardPanelHeading.vue';
import PhaseControls from '../components/PhaseControls.vue';
import SortMenu from '../components/SortMenu.vue';
import BoardSearch from '../components/BoardSearch.vue';
import {
  resolveBoardSearchTarget,
  boardSearchScrollOffset,
} from '../lib/board-search';
import { sortCards } from '../lib/board-state';
import {
  effectiveSort,
  ideasHidden,
  votesHidden,
} from '../lib/board-visibility';
import VisibilityControls from '../components/VisibilityControls.vue';
import HintTooltip from '../components/HintTooltip.vue';
import Icon from '../components/Icon.vue';
import RetroCard from '../components/RetroCard.vue';
import ExportMenu from '../components/ExportMenu.vue';
import Dropdown from '../components/Dropdown.vue';
import ContinueRetro from '../components/ContinueRetro.vue';
import SeriesContinuationAction from '../components/SeriesContinuationAction.vue';
import SeriesHistoryDialog from '../components/SeriesHistoryDialog.vue';
import ActionItemsDialog from '../components/ActionItemsDialog.vue';
import { createBoardDeletion } from '../lib/board-delete';
import { createAiSummaryResource } from '../lib/ai-summary';
const router = useRouter();
const route = useRoute(),
  boardId = route.params.id.toLowerCase();
let createdBoard = claimCreatedBoard(boardId);
const board = useBoard(boardId);
const actionItemsDialog = ref(null),
  continuing = ref(false),
  historyOpen = ref(false);
board.openActionItems = (cardId) => actionItemsDialog.value?.openList(cardId);
board.createActionItem = (card) => actionItemsDialog.value?.create(card);
board.revealSource = async (card) => {
  const navigation = searchNavigation;
  const resetKey = searchResetKey.value;
  // Let Modal finish restoring focus before the shared navigator captures it.
  // A new board interaction or visibility change still cancels this handoff.
  await nextTick();
  await nextTick();
  if (
    !ready.value ||
    !searchAvailable.value ||
    navigation !== searchNavigation ||
    resetKey !== searchResetKey.value
  )
    return;
  const target = state.cards.find((item) => item.id === card.id);
  if (!target) return;
  await revealBoardCard({
    rootId: target.parent || target.id,
    targetId: target.id,
    resetKey,
  });
};
const draftActorId = session.user.id;
const mutate = createBoardApiScope(session.user.id, board.isCurrent);
const deleteBoard = createBoardDeletion({
  mutate,
  isCurrent: board.isCurrent,
  isGuest: () => session.user?.type === 'guest',
});
const deletingBoard = ref(false);
async function removeBoard() {
  if (deletingBoard.value) return;
  deletingBoard.value = true;
  try {
    const outcome = await deleteBoard(boardId);
    if (!outcome || !board.isCurrent()) return;
    if (boardCommandApplied(outcome)) router.replace('/myboards');
    else report(boardCommandError(outcome));
  } catch (error) {
    report(error);
  } finally {
    deletingBoard.value = false;
  }
}
onBeforeUnmount(() => mutate.dispose());
board.drag = useCardDrag(board);
const drag = board.drag;
const peopleOpen = ref(window.matchMedia('(min-width: 1101px)').matches);
const toolbarMedia = window.matchMedia('(max-width: 760px)');
const narrowMedia = window.matchMedia('(max-width: 360px)');
const mobileToolbar = ref(toolbarMedia.matches);
const soundInMenu = ref(narrowMedia.matches);
const actionsDropdown = ref(null);
function updateToolbarMedia() {
  const focused = document.activeElement;
  const trigger = actionsDropdown.value?.$el.querySelector('button');
  const menu = document.getElementById(trigger?.getAttribute('aria-controls'));
  const soundFocused =
    focused?.matches('.timer-sound-toggle') && !presentationActive.value;
  const menuFocused = menu?.contains(focused);
  const leavingMenu = mobileToolbar.value && !toolbarMedia.matches;
  const soundMoved = soundInMenu.value !== narrowMedia.matches;
  mobileToolbar.value = toolbarMedia.matches;
  soundInMenu.value = narrowMedia.matches;
  if (!soundMoved && !leavingMenu) return;
  actionsDropdown.value?.close(Boolean(menuFocused));
  if (soundFocused || (leavingMenu && (menuFocused || focused === trigger))) {
    nextTick(() => {
      const selector =
        soundFocused && !soundInMenu.value
          ? '.board-toolbar .timer-sound-toggle'
          : mobileToolbar.value
            ? '.board-mobile-actions > button'
            : '.board-copy-trigger';
      boardRoot.value?.querySelector(selector)?.focus({ preventScroll: true });
    });
  }
}
toolbarMedia.addEventListener('change', updateToolbarMedia);
narrowMedia.addEventListener('change', updateToolbarMedia);
onBeforeUnmount(() => {
  toolbarMedia.removeEventListener('change', updateToolbarMedia);
  narrowMedia.removeEventListener('change', updateToolbarMedia);
});
function leaveSidebar(element) {
  // Closing controls must leave the keyboard focus on their toolbar trigger.
  if (element.contains(document.activeElement))
    document
      .querySelector(`[aria-controls="${element.dataset.panel}"]`)
      ?.focus({ preventScroll: true });
  element.inert = true;
  element.setAttribute('aria-hidden', 'true');
}
function enterSidebar(element) {
  element.inert = false;
  element.removeAttribute('aria-hidden');
}
const columnsViewport = ref(null);
const {
  state,
  status,
  ready,
  busy,
  failure,
  readFailure,
  myRole,
  usedLikes,
  can,
  command,
} = board;
const ai = createAiSummaryResource({
  boardId,
  isCurrent: () => board.isCurrent() && ready.value,
  role: () => myRole.value,
});
watch(
  [ready, myRole, () => state.board.phase],
  () => {
    ai.authorityChanged();
    if (ready.value && session.config?.features?.aiSummary) ai.start();
  },
  { immediate: true },
);
onBeforeUnmount(() => ai.dispose());
const connectionFailure = computed(() => readFailure.value || failure.value);
const exportIsCurrent = () =>
  board.isCurrent() && ready.value && state.board.phase === 'closed';
const exportEnabled = computed(
  () => ready.value && state.board.phase === 'closed',
);
watch([ready, failure], ([connected, error]) => {
  if (connected) createdBoard = null;
  if (board.isCurrent() && showCreatedBoardCapacity(createdBoard, error)) {
    createdBoard = null;
    router.replace('/myboards');
  }
});
const connectionFailureText = computed(() => {
  const error = connectionFailure.value;
  if (!error)
    return t(
      status.value === 'offline' ? 'app.serverOffline' : 'app.serverConnecting',
    );
  if (error.message === 'BOARD_CAPACITY')
    return t(
      error.capacityScope === 'concurrent-boards'
        ? 'errors.BOARD_CONCURRENT_CAPACITY'
        : 'errors.BOARD_CAPACITY',
    );
  return ['PROTOCOL_MISMATCH', 'RATE_LIMITED'].includes(error.message)
    ? t(`errors.${error.message}`)
    : t('app.unavailable');
});
const loading = ref(true),
  loadFailed = ref(false),
  needsAccess = ref(false),
  password = ref(''),
  joining = ref(false);
const boardName = ref(''),
  minutes = ref(10),
  limit = ref(10),
  controls = ref(false),
  now = ref(boardTime());
const timerSoundStorage = getTimerSoundStorage();
const timerSoundEnabled = ref(
  readTimerSoundPreference(timerSoundStorage, draftActorId),
);
const AudioContextClass = window.AudioContext || window.webkitAudioContext;
const timerSound = createTimerSound({
  getNow: boardTime,
  createContext: AudioContextClass ? () => new AudioContextClass() : null,
  onState: (value) => (timerSoundState.value = value),
});
const timerSoundState = ref(timerSound.state());
const timerSoundVisible = ref(document.visibilityState === 'visible');
function updateTimerSoundVisibility() {
  timerSoundVisible.value = document.visibilityState === 'visible';
}
function unlockTimerSound(event) {
  if (event.target?.closest?.('.timer-sound-toggle')) return;
  if (
    event.type === 'keydown' &&
    (event.repeat || ['Escape', 'Tab'].includes(event.key))
  )
    return;
  timerSound.unlock(event);
}
function toggleTimerSound(event) {
  timerSoundEnabled.value = !timerSoundEnabled.value;
  writeTimerSoundPreference(
    timerSoundStorage,
    draftActorId,
    timerSoundEnabled.value,
  );
  if (timerSoundEnabled.value) timerSound.unlock(event);
}
watch(
  [
    () => state.board.timers,
    () => state.board.phase,
    ready,
    timerSoundEnabled,
    timerSoundVisible,
  ],
  () =>
    timerSound.update({
      timer: state.board.timers,
      phase: state.board.phase,
      connected: ready.value,
      enabled: timerSoundEnabled.value,
      visible: timerSoundVisible.value,
    }),
  { immediate: true, deep: true, flush: 'sync' },
);
onMounted(() => {
  document.addEventListener('visibilitychange', updateTimerSoundVisibility);
  document.addEventListener('click', unlockTimerSound);
  document.addEventListener('keydown', unlockTimerSound);
});
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', updateTimerSoundVisibility);
  document.removeEventListener('click', unlockTimerSound);
  document.removeEventListener('keydown', unlockTimerSound);
  timerSound.dispose();
});
function changeTimerAutoTransition(event) {
  const enabled = event.target.checked;
  event.target.checked = state.board.timer_auto_transition !== false;
  if (
    !ready.value ||
    busy.value ||
    !can('board:manage') ||
    state.board.phase === 'closed'
  )
    return;
  command('timer:auto-transition:set', { enabled });
}
const blindHintId = useId();
const blindBadgeHintId = useId();
const blindHint = computed(() =>
  [
    ideasHidden(state.board) ? t('app.visibility.ideasStatus') : '',
    votesHidden(state.board) ? t('app.visibility.votesStatus') : '',
  ]
    .filter(Boolean)
    .join(' · '),
);
const blindBadgeHint = computed(() =>
  state.board.phase === 'created'
    ? blindHint.value
    : state.board.phase === 'brainstorm' && state.board.hide_ideas
      ? t('app.visibility.ideasHint')
      : state.board.phase === 'voting' && state.board.hide_votes
        ? t('app.visibility.votesHint')
        : '',
);
const blindBadge = ref(null),
  blindTooltip = ref(null),
  blindTooltipOpen = ref(false),
  blindTooltipPosition = ref({});
function placeBlindTooltip() {
  if (!blindBadge.value || !blindTooltip.value) return;
  const box = blindBadge.value.getBoundingClientRect();
  const width = Math.min(280, window.innerWidth - 16);
  const height = blindTooltip.value.offsetHeight;
  blindTooltipPosition.value = {
    left: `${Math.max(8, Math.min(box.left, window.innerWidth - width - 8))}px`,
    top: `${Math.max(8, box.bottom + height + 14 <= window.innerHeight ? box.bottom + 6 : box.top - height - 6)}px`,
  };
}
async function showBlindTooltip() {
  blindTooltipOpen.value = true;
  await nextTick();
  placeBlindTooltip();
}
function leaveBlindTooltip() {
  if (!blindBadge.value?.matches(':focus-visible'))
    blindTooltipOpen.value = false;
}
function blurBlindTooltip() {
  if (!blindBadge.value?.matches(':hover')) blindTooltipOpen.value = false;
}
watch(blindBadgeHint, async () => {
  if (!blindBadgeHint.value) blindTooltipOpen.value = false;
  if (blindTooltipOpen.value) {
    await nextTick();
    placeBlindTooltip();
  }
});
watch(blindTooltipOpen, (open) => {
  window.removeEventListener('resize', placeBlindTooltip);
  document.removeEventListener('scroll', placeBlindTooltip, true);
  if (open) {
    window.addEventListener('resize', placeBlindTooltip);
    document.addEventListener('scroll', placeBlindTooltip, true);
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', placeBlindTooltip);
  document.removeEventListener('scroll', placeBlindTooltip, true);
});
const sort = ref(localStorage.getItem('retro-sort') || 'time');
watch(sort, (value) => localStorage.setItem('retro-sort', value));
watch(
  () => state.board.max_likes,
  (value) => {
    limit.value = value || 0;
  },
);
watch(
  () => [state.board.phase, state.board.timers?.duration_minutes],
  ([, duration]) => {
    if (duration > 0) minutes.value = duration;
  },
  { immediate: true },
);
const drafts = reactive({});
const draftKey = (id) => `retro-card:${draftActorId}:${boardId}:${id}`;
watch(
  () => state.columns,
  (columns) => {
    columns.forEach((column) => {
      if (!(column.id in drafts))
        drafts[column.id] = localStorage.getItem(draftKey(column.id)) || '';
    });
  },
);
watch(
  drafts,
  (values) =>
    Object.entries(values).forEach(([id, text]) =>
      text
        ? localStorage.setItem(draftKey(id), text)
        : localStorage.removeItem(draftKey(id)),
    ),
  { deep: true },
);
const roots = (columnId) =>
  sortCards(
    state.cards.filter((card) => card.column === columnId && !card.parent),
    effectiveSort(sort.value, state.board),
  );
const presentationPanels = usePresentationPanels();
const presentationBody = presentationPanels.body;
const presentationSort = ref(sort.value);
const effectivePeopleOpen = computed(() =>
  presentationActive.value ? presentationPanels.people.value : peopleOpen.value,
);
let allowedConfirmation = null;
const boardRoot = ref(null),
  presentationHeading = ref(null),
  presentationControls = ref(null),
  presentationStageBounds = ref(null);
const presentationActive = computed(() =>
  Boolean(state.presentation?.sessionId),
);
async function enterBoardOverlay(id) {
  const otherPanel = id === 'board-participants' ? controls : peopleOpen;
  otherPanel.value = false;
  await nextTick();
  const panel = boardRoot.value?.querySelector(`#${id}`);
  if (
    panel?.getClientRects().length &&
    !presentationActive.value &&
    !panel.contains(document.activeElement) &&
    !document.querySelector('dialog[open]')
  )
    panel.querySelector('h2')?.focus();
}
function toggleBoardPanel(event) {
  const id = event.currentTarget.getAttribute('aria-controls');
  const panel = id === 'board-participants' ? peopleOpen : controls;
  panel.value = !panel.value;
  if (panel.value && presentationPanels.narrow.value) enterBoardOverlay(id);
}
watch(presentationPanels.narrow, (narrow) => {
  if (!narrow || presentationActive.value) return;
  const participants =
    peopleOpen.value && boardRoot.value?.querySelector('#board-participants');
  const management =
    controls.value && boardRoot.value?.querySelector('#board-controls');
  const panel =
    participants && participants.contains(document.activeElement)
      ? participants
      : management || participants;
  if (panel) enterBoardOverlay(panel.id);
});
function overlayKeyboard(event, close) {
  if (
    presentationActive.value ||
    !presentationPanels.narrow.value ||
    event.defaultPrevented
  )
    return;
  if (event.key === 'Escape') {
    event.preventDefault();
    close();
    return;
  }
  if (event.key !== 'Tab') return;
  const panel = event.currentTarget;
  const stops = [
    ...panel.querySelectorAll('button, input, a[href], [tabindex]'),
  ].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.matches(':disabled') &&
      element.getClientRects().length,
  );
  const first = stops[0],
    last = stops.at(-1);
  if (
    event.shiftKey
      ? event.target === first || event.target === panel.querySelector('h2')
      : event.target === last
  ) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}
function closePeoplePanel() {
  if (presentationActive.value)
    return presentationPanels.setPeople(false, true);
  peopleOpen.value = false;
  boardRoot.value
    ?.querySelector('.participants-toggle')
    ?.focus({ preventScroll: true });
}
function closeControlsPanel() {
  if (presentationActive.value) return presentationPanels.setRight(null, true);
  controls.value = false;
  boardRoot.value
    ?.querySelector('.controls-toggle')
    ?.focus({ preventScroll: true });
}
const searchAvailable = computed(
  () =>
    board.isCurrent() &&
    status.value !== 'paused' &&
    !presentationActive.value &&
    route.params.id.toLowerCase() === boardId,
);
const searchResetKey = computed(() =>
  JSON.stringify([
    boardId,
    route.params.id,
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
    state.board.phase,
    state.board.hide_ideas,
    state.board.hide_votes,
    board.visibilityEpoch.value,
    presentationActive.value,
  ]),
);
const searchSelection = ref(null);
let searchNavigation = 0;
const searchCards = () => [
  ...(columnsViewport.value?.querySelectorAll('[data-card-id]') || []),
];
function clearSearchSelection() {
  ++searchNavigation;
  searchSelection.value = null;
  // No fading retained text, including when visibility changes before rendering.
  boardRoot.value?.classList.remove('has-search-selection');
  for (const card of searchCards())
    card.classList.remove(
      'is-search-target',
      'is-search-ancestor',
      'is-search-dimmed',
    );
}
function applySearchSelection() {
  const selection = searchSelection.value;
  if (!selection) return;
  const cards = searchCards();
  const target = cards.find(
    (card) => card.dataset.cardId === selection.targetId,
  );
  if (!target || !resolveBoardSearchTarget(state, selection)) {
    clearSearchSelection();
    return;
  }
  for (const card of cards) {
    const ancestor = card !== target && card.contains(target);
    const parent = card.parentElement?.closest('.retro-card');
    // Dim one level only: unrelated roots, or siblings of a selected child.
    const dimmed =
      !ancestor &&
      card !== target &&
      !target.contains(card) &&
      (!parent || parent.contains(target));
    card.classList.toggle('is-search-target', card === target);
    card.classList.toggle('is-search-ancestor', ancestor);
    card.classList.toggle('is-search-dimmed', dimmed);
  }
}
watch(
  () => [searchResetKey.value, searchAvailable.value, ready.value],
  clearSearchSelection,
  { flush: 'sync' },
);
watch(
  () => state.cards.map((card) => [card.id, card.parent, card.column]),
  () => {
    if (
      searchSelection.value &&
      !resolveBoardSearchTarget(state, searchSelection.value)
    )
      clearSearchSelection();
  },
  { flush: 'sync' },
);
watch(
  () => state.cards.map((card) => [card.id, card.parent, card.column]),
  applySearchSelection,
  { flush: 'post' },
);
onMounted(() => {
  document.addEventListener('pointerdown', clearSearchSelection, true);
  document.addEventListener('click', clearSearchSelection, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', clearSearchSelection, true);
  document.removeEventListener('click', clearSearchSelection, true);
  clearSearchSelection();
});
function scrollToSearchCard(element) {
  const list = element.closest('.column-cards');
  const columns = columnsViewport.value;
  if (!list || !columns) return;
  const bounds = element.getBoundingClientRect();
  const listBounds = list.getBoundingClientRect();
  const columnBounds = columns.getBoundingClientRect();
  const viewport = window.visualViewport;
  const viewportTop = viewport?.offsetTop || 0;
  const viewportLeft = viewport?.offsetLeft || 0;
  const listTop = listBounds.top + list.clientTop;
  const columnLeft = columnBounds.left + columns.clientLeft;
  const layers = element.classList.contains('is-card-stack') ? 8 : 0;
  const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth';
  list.scrollBy({
    top: boardSearchScrollOffset(
      bounds.top - 6,
      bounds.bottom + layers + 6,
      Math.max(listTop, viewportTop),
      Math.min(
        listTop + list.clientHeight,
        columnBounds.bottom,
        viewportTop + (viewport?.height || window.innerHeight),
      ),
    ),
    behavior,
  });
  columns.scrollBy({
    left: boardSearchScrollOffset(
      bounds.left - 6,
      bounds.right + 6,
      Math.max(columnLeft, viewportLeft),
      Math.min(
        columnLeft + columns.clientWidth,
        viewportLeft + (viewport?.width || window.innerWidth),
      ),
    ),
    behavior,
  });
}
async function revealBoardCard(result) {
  const navigation = ++searchNavigation;
  const initialFocus = document.activeElement;
  const current = () =>
    ready.value &&
    searchAvailable.value &&
    navigation === searchNavigation &&
    result.resetKey === searchResetKey.value &&
    document.activeElement === initialFocus;
  if (!current()) return;
  const resolved = resolveBoardSearchTarget(state, result);
  if (!resolved) return;
  if (resolved.root.id !== resolved.target.id) {
    const view = cardViews.get(resolved.root.id);
    if (!view) return;
    view.restore({ ...view.capture(), expanded: true });
  }
  await nextTick();
  if (resolved.root.id !== resolved.target.id) {
    const rootElement = [
      ...(boardRoot.value?.querySelectorAll('[data-card-id]') || []),
    ].find((node) => node.dataset.cardId === result.rootId);
    const expansion = rootElement?.querySelector(
      ':scope > .card-face > .card-children',
    );
    // Vue starts enter transitions across two animation frames. Immediately
    // after nextTick(), getAnimations() can still be empty and the grid at 0fr.
    // Wait for Vue's actual enter completion, including its no-motion path.
    while (
      current() &&
      expansion?.isConnected &&
      expansion.classList.contains('card-group-enter-active')
    ) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }
  if (!current() || !resolveBoardSearchTarget(state, result)) return;
  const element = [
    ...(boardRoot.value?.querySelectorAll('[data-card-id]') || []),
  ].find((node) => node.dataset.cardId === result.targetId);
  if (!element) return;
  searchSelection.value = { rootId: result.rootId, targetId: result.targetId };
  applySearchSelection();
  element.focus({ preventScroll: true });
  scrollToSearchCard(element);
}
watch(presentationActive, () => {
  blindTooltipOpen.value = false;
});
const presentationCard = computed(() =>
  state.cards.find(
    (card) => card.id === state.presentation?.targetCardId && !card.parent,
  ),
);
const presentationColumn = computed(() =>
  state.columns.find((column) => column.id === presentationCard.value?.column),
);
const presentationHeadingText = computed(() => {
  const heading = t('app.presentation.heading');
  const columnName = presentationColumn.value?.name;
  return columnName ? `${heading} · ${columnName}` : heading;
});
const timerMinutesValid = computed(() =>
  isIntegerInRange(minutes.value, 1, INPUT_LIMITS.timerMinutes),
);
const timerMinutesInvalid = computed(
  () => minutes.value !== '' && !timerMinutesValid.value,
);
// Measure the actual stage, including reserved sidebar space. Particle frames
// only animate transform/opacity; geometry is refreshed on layout or page scroll.
watch(
  [columnsViewport, presentationControls, presentationActive],
  ([stage, controls, active], _, onCleanup) => {
    if (!stage || !controls || !active) {
      presentationStageBounds.value = null;
      return;
    }
    let frame = null;
    const measure = () => {
      frame = null;
      const bounds = stage.getBoundingClientRect();
      const toolbar = controls.getBoundingClientRect();
      presentationStageBounds.value = {
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
        headingLeft: bounds.left - toolbar.left,
      };
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(stage);
    observer.observe(controls);
    const stopLayoutWatch = watch(
      () => [
        presentationPanels.people.value,
        presentationPanels.reserved.value,
      ],
      schedule,
      { flush: 'post' },
    );
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule);
    measure();
    onCleanup(() => {
      observer.disconnect();
      stopLayoutWatch();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule);
      if (frame !== null) cancelAnimationFrame(frame);
    });
  },
  { flush: 'post' },
);
let savedView = null,
  viewIntent = 0,
  dialogObserver = null;
const cardViews = new Map();
board.registerCardView = (id, handler) => {
  cardViews.set(id, handler);
  const previous = savedView?.cards?.get(id);
  if (previous && state.cards.some((card) => card.id === id))
    handler.restore(previous);
  return () => {
    if (cardViews.get(id) === handler) cardViews.delete(id);
  };
};
const suspendedDialogs = [];
function suspendDialogs() {
  let changed = false;
  for (const dialog of document.querySelectorAll('dialog[open]')) {
    if (
      allowedConfirmation &&
      confirmation.value === allowedConfirmation &&
      dialog.classList.contains('confirmation-dialog')
    )
      continue;
    changed = true;
    if (!suspendedDialogs.includes(dialog)) suspendedDialogs.push(dialog);
    dialog.close();
  }
  return changed;
}
function stopDialogObserver() {
  dialogObserver?.disconnect();
  dialogObserver = null;
}
watch(
  () => state.presentation?.sessionId,
  async (id) => {
    const intent = ++viewIntent;
    if (id) {
      if (!savedView) {
        savedView = {
          cards: new Map(
            [...cardViews].map(([id, handler]) => [id, handler.capture()]),
          ),
          focus: document.activeElement,
          windowX: scrollX,
          windowY: scrollY,
          x: columnsViewport.value?.scrollLeft || 0,
          y: columnsViewport.value?.scrollTop || 0,
          columns: [
            ...(boardRoot.value?.querySelectorAll('.retro-column') || []),
          ].map((column) => ({
            id: column.dataset.columnId,
            y: column.querySelector('.column-cards')?.scrollTop || 0,
          })),
        };
      }
      presentationSort.value = sort.value;
      presentationPanels.reset(board.canPresent.value);
      drag.clear();
      suspendDialogs();
      if (!dialogObserver) {
        dialogObserver = new MutationObserver(() => {
          if (!presentationActive.value) return;
          const hadDialog = suspendDialogs();
          if (hadDialog)
            presentationHeading.value?.focus({ preventScroll: true });
        });
        dialogObserver.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['open'],
        });
      }
      await nextTick();
      if (intent !== viewIntent || !board.isCurrent()) return;
      if (columnsViewport.value) columnsViewport.value.scrollTop = 0;
      presentationHeading.value?.focus({ preventScroll: true });
      return;
    }
    presentationPanels.stop();
    stopDialogObserver();
    await nextTick();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    if (intent !== viewIntent || presentationActive.value || !savedView) return;
    if (
      !board.isCurrent() ||
      status.value === 'paused' ||
      state.board.id !== boardId
    ) {
      savedView = null;
      suspendedDialogs.length = 0;
      return;
    }
    const view = savedView;
    const existing = new Set(state.cards.map((card) => card.id));
    for (const [id, values] of view.cards)
      if (existing.has(id)) cardViews.get(id)?.restore(values);
    await nextTick();
    if (intent !== viewIntent || presentationActive.value || !board.isCurrent())
      return;
    savedView = null;
    if (columnsViewport.value) {
      columnsViewport.value.scrollLeft = view.x;
      columnsViewport.value.scrollTop = view.y;
    }
    for (const entry of view.columns) {
      const list = boardRoot.value?.querySelector(
        `[data-column-id="${entry.id}"] > .column-cards`,
      );
      if (list) list.scrollTop = entry.y;
    }
    window.scrollTo(view.windowX, view.windowY);
    for (const dialog of suspendedDialogs.splice(0))
      if (dialog.isConnected && !dialog.open) dialog.showModal();
    if (
      view.focus?.isConnected &&
      view.focus.getClientRects().length &&
      !view.focus.disabled
    )
      view.focus.focus({ preventScroll: true });
    else
      boardRoot.value
        ?.querySelector('.board-heading h1')
        ?.focus({ preventScroll: true });
  },
  { flush: 'pre' },
);
watch(
  () => state.presentation?.targetGeneration,
  async (generation, previous) => {
    if (!presentationActive.value || generation === previous) return;
    const focused = document.activeElement;
    await nextTick();
    if (
      presentationPanels.narrow.value &&
      presentationPanels.active.value === 'cards'
    )
      presentationPanels.setRight(null, true);
    if (focused?.closest?.('.retro-card') && !focused.getClientRects().length)
      presentationHeading.value?.focus({ preventScroll: true });
  },
);
watch(board.canPresent, (allowed) => {
  if (presentationActive.value && !allowed)
    presentationPanels.setRight(null, true);
});
// Readiness can change without a new role. Only a concrete role promotion
// creates an intent; a pending promotion is scoped to this continuous show.
let promotionSession = null,
  lastPresentationRole = null,
  pendingPromotion = null;
watch(
  () => [
    state.presentation?.sessionId,
    myRole.value,
    board.canPresent.value,
    board.isCurrent(),
  ],
  ([sessionId, role, allowed, current]) => {
    if (!current || sessionId !== promotionSession) {
      promotionSession = current ? sessionId : null;
      lastPresentationRole = current ? role : null;
      pendingPromotion = null;
      return;
    }
    if (!sessionId) return;
    if (role && role !== lastPresentationRole) {
      const promoted =
        ['participant', 'readonly'].includes(lastPresentationRole) &&
        ['moderator', 'owner'].includes(role);
      lastPresentationRole = role;
      if (promoted) pendingPromotion = sessionId;
      else if (!['moderator', 'owner'].includes(role)) pendingPromotion = null;
    }
    if (pendingPromotion === sessionId && allowed) {
      pendingPromotion = null;
      presentationPanels.setRight('cards');
    }
  },
);
function presentationOutside(event) {
  if (
    !presentationActive.value ||
    !presentationPanels.narrow.value ||
    event.target.closest(
      '[data-presentation-panel], .board-sidebar, .board-right-slot, .dropdown-menu, .sort-menu',
    )
  )
    return;
  presentationPanels.close();
}
onMounted(() => document.addEventListener('pointerdown', presentationOutside));
onBeforeUnmount(() =>
  document.removeEventListener('pointerdown', presentationOutside),
);
watch(boardRoot, async (element) => {
  if (!element || !presentationActive.value) return;
  await nextTick();
  if (board.isCurrent() && presentationActive.value)
    presentationHeading.value?.focus({ preventScroll: true });
});
watch(
  () => [board.isCurrent(), status.value],
  ([valid, connection]) => {
    if (valid && connection !== 'paused') return;
    ++viewIntent;
    stopDialogObserver();
    savedView = null;
    cardViews.clear();
    suspendedDialogs.length = 0;
  },
);
onBeforeUnmount(() => {
  ++viewIntent;
  stopDialogObserver();
  suspendedDialogs.length = 0;
  savedView = null;
  cardViews.clear();
});
useCardMotion(
  columnsViewport,
  () =>
    state.columns.map((column) => [
      column.id,
      roots(column.id).map((card) => card.id),
    ]),
  () => drag.state.cardId || presentationActive.value,
  () => board.visibilityEpoch.value,
);
watch(
  board.visibilityEpoch,
  () => {
    drag.clear();
    savedView = null;
    for (const id of cardViews.keys())
      if (!state.cards.some((card) => card.id === id)) cardViews.delete(id);
  },
  { flush: 'sync' },
);
watch(
  () => state.cards,
  async () => {
    const input = document.activeElement;
    const edit = board.activeEdit.value;
    if (
      !edit ||
      input?.tagName !== 'TEXTAREA' ||
      input.closest('[data-card-id]')?.dataset.cardId !== edit.cardId
    )
      return;
    const selection = [
      input.selectionStart,
      input.selectionEnd,
      input.selectionDirection,
    ];
    await nextTick();
    if (
      board.activeEdit.value?.editId !== edit.editId ||
      input.isConnected ||
      (document.activeElement !== document.body &&
        document.activeElement?.isConnected)
    )
      return;
    const replacement = [...document.querySelectorAll('[data-card-id]')]
      .find((element) => element.dataset.cardId === edit.cardId)
      ?.querySelector('.card-edit-form textarea');
    replacement?.focus({ preventScroll: true });
    replacement?.setSelectionRange(...selection);
  },
  { flush: 'pre' },
);
watch(
  () => state.board.timers,
  () => {
    now.value = boardTime();
  },
  { flush: 'sync' },
);
let clock;
onMounted(async () => {
  await load();
  if (!board.isCurrent()) return;
  clock = setInterval(() => {
    now.value = boardTime();
  }, 1000);
});
onBeforeUnmount(() => clearInterval(clock));
async function load() {
  loading.value = true;
  loadFailed.value = false;
  try {
    const result = await api(`/api/boards/${boardId}/view`);
    if (!board.isCurrent()) return;
    if (!board.bootstrap(result)) return;
    boardName.value = result.board.name;
    needsAccess.value = result.needsAccess;
    document.title = `${boardName.value} · OhMyRetro`;
    if (!result.needsAccess) board.connect();
  } catch (error) {
    if (!board.isCurrent()) return;
    loadFailed.value = true;
    report(error);
    if ([403, 404].includes(error.status)) router.replace('/myboards');
  } finally {
    loading.value = false;
  }
}
async function join() {
  joining.value = true;
  try {
    const outcome = await mutate('/api/boards/auth', {
      boardId,
      operation: 'board:auth',
      method: 'POST',
      body: { boardId, password: password.value },
      lifecycleGeneration: board.lifecycleGeneration,
    });
    if (!boardCommandApplied(outcome)) {
      if (outcome.status !== 'cancelled') report(boardCommandError(outcome));
      return;
    }
    password.value = '';
    if (outcome.result?.resourceGone || outcome.resourceGone) {
      router.replace('/myboards');
      return;
    }
    await load();
  } catch (error) {
    report(error);
  } finally {
    joining.value = false;
  }
}
async function addCard(columnId) {
  const submitted = drafts[columnId];
  const invalid = validateText(submitted, {
    field: 'text',
    max: INPUT_LIMITS.cardText,
    emptyCode: 'CARD_EMPTY_TEXT',
    longCode: 'CARD_TEXT_TOO_LONG',
  });
  if (invalid) {
    report(invalid);
    return;
  }
  const text = submitted.trim();
  if (
    text &&
    boardCommandApplied(await command('card:create', { columnId, text })) &&
    drafts[columnId] === submitted
  )
    drafts[columnId] = '';
}
async function copy() {
  try {
    await navigator.clipboard.writeText(location.href);
    notify(t('app.copied'));
  } catch {
    notify(t('app.copiedFail'), true);
  }
}
async function changeClosed() {
  const generation = board.lifecycleGeneration;
  const reopen = state.board.phase === 'closed';
  const action = reopen ? 'board:state:reopen' : 'board:state:close';
  if (!can(action)) return;
  if (reopen && ai.state.data?.capabilities.reopenBlocked) return;
  const initiatedDuringPresentation = presentationActive.value;
  const pending = confirmAction(t(reopen ? 'app.reopen' : 'app.confirmClose'), {
    confirmLabel: t(reopen ? 'app.reopen' : 'app.finishRetro'),
  });
  const ownIntent = confirmation.value;
  if (initiatedDuringPresentation) allowedConfirmation = ownIntent;
  let accepted;
  try {
    accepted = await pending;
  } finally {
    if (allowedConfirmation === ownIntent) allowedConfirmation = null;
  }
  if (
    !accepted ||
    !board.isCurrent() ||
    !can(action) ||
    (reopen && ai.state.data?.capabilities.reopenBlocked)
  )
    return;
  await board.runExclusive(() =>
    mutate(`/api/boards/${boardId}/${reopen ? 'reopen' : 'close'}`, {
      boardId,
      operation: reopen ? 'board:reopen' : 'board:close',
      lifecycleGeneration: generation,
      method: 'POST',
    }),
  );
}
</script>
<template>
  <div v-if="loading" class="loading-state" role="status">
    {{ t('app.loading') }}
  </div>
  <div v-else-if="loadFailed" class="empty-state">
    <h1>{{ t('app.unavailable') }}</h1>
    <button class="button secondary" @click="load">{{ t('app.retry') }}</button>
  </div>
  <div v-else-if="needsAccess" class="access-page">
    <section class="panel access-panel">
      <Icon name="lock" :size="32" /><span class="eyebrow">{{
        t('app.locked')
      }}</span>
      <h1>{{ boardName }}</h1>
      <p class="muted">{{ t('ui.hints.boardPassword1') }}</p>
      <form class="form-stack" @submit.prevent="join">
        <label
          >{{ t('app.password')
          }}<input
            v-model="password"
            type="password"
            autocomplete="current-password"
            required
            autofocus /></label
        ><button class="button primary" :disabled="joining">
          {{ joining ? t('app.joining') : t('ui.buttons.joinBoard')
          }}<Icon name="next" />
        </button>
      </form>
    </section>
  </div>
  <div
    v-else
    ref="boardRoot"
    class="board-page"
    :class="{
      'is-presenting': presentationActive,
      'has-search-selection': Boolean(searchSelection),
      'is-comment-pending':
        presentationActive &&
        ready &&
        !readFailure &&
        board.canPresent.value &&
        board.commentOnlyBusy.value,
    }"
    :data-connection="status"
    @keydown="presentationActive && presentationPanels.escape($event)"
  >
    <div class="board-heading">
      <div class="board-heading-title">
        <RouterLink
          to="/myboards"
          class="icon-button"
          :aria-label="t('app.back')"
          ><Icon name="back"
        /></RouterLink>
        <div class="board-title-line">
          <h1 tabindex="-1">
            <button
              type="button"
              class="board-name-cue"
              @click="board.countTitleClick"
            >
              {{ state.board.name || boardName }}
            </button>
          </h1>
          <span v-if="state.board.anonymous" class="phase-label">{{
            t('app.anonymity.label')
          }}</span>
          <span v-if="status !== 'paused'" class="phase-status-group">
            <span class="phase-label">{{
              state.board.phase
                ? t(`ui.phase.${state.board.phase}`)
                : t('app.loading')
            }}</span>
            <span class="blind-badge-slot">
              <span
                v-if="blindBadgeHint"
                ref="blindBadge"
                class="blind-phase-badge"
                tabindex="0"
                :aria-describedby="blindBadgeHintId"
                @pointerenter="showBlindTooltip"
                @pointerleave="leaveBlindTooltip"
                @focus="
                  $event.target.matches(':focus-visible') && showBlindTooltip()
                "
                @blur="blurBlindTooltip"
                @keydown.esc="blindTooltipOpen = false"
              >
                <Icon name="eye-off" :size="12" /><span>{{
                  t('app.visibility.creation')
                }}</span>
              </span>
            </span>
          </span>
          <Teleport to="body">
            <span
              v-if="blindBadgeHint"
              :id="blindBadgeHintId"
              ref="blindTooltip"
              class="blind-badge-tooltip"
              role="tooltip"
              :hidden="!blindTooltipOpen"
              :style="blindTooltipPosition"
              >{{ blindBadgeHint }}</span
            >
          </Teleport>
          <span
            :id="blindHintId"
            class="visually-hidden"
            role="status"
            aria-live="polite"
            >{{ blindHint }}</span
          >
        </div>
      </div>
    </div>
    <BoardCelebration :cue="board.cue.value" />
    <div v-if="presentationActive" class="presentation-toolbar">
      <div
        ref="presentationControls"
        class="board-toolbar presentation-controls"
      >
        <h2
          id="presentation-heading"
          ref="presentationHeading"
          class="presentation-title"
          tabindex="-1"
          :style="
            presentationStageBounds
              ? {
                  left: `${
                    presentationPanels.narrow.value
                      ? presentationStageBounds.left
                      : presentationStageBounds.headingLeft
                  }px`,
                  width: `${presentationStageBounds.width}px`,
                  top: presentationPanels.narrow.value
                    ? `${presentationStageBounds.top + 6}px`
                    : undefined,
                  visibility: 'visible',
                }
              : { visibility: 'hidden' }
          "
        >
          <span
            class="presentation-title-text"
            :title="presentationColumn?.name"
          >
            {{ presentationHeadingText }}
          </span>
        </h2>
        <button
          type="button"
          class="button secondary presentation-people-trigger"
          :class="{ active: presentationPanels.people.value }"
          data-presentation-panel="people"
          :aria-label="`${t('app.people')}: ${state.users.length}`"
          :title="t('app.people')"
          :aria-expanded="presentationPanels.people.value"
          aria-controls="board-participants"
          @click="
            presentationPanels.setPeople(!presentationPanels.people.value)
          "
        >
          <Icon name="users" :size="16" /><span
            class="presentation-control-label"
            >{{ t('app.people') }}</span
          ><span class="count">{{ state.users.length }}</span>
        </button>
        <TimerIndicator
          :timer="state.board.timers"
          :now="now"
          :sound-enabled="timerSoundEnabled"
          :sound-state="timerSoundState"
          class="presentation-phase-timer"
          @toggle-sound="toggleTimerSound"
        />
        <div class="board-toolbar-actions">
          <button
            v-if="board.canPresent.value"
            type="button"
            class="button secondary presentation-cards-trigger"
            :class="{ active: presentationPanels.active.value === 'cards' }"
            data-presentation-panel="cards"
            :aria-label="t('app.presentation.cards')"
            :title="t('app.presentation.cards')"
            :aria-expanded="presentationPanels.active.value === 'cards'"
            aria-controls="presentation-cards"
            @click="presentationPanels.toggle('cards')"
          >
            <Icon name="presentation" :size="16" /><span
              class="presentation-control-label"
              >{{ t('app.presentation.cards') }}</span
            >
          </button>
          <button
            v-if="can('board:manage')"
            type="button"
            class="button secondary presentation-settings-trigger"
            :class="{ active: presentationPanels.active.value === 'controls' }"
            data-presentation-panel="controls"
            :aria-label="t('app.settings')"
            :title="t('app.settings')"
            :aria-expanded="presentationPanels.active.value === 'controls'"
            aria-controls="board-controls"
            @click="presentationPanels.toggle('controls')"
          >
            <Icon name="settings" :size="16" /><span
              class="presentation-control-label"
              >{{ t('app.settings') }}</span
            >
          </button>
        </div>
      </div>
      <p
        v-if="state.presentation.leaderLostDeadline"
        class="hint presentation-leader-status"
        role="status"
      >
        {{ t('app.presentation.waitingLeader') }}
      </p>
    </div>
    <div v-if="!ready || readFailure" class="connection-banner" role="status">
      <span>{{ connectionFailureText }}</span
      ><button
        type="button"
        class="button secondary data-read-button"
        @click="board.retry"
      >
        <Icon name="refresh" :size="16" />
        {{
          t(
            connectionFailure?.message === 'PROTOCOL_MISMATCH'
              ? 'app.refresh'
              : 'app.retry',
          )
        }}
      </button>
    </div>
    <section
      v-if="ready && state.board.phase === 'created'"
      class="phase-launch panel"
      aria-labelledby="phase-launch-title"
    >
      <div>
        <h2 id="phase-launch-title">{{ t('app.readyToStart') }}</h2>
        <p class="hint">
          {{
            can('board:manage:phase')
              ? t('app.startHint')
              : t('app.waitForFacilitator')
          }}
        </p>
      </div>
      <button
        v-if="can('board:manage:phase')"
        class="button primary"
        :disabled="busy"
        @click="command('phase:set', { targetPhase: 'brainstorm' })"
      >
        <Icon name="play" />{{
          busy ? t('app.saving') : t('app.startBrainstorm')
        }}
      </button>
    </section>
    <section
      v-if="state.board.phase === 'created' && state.icebreakers.length"
      class="warmup panel"
      :aria-label="t('app.question')"
    >
      <h2><Icon name="icebreaker" :size="18" />{{ t('app.question') }}</h2>
      <div class="warmup-questions">
        <p v-for="question in state.icebreakers" :key="question">
          {{ t(question) }}
        </p>
      </div>
      <button
        v-if="can('board:manage:icebreaker')"
        class="text-button"
        :disabled="busy"
        @click="command('icebreaker:renew')"
      >
        <Icon name="refresh" :size="15" />{{ t('app.renew') }}
      </button>
    </section>
    <div v-show="!presentationActive" class="board-toolbar">
      <button
        class="button secondary participants-toggle"
        :class="{ active: peopleOpen }"
        :aria-expanded="peopleOpen"
        :aria-label="`${t('app.people')}: ${state.users.length}`"
        aria-controls="board-participants"
        @click="toggleBoardPanel"
      >
        <Icon name="users" :size="16" />
        <span class="participants-label">{{ t('app.people') }}</span>
        <span class="count">{{ state.users.length }}</span>
      </button>
      <TimerIndicator
        :hide-sound-toggle="soundInMenu"
        :timer="state.board.timers"
        :now="now"
        :sound-enabled="timerSoundEnabled"
        :sound-state="timerSoundState"
        @toggle-sound="toggleTimerSound"
      />
      <SortMenu v-model="sort" :hide-votes="votesHidden(state.board)" />
      <BoardSearch
        :view="state"
        :sort="sort"
        :ready="ready"
        :available="searchAvailable"
        :dragging="Boolean(drag.state.cardId)"
        :reset-key="searchResetKey"
        @select="revealBoardCard"
      />
      <span
        v-if="state.board.phase === 'voting'"
        class="votes-pill"
        :aria-label="`${t('app.remaining')}: ${state.board.max_likes ? Math.max(0, state.board.max_likes - usedLikes) : '∞'}`"
        ><Icon name="like" :size="16" /><span class="votes-label"
          >{{ t('app.remaining') }}:</span
        >
        <strong>{{
          state.board.max_likes
            ? Math.max(0, state.board.max_likes - usedLikes)
            : '∞'
        }}</strong></span
      >
      <div class="board-toolbar-actions">
        <button
          type="button"
          class="button secondary action-items-trigger"
          :disabled="!ready"
          :aria-label="`${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${actionItemCounts(state.actionItems).done} / ${t('app.actionItems.total')} ${actionItemCounts(state.actionItems).total}`"
          aria-haspopup="dialog"
          @click="actionItemsDialog.openList()"
        >
          <Icon name="checklist" :size="16" /><span
            >{{ t('app.actionItems.title') }} ·
            {{ actionItemRatio(state.actionItems) }}</span
          >
        </button>
        <button
          v-if="state.board.series"
          type="button"
          class="button secondary series-history-trigger"
          :title="state.board.series.name"
          :disabled="!ready"
          aria-haspopup="dialog"
          :aria-label="`${t('app.series.history')}: ${state.board.series.name}`"
          @click="historyOpen = true"
        >
          <Icon name="boards" :size="16" /><span>{{
            state.board.series.name
          }}</span>
        </button>
        <Dropdown
          v-if="mobileToolbar"
          ref="actionsDropdown"
          class="board-mobile-actions"
          :initial-focus="
            soundInMenu ? '[role=menuitem]:not(:disabled)' : undefined
          "
          trigger-class="icon-button"
          :label="t('app.actions')"
          align="end"
        >
          <template #trigger><Icon name="more" :size="20" /></template>
          <template #default="{ close }">
            <button
              type="button"
              role="menuitem"
              :disabled="!ready"
              :aria-label="`${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${actionItemCounts(state.actionItems).done} / ${t('app.actionItems.total')} ${actionItemCounts(state.actionItems).total}`"
              @click="
                close(true);
                actionItemsDialog.openList();
              "
            >
              <Icon name="checklist" :size="16" /><span
                >{{ t('app.actionItems.title') }} ·
                {{ actionItemRatio(state.actionItems) }}</span
              >
            </button>
            <button
              v-if="state.board.series"
              type="button"
              role="menuitem"
              :disabled="!ready"
              :aria-label="`${t('app.series.history')}: ${state.board.series.name}`"
              @click="
                close(true);
                historyOpen = true;
              "
            >
              <Icon name="boards" :size="16" /><span>{{
                t('app.series.history')
              }}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              @click="
                close(true);
                copy();
              "
            >
              <Icon name="copy" :size="16" /><span>{{
                t('app.copyLink')
              }}</span>
            </button>
            <TimerSoundToggle
              v-if="soundInMenu"
              menu-item
              :sound-enabled="timerSoundEnabled"
              :sound-state="timerSoundState"
              @toggle="
                (event) => {
                  toggleTimerSound(event);
                  close(true);
                }
              "
            />
          </template>
        </Dropdown>
        <ExportMenu
          :anonymous="state.board.anonymous"
          v-show="exportEnabled"
          class="board-toolbar-export"
          :board-id="boardId"
          :role="myRole"
          :is-current="exportIsCurrent"
          :export-enabled="exportEnabled"
          :keep-visible="mobileToolbar"
          :compact="mobileToolbar"
          outlined
        />
        <button
          type="button"
          :title="t('app.copyLink')"
          class="button secondary board-copy-trigger"
          @click="copy"
        >
          <Icon name="copy" :size="16" /><span>{{ t('app.toolbarLink') }}</span>
        </button>
        <button
          v-if="can('board:manage')"
          class="button secondary controls-toggle"
          :class="{ active: controls }"
          :aria-label="t('app.settings')"
          :aria-expanded="controls"
          aria-controls="board-controls"
          @click="toggleBoardPanel"
        >
          <Icon name="settings" :size="16" /><span>{{
            t('app.settings')
          }}</span>
        </button>
      </div>
    </div>
    <div
      class="board-body"
      @dragleave="!presentationActive && drag.leave($event)"
      @dragover="!presentationActive && drag.outside($event)"
      @dragenter="!presentationActive && drag.outside($event)"
    >
      <Transition
        name="sidebar"
        @before-enter="enterSidebar"
        @before-leave="leaveSidebar"
      >
        <div
          v-if="effectivePeopleOpen"
          class="board-sidebar people-sidebar"
          data-panel="board-participants"
          @keydown="overlayKeyboard($event, closePeoplePanel)"
        >
          <ParticipantsPanel
            :board="board"
            :presentation="presentationActive"
            @close="closePeoplePanel"
          />
        </div>
      </Transition>
      <div
        ref="columnsViewport"
        class="columns"
        :style="{ '--column-count': Math.max(state.columns.length, 1) }"
        :role="presentationActive ? 'region' : undefined"
        :aria-labelledby="
          presentationActive ? 'presentation-heading' : undefined
        "
      >
        <p
          v-if="presentationActive && !presentationCard"
          class="hint"
          role="status"
        >
          {{ t('app.presentation.waitingTarget') }}
        </p>
        <section
          v-for="(column, index) in state.columns"
          :key="column.id"
          v-show="!presentationActive || presentationCard?.column === column.id"
          class="retro-column"
          :class="{
            'presentation-column':
              presentationActive && presentationCard?.column === column.id,
            'is-drop-column':
              drag.state.target?.kind === 'column' &&
              drag.state.target.columnId === column.id,
          }"
          :data-color="columnColor(column.style, index)"
          :data-column-id="column.id"
          @dragover="!presentationActive && drag.over($event, column.id)"
          @dragenter="!presentationActive && drag.over($event, column.id)"
          @drop="!presentationActive && drag.drop($event, column.id)"
        >
          <div class="column-heading">
            <h2>{{ column.name }}</h2>
            <span class="count">{{
              state.cards.filter((card) => card.column === column.id).length
            }}</span>
          </div>
          <div
            v-if="
              drag.state.target?.kind === 'column' &&
              drag.state.target.columnId === column.id
            "
            class="column-drop-overlay"
            role="status"
          >
            <span class="column-drop-cue"
              ><Icon name="columns" :size="18" />{{ t('app.dropMove') }}</span
            >
          </div>
          <div class="column-cards">
            <div v-if="!roots(column.id).length" class="empty-column">
              <Icon name="cards" :size="24" />
              <p>{{ t('app.noCards') }}</p>
            </div>
            <RetroCard
              v-for="card in roots(column.id)"
              :key="card.id"
              v-show="
                !presentationActive ||
                card.id === state.presentation.targetCardId
              "
              :presentation-mode="
                presentationActive &&
                card.id === state.presentation.targetCardId
                  ? 'root'
                  : 'normal'
              "
              :card="card"
              :board="board"
            />
          </div>
          <form
            v-if="can('card:create')"
            class="card-composer"
            @submit.prevent="addCard(column.id)"
          >
            <textarea
              v-model="drafts[column.id]"
              :placeholder="t('ui.placeholders.newCard')"
              :aria-label="`${t('app.addCard')} · ${column.name}`"
              rows="3"
              :maxlength="INPUT_LIMITS.cardText"
              required
              @keydown.ctrl.enter.prevent="addCard(column.id)"
              @keydown.meta.enter.prevent="addCard(column.id)"
            ></textarea>
            <div class="card-composer-actions">
              <span class="hint">⌘ / Ctrl + Enter</span
              ><button
                type="submit"
                class="icon-button composer-submit"
                :disabled="busy || !drafts[column.id]?.trim()"
                :aria-label="t('app.addCard')"
              >
                <Icon name="plus" />
              </button>
            </div>
          </form>
        </section>
      </div>
      <Transition
        v-if="
          presentationActive
            ? ['owner', 'moderator'].includes(myRole)
            : can('board:manage')
        "
        name="controls-slot"
        :css="!presentationActive"
        @before-enter="enterSidebar"
        @before-leave="!presentationActive && leaveSidebar($event)"
      >
        <div
          v-show="presentationActive || controls"
          class="board-right-slot"
          data-panel="board-controls"
          :class="{
            'presentation-right-slot': presentationActive,
            'is-reserved': presentationPanels.reserved.value,
          }"
        >
          <div ref="presentationBody" class="board-right-content">
            <PresentationPicker
              v-if="presentationActive"
              v-show="presentationPanels.active.value === 'cards'"
              :key="state.presentation.sessionId"
              :board="board"
              :initial-sort="presentationSort"
              @close="presentationPanels.setRight(null, true)"
            />
            <div
              v-show="
                !presentationActive ||
                presentationPanels.active.value === 'controls'
              "
              class="board-sidebar controls-sidebar"
            >
              <aside
                id="board-controls"
                class="board-aside panel"
                @keydown="overlayKeyboard($event, closeControlsPanel)"
              >
                <section v-if="can('board:manage')">
                  <BoardPanelHeading
                    :title="t('app.manage')"
                    icon="settings"
                    @close="closeControlsPanel"
                  />
                  <section
                    class="control-section"
                    aria-labelledby="meeting-controls-title"
                  >
                    <h3 id="meeting-controls-title">
                      {{ t('app.meetingFlow') }}
                    </h3>
                    <SeriesContinuationAction
                      v-if="
                        !state.board.isGuest &&
                        (state.board.continuation?.canContinue ||
                          (state.board.series &&
                            ['owner', 'moderator'].includes(myRole)))
                      "
                      :board-id="boardId"
                      quiet-loading
                      :is-current="board.isCurrent"
                      :disabled="!ready"
                      :refresh-key="`${state.board.phase}:${myRole}:${state.actionItemAuthority || 0}:${state.board.continuation?.canContinue}:${state.board.series?.id || ''}`"
                      @continue="continuing = true"
                    />
                    <PhaseControls
                      v-if="state.board.phase !== 'created'"
                      :board="board"
                      @finish="changeClosed"
                    />
                    <template v-if="can('board:manage:timer')">
                      <div class="control-label-heading timer-label-heading">
                        <label for="timer-minutes"
                          >{{ t('app.timer') }} ·
                          {{ t('app.minuteUnit') }}</label
                        >
                      </div>
                      <div class="input-row input-group">
                        <input
                          id="timer-minutes"
                          v-model.number="minutes"
                          type="number"
                          min="1"
                          :max="INPUT_LIMITS.timerMinutes"
                          :aria-label="t('app.minutes')"
                          :aria-invalid="timerMinutesInvalid || undefined"
                          :aria-describedby="
                            timerMinutesInvalid
                              ? 'timer-minutes-error'
                              : undefined
                          "
                        />
                        <button
                          class="icon-button"
                          :class="{
                            'comment-pending-control':
                              board.commentOnlyBusy.value && timerMinutesValid,
                          }"
                          :disabled="busy || !timerMinutesValid"
                          :aria-label="t('app.start')"
                          @click="command('timer:start', { minutes })"
                        >
                          <Icon name="play" />
                        </button>
                        <button
                          class="icon-button"
                          :class="{
                            'comment-pending-control':
                              board.commentOnlyBusy.value,
                          }"
                          :disabled="busy"
                          :aria-label="t('app.stop')"
                          @click="command('timer:stop')"
                        >
                          <Icon name="stop" />
                        </button>
                      </div>
                      <p
                        v-if="timerMinutesInvalid"
                        id="timer-minutes-error"
                        class="form-field-error"
                        role="status"
                      >
                        {{
                          t('app.timerRange').replace(
                            '{max}',
                            INPUT_LIMITS.timerMinutes,
                          )
                        }}
                      </p>
                      <div
                        class="visibility-options timer-options control-label-heading"
                      >
                        <label class="timer-auto-transition">
                          <input
                            type="checkbox"
                            role="switch"
                            class="blind-switch"
                            :checked="
                              state.board.timer_auto_transition !== false
                            "
                            :disabled="
                              !ready ||
                              busy ||
                              !can('board:manage') ||
                              state.board.phase === 'closed'
                            "
                            aria-describedby="timer-flow-hint"
                            @change="changeTimerAutoTransition"
                          />
                          {{ t('app.timerAutoTransition') }}
                        </label>
                        <HintTooltip
                          id="timer-flow-hint"
                          :label="t('app.timerAutoTransition')"
                          :text="t('app.timerAutoAdvance')"
                        />
                      </div>
                    </template>
                    <button
                      v-if="
                        state.board.phase === 'closed' &&
                        can('board:state:reopen')
                      "
                      class="button secondary full-width"
                      :disabled="
                        busy || ai.state.data?.capabilities.reopenBlocked
                      "
                      :title="
                        ai.state.data?.capabilities.reopenBlocked
                          ? t('app.aiSummary.freezeHint')
                          : undefined
                      "
                      @click="changeClosed"
                    >
                      {{ t('app.reopen') }}
                    </button>
                  </section>
                  <VisibilityControls :board="board" />
                  <section
                    class="control-section"
                    aria-labelledby="voting-controls-title"
                  >
                    <h3
                      id="voting-controls-title"
                      class="control-label-heading"
                    >
                      {{ t('ui.phase.voting') }}
                      <HintTooltip
                        id="voting-limit-hint"
                        :label="t('ui.labels.likesLimit')"
                        :text="`0 = ${t('app.unlimited')}`"
                      />
                    </h3>
                    <label for="voting-limit">{{
                      t('ui.labels.likesLimit')
                    }}</label>
                    <div class="input-row input-group">
                      <input
                        id="voting-limit"
                        v-model.number="limit"
                        type="number"
                        min="0"
                        :max="INPUT_LIMITS.likes"
                        aria-describedby="voting-limit-hint"
                      />
                      <button
                        class="icon-button"
                        :class="{
                          'comment-pending-control':
                            board.commentOnlyBusy.value &&
                            isIntegerInRange(limit, 0, INPUT_LIMITS.likes),
                        }"
                        :disabled="
                          busy ||
                          !isIntegerInRange(limit, 0, INPUT_LIMITS.likes)
                        "
                        :aria-label="t('app.save')"
                        @click="command('likes:limit', { limit })"
                      >
                        <Icon name="check" />
                      </button>
                    </div>
                  </section>
                  <section v-if="myRole === 'owner'" class="control-section">
                    <button
                      type="button"
                      class="button danger-outline full-width"
                      :disabled="busy || deletingBoard || presentationActive"
                      @click="removeBoard"
                    >
                      <Icon name="delete" :size="16" />{{
                        t('app.actionItems.deleteBoard')
                      }}
                    </button>
                  </section>
                </section>
              </aside>
            </div>
          </div>
        </div>
      </Transition>
      <PresentationParticipation
        v-if="presentationActive"
        :board="board"
        :stage-bounds="presentationStageBounds"
      />
    </div>
    <ActionItemsDialog ref="actionItemsDialog" :board="board" />
    <ContinueRetro
      v-if="continuing"
      :board-id="boardId"
      @close="continuing = false"
      @denied="
        continuing = false;
        board.retry();
      "
    />
    <SeriesHistoryDialog
      v-if="historyOpen"
      :board-id="boardId"
      @close="historyOpen = false"
      @denied="
        historyOpen = false;
        board.retry();
      "
    />
  </div>
</template>
