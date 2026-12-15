<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '../lib/i18n';
import SeriesAnalyticsCardAction from './SeriesAnalyticsCardAction.vue';
import SeriesAnalyticsCards from './SeriesAnalyticsCards.vue';
const props = defineProps({
  resource: { type: Object, required: true },
  topic: Object,
  cardKey: String,
  restoreFocus: Function,
  showError: Boolean,
  openTask: Function,
});
const { state } = props.resource;
const m = (key) => t('app.analytics.' + key);
const composition = ref(null);
const rows = ref([]);
const after = ref(null);
const cursorRevision = ref(null);
const mode = ref(null);
const loading = ref(false);
const readError = ref(false);
const moderationRevision = computed(() =>
  state.data?.canModerate &&
  state.data.moderationRevision === state.moderation?.revision
    ? state.moderation?.revision
    : null,
);
const topicKey = computed(() => props.cardKey ?? props.topic?.id);
const readVersion = computed(() =>
  props.cardKey ? state.data?.report?.generationId : moderationRevision.value,
);
let controller,
  rechecked = false,
  loadedPages = 0,
  pageRead;
function clearPage() {
  loadedPages = 0;
  rows.value = [];
  after.value = null;
  cursorRevision.value = null;
  mode.value = null;
}
async function read(append = false, revalidate = false) {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  if (!append && !revalidate) clearPage();
  loading.value = true;
  readError.value = false;
  try {
    const page = await props.resource.loadTopicCards(topicKey.value, {
      generationId: state.data?.report?.generationId,
      moderationRevision: props.cardKey ? null : moderationRevision.value,
      after: append ? after.value : null,
      revision: cursorRevision.value,
      signal: request.signal,
    });
    if (!page || request.signal.aborted) return;
    rechecked = false;
    // The digest covers all readable rows and the owner's unavailable exclusions.
    if (revalidate && cursorRevision.value === page.revision) return;
    loadedPages = append ? loadedPages + 1 : 1;
    rows.value = append ? [...rows.value, ...page.rows] : page.rows;
    after.value = page.nextAfter;
    cursorRevision.value = page.revision;
    mode.value = page.mode;
  } catch (error) {
    if (request.signal.aborted) return;
    if (revalidate) clearPage();
    if ([401, 403, 404, 409].includes(error.status)) {
      clearPage();
      if (error.status === 409 && append) return read();
      if (!rechecked) {
        rechecked = true;
        await props.resource.refresh();
      }
    }
    if (!request.signal.aborted) readError.value = true;
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}
watch(
  [topicKey, readVersion, () => state.data?.canModerate, () => state.data],
  ([key, version, owner, snapshot], previous) => {
    if (key && version) {
      const revalidate = !!(
        cursorRevision.value &&
        key === previous[0] &&
        version === previous[1] &&
        owner === previous[2] &&
        snapshot !== previous[3]
      );
      pageRead = read(false, revalidate);
    } else {
      controller?.abort();
      clearPage();
      loading.value = false;
      readError.value = !!props.cardKey;
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => controller?.abort());
function editable(row) {
  return (
    props.topic &&
    moderationRevision.value &&
    (row.excluded ||
      (props.topic.compositionAvailable && mode.value === 'composition'))
  );
}
async function openLinkedTask(row) {
  const signal = controller.signal;
  const opened = await props.openTask(row, signal);
  if (opened === false && !signal.aborted) {
    // The card or the specific task may have lost its link since this read.
    await read(false, true);
    await nextTick();
    if (document.activeElement === document.body)
      composition.value
        ?.closest('[role="tabpanel"]')
        ?.focus({ preventScroll: true });
  }
}
async function changeCard(row) {
  if (!editable(row) || state.busy || loading.value) return;
  const originalFocus = document.activeElement;
  // Keep an interaction from replaying an entire large report after a write.
  const restorePages = Math.min(loadedPages, 3);
  const keepFocus = () =>
    document.activeElement === document.body ||
    document.activeElement === originalFocus;
  const saved = await props.resource.moderate(
    {
      kind: row.excluded ? 'restore' : 'exclude',
      topicId: props.topic.id,
      cardId: row.cardId,
    },
    moderationRevision.value,
  );
  if (!saved) return;
  await nextTick();
  await pageRead;
  // A new revision restarts pagination. Restore only the pages that the
  // owner had already opened, stopping as soon as the changed card returns.
  for (let page = 1; page < restorePages && after.value; page++) {
    if (
      !composition.value ||
      !moderationRevision.value ||
      !keepFocus() ||
      readError.value ||
      rows.value.some((item) => item.cardId === row.cardId)
    )
      break;
    await read(true);
  }
  await nextTick();
  if (!keepFocus()) return;
  const target =
    composition.value?.querySelector(
      '[data-action-card="' + row.cardId + '"]',
    ) ??
    composition.value?.querySelector('button:not(:disabled)') ??
    composition.value
      ?.closest('dialog')
      ?.querySelector('.modal-actions button');
  if (target) target.focus();
  else props.restoreFocus?.();
}
</script>
<template>
  <div ref="composition" class="topic-composition">
    <p
      v-if="mode === 'examples' && rows.some((row) => !row.excluded)"
      class="hint"
    >
      {{ m('sampleSources') }}
    </p>
    <SeriesAnalyticsCards
      full-text
      v-if="rows.length"
      :key="cursorRevision"
      :rows="rows"
      v-slot="{ row }"
    >
      <div
        v-if="editable(row) || (openTask && row.linkedTaskId)"
        class="topic-card-actions"
      >
        <SeriesAnalyticsCardAction
          v-if="openTask && row.linkedTaskId"
          action="task"
          :disabled="state.busy || loading"
          @activate="openLinkedTask(row)"
        />
        <SeriesAnalyticsCardAction
          v-if="editable(row)"
          :card-id="row.cardId"
          :action="row.excluded ? 'restore' : 'exclude'"
          :disabled="state.busy || loading"
          @activate="changeCard(row)"
        />
      </div>
    </SeriesAnalyticsCards>
    <p v-if="loading && !rows.length" role="status">{{ t('app.loading') }}</p>
    <p v-else-if="readError" role="status">{{ m('cardsReadError') }}</p>
    <p v-else-if="!rows.length" class="hint">{{ m('noVisibleCards') }}</p>
    <p v-if="showError && state.error" role="status">{{ m(state.error) }}</p>
    <button
      v-if="readError || after"
      class="button secondary"
      type="button"
      :disabled="loading || state.busy"
      @click="read(!!after)"
    >
      {{ readError ? t('app.retry') : m('moreCards') }}
    </button>
  </div>
</template>
<style scoped>
.topic-composition {
  display: grid;
  min-width: 0;
  gap: var(--space-3);
}
.topic-composition > .button {
  justify-self: start;
}
.topic-composition p {
  margin: 0;
}
.topic-card-actions {
  display: flex;
  flex: none;
  gap: var(--space-1);
  grid-column: 2;
  grid-row: 1;
  justify-self: end;
}
</style>
