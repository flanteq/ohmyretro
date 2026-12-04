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
import { createBoardTrash } from '../lib/board-trash';
import { captureSession, isSessionCurrent } from '../lib/session';
import { t, locale } from '../lib/i18n';
import { formatInstant } from '../lib/display-time';

const emit = defineEmits(['close', 'changed', 'availability']);
const actor = captureSession(),
  pageTarget = ref('1');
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
  },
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
    :close-disabled="resource.locked()"
    @close="close"
  >
    <div class="board-trash-intro">
      <p class="hint">{{ t('app.trash.hint') }}</p>
      <button
        class="button secondary board-trash-refresh"
        :disabled="state.loading || resource.locked()"
        @click="resource.read()"
      >
        <Icon name="refresh" :size="16" />{{ t('app.refreshData') }}
      </button>
    </div>
    <p v-if="state.loading" role="status">{{ t('app.loading') }}</p>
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
      class="board-trash-list"
      :aria-busy="state.loading || state.busy"
    >
      <li
        v-for="row in state.items"
        :key="`${row.id}:${row.lifecycleGeneration}`"
        class="board-trash-row"
      >
        <div class="board-trash-details">
          <h3>{{ row.name }}</h3>
          <span class="phase-label">{{ t(`ui.phase.${row.phase}`) }}</span>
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
    <footer v-if="state.pagination.pages > 1" class="board-trash-footer">
      <nav
        class="pagination board-trash-pagination"
        :aria-label="t('app.series.pagination')"
      >
        <button
          class="icon-button"
          :disabled="
            state.loading || resource.locked() || state.pagination.page <= 1
          "
          :aria-label="t('app.back')"
          @click="resource.read(state.pagination.page - 1)"
        >
          <Icon name="back" />
        </button>
        <span aria-live="polite"
          >{{ state.pagination.page }} / {{ state.pagination.pages }}</span
        >
        <button
          class="icon-button"
          :disabled="
            state.loading ||
            resource.locked() ||
            state.pagination.page >= state.pagination.pages
          "
          :aria-label="t('app.continue')"
          @click="resource.read(state.pagination.page + 1)"
        >
          <Icon name="next" />
        </button>
        <form class="board-trash-page-jump" @submit.prevent="jump">
          <label
            >{{ t('app.series.pageNumber')
            }}<input
              v-model="pageTarget"
              type="number"
              min="1"
              :max="state.pagination.pages"
              step="1"
              inputmode="numeric"
              required
              :disabled="state.loading || resource.locked()"
          /></label>
          <button
            class="button secondary"
            type="submit"
            :disabled="state.loading || resource.locked()"
          >
            {{ t('app.series.goToPage') }}
          </button>
        </form>
      </nav>
    </footer>
  </Modal>
</template>
