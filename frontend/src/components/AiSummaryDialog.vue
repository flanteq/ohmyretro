<script setup>
import {
  computed,
  ref,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
  useId,
  defineAsyncComponent,
} from 'vue';
import Modal from './Modal.vue';
import AiSummaryContent from './AiSummaryContent.vue';
import Icon from './Icon.vue';
import HintTooltip from './HintTooltip.vue';
import { t, locale } from '../lib/i18n';
import { aiErrorMessage } from '../lib/ai-summary-i18n';
import { boardTime } from '../lib/board-command';
import { formatInstant } from '../lib/display-time';
import {
  confirmAction,
  confirmation,
  dismissConfirmation,
} from '../lib/confirmation';
import {
  AI_DELETE_OPERATION,
  AI_CONFIRM_FRESHNESS_OPERATION,
  aiFreshnessTarget,
  validAiFreshnessContext,
} from '../lib/ai-summary';
import {
  literalSummaryDocument,
  literalEditorText,
} from '../lib/summary-editor-adapter';
const AiSummaryEditor = defineAsyncComponent(
  () => import('./AiSummaryEditor.vue'),
);
let summaryCodec;

const props = defineProps({
  resource: { type: Object, required: true },
  boardName: String,
  role: String,
  phase: String,
});
const emit = defineEmits(['close']);
const state = props.resource.state;
const confirmationPending = ref(false);
const closeDisabled = computed(
  () => state.busy || state.sourceLoading || confirmationPending.value,
);
const consenting = ref(false),
  now = ref(boardTime());
let clock,
  deleteConfirmation,
  savedObserver,
  savedFrame = 0,
  viewerDisposed = false;
const viewerContent = ref(null),
  savedSection = ref(null),
  summaryScroll = ref(null),
  summaryText = ref(null),
  moreBelow = ref(false),
  compactViewer = ref(false),
  readingRoom = ref(null);
const scrollHintId = useId();
const emptyBoardHintId = useId();
const m = (key) => t(`app.aiSummary.${key}`);
const editing = ref(false),
  codeMode = ref(false),
  editTarget = ref(null),
  editText = ref(''),
  editFormat = ref('plain_text'),
  editDocument = ref(null),
  editError = ref(''),
  editorWarning = ref(''),
  editorKey = ref(0),
  editorRef = ref(null);
let codeEntryText, codeEntryFormat;
let visualBase = null,
  editConfirmation;
const editDirty = computed(() =>
  Boolean(
    editTarget.value &&
    (editText.value !== editTarget.value.sourceText ||
      editFormat.value !== editTarget.value.sourceFormat ||
      editError.value),
  ),
);
const seenFreshnessTarget = ref(null),
  bindingRefreshing = ref(false),
  freshnessNotice = ref('');
watch(
  () => state.data,
  (value) => {
    // Background reads must never certify a board state the owner did not
    // deliberately accept as the basis for this action.
    if (!seenFreshnessTarget.value)
      seenFreshnessTarget.value = aiFreshnessTarget(value);
  },
  { immediate: true },
);
const freshnessRecovery = computed(
  () => state.editorRecovery?.operation === AI_CONFIRM_FRESHNESS_OPERATION,
);
const editLocked = computed(
  () =>
    state.busy ||
    state.sourceLoading ||
    Boolean(state.editorRecovery) ||
    !state.fresh ||
    !state.data?.capabilities.canEditResult ||
    !validAiFreshnessContext(editTarget.value) ||
    (editTarget.value &&
      editTarget.value.lifecycleGeneration !==
        props.resource.lifecycleGeneration) ||
    props.role !== 'owner',
);
const normalized = (doc) =>
  JSON.stringify(summaryCodec.normalizeSummaryDocument(doc));
