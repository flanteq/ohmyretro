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
});
const actorSession = captureSession();
const status = ref(null),
  dropdown = ref(null),
  checking = ref(false),
  failed = ref(false),
  busy = ref(false),
  includeAuthors = ref(true),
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

async function refreshStatus() {
  if (!current()) return;
  statusController?.abort();
  const controller = new AbortController();
  statusController = controller;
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
      if (menuOpen) dropdown.value?.focusFirst();
    }
  }
}
function opened() {
  menuOpen = true;
  if (!busy.value) refreshStatus();
}
function cancelDownload() {
  downloadController?.abort();
}
async function download(format, close) {
  if (
    !current() ||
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
  downloadController = controller;
  let timedOut = false;
  downloadTimeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, EXPORT_TIMEOUT_MS);
  try {
    const result = await apiBlob(path, {
      method: 'POST',
      body: {
        format,
        includeAuthors: status.value.authorsAllowed && includeAuthors.value,
        locale: locale.value,
      },
      type: REPORT_TYPES[format],
      maxBytes: EXPORT_MAX_BYTES,
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: REPORT_TYPES[format] },
    });
    if (
      saveReport(
        result,
        format,
        () => current() && !controller.signal.aborted && permitted.value,
      )
    )
      announcement.value = t('app.export.started');
  } catch (error) {
    if (!current()) return;
    if (timedOut) report(new Error('EXPORT_TIMEOUT'));
    else if (!controller.signal.aborted) report(error);
    announcement.value = '';
  } finally {
    clearTimeout(downloadTimeout);
    if (downloadController === controller) downloadController = null;
    if (current()) busy.value = false;
  }
}
function dispose() {
  disposed = true;
  dropdown.value?.close();
  statusController?.abort();
  downloadController?.abort();
  clearTimeout(downloadTimeout);
  status.value = null;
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
    if (!value) dispose();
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
onMounted(() => {
  if (!props.lazy) refreshStatus();
});
onBeforeUnmount(dispose);
</script>

<template>
  <div v-if="lazy || status?.canExport !== false" class="export-control">
    <Dropdown
      ref="dropdown"
      :label="label"
      :title="compact ? label : undefined"
      :trigger-class="
        compact ? 'icon-button' : 'button secondary export-trigger'
      "
      align="end"
      @open="opened"
      @close="menuOpen = false"
    >
      <template #trigger>
        <Icon name="download" :size="compact ? 20 : 16" />
        <template v-if="!compact">
          <span>{{ label }}</span>
          <Icon name="down" :size="14" class="export-chevron" />
        </template>
      </template>
      <template #default="{ close }">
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
            <button type="button" role="menuitem" @click="refreshStatus">
              <Icon name="refresh" :size="16" /><span>{{
                t('app.retry')
              }}</span>
            </button>
          </template>
          <template v-else-if="permitted">
            <button
              v-if="status.authorsAllowed"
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
            <div class="export-separator" role="separator"></div>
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
  border: 1px solid var(--line);
  border-radius: 2px;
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
