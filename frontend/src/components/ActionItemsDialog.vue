<script setup>
import { ref, reactive, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import {
  useRoute,
  useRouter,
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
} from 'vue-router';
import { api, cancelledRequest } from '../lib/api';
import { session, report, reportMessage, notify } from '../lib/session';
import { useFormError } from '../lib/form-error';
import FormError from './FormError.vue';
import {
  boardCommandApplied,
  boardCommandError,
  boardUuid,
} from '../lib/board-command';
import { t, locale } from '../lib/i18n';
import {
  confirmAction,
  confirmation,
  dismissConfirmation,
} from '../lib/confirmation';
import {
  actionItemForm,
  actionItemDueDateMinimum,
  actionItemRowProjection,
  actionItemPayload,
  actionItemDraftConflicts,
  actionItemUpdateIntent,
  reapplyActionItemDraft,
  actionItemFormError,
  sourceActionItems,
  assigneeLabel,
  formatActionDate,
  actionItemOverdue,
  isUuid,
} from '../lib/action-items';
import Modal from './Modal.vue';
import Icon from './Icon.vue';
import ActionItemDetails from './ActionItemDetails.vue';
import ChoiceDropdown from './ChoiceDropdown.vue';
import DateRangePicker from './DateRangePicker.vue';
import InheritedActionItems from './InheritedActionItems.vue';
import { boardActionItemsReadDenied } from '../lib/http-action-items';
import { createActionItemDeletion } from '../lib/action-item-deletion';
import { applyBoardEvent } from '../lib/board-state';
import { actionItemToday, actionItemDueDateError } from '../lib/action-items';
import { ideasHidden } from '../lib/board-visibility';
import { sourceItem } from '../lib/board-privacy';
import {
  assertLifecycle,
  boardGeneration,
  capturedLifecycle,
  sameLifecycle,
} from '../lib/board-lifecycle';
const props = defineProps({
  board: Object,
  offboard: Boolean,
  embedded: Boolean,
  detailsOnly: Boolean,
  onlyItemId: String,
  series: Object,
  hiddenMetadata: { type: Array, default: () => [] },
});
const inherited = ref(null);
const listSurface = ref(null);
const refreshing = ref(false);
const hasRefresh = computed(
  () =>
    !props.detailsOnly &&
    Boolean(props.offboard || props.series || state.board.series),
);
const refreshPending = computed(
  () =>
    refreshing.value || props.board.loading?.value || inherited.value?.loading,
);
async function refreshAll() {
  if (!current() || refreshPending.value) return;
  refreshing.value = true;
  try {
    await Promise.allSettled([
      props.offboard ? props.board.refresh() : readDetail(),
      inherited.value?.refresh(),
    ]);
  } finally {
    refreshing.value = false;
  }
}
const emit = defineEmits([
  'close',
  'board-denied',
  'settled',
  'item-missing',
  'source-denied',
  'changed',
  'expanded',
]);
const { state, ready, myRole, busy } = props.board;
const route = useRoute(),
  router = useRouter();
const opened = ref(false),
  listVisible = ref(false),
  view = ref('list'),
  sourceFilter = ref(null),
  selectedId = ref(null);
watch(selectedId, (id) => emit('expanded', Boolean(id)), { flush: 'sync' });
watch(
  opened,
  (value) => {
    if (!value) listVisible.value = false;
  },
  { flush: 'sync' },
);
const detail = ref(null),
  reading = ref(false),
  readError = ref(false),
  animateDetails = ref(false),
  saving = ref(false),
  errorText = ref('');
const form = reactive(actionItemForm()),
  initial = ref(''),
  sourceId = ref(null),
  editingId = ref(null),
  draftBaseVersion = ref(null),
  draftGeneration = ref(undefined);
const scopeGeneration = () => {
  const generation = boardGeneration(state.board);
  return props.board.lifecycleGeneration ?? generation;
};
const candidates = ref([]),
  candidatesLoading = ref(false),
  candidatesError = ref(false);
const conflict = ref(false),
  uncertain = ref(null),
  discard = ref(false),
  pendingStatus = ref(null),
  statusUnknown = ref(false),
  metadataExpired = ref(false),
  statusExpired = ref(false);
const detailToday = ref('');
const errors = useFormError();
const { form: editorForm } = errors;
const today = computed(() => actionItemToday(detailToday.value || state.today));
const original = computed(() =>
  initial.value ? JSON.parse(initial.value) : actionItemForm(),
);
const dueMin = computed(() =>
  actionItemDueDateMinimum(form, original.value, today.value),
);
function changeDueDate(value) {
  form.dueDate = value;
  if (errors.state.field === 'dueDate') errors.clear();
  if (actionItemDueDateError(form, original.value, today.value))
    errors.show(t('app.actionItems.dateInPast'), 'dueDate');
}
function reportListFailure(error) {
  if (opened.value && listVisible.value && view.value === 'list') {
    const message = reportMessage(error);
    if (message) errorText.value = message;
  } else report(error);
}
const deletion = createActionItemDeletion({
  getGeneration: (item) => boardGeneration(item?.board) ?? scopeGeneration(),
  isCurrent: current,
  command: (operation, payload) => props.board.command(operation, payload),
  readCurrent: async (id) => {
    const epoch = state.actionItemDeletion?.epoch;
    const result = await api(
      `/api/boards/${state.board.id}/action-items/${id}`,
    );
    if (!current() || epoch !== state.actionItemDeletion?.epoch)
      throw cancelledRequest();
    assertLifecycle(scopeGeneration(), result);
    if (current()) {
      detailToday.value = result.today || '';
      if (selectedId.value === id) detail.value = sourceItem(result.actionItem);
    }
    return sourceItem(result.actionItem);
  },
  forget: knownItemMissing,
  onReadError: (error, id) => {
    if (boardActionItemsReadDenied(error)) {
      deletion.clear();
      if (props.offboard) props.board.deny();
      else {
        opened.value = false;
        clearForm();
        pendingStatus.value = null;
        statusUnknown.value = false;
      }
    } else if (error.status === 404) knownItemMissing(id);
  },
  report: reportListFailure,
});
const deleting = deletion.busy;
const deleteUnknown = deletion.unknown;
const deleteExpired = deletion.expired;
const closeDisabled = computed(
  () =>
    saving.value ||
    deleting.value ||
    deletion.confirming.value ||
    discard.value ||
    Boolean(uncertain.value) ||
    statusUnknown.value ||
    deleteUnknown.value ||
    Boolean(inherited.value?.closeDisabled),
);
let discardConfirmation,
  disposed = false,
  readSequence = 0,
  candidateSequence = 0;
const pendingInternalQueries = new Map();
let activeDetailRead;
let editorInitiator;
function current() {
  return !disposed && props.board.isCurrent();
}
const dirty = computed(
  () =>
    view.value === 'editor' &&
    (JSON.stringify(form) !== initial.value || Boolean(uncertain.value)),
);
const items = computed(() =>
  props.onlyItemId
    ? state.actionItems.filter((item) => item.id === props.onlyItemId)
    : sourceFilter.value
      ? sourceActionItems(state.actionItems, sourceFilter.value)
      : state.actionItems,
);
const people = computed(() =>
  state.actionItems.map((item) => item.assignee).filter(Boolean),
);
const assigneeOptions = computed(() => [
  { value: '', label: t('app.actionItems.unassigned') },
  ...(form.assigneeId &&
  !candidates.value.some((person) => person.id === form.assigneeId)
    ? [
        {
          value: form.assigneeId,
          label: `${(detail.value?.assignee?.id === form.assigneeId && detail.value.assignee.name) || form.assigneeId} · ${t('app.actionItems.candidateUnavailable')}`,
          disabled: true,
        },
      ]
    : []),
  ...candidates.value.map((person) => ({
    value: person.id,
    label: assigneeLabel(person, candidates.value),
  })),
]);
const createCaps = computed(() => state.board.actionItemCapabilities);
const canCreate = computed(
  () => !props.offboard && ready.value && createCaps.value?.canCreate,
);
const canEdit = computed(
  () =>
    ready.value &&
    !reading.value &&
    (editingId.value
      ? detail.value?.capabilities?.canEditMetadata
      : canCreate.value),
);
const hasConflict = computed(
  () =>
    conflict.value ||
    (view.value === 'editor' &&
      !sameLifecycle(draftGeneration.value, scopeGeneration())) ||
    Boolean(
      editingId.value &&
      actionItemDraftConflicts(draftBaseVersion.value, detail.value),
    ),
);
const conflictPreview = computed(
  () =>
    detail.value && {
      ...detail.value,
      capabilities: { canEditMetadata: false, allowedStatuses: [] },
    },
);
const source = computed(() =>
  state.cards.find((card) => card.id === detail.value?.sourceCardId),
);
const editorSourceCard = computed(() =>
  state.cards.find((card) => card.id === sourceId.value),
);
const editorSource = computed(() => {
  if (sourceIsMasked(sourceId.value, state.board.id)) return null;
  const value =
    editorSourceCard.value || (editingId.value && detail.value?.sourceCard);
  return value && typeof value.text === 'string' ? value : null;
});
function sourceIsMasked(id, boardId) {
  if (props.offboard || !ideasHidden(state.board)) return false;
  return Boolean(
    id &&
    boardId === state.board.id &&
    !state.cards.some((card) => card.id === id),
  );
}
const sourceMasked = computed(() =>
  sourceIsMasked(
    detail.value?.sourceCardId,
    detail.value?.boardId || state.board.id,
  ),
);
const authority = computed(
  () =>
    `${myRole.value}:${state.board.phase}:${session.generation}:${state.actionItemAuthority || 0}:${state.actionItemDeletion?.epoch || 0}`,
);
const selectedVersion = computed(
  () => state.actionItems.find((item) => item.id === selectedId.value)?.version,
);
const selectedItem = computed(() =>
  state.actionItems.find((item) => item.id === selectedId.value),
);
const rowDetail = computed(() =>
  current() && detail.value?.id === selectedId.value ? detail.value : null,
);
const rowItems = computed(() =>
  items.value.map((item) => actionItemRowProjection(item, rowDetail.value)),
);
function clearDiscardConfirmation() {
  if (discardConfirmation && confirmation.value === discardConfirmation)
    dismissConfirmation();
  discardConfirmation = null;
}
async function allowDiscard(includePendingStatus = false) {
  if (!current() || discard.value) return false;
  if (!dirty.value && !(includePendingStatus && statusUnknown.value))
    return true;
  discard.value = true;
  try {
    const answer = confirmAction(t('app.discardChangesTitle'), {
      message: t('app.discardChangesMessage'),
      cancelLabel: t('app.keepEditing'),
      confirmLabel: t('app.discardChanges'),
      danger: true,
    });
    discardConfirmation = confirmation.value;
    return (await answer) && current();
  } finally {
    discardConfirmation = null;
    discard.value = false;
  }
}
function clearForm(preserveUncertain = false) {
  errors.clear();
  Object.assign(form, actionItemForm());
  initial.value = JSON.stringify(form);
  sourceId.value = null;
  editingId.value = null;
  draftBaseVersion.value = null;
  draftGeneration.value = undefined;
  if (!preserveUncertain) {
    uncertain.value = null;
    metadataExpired.value = false;
  }
  conflict.value = false;
  candidates.value = [];
  errorText.value = '';
  view.value = 'list';
}
function forgetVisible(id) {
  redactLeavingDetails(id);
  deletion.noticeDeleted(id);
  if (
    detail.value?.id !== id &&
    editingId.value !== id &&
    selectedId.value !== id
  )
    return;
  readSequence++;
  reading.value = false;
  activeDetailRead = null;
  animateDetails.value = false;
  if (detail.value?.id === id) detail.value = null;
  if (editingId.value === id) clearForm(true);
  if (selectedId.value === id) {
    selectedId.value = null;
    if (!props.offboard && route.query.item === id) updateQuery(null, true);
    nextTick(() => {
      if (document.activeElement === document.body)
        document
          .querySelector(
            '.action-items-dialog .action-item-row, .action-items-dialog .modal-header button',
          )
          ?.focus({ preventScroll: true });
    });
  }
}
function knownItemMissing(id) {
  redactLeavingDetails(id);
  emit('item-missing', id);
  if (
    state.actionItemDeletion?.id === id &&
    !state.actionItems.some((item) => item.id === id)
  )
    return forgetVisible(id);
  if (props.offboard) props.board.forgetActionItem(id);
  else
    applyBoardEvent(state, 'event:action-item:delete', {
      id,
      boardId: state.board.id,
    });
}
watch(
  () => state.actionItemDeletion,
  (change) => {
    if (change) forgetVisible(change.id);
  },
  { flush: 'sync' },
);
function selectionQuery(id) {
  const query = { ...route.query };
  if (id) query.item = id;
  else delete query.item;
  return { query };
}
function enterDetails(element) {
  element.inert = false;
}
function leaveDetails(element) {
  if (element.contains(document.activeElement)) {
    const row = element.previousElementSibling;
    const target = row?.matches('.action-item-row')
      ? row
      : element.closest('dialog')?.querySelector('.modal-header button');
    target?.focus({ preventScroll: true });
  }
  leavingDetails.set(element, {
    itemId: element.dataset.actionItemId,
    finish: finishCollapse,
  });
  element.inert = true;
}
let selectionIntent = 0;
let windowSelectionIntent = 0;
let switchCollapse = null;
let collapsePromise = null;
let finishCollapse = null;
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
function hasLeavingDetails(id) {
  return [...leavingDetails.values()].some((entry) => entry.itemId === id);
}
function redactLeavingDetails(id) {
  for (const [element, leaving] of leavingDetails) {
    if (leaving.itemId !== id) continue;
    // This node has already left Vue's active tree. A known deletion must
    // remove its text now, while the normal transition callback may arrive later.
    leavingDetails.delete(element);
    element.remove();
    leaving.finish?.();
  }
}
async function collapseDetails() {
  if (collapsePromise) return collapsePromise;
  const visible = Boolean(selectedId.value && detail.value);
  if (visible) {
    collapsePromise = new Promise((resolve) => {
      finishCollapse = resolve;
    });
  }
  animateDetails.value = true;
  selectedId.value = null;
  detail.value = null;
  readSequence++;
  reading.value = false;
  activeDetailRead = null;
  if (!visible) return;
  await collapsePromise;
  collapsePromise = null;
  finishCollapse = null;
}
function collapseForSwitch() {
  if (switchCollapse) return switchCollapse;
  switchCollapse = collapseForSwitchNow().finally(() => {
    switchCollapse = null;
  });
  return switchCollapse;
}
async function collapseForSwitchNow() {
  if (
    saving.value ||
    deleting.value ||
    deletion.confirming.value ||
    uncertain.value ||
    statusUnknown.value ||
    deleteUnknown.value
  )
    return false;
  if (!(await allowDiscard(true)) || !current()) return false;
  ++selectionIntent;
  await collapseDetails();
  clearForm();
  return current();
}
async function coordinateTaskSelection(section, activate) {
  if (!current()) return;
  const intent = ++windowSelectionIntent;
  const isLatest = () => intent === windowSelectionIntent && current();
  const allowed =
    section === 'inherited'
      ? await collapseForSwitch()
      : await inherited.value?.collapseForSwitch();
  if (allowed === false || !isLatest()) return;
  return activate(isLatest);
}
function selectInherited(activate) {
  return coordinateTaskSelection('inherited', activate);
}
function sourceDenied(id) {
  ++windowSelectionIntent;
  emit('source-denied', id);
}
function anchorDenied() {
  ++windowSelectionIntent;
  if (props.offboard) props.board.deny();
  else close();
}
async function updateQuery(id, replace = false) {
  if (props.offboard) return;
  const location = selectionQuery(id),
    target = router.resolve(location),
    ticket = boardUuid();
  pendingInternalQueries.set(ticket, {
    fullPath: target.fullPath,
    item: target.query.item ?? null,
  });
  try {
    await router[replace ? 'replace' : 'push']({
      ...location,
      state: { ohmyretroTaskQuery: ticket },
    });
  } finally {
    pendingInternalQueries.delete(ticket);
  }
}
async function close() {
  if (closeDisabled.value) return;
  if (!(await allowDiscard(props.offboard))) return;
  if (inherited.value && !(await inherited.value.leave())) return;
  ++windowSelectionIntent;
  ++selectionIntent;
  clearForm();
  opened.value = false;
  selectedId.value = null;
  detail.value = null;
  readSequence++;
  candidateSequence++;
  if (route.query.item) await updateQuery(null, true);
  await nextTick();
  if (document.activeElement === document.body)
    document
      .querySelector('.action-items-trigger')
      ?.focus({ preventScroll: true });
  emit('close');
  return true;
}
function readDetail() {
  const key = `${selectedId.value}:${selectedVersion.value}:${authority.value}:${ready.value}`;
  if (activeDetailRead?.key === key) return activeDetailRead.promise;
  const promise = readDetailNow();
  activeDetailRead = { key, promise };
  promise.finally(() => {
    if (activeDetailRead?.promise === promise) activeDetailRead = null;
  });
  return promise;
}
async function readDetailNow() {
  const id = selectedId.value;
  if (!id || !opened.value || !ready.value || !current()) return;
  const sequence = ++readSequence,
    expectedAuthority = authority.value,
    expectedVersion = selectedVersion.value;
  reading.value = true;
  readError.value = false;
  if (detail.value) {
    animateDetails.value = false;
    detail.value = { ...detail.value, capabilities: null };
  }
  try {
    const result = await api(
      `/api/boards/${state.board.id}/action-items/${id}`,
    );
    if (
      !current() ||
      sequence !== readSequence ||
      id !== selectedId.value ||
      expectedAuthority !== authority.value ||
      expectedVersion !== selectedVersion.value
    )
      return;
    assertLifecycle(scopeGeneration(), result);
    detail.value = sourceItem(result.actionItem);
    detailToday.value = result.today || '';
  } catch (error) {
    if (!current()) return;
    if (sequence !== readSequence) {
      if ([403, 404].includes(error.status) && hasLeavingDetails(id)) {
        redactLeavingDetails(id);
        if (error.code === 'ACTION_ITEM_NOT_FOUND') knownItemMissing(id);
      }
      // An obsolete read may retire its own old node, never the active editor.
      return;
    }
    if ([403, 404].includes(error.status)) {
      redactLeavingDetails(id);
      animateDetails.value = false;
      detail.value = null;
      clearForm(true);
      if (props.offboard && boardActionItemsReadDenied(error)) {
        opened.value = false;
        pendingStatus.value = null;
        statusUnknown.value = false;
        uncertain.value = null;
        deletion.clear();
        emit('board-denied', state.board.id);
        return;
      }
      if (error.code === 'ACTION_ITEM_NOT_FOUND') knownItemMissing(id);
      errorText.value = t('app.actionItems.unavailable');
      if (error.code === 'ACCESS_DENIED' || error.code === 'BOARD_NOT_FOUND') {
        opened.value = false;
        uncertain.value = null;
        pendingStatus.value = null;
        statusUnknown.value = false;
        deletion.clear();
      }
    } else readError.value = true;
    report(error);
  } finally {
    if (sequence === readSequence) reading.value = false;
  }
}
async function loadCandidates() {
  if (!current() || !canEdit.value) return;
  const sequence = ++candidateSequence;
  candidatesLoading.value = true;
  candidatesError.value = false;
  try {
    const result = await api(
      `/api/boards/${state.board.id}/action-items/assignee-candidates`,
    );
    assertLifecycle(scopeGeneration(), result);
    if (current() && sequence === candidateSequence)
      candidates.value = result.candidates;
  } catch (error) {
    if (current() && sequence === candidateSequence) {
      candidatesError.value = true;
      report(error);
    }
  } finally {
    if (sequence === candidateSequence) candidatesLoading.value = false;
  }
}
function select(id, updateUrl = true, toggle = true) {
  if (props.embedded) return selectCurrent(id, updateUrl, toggle);
  return coordinateTaskSelection('current', (isLatest) =>
    selectCurrent(id, updateUrl, toggle, isLatest),
  );
}
async function selectCurrent(id, updateUrl, toggle, isLatest = current) {
  // A newer click may target this section while its outgoing guard/leave is
  // still finishing. Let that cleanup complete before installing a new row.
  if (switchCollapse && !(await switchCollapse)) return;
  if (!current() || !isLatest()) return;
  const intent = ++selectionIntent;
  if (
    saving.value ||
    deleting.value ||
    deletion.confirming.value ||
    !(await allowDiscard())
  )
    return;
  if (intent !== selectionIntent || !current() || !isLatest()) return;
  const collapse = toggle && view.value === 'list' && selectedId.value === id;
  await collapseDetails();
  if (intent !== selectionIntent || !current() || !isLatest()) return;
  clearForm(Boolean(uncertain.value));
  listVisible.value = true;
  opened.value = true;
  selectedId.value = collapse ? null : id;
  animateDetails.value = true;
  if (!props.offboard && updateUrl && route.query.item !== selectedId.value)
    await updateQuery(selectedId.value);
  if (intent !== selectionIntent || !current() || !isLatest()) return;
  if (!collapse) readDetail();
}
async function openList(cardId = null) {
  ++windowSelectionIntent;
  if (uncertain.value || statusUnknown.value || deleteUnknown.value) return;
  if (saving.value || !(await allowDiscard())) return;
  clearForm();
  sourceFilter.value = cardId;
  listVisible.value = true;
  opened.value = true;
  const linked = cardId ? sourceActionItems(state.actionItems, cardId) : [];
  if (linked.length === 1) return select(linked[0].id, true, false);
  selectedId.value = null;
  detail.value = null;
  if (route.query.item) await updateQuery(null, true);
}
async function create(card = null) {
  ++windowSelectionIntent;
  const intent = selectionIntent;
  if (
    uncertain.value ||
    statusUnknown.value ||
    deleteUnknown.value ||
    deleting.value
  )
    return;
  if (!canCreate.value || saving.value || !(await allowDiscard())) return;
  if (inherited.value && !(await inherited.value.leave())) return;
  if (!current() || intent !== selectionIntent || !canCreate.value) return;
  clearForm();
  if (!opened.value) {
    sourceFilter.value = null;
    listVisible.value = !card;
  }
  opened.value = true;
  // Keep an existing list mounted; a card shortcut starts with only the editor.
  await nextTick();
  if (!current() || intent !== selectionIntent || !canCreate.value) return;
  editorInitiator = document.activeElement;
  sourceId.value = card?.id || null;
  draftGeneration.value = scopeGeneration();
  // A commitment has its own title. Only the description is offered as a starting point.
  form.description = card?.text || '';
  initial.value = JSON.stringify(form);
  view.value = 'editor';
  await focusTitle();
  await loadCandidates();
}
async function edit() {
  ++windowSelectionIntent;
  const intent = selectionIntent,
    id = detail.value?.id;
  if (
    uncertain.value ||
    statusUnknown.value ||
    deleteUnknown.value ||
    deleting.value
  )
    return;
  if (!detail.value?.capabilities?.canEditMetadata || reading.value) return;
  if (inherited.value && !(await inherited.value.leave())) return;
  if (
    !current() ||
    intent !== selectionIntent ||
    detail.value?.id !== id ||
    !detail.value?.capabilities?.canEditMetadata ||
    reading.value
  )
    return;
  Object.assign(form, actionItemForm(detail.value));
  initial.value = JSON.stringify(form);
  editingId.value = detail.value.id;
  draftBaseVersion.value = detail.value.version;
  draftGeneration.value = scopeGeneration();
  sourceId.value = detail.value.sourceCardId;
  editorInitiator = document.activeElement;
  view.value = 'editor';
  conflict.value = false;
  errorText.value = '';
  await focusTitle();
  await loadCandidates();
}
async function focusTitle() {
  await nextTick();
  document.getElementById('action-item-title')?.focus({ preventScroll: true });
}
async function loadCurrentVersion() {
  if (saving.value || reading.value || uncertain.value || !editingId.value)
    return;
  const id = editingId.value;
  if (!(await allowDiscard()) || !current() || uncertain.value) return;
  await readDetail();
  if (!current() || readError.value || editingId.value !== id || !detail.value)
    return;
  Object.assign(form, actionItemForm(detail.value));
  initial.value = JSON.stringify(form);
  draftBaseVersion.value = detail.value.version;
  draftGeneration.value = scopeGeneration();
  sourceId.value = detail.value.sourceCardId;
  conflict.value = false;
  errorText.value = '';
  await focusTitle();
}
async function reapplyChanges() {
  if (saving.value || !canEdit.value || uncertain.value || !editingId.value)
    return;
  const id = editingId.value;
  await readDetail();
  if (
    !current() ||
    readError.value ||
    !canEdit.value ||
    uncertain.value ||
    editingId.value !== id ||
    !detail.value
  )
    return;
  const rebased = reapplyActionItemDraft(
    form,
    JSON.parse(initial.value),
    detail.value,
    uncertain.value,
  );
  if (!rebased) return;
  initial.value = JSON.stringify(rebased.initial);
  Object.assign(form, rebased.form);
  draftBaseVersion.value = rebased.baseVersion;
  draftGeneration.value = scopeGeneration();
  sourceId.value = detail.value.sourceCardId;
  conflict.value = false;
  errorText.value = '';
  await focusTitle();
}
async function back() {
  if (closeDisabled.value || !(await allowDiscard())) return;
  const toBoard = !listVisible.value;
  clearForm();
  if (toBoard) {
    opened.value = false;
    candidateSequence++;
    emit('close');
  }
  // The editor's native Modal restores its still-mounted list initiator.
  await restoreListFocus(toBoard);
}
async function restoreListFocus(toBoard = false) {
  await nextTick();
  await nextTick();
  if (toBoard) {
    if (
      !current() ||
      opened.value ||
      view.value !== 'list' ||
      document.querySelector('dialog[open]')
    )
      return;
    if (
      document.activeElement !== document.body &&
      document.activeElement?.isConnected
    )
      return;
    const target = [
      editorInitiator,
      document.querySelector('.action-items-trigger'),
      document.querySelector('.board-mobile-actions > button'),
    ].find(
      (element) =>
        element?.isConnected &&
        !element.matches(':disabled') &&
        element.getClientRects().length,
    );
    target?.focus({ preventScroll: true });
    return;
  }
  if (!current() || !opened.value || view.value !== 'list') return;
  const dialog = listSurface.value?.closest('dialog'),
    activeDialog = document.activeElement?.closest('dialog');
  if (!dialog?.open || (activeDialog && activeDialog !== dialog)) return;
  if (
    dialog.contains(document.activeElement) &&
    !document.activeElement.matches(':disabled')
  )
    return;
  if (editorInitiator?.isConnected && !editorInitiator.matches(':disabled'))
    return;
  // Revoked metadata rights may remove the original Edit button while typing.
  const target =
    listSurface.value?.querySelector(
      '.action-item-row[aria-expanded="true"]',
    ) ||
    listSurface.value
      ?.closest('li')
      ?.querySelector(':scope > .action-item-row') ||
    dialog.querySelector('.modal-header > button');
  target?.focus({ preventScroll: true });
}
async function save() {
  if (
    saving.value ||
    deleting.value ||
    ((!canEdit.value || hasConflict.value) && !uncertain.value) ||
    !ready.value ||
    !current()
  )
    return;
  errors.clear();
  const invalid = uncertain.value
    ? ''
    : actionItemFormError(form, {
        initial: original.value,
        today: actionItemToday(detailToday.value || state.today),
      });
  if (invalid) {
    const field = {
      titleRequired: 'title',
      titleLong: 'title',
      descriptionLong: 'description',
      invalidText: form.title.includes('\0') ? 'title' : 'description',
      dateInPast: 'dueDate',
      invalidDate: 'dueDate',
    }[invalid];
    errors.show(t(`app.actionItems.${invalid}`), field);
    return;
  }
  const proposed = editingId.value
    ? actionItemUpdateIntent(
        editingId.value,
        draftBaseVersion.value,
        form,
        JSON.parse(initial.value),
        uncertain.value,
      )
    : uncertain.value || {
        operation: 'action-item:create',
        payload: { sourceCardId: sourceId.value, ...actionItemPayload(form) },
      };
  const submitted = uncertain.value || {
    ...proposed,
    payload: {
      ...capturedLifecycle(draftGeneration.value),
      ...proposed.payload,
    },
  };
  if (editingId.value && !Object.keys(submitted.payload.patch || {}).length) {
    clearForm();
    await restoreListFocus();
    return;
  }
  await submitMetadata(submitted);
}
async function submitMetadata(submitted) {
  if (
    saving.value ||
    deleting.value ||
    metadataExpired.value ||
    !ready.value ||
    !current()
  )
    return;
  saving.value = true;
  errorText.value = '';
  let savedItemId;
  try {
    const outcome = await props.board.command(
      submitted.operation,
      submitted.payload,
    );
    if (!current()) return;
    if (boardCommandApplied(outcome)) {
      uncertain.value = null;
      const id = outcome.result?.refs?.actionItemId || editingId.value;
      listVisible.value = true;
      clearForm();
      notify(t('app.actionItems.saved'));
      if (outcome.result?.resourceGone || !id) {
        detail.value = null;
        selectedId.value = null;
        if (id) knownItemMissing(id);
      } else {
        selectedId.value = id;
        if (route.query.item !== id) await updateQuery(id, true);
        await readDetail();
      }
      if (detail.value?.id === id && !readError.value) savedItemId = id;
    } else {
      metadataExpired.value = outcome.code === 'COMMAND_EXPIRED';
      if (outcome.status === 'unknown' || metadataExpired.value)
        uncertain.value = submitted;
      else uncertain.value = null;
      if (outcome.code === 'ACTION_ITEM_VERSION_CONFLICT') {
        conflict.value = true;
        await readDetail();
      }
      if (outcome.code === 'ACTION_ITEM_ASSIGNEE_INVALID')
        await loadCandidates();
      const issue = outcome.details?.issues?.[0];
      const field =
        outcome.code === 'ACTION_ITEM_ASSIGNEE_INVALID'
          ? 'assigneeId'
          : issue?.field;
      const error = boardCommandError(outcome);
      const message =
        field === 'dueDate' && issue?.code === 'DATE_IN_PAST'
          ? t('app.actionItems.dateInPast')
          : reportMessage(error);
      if (outcome.code === 'ACTION_ITEM_NOT_FOUND')
        knownItemMissing(submitted.payload.actionItemId);
      if (view.value === 'editor') errors.show(message, field);
      else reportListFailure(error);
    }
  } catch (error) {
    if (current() && view.value === 'editor') errors.show(reportMessage(error));
  } finally {
    saving.value = false;
    emit('settled');
  }
  await nextTick();
  if (
    !savedItemId ||
    !current() ||
    !opened.value ||
    view.value !== 'list' ||
    selectedId.value !== savedItemId ||
    reading.value ||
    readError.value
  )
    return;
  const target = props.embedded
    ? listSurface.value?.querySelector(
        '.action-item-edit-button:not(.danger-text)',
      )
    : listSurface.value?.querySelector(
        '.action-item-row[aria-expanded="true"]',
      );
  const targetDialog = target?.closest('dialog');
  const activeDialog = document.activeElement?.closest('dialog');
  if (targetDialog?.open && (!activeDialog || activeDialog === targetDialog))
    target?.focus({ preventScroll: true });
}
async function status(nextStatus) {
  if (
    saving.value ||
    deleting.value ||
    statusExpired.value ||
    reading.value ||
    !ready.value
  )
    return;
  if (!pendingStatus.value && (uncertain.value || deleteUnknown.value)) return;
  if (!pendingStatus.value) {
    if (!detail.value?.capabilities?.allowedStatuses.includes(nextStatus))
      return;
    pendingStatus.value = {
      ...capturedLifecycle(scopeGeneration()),
      actionItemId: detail.value.id,
      expectedVersion: detail.value.version,
      status: nextStatus,
    };
  }
  const pendingId = pendingStatus.value.actionItemId;
  errorText.value = '';
  saving.value = true;
  try {
    const outcome = await props.board.command(
      'action-item:status:set',
      pendingStatus.value,
    );
    if (!current()) return;
    statusExpired.value = outcome.code === 'COMMAND_EXPIRED';
    statusUnknown.value = outcome.status === 'unknown' || statusExpired.value;
    if (!statusUnknown.value) pendingStatus.value = null;
    if (!boardCommandApplied(outcome))
      reportListFailure(boardCommandError(outcome));
    if (
      outcome.result?.resourceGone ||
      outcome.code === 'ACTION_ITEM_NOT_FOUND'
    )
      knownItemMissing(pendingId);
    else await readDetail();
  } finally {
    saving.value = false;
    emit('settled');
  }
}
async function showSource(card) {
  if (!(await close())) return;
  if (!current() || opened.value) return;
  props.board.revealSource?.(card);
}
watch(
  () => route.query.item,
  (id) => {
    if (props.offboard) return;
    // Internal navigation follows the selection already fenced by select().
    // A late router completion must not reactivate a row after a cross-section switch.
    const pending = pendingInternalQueries.get(
      router.options.history.state?.ohmyretroTaskQuery,
    );
    if (pending?.fullPath === route.fullPath && pending.item === (id ?? null))
      return;
    const nextId = isUuid(id) ? id.toLowerCase() : null;
    if (nextId === selectedId.value) return;
    if (isUuid(id)) {
      sourceFilter.value = null;
      select(nextId, false, false);
    } else if (selectedId.value && view.value !== 'editor') {
      ++windowSelectionIntent;
      ++selectionIntent;
      animateDetails.value = true;
      readSequence++;
      reading.value = false;
      activeDetailRead = null;
      selectedId.value = null;
      detail.value = null;
    }
  },
  { immediate: true },
);
watch([ready, authority, selectedItem], () => {
  if (!ready.value) {
    if (detail.value) detail.value = { ...detail.value, capabilities: null };
    reading.value = false;
    readSequence++;
  } else if (opened.value && selectedId.value) readDetail();
});
watch(
  () => props.board.visibilityEpoch?.value,
  () => {
    if (!sourceMasked.value) return;
    for (const [element, leaving] of leavingDetails) {
      element.remove();
      leaving.finish?.();
    }
    leavingDetails.clear();
  },
  { flush: 'sync' },
);
watch(canEdit, (allowed) => {
  if (allowed && view.value === 'editor') loadCandidates();
  if (!allowed) {
    candidateSequence++;
    candidates.value = [];
    candidatesLoading.value = false;
  }
});
watch(
  () => props.board.isCurrent(),
  (valid) => {
    if (!valid) {
      clearDiscardConfirmation();
      ++windowSelectionIntent;
      opened.value = false;
      detail.value = null;
      clearForm();
      deletion.clear();
      pendingStatus.value = null;
      statusUnknown.value = false;
    }
  },
);
async function guard(to, from) {
  // The original source editor does not follow the anchor board query.
  if (props.embedded && to.path === from.path) return true;
  // Saving/closing may update the URL to the selection already installed here.
  // This bypass is limited to that unchanged local selection, never another row.
  if (
    to.path === from.path &&
    (to.query.item ?? null) === selectedId.value &&
    !dirty.value &&
    [...pendingInternalQueries.values()].some(
      (target) =>
        target.fullPath === to.fullPath &&
        target.item === (to.query.item ?? null),
    )
  )
    return true;
  if (to.path === from.path && to.query.item === from.query.item) return true;
  if (!current()) return true;
  if (saving.value || deleting.value || deletion.confirming.value) return false;
  if (uncertain.value || statusUnknown.value || deleteUnknown.value) {
    if (to.path !== from.path) return false;
    clearForm(true);
    return true;
  }
  if (!(await allowDiscard(props.offboard))) return false;
  if (
    to.path !== from.path &&
    inherited.value &&
    !(await inherited.value.leave())
  )
    return false;
  clearForm();
  return true;
}
onBeforeRouteLeave(guard);
onBeforeRouteUpdate(guard);
function beforeUnload(event) {
  if (dirty.value || statusUnknown.value || deleteUnknown.value) {
    event.preventDefault();
    event.returnValue = '';
  }
}
window.addEventListener('beforeunload', beforeUnload);
onBeforeUnmount(() => {
  disposed = true;
  pendingInternalQueries.clear();
  ++windowSelectionIntent;
  ++selectionIntent;
  afterDetailsLeave();
  readSequence++;
  candidateSequence++;
  clearDiscardConfirmation();
  window.removeEventListener('beforeunload', beforeUnload);
  clearForm();
  deletion.clear();
  detail.value = null;
});
function canCloseSafely() {
  return (
    !dirty.value &&
    !saving.value &&
    !deleting.value &&
    !deletion.confirming.value &&
    !discard.value &&
    !uncertain.value &&
    !pendingStatus.value &&
    !statusUnknown.value &&
    !deleteUnknown.value
  );
}
watch(deleting, (value) => {
  if (!value) emit('settled');
});
defineExpose({
  closeDisabled,
  openList,
  create,
  select,
  close,
  canCloseSafely,
  rowDetail,
  collapseForSwitch,
});
</script>
<template>
  <component
    :is="embedded ? 'div' : Modal"
    v-if="opened && listVisible"
    class="action-items-dialog"
    :title="embedded ? undefined : t('app.actionItems.title')"
    @close="close"
    :close-disabled="embedded ? undefined : closeDisabled"
  >
    <div ref="listSurface" :aria-busy="reading || saving">
      <p
        v-if="errorText && view !== 'editor'"
        class="action-item-notice danger-text"
        role="alert"
      >
        {{ errorText }}
      </p>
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
          :disabled="saving || !ready || statusExpired"
          @click="status()"
        >
          {{ t('app.actionItems.retrySave') }}
        </button>
      </div>
      <div
        v-if="uncertain && view !== 'editor'"
        class="action-item-notice"
        role="status"
      >
        <p>
          {{
            t(
              metadataExpired
                ? 'errors.COMMAND_EXPIRED'
                : 'app.actionItems.unknown',
            )
          }}
        </p>
        <button
          type="button"
          class="button secondary"
          :disabled="saving || deleting || !ready || metadataExpired"
          @click="submitMetadata(uncertain)"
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
          :disabled="saving || deleting || !ready || deleteExpired"
          @click="deletion.retry()"
        >
          {{ t('app.actionItems.retryDelete') }}
        </button>
      </div>
      <template v-if="detailsOnly">
        <Transition
          appear
          name="action-item-expansion"
          :css="animateDetails"
          @before-enter="enterDetails"
          @before-leave="leaveDetails"
          @after-leave="afterDetailsLeave"
        >
          <div
            v-if="selectedId && detail"
            class="action-item-expansion"
            :data-action-item-id="detail.id"
          >
            <div class="action-item-expansion-content">
              <ActionItemDetails
                :item="detail"
                :hidden-metadata="hiddenMetadata"
                :people="people"
                :source="source"
                :hide-source="sourceMasked"
                :source-interactive="!offboard"
                :personal="offboard"
                :disabled="
                  reading ||
                  saving ||
                  busy ||
                  !ready ||
                  Boolean(pendingStatus) ||
                  deleting ||
                  deleteUnknown ||
                  Boolean(uncertain)
                "
                metadata
                @edit="edit"
                @status="status"
                @source="showSource"
                @delete="deletion.remove"
              />
            </div>
          </div>
        </Transition>
        <p v-if="reading && !detail" class="visually-hidden" role="status">
          {{ t('app.actionItems.loadingDetails') }}
        </p>
        <button
          v-if="readError"
          type="button"
          class="button secondary"
          @click="readDetail"
        >
          {{ t('app.retry') }}
        </button>
      </template>
      <section
        v-else
        class="current-action-items"
        :class="{
          'current-action-items-with-inherited':
            !embedded && inherited?.visible,
        }"
      >
        <div
          v-if="!embedded"
          class="action-items-section-heading"
          :class="{ 'has-action-items-refresh': hasRefresh }"
        >
          <div class="action-items-section-copy">
            <h3>{{ t('app.series.ownItems') }}</h3>
            <p class="muted action-item-intro">
              {{ t('app.actionItems.intro') }}
            </p>
            <p v-if="offboard && state.board.name" class="hint">
              {{ state.board.name }} ·
              {{ t(`ui.phase.${state.board.phase}`) }}
            </p>
            <p
              v-if="
                !canCreate && !offboard && createCaps?.createUnavailableReason
              "
              class="hint"
            >
              {{ t(`app.actionItems.${createCaps.createUnavailableReason}`) }}
            </p>
          </div>
          <div class="action-items-section-actions">
            <button
              v-if="hasRefresh"
              type="button"
              class="button secondary action-items-refresh"
              :aria-label="t('app.actionItems.refresh')"
              :title="t('app.actionItems.refresh')"
              :disabled="busy || refreshPending"
              @click="refreshAll"
            >
              <Icon name="refresh" :size="16" /><span
                class="action-items-refresh-label"
                >{{ t('app.refreshData') }}</span
              >
            </button>
            <button
              v-if="canCreate"
              type="button"
              class="button primary"
              @click="create()"
            >
              <Icon name="plus" :size="16" />{{ t('app.actionItems.newTitle') }}
            </button>
          </div>
        </div>
        <div v-if="!embedded && sourceFilter" class="action-item-list-toolbar">
          <button
            v-if="sourceFilter"
            type="button"
            class="text-button"
            @click="sourceFilter = null"
          >
            {{ t('app.actionItems.allItems') }}
          </button>
        </div>
        <p
          v-if="offboard && board.readFailure.value"
          class="action-item-notice"
          role="status"
        >
          {{ t('app.actionItems.stale') }}
        </p>
        <p v-if="sourceFilter" class="hint">
          {{ t('app.actionItems.linkedItems') }}
        </p>
        <p
          v-if="offboard && !board.loaded.value && board.loading.value"
          role="status"
        >
          {{ t('app.loading') }}
        </p>
        <div
          v-else-if="offboard && !board.loaded.value && board.readFailure.value"
          class="empty-state compact"
        >
          {{ t('app.unavailable') }}
        </div>
        <div v-else-if="!items.length" class="empty-state compact">
          <h3>{{ t('app.actionItems.empty') }}</h3>
          <p v-if="!offboard">{{ t('app.actionItems.emptyHint') }}</p>
        </div>
        <div v-else class="action-item-group">
          <div
            class="action-items-columns action-item-group-heading"
            aria-hidden="true"
          >
            <span>{{ t('app.actionItems.taskColumn') }}</span
            ><span>{{ t('app.actionItems.statusLabel') }}</span
            ><span>{{ t('app.actionItems.assignee') }}</span
            ><span>{{ t('app.actionItems.dueDate') }}</span>
          </div>
          <ul class="action-item-list">
            <li
              v-for="item in rowItems"
              :key="item.id"
              :class="{ 'is-overdue': actionItemOverdue(item) }"
            >
              <button
                type="button"
                class="action-item-row"
                :aria-expanded="selectedId === item.id"
                @click="select(item.id)"
              >
                <Icon
                  :name="selectedId === item.id ? 'down' : 'right'"
                  :size="16"
                /><strong>{{ item.title }}</strong
                ><span class="action-item-status" :data-status="item.status">{{
                  t(`app.actionItems.status.${item.status}`)
                }}</span
                ><span>{{
                  item.assignee
                    ? assigneeLabel(item.assignee, people)
                    : t('app.actionItems.unassigned')
                }}</span
                ><time
                  v-if="item.dueDate"
                  :datetime="item.dueDate"
                  :class="{
                    'action-item-due-overdue': actionItemOverdue(item),
                  }"
                  ><span class="action-item-calendar-date">{{
                    formatActionDate(item.dueDate, locale)
                  }}</span></time
                ><span v-else>{{ t('app.actionItems.noDue') }}</span>
              </button>
              <p
                v-if="selectedId === item.id && reading && !detail"
                role="status"
                class="visually-hidden"
              >
                {{ t('app.actionItems.loadingDetails') }}
              </p>
              <Transition
                name="action-item-expansion"
                :css="animateDetails"
                @before-enter="enterDetails"
                @before-leave="leaveDetails"
                @after-leave="afterDetailsLeave"
              >
                <div
                  v-if="selectedId === item.id && detail"
                  class="action-item-expansion"
                  :data-action-item-id="item.id"
                >
                  <div class="action-item-expansion-content">
                    <ActionItemDetails
                      :item="detail"
                      :hidden-metadata="['status', 'assignee', 'dueDate']"
                      :people="people"
                      :source="source"
                      :hide-source="sourceMasked"
                      :source-interactive="!offboard"
                      :personal="offboard"
                      :disabled="
                        reading ||
                        saving ||
                        busy ||
                        !ready ||
                        Boolean(pendingStatus) ||
                        deleting ||
                        deleteUnknown ||
                        Boolean(uncertain)
                      "
                      metadata
                      @edit="edit"
                      @status="status"
                      @source="showSource"
                      @delete="deletion.remove"
                    />
                  </div>
                </div>
              </Transition>
            </li>
          </ul>
        </div>
        <Transition
          name="action-item-expansion"
          :css="animateDetails"
          @before-enter="enterDetails"
          @before-leave="leaveDetails"
          @after-leave="afterDetailsLeave"
        >
          <section
            v-if="
              selectedId &&
              detail &&
              !items.some((item) => item.id === selectedId)
            "
            class="action-item-expansion action-item-overdue-fallback"
            :class="{ 'is-overdue': actionItemOverdue(detail) }"
            :data-action-item-id="detail.id"
          >
            <div class="action-item-expansion-content">
              <button
                type="button"
                class="action-item-row action-item-fallback-row"
                aria-expanded="true"
                @click="select(detail.id)"
              >
                <Icon name="down" :size="16" /><strong>{{
                  detail.title
                }}</strong>
              </button>
              <ActionItemDetails
                :item="detail"
                :people="people"
                :source="source"
                :hide-source="sourceMasked"
                :source-interactive="!offboard"
                :personal="offboard"
                :disabled="
                  reading ||
                  saving ||
                  busy ||
                  !ready ||
                  Boolean(pendingStatus) ||
                  deleting ||
                  deleteUnknown ||
                  Boolean(uncertain)
                "
                metadata
                @edit="edit"
                @status="status"
                @source="showSource"
                @delete="deletion.remove"
              />
            </div></section
        ></Transition>
        <button
          v-if="readError"
          type="button"
          class="button secondary"
          @click="readDetail"
        >
          {{ t('app.retry') }}
        </button>
      </section>
      <InheritedActionItems
        v-if="!embedded && (series || state.board.series)"
        ref="inherited"
        :board-id="state.board.id"
        :is-current="current"
        :request-selection="selectInherited"
        :external-refresh="hasRefresh"
        @anchor-denied="anchorDenied"
        @changed="(id) => emit('changed', id)"
        @source-denied="sourceDenied"
      />
    </div>
  </component>
  <Modal
    v-if="opened && view === 'editor'"
    class="action-items-dialog action-items-editor"
    :title="
      t(editingId ? 'app.actionItems.editTitle' : 'app.actionItems.newTitle')
    "
    :close-disabled="closeDisabled"
    :aria-busy="reading || saving"
    @close="back"
  >
    <form
      ref="editorForm"
      class="form-stack action-item-form"
      novalidate
      @input="errors.edited"
      @submit.prevent="save"
    >
      <p v-if="errorText" class="action-item-notice danger-text" role="alert">
        {{ errorText }}
      </p>
      <section v-if="editorSource" class="action-item-source">
        <div class="action-item-source-heading">
          <Icon name="link" :size="16" /><strong>{{
            t('app.actionItems.linkedCard')
          }}</strong>
        </div>
        <p class="action-item-source-text">{{ editorSource.text }}</p>
      </section>
      <p
        v-if="sourceId && !editorSourceCard && !editingId"
        class="action-item-notice"
        role="status"
      >
        {{ t('app.actionItems.sourceUnavailable') }}
        <button
          type="button"
          class="text-button"
          :disabled="saving || Boolean(uncertain)"
          @click="sourceId = null"
        >
          {{ t('app.actionItems.withoutSource') }}
        </button>
      </p>
      <p v-if="!canEdit && !reading" class="action-item-notice" role="status">
        {{ t('app.actionItems.readOnly') }}
      </p>
      <p v-if="hasConflict" class="action-item-notice" role="alert">
        {{ t('app.actionItems.conflict') }}
      </p>
      <section
        v-if="hasConflict && detail"
        class="action-item-conflict-current"
        :aria-label="t('app.actionItems.current')"
      >
        <h3>{{ t('app.actionItems.current') }}</h3>
        <h4>{{ detail.title }}</h4>
        <ActionItemDetails :item="conflictPreview" :people="people" disabled />
        <div class="action-item-controls action-item-conflict-actions">
          <button
            type="button"
            class="button secondary"
            :disabled="saving || reading || !ready || Boolean(uncertain)"
            @click="loadCurrentVersion"
          >
            {{ t('app.actionItems.loadCurrent') }}
          </button>
          <button
            type="button"
            class="button secondary"
            :disabled="saving || !canEdit || Boolean(uncertain)"
            @click="reapplyChanges"
          >
            {{ t('app.actionItems.reapply') }}
          </button>
        </div>
        <p class="hint">{{ t('app.actionItems.reapplyHint') }}</p>
      </section>
      <p v-if="uncertain" class="action-item-notice" role="status">
        {{
          t(
            metadataExpired
              ? 'errors.COMMAND_EXPIRED'
              : 'app.actionItems.unknown',
          )
        }}
      </p>
      <fieldset :disabled="saving || Boolean(uncertain) || !canEdit">
        <label
          >{{ t('app.actionItems.titleLabel')
          }}<input
            id="action-item-title"
            v-model="form.title"
            v-bind="errors.attributes('title')"
            required
            autocomplete="off"
        /></label>
        <FormError :error="errors.state" field="title" />
        <label
          >{{ t('app.actionItems.description')
          }}<textarea
            v-model="form.description"
            v-bind="errors.attributes('description')"
            rows="5"
            :aria-label="t('app.actionItems.description')"
          ></textarea
          ><small class="hint">{{
            t('app.actionItems.independent')
          }}</small></label
        >
        <FormError :error="errors.state" field="description" />
        <div class="action-item-fields">
          <div
            class="choice-field"
            role="group"
            :aria-label="t('app.actionItems.assignee')"
            tabindex="-1"
            v-bind="errors.attributes('assigneeId')"
          >
            <span>{{ t('app.actionItems.assignee') }}</span
            ><ChoiceDropdown
              v-model="form.assigneeId"
              :label="t('app.actionItems.assignee')"
              :options="assigneeOptions"
              :disabled="
                candidatesLoading || saving || Boolean(uncertain) || !canEdit
              "
              @update:model-value="
                errors.state.field === 'assigneeId' && errors.clear()
              "
            />
            <FormError :error="errors.state" field="assigneeId" />
          </div>
          <div
            class="choice-field"
            role="group"
            :aria-label="t('app.actionItems.dueDate')"
            tabindex="-1"
            v-bind="errors.attributes('dueDate')"
          >
            <span>{{ t('app.actionItems.dueDate') }}</span>
            <DateRangePicker
              selection-mode="single"
              :model-value="form.dueDate"
              :language="locale"
              :label="t('app.actionItems.dueDate')"
              :empty-label="t('app.actionItems.noDue')"
              :minimum="dueMin"
              :disabled="saving || Boolean(uncertain) || !canEdit"
              @open="detailToday = actionItemToday(detailToday || state.today)"
              @update:model-value="changeDueDate"
            />
            <small class="hint">{{ t('app.actionItems.dateHint') }}</small>
            <FormError :error="errors.state" field="dueDate" />
          </div>
        </div>
      </fieldset>
      <FormError :error="errors.state" />
      <p v-if="candidatesError" class="hint read-retry-notice" role="status">
        <span>{{ t('app.actionItems.candidatesFailed') }}</span>
        <button
          type="button"
          class="button secondary data-read-button"
          :disabled="candidatesLoading"
          @click="loadCandidates"
        >
          <Icon name="refresh" :size="16" />{{ t('app.retry') }}
        </button>
      </p>
      <p
        v-else-if="!candidatesLoading && !candidates.length && canEdit"
        class="hint"
      >
        {{ t('app.actionItems.noCandidates') }}
      </p>
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          :disabled="closeDisabled"
          @click="back"
        >
          {{ t('app.cancel') }}</button
        ><button
          type="submit"
          class="button primary"
          :disabled="
            saving ||
            metadataExpired ||
            busy ||
            !ready ||
            (!canEdit && !uncertain) ||
            (hasConflict && !uncertain) ||
            !dirty ||
            candidatesLoading ||
            Boolean(sourceId && !editorSourceCard && !editingId && !uncertain)
          "
        >
          {{
            saving
              ? t('app.saving')
              : t(uncertain ? 'app.actionItems.retrySave' : 'app.save')
          }}
        </button>
      </div>
    </form>
  </Modal>
</template>