function setVisualBase() {
  editDocument.value =
    summaryCodec.parseSummarySource(editText.value, editFormat.value) ||
    literalSummaryDocument(editText.value);
  visualBase = {
    text: editText.value,
    format: editFormat.value,
    document: normalized(editDocument.value),
  };
  editorKey.value++;
}
async function beginEdit() {
  freshnessNotice.value = '';
  if (
    props.role !== 'owner' ||
    state.busy ||
    state.recovery ||
    state.editorRecovery ||
    !state.data?.capabilities.canEditResult
  )
    return;
  const source = await props.resource.readSource();
  if (!source || !props.resource.isCurrent() || props.role !== 'owner') return;
  summaryCodec ||= (await import('../../../scripts/ai-summary-document.cjs'))
    .default;
  if (!props.resource.isCurrent() || props.role !== 'owner') return;
  const currentSaved = state.data?.savedResult;
  if (
    !currentSaved ||
    !state.fresh ||
    !state.data.capabilities.canEditResult ||
    currentSaved.generationId !== source.generationId ||
    currentSaved.contentRevision !== source.contentRevision ||
    props.resource.lifecycleGeneration !== source.lifecycleGeneration
  )
    return;
  editTarget.value = { ...source };
  editText.value = source.sourceText;
  editFormat.value = source.sourceFormat;
  editError.value = '';
  codeMode.value = false;
  setVisualBase();
  editing.value = true;
  await nextTick();
  editorRef.value?.focus();
}
function visualChanged(document) {
  if (codeMode.value) return;
  editorWarning.value = '';
  editDocument.value = document;
  if (normalized(document) === visualBase.document) {
    editText.value = visualBase.text;
    editFormat.value = visualBase.format;
    editError.value = '';
    return;
  }
  const plain =
    editFormat.value === 'plain_text' ? literalEditorText(document) : null;
  const source =
    plain === null ? summaryCodec.serializeSummaryEditV2(document) : plain;
  if (source === null) {
    editError.value = m('documentInvalid');
    return;
  }
  editText.value = source;
  if (plain === null) editFormat.value = 'limited_markdown_edit_v2';
  editError.value = '';
}
function toggleCode() {
  if (!codeMode.value) {
    if (editError.value) return;
    codeEntryText = editText.value;
    codeEntryFormat = editFormat.value;
    codeMode.value = true;
  } else {
    if (
      editText.value !== codeEntryText ||
      editFormat.value !== codeEntryFormat
    )
      setVisualBase();
    codeMode.value = false;
    nextTick(() => editorRef.value?.focus());
  }
}
function codeChanged(event) {
  editorWarning.value = '';
  editText.value = event.target.value;
  editError.value =
    !summaryCodec.withinTextLimit(editText.value) ||
    (editFormat.value === 'limited_markdown_edit_v2' &&
      !summaryCodec.parseSummarySource(editText.value, editFormat.value))
      ? m('documentInvalid')
      : '';
}
function discardEdit() {
  editing.value = false;
  editTarget.value = null;
  editText.value = '';
  editDocument.value = null;
  editError.value = '';
  visualBase = null;
  editorWarning.value = '';
}
async function confirmDiscard() {
  if (confirmationPending.value || viewerDisposed) return false;
  if (!editDirty.value && !state.editorRecovery) return true;
  confirmationPending.value = true;
  const pending = confirmAction(m('discardTitle'), {
    cancelLabel: t('app.keepEditing'),
    message: state.editorRecovery ? m('discardUnknown') : m('discardMessage'),
    confirmLabel: m('discard'),
    danger: true,
  });
  const own = (editConfirmation = confirmation.value);
  const accepted = await pending;
  confirmationPending.value = false;
  if (editConfirmation === own) editConfirmation = null;
  return accepted && !viewerDisposed && props.resource.isCurrent();
}
async function cancelEdit() {
  if (state.busy || !(await confirmDiscard())) return;
  props.resource.discardEditorRecovery();
  discardEdit();
}
async function saveEdit() {
  if (
    !editing.value ||
    editLocked.value ||
    editError.value ||
    !editText.value.trim()
  )
    return;
  freshnessNotice.value = '';
  if (
    await props.resource.editResult({
      ...editTarget.value,
      sourceText: editText.value,
      sourceFormat: editFormat.value,
    })
  ) {
    discardEdit();
    seenFreshnessTarget.value = state.acceptedResultBinding;
  }
}
async function recoverEdit(action) {
  if (await props.resource[action]()) {
    discardEdit();
    seenFreshnessTarget.value =
      state.acceptedResultBinding || aiFreshnessTarget(state.data);
  }
}
async function confirmFreshness() {
  if (viewerDisposed || bindingRefreshing.value) return;
  freshnessNotice.value = '';
  if (await props.resource.confirmFreshness(seenFreshnessTarget.value))
    seenFreshnessTarget.value = state.acceptedResultBinding;
}
async function refreshFreshnessBinding() {
  if (viewerDisposed || bindingRefreshing.value) return;
  bindingRefreshing.value = true;
  const target = editing.value ? editTarget.value : seenFreshnessTarget.value;
  try {
    const binding = await props.resource.refreshFreshnessBinding(target);
    if (!binding || viewerDisposed || props.role !== 'owner') return;
    if (editing.value) editTarget.value = { ...editTarget.value, ...binding };
    else seenFreshnessTarget.value = binding;
    freshnessNotice.value = m('freshnessReloaded');
  } finally {
    bindingRefreshing.value = false;
  }
}
async function revertEdit() {
  if (
    viewerDisposed ||
    confirmationPending.value ||
    props.role !== 'owner' ||
    !state.data?.capabilities.canRevertResult ||
    state.busy ||
    state.recovery ||
    state.editorRecovery
  )
    return;
  const source = await props.resource.readSource();
  if (!source || viewerDisposed || !props.resource.isCurrent()) return;
  confirmationPending.value = true;
  const pending = confirmAction(m('revertTitle'), {
    message: m('revertMessage'),
    confirmLabel: m('revert'),
    danger: true,
  });
  const own = (editConfirmation = confirmation.value);
  const accepted = await pending;
  confirmationPending.value = false;
  if (editConfirmation === own) editConfirmation = null;
  if (
    accepted &&
    !viewerDisposed &&
    props.resource.isCurrent() &&
    props.role === 'owner'
  )
    if (await props.resource.revertResult(source))
      seenFreshnessTarget.value = aiFreshnessTarget(state.data);
}
const savedViewer = computed(
  () => !consenting.value && Boolean(state.data?.savedResult),
);
function fixedHeight(element, flexibleChild) {
  const style = getComputedStyle(element);
  const number = (value) => Number.parseFloat(value) || 0;
  const children = [...element.children].filter(
    (child) =>
      child.getClientRects().length &&
      getComputedStyle(child).position !== 'fixed',
  );
  return (
    number(style.paddingTop) +
    number(style.paddingBottom) +
    number(style.borderTopWidth) +
    number(style.borderBottomWidth) +
    number(style.rowGap) * Math.max(0, children.length - 1) +
    children.reduce((height, child) => {
      if (child === flexibleChild) return height;
      const childStyle = getComputedStyle(child);
      return (
        height +
        child.getBoundingClientRect().height +
        number(childStyle.marginTop) +
        number(childStyle.marginBottom)
      );
    }, 0)
  );
}
function measureSavedLayout() {
  const scroll = summaryScroll.value;
  const content = viewerContent.value;
  const section = savedSection.value;
  const dialog = content?.closest('dialog');
  if (!savedViewer.value || !scroll || !section || !dialog) {
    moreBelow.value = false;
    compactViewer.value = false;
    return;
  }
  const chrome =
    fixedHeight(dialog, content) +
    fixedHeight(content, section) +
    fixedHeight(section, scroll.parentElement);
  const room = Math.floor(
    (window.visualViewport?.height || window.innerHeight) - 40 - chrome,
  );
  const nextRoom = Math.max(0, room);
  if (readingRoom.value !== nextRoom) readingRoom.value = nextRoom;
  if (compactViewer.value !== room < 160) compactViewer.value = room < 160;
  const nextMore =
    scroll.scrollHeight > scroll.clientHeight + 2 &&
    scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 2;
  if (moreBelow.value !== nextMore) moreBelow.value = nextMore;
}
function updateSavedLayout() {
  if (viewerDisposed || savedFrame) return;
  savedFrame = requestAnimationFrame(() => {
    savedFrame = 0;
    if (!viewerDisposed) measureSavedLayout();
  });
}
function observeSavedLayout() {
  savedObserver?.disconnect();
  const content = viewerContent.value;
  for (const element of [
    summaryScroll.value,
    summaryText.value,
    content,
    content?.closest('dialog'),
  ])
    if (element) savedObserver?.observe(element);
  updateSavedLayout();
}
watch([summaryScroll, summaryText], observeSavedLayout, { flush: 'post' });
watch(
  () => state.data?.savedResult?.generationId,
  async () => {
    await nextTick();
    if (summaryScroll.value) summaryScroll.value.scrollTop = 0;
    updateSavedLayout();
  },
);
const expiredDelete = computed(
  () =>
    state.recovery?.operation === AI_DELETE_OPERATION &&
    state.expiredDeleteCommandId === state.recovery.commandId,
);
const recoveryMessage = computed(() =>
  state.busy || state.recoveryBusy
    ? m('working')
    : expiredDelete.value
      ? m('deleteExpired')
      : m(
          state.recovery?.operation === AI_DELETE_OPERATION
            ? 'deleteRecovery'
            : 'recovery',
        ),
);
const expired = computed(
  () => state.preview && now.value >= Date.parse(state.preview.expiresAt),
);
const quota = computed(
  () => state.preview?.quota || state.errorDetails || state.data?.quota,
);
const showDeleteResult = computed(
  () =>
    props.role === 'owner' &&
    state.data?.savedResult &&
    (state.data.capabilities.canDeleteResult === true ||
      (state.data.activeJob &&
        state.data.capabilities.canDeleteResult === false)),
);
const showGenerate = computed(
  () =>
    props.role === 'owner' &&
    state.data &&
    !state.data.activeJob &&
    !state.recovery,
);
const previewRecipient = computed(() => {
  const route = state.preview?.route;
  return route
    ? route.recipient.origin +
        (route.source === 'server_default' ? '' : route.recipient.basePath)
    : '';
});
const previewQuotaMessage = computed(
  () =>
    ({
      system_daily: 'systemQuota',
      personal_exempt: 'personalQuota',
    })[state.preview?.quota?.kind],
);
const time = (value) =>
  value
    ? formatInstant(value, locale.value, {
        dateStyle: 'medium',
        timeStyle: 'short',
      })
    : '';
