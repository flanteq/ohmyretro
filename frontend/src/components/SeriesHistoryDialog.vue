<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import Modal from './Modal.vue';
import Icon from './Icon.vue';
import { t, locale } from '../lib/i18n';
import { captureSession, isSessionCurrent } from '../lib/session';
import { createSeriesResource } from '../lib/retro-series';
import { formatCreatedDate } from '../lib/my-boards-search';
const props = defineProps({ boardId: { type: String, required: true } });
const emit = defineEmits(['close', 'denied']);
const actor = captureSession(),
  page = ref(1);
const resource = createSeriesResource({
  isCurrent: () => isSessionCurrent(actor),
  onDenied: () => emit('denied'),
});
const seriesName = computed(() => resource.state.data?.series?.name?.trim());
async function read(next = page.value) {
  page.value = next;
  const result = await resource.read(
    `/api/boards/${props.boardId}/series/history?page=${next}`,
  );
  if (result) page.value = result.pagination.page;
}
function foreground() {
  if (document.visibilityState !== 'hidden') read();
}
onMounted(() => {
  read();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
});
onBeforeUnmount(() => {
  resource.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <Modal
    :title="t('app.series.history')"
    class="series-history-dialog"
    @close="emit('close')"
  >
    <div class="series-history-heading">
      <p v-if="seriesName" class="series-history-name">
        {{ t('app.series.series') }}: {{ seriesName }}
      </p>
      <button
        type="button"
        class="button secondary series-history-refresh"
        :disabled="resource.state.loading"
        @click="read()"
      >
        <Icon name="refresh" :size="16" />{{ t('app.series.refresh') }}
      </button>
    </div>
    <p
      v-if="resource.state.loading"
      :class="{ 'visually-hidden': resource.state.data }"
      role="status"
    >
      {{ t('app.loading') }}
    </p>
    <p v-if="resource.state.error" role="status">{{ t('app.unavailable') }}</p>
    <ul v-if="resource.state.data?.items.length" class="series-history-list">
      <li v-for="board in resource.state.data.items" :key="board.id">
        <time class="history-date" :datetime="board.createdAt">{{
          formatCreatedDate(board.createdAt, locale)
        }}</time>
        <RouterLink class="history-meeting-title" :to="`/board/${board.id}`">{{
          board.name
        }}</RouterLink>
        <div class="history-meeting-state">
          <span v-if="board.anonymous" class="phase-label">{{
            t('app.anonymity.label')
          }}</span>
          <span class="phase-label">{{ t(`ui.phase.${board.phase}`) }}</span
          ><span
            v-if="board.id === boardId"
            class="phase-label history-current"
            >{{ t('app.series.currentMeeting') }}</span
          >
        </div>
      </li>
    </ul>
    <p
      v-else-if="!resource.state.loading && !resource.state.error"
      class="hint"
    >
      {{ t('app.series.noHistory') }}
    </p>
    <footer
      v-if="resource.state.data?.pagination.pages > 1"
      class="series-history-footer"
    >
      <div class="pagination">
        <button
          class="icon-button"
          :disabled="resource.state.loading || page <= 1"
          :aria-label="t('app.back')"
          @click="read(page - 1)"
        >
          <Icon name="back" />
        </button>
        <span>{{ page }} / {{ resource.state.data.pagination.pages }}</span>
        <button
          class="icon-button"
          :disabled="
            resource.state.loading ||
            page >= resource.state.data.pagination.pages
          "
          :aria-label="t('app.continue')"
          @click="read(page + 1)"
        >
          <Icon name="next" />
        </button>
      </div>
    </footer>
  </Modal>
</template>
