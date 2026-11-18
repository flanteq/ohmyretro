<script setup>
import { ref, reactive, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import {
  useRoute,
  useRouter,
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
} from 'vue-router';
import { api, cancelledRequest } from '../lib/api';
import { session, report, notify } from '../lib/session';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import { t, locale } from '../lib/i18n';
import {
  actionItemForm,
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
import { boardActionItemsReadDenied } from '../lib/http-action-items';
import { createActionItemDeletion } from '../lib/action-item-deletion';
import { applyBoardEvent } from '../lib/board-state';
import {
  actionItemToday,
  actionItemDueDateError,
  actionItemRatio,
} from '../lib/action-items';
const props = defineProps({ board: Object, offboard: Boolean });
const emit = defineEmits(['close', 'board-denied']);
const { state, ready, myRole, busy } = props.board;
const route = useRoute(),
  router = useRouter();
const opened = ref(false),
  view = ref('list'),
  sourceFilter = ref(null),
  selectedId = ref(null);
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
  draftBaseVersion = ref(null);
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
const todayUtc = computed(() =>
  actionItemToday(detailToday.value || state.todayUtc),
);
const original = computed(() =>
  initial.value ? JSON.parse(initial.value) : actionItemForm(),
);
const dueMin = computed(() =>
  form.dueDate &&
  form.dueDate === original.value.dueDate &&
  form.dueDate < todayUtc.value
    ? form.dueDate
    : todayUtc.value,
);
const deletion = createActionItemDeletion({
  isCurrent: current,
  command: (operation, payload) => props.board.command(operation, payload),
  readCurrent: async (id) => {
    const epoch = state.actionItemDeletion?.epoch;
    const result = await api(
      `/api/boards/${state.board.id}/action-items/${id}`,
    );
    if (!current() || epoch !== state.actionItemDeletion?.epoch)
      throw cancelledRequest();
    if (current()) {
      detailToday.value = result.todayUtc || '';
      if (selectedId.value === id) detail.value = result.actionItem;
    }
    return result.actionItem;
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
  report,
});
const deleting = deletion.busy;
const deleteUnknown = deletion.unknown;
const deleteExpired = deletion.expired;
let discardResolve,
  disposed = false,
  readSequence = 0,
  candidateSequence = 0;
let internalNavigation = 0;
let activeDetailRead;
let discardFocus;
watch(discard, async (value) => {
  if (value) {
    discardFocus = document.activeElement;
    await nextTick();
    document
      .querySelector('.action-item-discard button')
      ?.focus({ preventScroll: true });
  } else {
    await nextTick();
    if (discardFocus?.isConnected) discardFocus.focus({ preventScroll: true });
  }
});
function current() {
  return !disposed && props.board.isCurrent();
}
const dirty = computed(
  () =>
    view.value === 'editor' &&
    (JSON.stringify(form) !== initial.value || Boolean(uncertain.value)),
);
const items = computed(() =>
  sourceFilter.value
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
  state.cards.find(
    (card) =>
      card.id ===
      (view.value === 'editor' ? sourceId.value : detail.value?.sourceCardId),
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
function settleDiscard(accepted) {
  discard.value = false;
  const resolve = discardResolve;
  discardResolve = null;
  resolve?.(accepted);
}
function allowDiscard(includePendingStatus = false) {
  if (!dirty.value && !(includePendingStatus && statusUnknown.value))
    return Promise.resolve(true);
  if (discardResolve) return Promise.resolve(false);
  discard.value = true;
  return new Promise((resolve) => {
    discardResolve = resolve;
  });
}
function clearForm(preserveUncertain = false) {
  Object.assign(form, actionItemForm());
  initial.value = JSON.stringify(form);
  sourceId.value = null;
  editingId.value = null;
  draftBaseVersion.value = null;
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
  deletion.noticeDeleted(id);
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
  element.inert = true;
}
async function updateQuery(id, replace = false) {
  if (props.offboard) return;
  internalNavigation++;
  try {
    await router[replace ? 'replace' : 'push'](selectionQuery(id));
  } finally {
    internalNavigation--;
  }
}
async function close() {
  if (
    saving.value ||
    deleting.value ||
    deletion.confirming.value ||
    uncertain.value ||
    statusUnknown.value ||
    deleteUnknown.value
  )
    return;
  if (discard.value) return settleDiscard(false);
  if (!(await allowDiscard(props.offboard))) return;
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
    detail.value = result.actionItem;
    detailToday.value = result.todayUtc || '';
  } catch (error) {
    if (!current() || sequence !== readSequence) return;
    if ([403, 404].includes(error.status)) {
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
async function select(id, updateUrl = true, toggle = true) {
  if (saving.value || deleting.value || !(await allowDiscard())) return;
  const collapse = toggle && view.value === 'list' && selectedId.value === id;
  clearForm(Boolean(uncertain.value));
  opened.value = true;
  selectedId.value = collapse ? null : id;
  detail.value = null;
  readSequence++;
  reading.value = false;
  activeDetailRead = null;
  animateDetails.value = true;
  if (!props.offboard && updateUrl && route.query.item !== selectedId.value)
    await updateQuery(selectedId.value);
  else if (!collapse) await readDetail();
}
async function openList(cardId = null) {
  if (uncertain.value || statusUnknown.value || deleteUnknown.value) return;
  if (saving.value || !(await allowDiscard())) return;
  clearForm();
  sourceFilter.value = cardId;
  opened.value = true;
  const linked = cardId ? sourceActionItems(state.actionItems, cardId) : [];
  if (linked.length === 1) return select(linked[0].id, true, false);
  selectedId.value = null;
  detail.value = null;
  if (route.query.item) await updateQuery(null, true);
}
async function create(card = null) {
  if (
    uncertain.value ||
    statusUnknown.value ||
    deleteUnknown.value ||
    deleting.value
  )
    return;
  if (!canCreate.value || saving.value || !(await allowDiscard())) return;
  clearForm();
  opened.value = true;
  selectedId.value = null;
  detail.value = null;
  sourceId.value = card?.id || null;
  // A commitment has its own title. Only the description is offered as a starting point.
  form.description = card?.text || '';
  initial.value = JSON.stringify(form);
  view.value = 'editor';
  if (route.query.item) await updateQuery(null, true);
  await loadCandidates();
  await focusTitle();
}
async function edit() {
  if (
    uncertain.value ||
    statusUnknown.value ||
    deleteUnknown.value ||
    deleting.value
  )
    return;
  if (!detail.value?.capabilities?.canEditMetadata || reading.value) return;
  Object.assign(form, actionItemForm(detail.value));
  initial.value = JSON.stringify(form);
  editingId.value = detail.value.id;
  draftBaseVersion.value = detail.value.version;
  sourceId.value = detail.value.sourceCardId;
  view.value = 'editor';
  conflict.value = false;
  errorText.value = '';
  await loadCandidates();
  await focusTitle();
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
  sourceId.value = detail.value.sourceCardId;
  conflict.value = false;
  errorText.value = '';
  await focusTitle();
}
async function back() {
  if (uncertain.value || statusUnknown.value || deleteUnknown.value) return;
  if (saving.value || !(await allowDiscard())) return;
  clearForm();
  await nextTick();
  document
    .querySelector('.action-item-row[aria-expanded="true"]')
    ?.focus({ preventScroll: true });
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
  const invalid = uncertain.value
    ? ''
    : actionItemFormError(form, {
        initial: original.value,
        todayUtc: actionItemToday(detailToday.value || state.todayUtc),
      });
  if (invalid) {
    errorText.value = t(`app.actionItems.${invalid}`);
    return;
  }
  const submitted = editingId.value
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
  if (editingId.value && !Object.keys(submitted.payload.patch || {}).length) {
    clearForm();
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
  try {
    const outcome = await props.board.command(
      submitted.operation,
      submitted.payload,
    );
    if (!current()) return;
    if (boardCommandApplied(outcome)) {
      uncertain.value = null;
      const id = outcome.result?.refs?.actionItemId || editingId.value;
      clearForm();
      sourceFilter.value = null;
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
      await nextTick();
      document
        .querySelector('.action-item-row[aria-expanded="true"]')
        ?.focus({ preventScroll: true });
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
      if (
        outcome.details?.issues?.some(
          (issue) => issue.field === 'dueDate' && issue.code === 'DATE_IN_PAST',
        )
      )
        errorText.value = t('app.actionItems.dateInPast');
      if (outcome.code === 'ACTION_ITEM_NOT_FOUND')
        knownItemMissing(submitted.payload.actionItemId);
      report(boardCommandError(outcome));
    }
  } finally {
    saving.value = false;
  }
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
      actionItemId: detail.value.id,
      expectedVersion: detail.value.version,
      status: nextStatus,
    };
  }
  const pendingId = pendingStatus.value.actionItemId;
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
    if (!boardCommandApplied(outcome)) report(boardCommandError(outcome));
    if (
      outcome.result?.resourceGone ||
      outcome.code === 'ACTION_ITEM_NOT_FOUND'
    )
      knownItemMissing(pendingId);
    else await readDetail();
  } finally {
    saving.value = false;
  }
}
async function showSource(card) {
  await close();
  if (opened.value) return;
  props.board.revealSource?.(card);
}
watch(
  () => route.query.item,
  (id) => {
    if (props.offboard) return;
    const nextId = isUuid(id) ? id.toLowerCase() : null;
    if (nextId !== selectedId.value) {
      animateDetails.value = true;
      readSequence++;
      reading.value = false;
      activeDetailRead = null;
    }
    if (isUuid(id)) {
      sourceFilter.value = null;
      opened.value = true;
      selectedId.value = id.toLowerCase();
      clearForm(Boolean(uncertain.value));
      readDetail();
    } else if (selectedId.value && view.value !== 'editor') {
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
  if (internalNavigation) return true;
  if (to.path === from.path && to.query.item === from.query.item) return true;
  if (!current()) return true;
  if (saving.value || deleting.value || deletion.confirming.value) return false;
  if (uncertain.value || statusUnknown.value || deleteUnknown.value) {
    if (to.path !== from.path) return false;
    clearForm(true);
    return true;
  }
  const allowed = await allowDiscard(props.offboard);
  if (allowed) clearForm();
  return allowed;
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
  readSequence++;
  candidateSequence++;
  settleDiscard(false);
  window.removeEventListener('beforeunload', beforeUnload);
  clearForm();
  deletion.clear();
  detail.value = null;
});
defineExpose({ openList, create, select });
</script>
<template>
  <Modal
    v-if="opened"
    class="action-items-dialog"
    :class="{ 'action-items-editor': view === 'editor' }"
    :title="
      t(
        view === 'editor'
          ? editingId
            ? 'app.actionItems.editTitle'
            : 'app.actionItems.newTitle'
          : 'app.actionItems.title',
      )
    "
    @close="close"
  >
    <div v-if="discard" class="action-item-discard" role="alert">
      <p>{{ t('app.actionItems.discardTitle') }}</p>
      <div class="modal-actions">
        <button
          type="button"
          class="button secondary"
          autofocus
          @click="settleDiscard(false)"
        >
          {{ t('app.actionItems.keepEditing') }}</button
        ><button
          type="button"
          class="button danger"
          @click="settleDiscard(true)"
        >
          {{ t('app.actionItems.discard') }}
        </button>
      </div>
    </div>
    <div :inert="discard || undefined" :aria-busy="reading || saving">
      <p v-if="errorText" class="action-item-notice danger-text" role="alert">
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
          class="button secondary"
          :disabled="saving || deleting || !ready || deleteExpired"
          @click="deletion.retry()"
        >
          {{ t('app.actionItems.retryDelete') }}
        </button>
      </div>
      <template v-if="view === 'list'">
        <p class="muted action-item-intro">{{ t('app.actionItems.intro') }}</p>
        <p v-if="offboard && state.board.name" class="hint">
          {{ state.board.name }} · {{ t(`ui.phase.${state.board.phase}`) }}
        </p>
        <div class="action-item-list-toolbar">
          <span class="hint"
            >{{ t('app.actionItems.done') }} /
            {{ t('app.actionItems.total') }} ·
            {{ actionItemRatio(items) }}</span
          >
          <button
            v-if="canCreate"
            type="button"
            class="button primary"
            @click="create()"
          >
            <Icon name="plus" />{{ t('app.actionItems.create') }}
          </button>
          <p
            v-else-if="!offboard && createCaps?.createUnavailableReason"
            class="hint"
          >
            {{ t(`app.actionItems.${createCaps.createUnavailableReason}`) }}
          </p>
          <button
            v-if="sourceFilter"
            type="button"
            class="text-button"
            @click="sourceFilter = null"
          >
            {{ t('app.actionItems.allItems') }}
          </button>
          <button
            v-if="offboard"
            type="button"
            class="text-button"
            :disabled="busy"
            @click="board.refresh()"
          >
            <Icon name="refresh" :size="16" />{{ t('app.actionItems.refresh') }}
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
        <ul v-else class="action-item-list">
          <li v-for="item in items" :key="item.id">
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
                :class="{ 'action-item-due-overdue': actionItemOverdue(item) }"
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
            >
              <div
                v-if="selectedId === item.id && detail"
                class="action-item-expansion"
              >
                <div class="action-item-expansion-content">
                  <ActionItemDetails
                    :item="detail"
                    :people="people"
                    :source="source"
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
        <Transition
          name="action-item-expansion"
          :css="animateDetails"
          @before-enter="enterDetails"
          @before-leave="leaveDetails"
        >
          <section
            v-if="
              selectedId &&
              detail &&
              !items.some((item) => item.id === selectedId)
            "
            class="action-item-expansion"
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
      </template>
      <form v-else class="form-stack action-item-form" @submit.prevent="save">
        <div class="action-item-source">
          <Icon name="link" :size="16" /><span>{{
            source?.text ||
            detail?.sourceCard?.text ||
            t('app.actionItems.noSource')
          }}</span>
        </div>
        <p
          v-if="sourceId && !source && !editingId"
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
          <ActionItemDetails
            :item="conflictPreview"
            :people="people"
            disabled
          />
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
              required
              autocomplete="off"
          /></label>
          <label
            >{{ t('app.actionItems.description')
            }}<textarea
              v-model="form.description"
              rows="5"
              :aria-label="t('app.actionItems.description')"
            ></textarea
            ><small class="hint">{{
              t('app.actionItems.independent')
            }}</small></label
          >
          <div class="action-item-fields">
            <div class="choice-field">
              <span>{{ t('app.actionItems.assignee') }}</span
              ><ChoiceDropdown
                v-model="form.assigneeId"
                :label="t('app.actionItems.assignee')"
                :options="assigneeOptions"
                :disabled="
                  candidatesLoading || saving || Boolean(uncertain) || !canEdit
                "
              />
            </div>
            <label
              >{{ t('app.actionItems.dueDate')
              }}<input
                v-model="form.dueDate"
                type="date"
                :min="dueMin"
                max="9999-12-31"
                @focus="
                  detailToday = actionItemToday(detailToday || state.todayUtc)
                "
                @change="
                  errorText = actionItemDueDateError(form, original, todayUtc)
                    ? t('app.actionItems.dateInPast')
                    : ''
                "
                :aria-label="t('app.actionItems.dueDate')"
              /><small class="hint">{{
                t('app.actionItems.dateHint')
              }}</small></label
            >
          </div>
        </fieldset>
        <p v-if="candidatesError" class="hint" role="status">
          {{ t('app.actionItems.candidatesFailed') }}
          <button type="button" class="text-button" @click="loadCandidates">
            {{ t('app.retry') }}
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
            :disabled="saving"
            @click="back"
          >
            {{ t('app.actionItems.backToList') }}</button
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
              Boolean(sourceId && !source && !editingId && !uncertain)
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
    </div>
  </Modal>
</template>
