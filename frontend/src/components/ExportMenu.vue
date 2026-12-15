<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import Dropdown from './Dropdown.vue';
import Icon from './Icon.vue';
import { api, apiBlob } from '../lib/api';
import {
  session,
  captureSession,
  isSessionCurrent,
  report,
} from '../lib/session';
import { locale, t } from '../lib/i18n';
import {
  createBoardLifecycle,
  capturedLifecycle,
} from '../lib/board-lifecycle';
import {
  EXPORT_MAX_BYTES,
  EXPORT_TIMEOUT_MS,
  REPORT_TYPES,
  validExportStatus,
  saveReport,
} from '../lib/report-download';

const props = defineProps({
  boardId: { type: String, required: true },
  role: String,
  isCurrent: { type: Function, required: true },
  lazy: Boolean,
  compact: Boolean,
  outlined: Boolean,
  exportEnabled: { type: Boolean, default: true },
  keepVisible: Boolean,
  anonymous: Boolean,
  menuLabel: String,
});
const actorSession = captureSession();
const lifecycle = createBoardLifecycle();
const status = ref(null),
  root = ref(null),
  retryButton = ref(null),
  dropdown = ref(null),
  checking = ref(false),
  failed = ref(false),
  busy = ref(false),
  includeAuthors = ref(true),
  includeAiSummary = ref(true),
  announcement = ref('');
let disposed = false,
  menuOpen = false,
  statusController,
  downloadController,
  downloadTimeout;
const current = () =>
  !disposed && isSessionCurrent(actorSession) && props.isCurrent();
const path = `/api/boards/${props.boardId}/export`;
const label = computed(() =>
  t(busy.value ? 'app.export.preparing' : 'app.export.label'),
);
const permitted = computed(
  () => status.value?.canExport && status.value?.closed,
);
const authorsAllowed = computed(
  () => !props.anonymous && status.value?.authorsAllowed,
);
const summaryEligible = computed(
  () => permitted.value && status.value?.aiSummary?.included === true,
);

async function refreshStatus() {
  if (!current() || !props.exportEnabled) return;
  statusController?.abort();
  const controller = new AbortController();
  statusController = controller;
  const trigger = root.value?.querySelector('[aria-haspopup="menu"]');
  // Retry disappears while checking. Keep Escape on this menu's stable trigger.
  if (menuOpen && document.activeElement === retryButton.value)
    trigger?.focus({ preventScroll: true });
  const focusOrigin = document.activeElement;
  const restoreFocus =
    focusOrigin === trigger || focusOrigin === retryButton.value;
  checking.value = true;
  failed.value = false;
  const timeout = setTimeout(() => controller.abort(), EXPORT_TIMEOUT_MS);
  try {
    const result = await api(`${path}/status`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (
      !current() ||
      statusController !== controller ||
      controller.signal.aborted
    )
      return;
    if (!validExportStatus(result)) throw new Error('EXPORT_UNAVAILABLE');
    if (lifecycle.observe(result)) downloadController?.abort();
    status.value = result;
    if (!result.authorsAllowed) includeAuthors.value = false;
    if (!result.canExport) downloadController?.abort();
  } catch {
    if (!current() || statusController !== controller) return;
    status.value = null;
    failed.value = true;
  } finally {
    clearTimeout(timeout);
    if (current() && statusController === controller) {
      checking.value = false;
      // Retry removes its own button while loading. Restore its keyboard path,
      // but never move focus away from a leading action chosen in the meantime.
      const focus = document.activeElement;
      if (
        menuOpen &&
        restoreFocus &&
        (focus === focusOrigin ||
          (focus === document.body && !focusOrigin?.isConnected))
      )
        dropdown.value?.focusFirst();
    }
  }
}
function opened() {
  menuOpen = true;
  if (props.exportEnabled && !busy.value) refreshStatus();
}
function cancelDownload() {
  downloadController?.abort();
}
async function download(format, close) {
  if (
    !current() ||
    !props.exportEnabled ||
    busy.value ||
    checking.value ||
    !permitted.value ||
    !status.value.formats.includes(format)
  )
    return;
  close(true);
  busy.value = true;
  announcement.value = t('app.export.preparing');
  const controller = new AbortController();
  const ticket = lifecycle.epoch;
  const generation = lifecycle.generation;
  downloadController = controller;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, EXPORT_TIMEOUT_MS);
  downloadTimeout = timeout;
  try {
    const result = await apiBlob(path, {
      method: 'POST',
      body: {
        ...capturedLifecycle(generation),
        format,
        includeAuthors: Boolean(authorsAllowed.value && includeAuthors.value),
        includeAiSummary: Boolean(
          summaryEligible.value && includeAiSummary.value,
        ),
        locale: locale.value,
      },
      type: REPORT_TYPES[format],
      maxBytes: EXPORT_MAX_BYTES,
      signal: controller.signal,
      isCurrent: () => current() && lifecycle.current(ticket),
      cache: 'no-store',
      headers: { Accept: REPORT_TYPES[format] },
    });
    if (
      saveReport(
        result,
        format,
        () =>
          current() &&
          lifecycle.current(ticket) &&
          downloadController === controller &&
          !controller.signal.aborted &&
          permitted.value,
      )
    )
      announcement.value = t('app.export.started');
  } catch (error) {
    if (!current() || downloadController !== controller) return;
    if (timedOut) report(new Error('EXPORT_TIMEOUT'));
    else if (!controller.signal.aborted) report(error);
    announcement.value = '';
  } finally {
    clearTimeout(timeout);
    if (downloadController === controller) {
      downloadController = null;
      if (current()) busy.value = false;
    }
  }
}
// A caller can be temporarily unavailable while refreshing its board snapshot.
// Cancel that snapshot's work without retiring this mounted session forever.
function reset() {
  dropdown.value?.close();
  const pendingStatus = statusController,
    pendingDownload = downloadController;
  statusController = null;
  downloadController = null;
  pendingStatus?.abort();
  pendingDownload?.abort();
  clearTimeout(downloadTimeout);
  status.value = null;
  checking.value = false;
  failed.value = false;
  busy.value = false;
  announcement.value = '';
}
function dispose() {
  disposed = true;
  reset();
}
watch(
  () => [
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
  ],
  () => {
    if (!isSessionCurrent(actorSession)) dispose();
  },
  { flush: 'sync' },
);
watch(
  () => props.isCurrent(),
  (value) => {
    if (!value) reset();
    else if (!props.lazy) refreshStatus();
  },
  { flush: 'sync' },
);
watch(
  () => props.role,
  () => {
    if (!props.lazy || menuOpen) refreshStatus();
    else status.value = null;
  },
);
watch(
  () => props.exportEnabled,
  (enabled) => {
    if (!enabled) reset();
    else if (!props.lazy) refreshStatus();
  },
);
onMounted(() => {
  if (!props.lazy) refreshStatus();
});
onBeforeUnmount(dispose);
</script>

