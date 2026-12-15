<script setup>
import {
  ref,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
} from 'vue';
import Modal from './Modal.vue';
import Icon from './Icon.vue';
import Pagination from './Pagination.vue';
import { createBoardTrash } from '../lib/board-trash';
import { captureSession, isSessionCurrent } from '../lib/session';
import { t, locale } from '../lib/i18n';
import { formatInstant } from '../lib/display-time';

const emit = defineEmits(['close', 'changed', 'availability']);
const actor = captureSession();
const body = ref(null);
const pageTarget = ref('1');
const resource = createBoardTrash({
  actorId: actor.actorId,
  isCurrent: () => isSessionCurrent(actor),
  onChanged: () => emit('changed'),
});
const state = resource.state;
const errorText = computed(() => {
  const key = `errors.${state.error}`,
    message = t(key);
  return message === key ? t('app.unavailable') : message;
});
const date = (value) =>
  formatInstant(value, locale.value, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
async function act(row, operation) {
  const applied = await resource.act(row, operation);
  await restoreFocus(applied);
}
async function clear() {
  await resource.clear();
  await restoreFocus(true);
}
async function retry() {
  await restoreFocus(await resource.retry());
}
async function restoreFocus(applied) {
  if (applied) {
    await nextTick();
    if (!document.activeElement?.closest('.board-trash-dialog'))
      document
        .querySelector('.board-trash-refresh')
        ?.focus({ preventScroll: true });
  }
}
function close() {
  if (!resource.locked()) emit('close');
}
function refresh() {
  if (!state.loading && !resource.locked()) resource.read();
}
function jump() {
  const page = Number(pageTarget.value);
  if (Number.isSafeInteger(page) && page > 0 && page <= state.pagination.pages)
    resource.read(page);
}
function foreground() {
  if (!resource.locked() && document.visibilityState !== 'hidden')
    resource.read();
}
function beforeUnload(event) {
  if (state.pending || state.busy) {
    event.preventDefault();
    event.returnValue = '';
  }
}
watch(
  () => [state.loading, state.fresh, state.pagination.total],
  () => {
    if (!state.loading)
      emit('availability', state.fresh ? state.pagination.total : null);
  },
);
watch(
  () => state.pagination.page,
  (page) => {
    pageTarget.value = String(page);
    if (body.value) body.value.scrollTop = 0;
  },
  { flush: 'post' },
);
watch(
  () => isSessionCurrent(actor),
  (current) => {
    if (!current) {
      resource.dispose();
      emit('close');
    }
  },
  { flush: 'sync' },
);
onMounted(() => {
  resource.read();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
  window.addEventListener('beforeunload', beforeUnload);
});
onBeforeUnmount(() => {
  resource.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
  window.removeEventListener('beforeunload', beforeUnload);
});
</script>

<template>
  <Modal
    :title="t('app.trash.title')"
    class="board-trash-dialog"
    :class="{ 'board-trash-paged': state.pagination.pages > 1 }"
    :close-disabled="resource.locked()"
    @close="close"
  >
    <div ref="body" class="board-trash-body">
      <div class="board-trash-intro">
        <p class="hint">{{ t('app.trash.hint') }}</p>
        <button
          class="button secondary board-trash-refresh"
          :disabled="resource.locked()"
          :aria-disabled="state.loading || undefined"
          @click="refresh"
        >
          <Icon name="refresh" :size="16" />{{ t('app.refreshData') }}
        </button>
        <button
          v-if="state.pagination.total > 0 && state.snapshot"
          class="button danger-outline"
          :disabled="!resource.canClear() || resource.locked()"
          @click="clear"
        >
          <Icon name="delete" :size="16" />{{ t('app.trash.clear') }}
        </button>
      </div>
      <p
        v-if="state.loading"
        :class="{ 'visually-hidden': state.loaded }"
        role="status"
      >
        {{ t('app.loading') }}
      </p>
      <p v-else-if="state.busy && !state.pending" role="status">
        {{ t('app.saving') }}
      </p>
      <p
        v-if="state.error && !state.pending"
        class="board-trash-notice"
        role="status"
      >
        {{ errorText }}
      </p>
      <p v-if="state.notice" class="board-trash-notice" role="status">
        {{ t(`app.trash.${state.notice}Done`) }}
      </p>
      <div v-if="state.pending" class="board-trash-notice" role="status">
        <p>
          {{
            state.busy
              ? t('app.saving')
              : t(
                  state.expired ? 'app.trash.expired' : 'app.trash.unknown',
                ).replace('{boardName}', () => state.pending.name)
          }}
        </p>
        <button
          v-if="state.expired"
          class="button secondary"
          :disabled="state.busy"
          @click="resource.showCurrent()"
        >
          {{ t('app.trash.showCurrent') }}
        </button>
        <button
          v-else
          class="button"
          :class="state.pending.operation === 'purge' ? 'danger' : 'secondary'"
          :disabled="state.busy"
          @click="retry"
        >
          {{ t(state.busy ? 'app.saving' : 'app.retry') }}
        </button>
      </div>
      <ul
        v-if="state.items.length"
        class="board-trash-list board-dialog-list dashboard-list"
        :aria-busy="state.loading || state.busy"
      >
        <li
          v-for="row in state.items"
          :key="`${row.id}:${row.lifecycleGeneration}`"
          class="board-trash-row dashboard-row"
        >
          <div class="board-trash-details dashboard-row-body">
            <h3>{{ row.name }}</h3>
            <div class="dashboard-badges">
              <span
                class="phase-label status-badge"
                :class="{ 'status-badge-muted': row.phase === 'closed' }"
                >{{ t(`ui.phase.${row.phase}`) }}</span
              >
            </div>
            <dl>
              <div>
                <dt>{{ t('app.trash.deletedAt') }}</dt>
                <dd>
                  <time :datetime="row.trashedAt">{{ date(row.trashedAt) }}</time>
                </dd>
              </div>
              <div>
                <dt>{{ t('app.trash.purgeAfter') }}</dt>
                <dd>
                  <time :datetime="row.purgeAfter">{{
                    date(row.purgeAfter)
                  }}</time>
                </dd>
              </div>
            </dl>
            <p v-if="!row.canRestore" class="hint">
              {{ t('app.trash.restoreExpired') }}
            </p>
          </div>
          <div class="board-trash-row-actions">
            <button
              class="button secondary"
              :disabled="!state.fresh || resource.locked() || !row.canRestore"
              :aria-label="`${t('app.trash.restore')}: ${row.name}`"
              @click="act(row, 'restore')"
            >
              {{ t('app.trash.restore') }}
            </button>
            <button
              class="button danger-outline"
              :disabled="!state.fresh || resource.locked()"
              :aria-label="`${t('app.trash.purge')}: ${row.name}`"
              @click="act(row, 'purge')"
            >
              {{ t('app.trash.purge') }}
            </button>
          </div>
        </li>
      </ul>
      <p
        v-else-if="state.loaded && !state.loading && !state.error"
        class="hint"
        role="status"
      >
        {{ t('app.trash.empty') }}
      </p>
    </div>
    <footer v-if="state.pagination.pages > 1" class="board-trash-footer">
      <Pagination
        v-model:target="pageTarget"
        class="board-trash-pagination"
        :jump-max="state.pagination.pages"
        :label="t('app.series.pagination')"
        :page="state.pagination.page"
        :pages="state.pagination.pages"
        :disabled="state.loading || resource.locked()"
        live
        @change="resource.read($event)"
        @jump="jump"
      />
    </footer>
  </Modal>
</template>