const quotaTime = (value) => {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat(locale.value, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: quota.value?.timeZone || 'UTC',
    }).format(new Date(value));
  } catch {
    return '';
  }
};
async function prepare() {
  consenting.value = true;
  await props.resource.prepare();
}
function back() {
  consenting.value = false;
  props.resource.clearPreview();
}
async function confirm() {
  await props.resource.confirm();
  if (state.recovery || !state.preview) consenting.value = false;
}
async function deleteSavedResult() {
  const target = state.data?.savedResult?.generationId;
  const targetContentRevision = state.data?.savedResult?.contentRevision;
  const targetLifecycle = props.resource.lifecycleGeneration;
  if (
    viewerDisposed ||
    confirmationPending.value ||
    props.role !== 'owner' ||
    !state.fresh ||
    !state.data?.capabilities.canDeleteResult ||
    state.busy ||
    state.recovery
  )
    return;
  confirmationPending.value = true;
  const pending = confirmAction(m('deleteConfirmTitle'), {
    cancelLabel: t('app.doNotDelete'),
    message: m('deleteConfirmMessage'),
    confirmLabel: m('deleteResult'),
    danger: true,
  });
  const own = (deleteConfirmation = confirmation.value);
  const accepted = await pending;
  confirmationPending.value = false;
  if (deleteConfirmation === own) deleteConfirmation = null;
  if (
    !accepted ||
    viewerDisposed ||
    !props.resource.isCurrent() ||
    props.role !== 'owner'
  )
    return;
  const deleted = await props.resource.deleteResult(
    target,
    targetLifecycle,
    targetContentRevision,
  );
  await restoreDeleteFocus(target, deleted);
}
async function restoreDeleteFocus(target, deleted) {
  if (deleted !== true) return;
  if (state.data?.savedResult?.generationId === target) return;
  await restoreViewerFocus();
}
async function restoreViewerFocus() {
  await nextTick();
  const focus = document.activeElement;
  if (
    props.resource.isCurrent() &&
    props.role === 'owner' &&
    !state.recovery &&
    (!focus?.isConnected || focus === document.body)
  )
    viewerContent.value?.focus({ preventScroll: true });
}
async function showCurrentResult() {
  if (await props.resource.showCurrentResult()) await restoreViewerFocus();
}
async function recoverCommand(action) {
  const target =
    state.recovery?.operation === AI_DELETE_OPERATION
      ? state.recovery.generationId
      : null;
  const deleted = await props.resource[action]();
  if (target) await restoreDeleteFocus(target, deleted);
}
function clearDeleteConfirmation() {
  if (deleteConfirmation && confirmation.value === deleteConfirmation)
    dismissConfirmation();
  deleteConfirmation = null;
}
async function close() {
  if (closeDisabled.value || viewerDisposed || !props.resource.isCurrent())
    return;
  if (
    (editing.value || (state.editorRecovery && !freshnessRecovery.value)) &&
    (state.busy || !(await confirmDiscard()))
  )
    return;
  if (closeDisabled.value || viewerDisposed || !props.resource.isCurrent())
    return;
  props.resource.discardEditorRecovery();
  discardEdit();
  props.resource.closeOverlay();
  emit('close');
}
watch(
  () => props.role,
  () => {
    clearDeleteConfirmation();
    if (editConfirmation && confirmation.value === editConfirmation)
      dismissConfirmation();
    editConfirmation = null;
    discardEdit();
    seenFreshnessTarget.value = null;
    freshnessNotice.value = '';
    consenting.value = false;
    props.resource.authorityChanged();
    props.resource.read();
  },
);
onMounted(() => {
  savedObserver = new ResizeObserver(updateSavedLayout);
  observeSavedLayout();
  window.addEventListener('resize', updateSavedLayout);
  window.visualViewport?.addEventListener('resize', updateSavedLayout);
  props.resource.start();
  clock = setInterval(() => (now.value = boardTime()), 1000);
});
onBeforeUnmount(() => {
  viewerDisposed = true;
  cancelAnimationFrame(savedFrame);
  savedObserver?.disconnect();
  window.removeEventListener('resize', updateSavedLayout);
  window.visualViewport?.removeEventListener('resize', updateSavedLayout);
  clearInterval(clock);
  clearDeleteConfirmation();
  if (editConfirmation && confirmation.value === editConfirmation)
    dismissConfirmation();
});
</script>