<template>
  <div
    ref="root"
    v-if="keepVisible || lazy || status?.canExport !== false"
    class="export-control"
  >
    <Dropdown
      ref="dropdown"
      :label="menuLabel || label"
      :title="compact ? label : undefined"
      :trigger-class="
        compact && !outlined ? 'icon-button' : 'button secondary export-trigger'
      "
      align="end"
      action-menu
      @open="opened"
      @close="menuOpen = false"
    >
      <template #trigger>
        <slot name="trigger" :label="label" :busy="busy">
          <Icon name="download" :size="compact ? 20 : 16" />
          <template v-if="!compact">
            <span>{{ label }}</span>
            <Icon name="down" :size="14" class="export-chevron" />
          </template>
        </slot>
      </template>
      <template #default="{ close }">
        <slot name="leading-actions" :close="close" />
        <template v-if="exportEnabled">
          <template v-if="busy">
            <p class="dropdown-heading" role="status">
              {{ t('app.export.preparing') }}
            </p>
            <button
              type="button"
              role="menuitem"
              @click="
                cancelDownload();
                close(true);
              "
            >
              <Icon name="close" :size="16" /><span>{{ t('app.cancel') }}</span>
            </button>
          </template>
          <template v-else>
            <p v-if="checking" class="dropdown-heading" role="status">
              {{ t('app.export.checking') }}
            </p>
            <template v-else-if="failed || !status">
              <p class="dropdown-heading" role="status">
                {{ t('app.export.statusFailed') }}
              </p>
              <button
                ref="retryButton"
                type="button"
                role="menuitem"
                @click="refreshStatus"
              >
                <Icon name="refresh" :size="16" /><span>{{
                  t('app.retry')
                }}</span>
              </button>
            </template>
            <template v-else-if="permitted">
              <p
                v-if="status.aiSummary?.savedResultState === 'stale'"
                class="dropdown-heading ai-export-hint"
              >
                {{ t('app.aiSummary.exportStale') }}
              </p>
              <button
                v-if="summaryEligible"
                type="button"
                role="menuitemcheckbox"
                :aria-checked="includeAiSummary"
                @click="includeAiSummary = !includeAiSummary"
              >
                <span class="export-checkbox" aria-hidden="true"
                  ><Icon v-if="includeAiSummary" name="check" :size="13"
                /></span>
                <span>{{ t('app.export.aiSummary') }}</span>
              </button>
              <button
                v-if="authorsAllowed"
                type="button"
                role="menuitemcheckbox"
                :aria-checked="includeAuthors"
                @click="includeAuthors = !includeAuthors"
              >
                <span class="export-checkbox" aria-hidden="true"
                  ><Icon v-if="includeAuthors" name="check" :size="13"
                /></span>
                <span>{{ t('app.export.authors') }}</span>
              </button>
              <div
                v-if="authorsAllowed || summaryEligible"
                class="export-separator"
                role="separator"
              ></div>
              <button
                v-for="format in status.formats"
                :key="format"
                type="button"
                role="menuitem"
                @click="download(format, close)"
              >
                <Icon name="download" :size="16" /><span>{{
                  format === 'pdf' ? 'PDF' : 'Markdown'
                }}</span>
              </button>
            </template>
            <p v-else class="dropdown-heading" role="status">
              {{
                t(
                  status.closed
                    ? 'errors.EXPORT_FORBIDDEN'
                    : 'errors.EXPORT_NOT_CLOSED',
                )
              }}
            </p>
          </template>
        </template>
      </template>
    </Dropdown>
    <span class="visually-hidden" role="status" aria-live="polite">{{
      announcement
    }}</span>
  </div>
</template>

<style scoped>
.export-control {
  min-width: 0;
}
.export-checkbox {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 16px !important;
  width: 16px;
  height: 16px;
  border: var(--border-width) solid var(--line);
  border-radius: var(--radius-marker);
  color: var(--primary);
}
.export-separator {
  border-top: 1px solid var(--line);
  margin: 6px 10px;
}
@media (max-width: 760px) {
  .export-chevron {
    display: none;
  }
}
</style>