<template>
  <Modal
    :title="consenting ? m('confirmTitle') : m('title')"
    class="ai-summary-dialog"
    :close-disabled="closeDisabled"
    :class="{
      'ai-consent-dialog': consenting,
      'ai-saved-viewer': savedViewer,
      'ai-saved-compact': savedViewer && compactViewer,
      'ai-editor-dialog': editing,
    }"
    @close="close"
  >
    <p class="ai-board-name">{{ boardName }}</p>
    <div
      ref="viewerContent"
      class="ai-summary-content"
      tabindex="-1"
      :aria-busy="state.busy || state.previewBusy"
    >
      <div v-if="state.editorRecovery" class="ai-notice" role="status">
        <p>{{ m(freshnessRecovery ? 'freshnessRecovery' : 'editRecovery') }}</p>
        <div class="ai-actions">
          <button
            type="button"
            class="button secondary"
            :disabled="state.busy"
            @click="recoverEdit('recoverEditor')"
          >
            {{ m('checkAgain') }}
          </button>
          <button
            type="button"
            class="text-button"
            :disabled="state.busy"
            @click="recoverEdit('retryEditor')"
          >
            {{ m('retrySame') }}
          </button>
        </div>
      </div>
      <template v-if="consenting">
        <p v-if="state.previewBusy" role="status">{{ m('loading') }}</p>
        <template v-if="state.preview">
          <dl class="ai-route-meta">
            <dt>{{ m('source') }}</dt>
            <dd>
              {{
                m(
                  state.preview.route.source === 'server_default'
                    ? 'server'
                    : 'personal',
                )
              }}
            </dd>
            <dt>{{ m('provider') }}</dt>
            <dd>{{ state.preview.route.provider }}</dd>
            <dt>{{ m('recipient') }}</dt>
            <dd>
              {{ previewRecipient
              }}<span
                v-if="!state.preview.route.recipient.downstreamKnown"
                class="hint"
                >{{ m('upstreamUnknown') }}</span
              >
            </dd>
            <dt>{{ m('model') }}</dt>
            <dd>{{ state.preview.route.model }}</dd>
            <dt>{{ m('connection') }}</dt>
            <dd>{{ m(state.preview.route.transportMode) }}</dd>
            <dt>{{ m('data') }}</dt>
            <dd>{{ m('dataScope') }}</dd>
          </dl>
          <p class="ai-notice">{{ m('disclosure') }} {{ m('privacy') }}</p>
          <p v-if="previewQuotaMessage">
            {{
              m(previewQuotaMessage).replace(
                '{limit}',
                state.preview.quota.limit ?? 1,
              )
            }}
          </p>
          <p class="hint">
            {{
              m(state.preview.route.authMode === 'none' ? 'noAuthCost' : 'cost')
            }}
          </p>
          <p class="hint">{{ m('freezeHint') }}</p>
          <p v-if="expired" class="ai-notice" role="status">
            {{ m('previewExpired') }}
          </p>
        </template>
        <div class="ai-actions">
          <button
            class="button secondary"
            type="button"
            :disabled="state.busy"
            @click="back"
          >
            {{ m('back') }}</button
          ><button
            v-if="state.preview && !expired"
            class="button primary"
            type="button"
            data-ai-owner
            :disabled="
              state.busy ||
              !state.fresh ||
              !state.data?.capabilities.canGenerate
            "
            @click="confirm"
          >
            {{ state.busy ? m('working') : m('confirm') }}</button
          ><button
            v-else-if="!state.previewBusy"
            class="button primary"
            type="button"
            :disabled="
              state.busy ||
              !state.fresh ||
              !state.data?.capabilities.canGenerate
            "
            @click="prepare"
          >
            {{ t('app.retry') }}
          </button>
        </div>
      </template>
      <section
        v-else-if="editing"
        ref="savedSection"
        class="ai-saved-result ai-edit-result"
      >
        <div class="ai-editor-heading">
          <h3>{{ m('editResult') }}</h3>
          <button
            type="button"
            class="button secondary"
            :aria-pressed="codeMode"
            :disabled="
              state.busy || Boolean(state.editorRecovery) || Boolean(editError)
            "
            @click="toggleCode"
          >
            {{ codeMode ? m('visualMode') : m('codeMode') }}
          </button>
        </div>
        <p v-if="editTarget?.sourceFormat === 'plain_text'" class="hint">
          {{ m('literalHint') }}
        </p>
        <div class="ai-saved-reading">
          <div ref="summaryScroll" class="ai-saved-scroll ai-edit-scroll">
            <AiSummaryEditor
              v-show="!codeMode"
              :key="editorKey"
              ref="editorRef"
              :document="editDocument"
              :disabled="editLocked"
              @change="visualChanged"
              @invalid="editorWarning = m('documentInvalid')"
            />
            <label v-show="codeMode" class="ai-code-field"
              ><span class="visually-hidden">{{ m('codeText') }}</span
              ><textarea
                :value="editText"
                :disabled="editLocked"
                spellcheck="false"
                autocapitalize="off"
                autocomplete="off"
                @input="codeChanged"
              />
            </label>
          </div>
        </div>
        <p v-if="editError || editorWarning" class="ai-notice" role="status">
          {{ editError || editorWarning }}
        </p>
        <p v-if="state.data?.activeJob" class="ai-notice" role="status">
          {{ m('freezeHint') }}
        </p>
        <p class="hint">{{ m('saveFreshnessHint') }}</p>
        <p
          v-if="!validAiFreshnessContext(editTarget)"
          class="ai-notice"
          role="status"
        >
          {{ m('freshnessUnavailable') }}
        </p>
        <div class="ai-actions ai-viewer-actions">
          <button
            type="button"
            class="button secondary"
            :disabled="state.busy"
            @click="cancelEdit"
          >
            {{ m('cancelEdit') }}
          </button>
          <button
            type="button"
            class="button primary"
            :disabled="
              editLocked ||
              Boolean(editError) ||
              (!editDirty && state.data?.savedResult?.state !== 'stale') ||
              !editText.trim()
            "
            @click="saveEdit"
          >
            {{ state.busy ? m('working') : m('saveEdit') }}
          </button>
        </div>
      </section>
      <template v-else>
        <p v-if="state.loading && !state.data" role="status">
          {{ m('loading') }}
        </p>
        <div
          v-if="state.recovery && role === 'owner'"
          class="ai-notice"
          role="status"
        >
          <p>{{ recoveryMessage }}</p>
          <div class="ai-actions">
            <button
              v-if="expiredDelete"
              type="button"
              class="button secondary ai-delete-show-current"
              :disabled="state.busy || state.recoveryBusy"
              @click="showCurrentResult"
            >
              {{ m('showCurrent') }}
            </button>
            <button
              class="button secondary"
              type="button"
              :disabled="state.recoveryBusy || state.busy"
              @click="recoverCommand('recover')"
            >
              {{ m('checkAgain') }}</button
            ><button
              v-if="!expiredDelete"
              class="text-button"
              type="button"
              :disabled="state.recoveryBusy || state.busy"
              @click="recoverCommand('retry')"
            >
              {{ m('retrySame') }}</button
            ><button
              v-if="
                state.fresh &&
                state.data?.capabilities.canGenerate &&
                state.recovery.operation !== AI_DELETE_OPERATION
              "
              class="text-button"
              type="button"
              :disabled="state.busy"
              @click="
                consenting = true;
                resource.newRequest();
              "
            >
              {{ m('newRequest') }}
            </button>
          </div>
        </div>
        <section
          v-if="state.data?.activeJob"
          class="ai-job-state"
          aria-live="polite"
        >
          <h3 class="ai-job-status">{{ m(state.data.activeJob.status) }}</h3>
          <p class="hint">
            {{
              m(
                state.data.activeJob.status === 'queued'
                  ? 'queueHint'
                  : 'pendingHint',
              )
            }}
          </p>
          <p class="hint">{{ m('freezeHint') }}</p>
          <p class="hint">
            {{
              m('deadline').replace(
                '{date}',
                time(state.data.activeJob.deadlineAt),
              )
            }}
          </p>
          <p v-if="state.data.activeJob.nextAttemptAt" class="hint">
            {{ m('nextAttempt') }}:
            {{ time(state.data.activeJob.nextAttemptAt) }}
          </p>
          <button
            v-if="state.data.capabilities.canCancel"
            class="button secondary"
            type="button"
            data-ai-owner
            :disabled="state.busy || !state.fresh || Boolean(state.recovery)"
            @click="resource.cancel"
          >
            {{ state.busy ? m('working') : m('cancelJob') }}
          </button>
        </section>
        <p v-if="state.data?.lastJobOutcome" class="ai-notice" role="status">
          {{
            m(
              state.data.lastJobOutcome.errorCode === 'AI_CANCELLED'
                ? 'jobCancelled'
                : state.data.lastJobOutcome.errorCode === 'AI_JOB_EXPIRED'
                  ? 'jobExpired'
                  : 'jobFailed',
            )
          }}
        </p>
        <section
          v-if="state.data?.savedResult"
          ref="savedSection"
          class="ai-saved-result"
        >
          <span v-if="state.data.activeJob" class="ai-previous-result">{{
            m('previousResult')
          }}</span>
          <p class="hint ai-saved-metadata">
            {{ m('generated') }}: {{ time(state.data.savedResult.generatedAt)
            }}<template v-if="state.data.savedResult.provider">
              · {{ state.data.savedResult.provider }} ·
              {{ state.data.savedResult.model }}</template
            >
          </p>
          <span v-if="state.data.savedResult.edited" class="ai-edited-badge">{{
            m('manuallyEdited')
          }}</span>
          <p v-if="state.data.savedResult.state === 'stale'" class="ai-notice">
            {{ m('staleHint') }}
          </p>
          <div
            class="ai-saved-reading"
            :style="
              !compactViewer && readingRoom !== null
                ? { '--ai-reading-room': `${readingRoom}px` }
                : undefined
            "
          >
            <div
              ref="summaryScroll"
              class="ai-saved-scroll"
              role="region"
              tabindex="0"
              :aria-label="m('savedText')"
              :aria-describedby="moreBelow ? scrollHintId : undefined"
              @scroll.passive="updateSavedLayout"
            >
              <div ref="summaryText">
                <AiSummaryContent :result="state.data.savedResult" />
              </div>
            </div>
            <div v-if="moreBelow" class="ai-saved-more" :id="scrollHintId">
              <Icon name="down" :size="14" />{{ m('scrollMore') }}
            </div>
          </div>
        </section>
        <p
          v-else-if="
            state.data && !state.data.activeJob && !state.data.lastJobOutcome
          "
          class="muted"
        >
          {{ m('noResult') }}
        </p>
        <div
          v-if="
            showDeleteResult ||
            showGenerate ||
            state.data?.capabilities.canConfirmFreshness ||
            state.data?.capabilities.canEditResult
          "
          class="ai-actions ai-viewer-actions"
        >
          <button
            v-if="
              role === 'owner' &&
              state.data?.savedResult?.state === 'stale' &&
              !state.data.activeJob &&
              state.data.capabilities.canConfirmFreshness
            "
            type="button"
            class="button secondary ai-confirm-freshness"
            :disabled="
              state.busy ||
              !state.fresh ||
              bindingRefreshing ||
              !seenFreshnessTarget ||
              Boolean(state.recovery) ||
              Boolean(state.editorRecovery)
            "
            @click="confirmFreshness"
          >
            {{ m('confirmFreshness') }}
          </button>
          <button
            v-if="role === 'owner' && state.data?.capabilities.canEditResult"
            type="button"
            class="button secondary"
            :disabled="
              state.busy ||
              state.sourceLoading ||
              !state.fresh ||
              Boolean(state.recovery) ||
              Boolean(state.editorRecovery)
            "
            @click="beginEdit"
          >
            {{ m('editResult') }}
          </button>
          <button
            v-if="role === 'owner' && state.data?.capabilities.canRevertResult"
            type="button"
            class="text-button"
            :disabled="
              state.busy ||
              state.sourceLoading ||
              !state.fresh ||
              Boolean(state.recovery) ||
              Boolean(state.editorRecovery)
            "
            @click="revertEdit"
          >
            {{ m('revert') }}
          </button>
          <button
            v-if="showDeleteResult"
            type="button"
            class="button secondary danger-text ai-delete-result"
            data-ai-owner
            :disabled="
              state.busy ||
              Boolean(state.editorRecovery) ||
              !state.fresh ||
              Boolean(state.recovery) ||
              Boolean(state.data.activeJob) ||
              !state.data.capabilities.canDeleteResult
            "
            :title="state.data.activeJob ? m('freezeHint') : undefined"
            @click="deleteSavedResult"
          >
            {{ m('deleteResult') }}
          </button>
          <HintTooltip
            v-if="
              showGenerate &&
              state.data.capabilities.unavailableReason === 'AI_EMPTY_BOARD'
            "
            :id="emptyBoardHintId"
            :label="m(state.data.savedResult ? 'regenerate' : 'create')"
            :text="m('emptyBoard')"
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
              <span
                :ref="setTrigger"
                class="ai-empty-request-hint"
                role="button"
                tabindex="0"
                aria-disabled="true"
                :aria-label="
                  m(state.data.savedResult ? 'regenerate' : 'create')
                "
                :aria-describedby="describedBy"
                @pointerenter="onPointerEnter"
                @pointerleave="onPointerLeave"
                @focus="onFocus"
                @blur="onBlur"
                @pointerdown="
                  (event) => {
                    if (event.pointerType === 'touch') {
                      event.currentTarget.focus();
                      onFocus();
                    }
                  }
                "
                @keydown.enter.prevent
                @keydown.space.prevent
                @click.prevent
              >
                <button
                  class="button primary"
                  type="button"
                  data-ai-owner
                  aria-hidden="true"
                  tabindex="-1"
                  :disabled="
                    !state.fresh ||
                    !state.data.capabilities.canGenerate ||
                    state.busy ||
                    Boolean(state.editorRecovery)
                  "
                >
                  {{ m(state.data.savedResult ? 'regenerate' : 'create') }}
                </button>
              </span>
            </template>
          </HintTooltip>
          <button
            v-else-if="showGenerate"
            class="button primary"
            type="button"
            data-ai-owner
            :disabled="
              !state.fresh ||
              !state.data.capabilities.canGenerate ||
              state.busy ||
              Boolean(state.editorRecovery)
            "
            @click="prepare"
          >
            {{ m(state.data.savedResult ? 'regenerate' : 'create') }}
          </button>
        </div>
        <template
          v-if="
            role === 'owner' &&
            state.data?.capabilities.unavailableReason &&
            state.data.capabilities.unavailableReason !== 'AI_EMPTY_BOARD' &&
            !state.data.activeJob
          "
          ><p class="hint">
            {{ aiErrorMessage(state.data.capabilities.unavailableReason, t) }}
          </p>
          <RouterLink
            v-if="
              !state.data.capabilities.canGenerate &&
              state.data.capabilities.unavailableReason !== 'AI_EMPTY_BOARD'
            "
            class="text-button"
            to="/profile"
            >{{ m('configuring') }}</RouterLink
          ></template
        >
      </template>
      <p
        v-if="
          quota?.nextAvailableAt &&
          (quota.available === false ||
            state.error === 'AI_DAILY_QUOTA_EXCEEDED')
        "
        class="ai-notice"
      >
        {{ m('nextAvailable') }}: {{ quotaTime(quota.nextAvailableAt) }} ·
        {{ quota.timeZone }} ({{ m('applicationZone') }})
      </p>
      <p v-if="freshnessNotice && !state.error" class="hint" role="status">
        {{ freshnessNotice }}
      </p>
      <p v-if="state.error" class="ai-notice read-retry-notice" role="status">
        <span>{{
          state.recovery
            ? recoveryMessage
            : !state.fresh
              ? m('failedRead')
              : aiErrorMessage(state.error, t)
        }}</span>
        <button
          v-if="!consenting && !state.recovery"
          class="button secondary data-read-button"
          type="button"
          :disabled="
            state.loading ||
            bindingRefreshing ||
            state.busy ||
            Boolean(state.editorRecovery)
          "
          @click="
            state.error === 'AI_SOURCE_CHANGED'
              ? refreshFreshnessBinding()
              : resource.read()
          "
        >
          <Icon name="refresh" :size="16" />{{
            state.error === 'AI_SOURCE_CHANGED'
              ? m('reloadBoardData')
              : t('app.retry')
          }}
        </button>
      </p>
    </div>
  </Modal>
</template>
