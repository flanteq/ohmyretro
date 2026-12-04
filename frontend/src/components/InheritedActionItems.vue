<script setup>
import {
  ref,
  computed,
  shallowRef,
  onMounted,
  onBeforeUnmount,
  nextTick,
  watch,
} from 'vue';
import ActionItemsDialog from './ActionItemsDialog.vue';
import Icon from './Icon.vue';
import { captureSession, isSessionCurrent } from '../lib/session';
import { createSeriesResource } from '../lib/retro-series';
import { createHttpActionItems } from '../lib/http-action-items';
import { t, locale } from '../lib/i18n';
import { onCalendarChange } from '../lib/display-time';
import {
  formatActionDate,
  actionItemRowProjection,
  actionItemOverdue,
  assigneeLabel,
} from '../lib/action-items';
const props = defineProps({
  boardId: { type: String, required: true },
  isCurrent: { type: Function, required: true },
  requestSelection: Function,
  externalRefresh: Boolean,
});
const emit = defineEmits(['anchor-denied', 'source-denied', 'changed']);
const actor = captureSession(),
  page = ref(1),
  source = shallowRef(null),
  sourceGeneration = ref(0),
  selected = ref(null),
  expanded = ref(false),
  missingItems = ref(new Set()),
  selectedItem = ref(null),
  editor = ref(null),
  verifiedRowSummaries = shallowRef(new Map());
const current = () => props.isCurrent() && isSessionCurrent(actor);
const resource = createSeriesResource({
  isCurrent: current,
  onDenied: () => {
    clearVerifiedRows();
    emit('anchor-denied');
  },
});
async function read(next = page.value) {
  const result = await resource.read(
    `/api/boards/${props.boardId}/series/action-items?page=${next}`,
  );
  if (!result) return;
  page.value = result.pagination.page;
  pruneVerifiedRows();
  await nextTick();
  pruneSelection();
}
function pruneSelection() {
  if (
    !selected.value ||
    resource.state.loading ||
    resource.state.error ||
    !resource.state.data
  )
    return;
  if (
    !resource.state.data.items.some((item) => item.id === selected.value) &&
    editor.value?.canCloseSafely()
  )
    clearSelection();
}
const displayedItems = computed(() => {
  const items = (resource.state.data?.items || []).filter(
    (item) => !missingItems.value.has(item.id),
  );
  return selectedItem.value && !items.some((item) => item.id === selected.value)
    ? [...items, selectedItem.value]
    : items;
});
// Keep confirmed empty data hidden during refresh, but retain errors and any
// pinned selection needed by the original editor's recovery flow.
const visible = computed(
  () =>
    Boolean(resource.state.error) ||
    !resource.state.data ||
    resource.state.data.pagination?.total !== 0 ||
    displayedItems.value.length > 0,
);
const wireVersion = (value) =>
  typeof value === 'string' && /^[1-9]\d*$/.test(value);
function clearVerifiedRows() {
  verifiedRowSummaries.value = new Map();
}
function forgetVerifiedRow(id) {
  const next = new Map(verifiedRowSummaries.value);
  next.delete(id);
  verifiedRowSummaries.value = next;
}
function pruneVerifiedRows() {
  const rows = new Map(
    (resource.state.data?.items || []).map((item) => [item.id, item]),
  );
  verifiedRowSummaries.value = new Map(
    [...verifiedRowSummaries.value].filter(([id, cached]) => {
      const item = rows.get(id);
      if (!item) return id === selected.value && !selectedItem.value?.missing;
      return (
        item.boardId === cached.boardId &&
        wireVersion(item.version) &&
        BigInt(cached.version) > BigInt(item.version)
      );
    }),
  );
}
function projectedRow(item) {
  if (!current() || item.missing) return item;
  const cached = verifiedRowSummaries.value.get(item.id);
  const newer =
    cached &&
    wireVersion(item.version) &&
    BigInt(cached.version) > BigInt(item.version)
      ? cached
      : null;
  return actionItemRowProjection(item, newer);
}
const groups = computed(() => {
  const grouped = new Map();
  for (const original of displayedItems.value) {
    const item = projectedRow(original);
    if (!grouped.has(item.boardId))
      grouped.set(item.boardId, {
        id: item.boardId,
        board: item.board,
        items: [],
      });
    grouped.get(item.boardId).items.push(item);
  }
  return [...grouped.values()];
});
// Only the one active, fenced source may publish presentation summaries.
watch(
  () => [
    selected.value,
    sourceGeneration.value,
    source.value,
    source.value?.state.actionItems.find((item) => item.id === selected.value),
    editor.value?.rowDetail,
  ],
  () => {
    const active = source.value,
      id = selected.value,
      summary = selectedItem.value;
    if (
      !current() ||
      !active?.isCurrent() ||
      !id ||
      summary?.missing ||
      active.state.board.id !== summary?.boardId
    )
      return;
    const candidates = [
      active.state.actionItems.find((item) => item.id === id),
      editor.value?.rowDetail,
    ].filter(
      (item) =>
        item?.id === id &&
        item.boardId === summary.boardId &&
        wireVersion(item.version),
    );
    if (!candidates.length) return;
    const previous = verifiedRowSummaries.value.get(id);
    const newest = actionItemRowProjection(
      candidates[0],
      previous,
      ...candidates.slice(1),
    );
    const aggregate = resource.state.data?.items.find((item) => item.id === id);
    if (
      aggregate &&
      wireVersion(aggregate.version) &&
      BigInt(aggregate.version) >= BigInt(newest.version)
    ) {
      if (previous) forgetVerifiedRow(id);
      return;
    }
    const { boardId, title, status, assignee, dueDate, version } = newest;
    verifiedRowSummaries.value = new Map(verifiedRowSummaries.value).set(id, {
      id,
      boardId,
      title,
      status,
      assignee,
      dueDate,
      version,
    });
  },
  { flush: 'sync' },
);
watch(
  () => current(),
  (value) => {
    if (!value) clearVerifiedRows();
  },
  { flush: 'sync' },
);
let selectionIntent = 0;
function clearSelection() {
  ++selectionIntent;
  source.value?.dispose();
  source.value = null;
  selected.value = null;
  expanded.value = false;
  selectedItem.value = null;
  editor.value = null;
  pruneVerifiedRows();
}
function bindEditor(itemId, instance) {
  // Rows unmount in document order: an outgoing later row must not clear the
  // reference already mounted for the newly selected earlier row.
  if (selected.value === itemId) editor.value = instance;
}
async function leave() {
  if (editor.value && !(await editor.value.close())) return false;
  clearSelection();
  return true;
}
async function changePage(next) {
  if (await leave()) await read(next);
}
let switchCollapse = null;
function collapseForSwitch() {
  if (switchCollapse) return switchCollapse;
  switchCollapse = collapseForSwitchNow().finally(() => {
    switchCollapse = null;
  });
  return switchCollapse;
}
async function collapseForSwitchNow() {
  const previous = editor.value;
  const outgoing = source.value;
  // Keep the source mounted until the embedded details' real after-leave.
  if (previous && !(await previous.collapseForSwitch())) return false;
  if (!current()) return false;
  if (source.value === outgoing && editor.value === previous) clearSelection();
  return true;
}
function select(item) {
  const activate = (isLatest = current) => selectItem(item, isLatest);
  return props.requestSelection ? props.requestSelection(activate) : activate();
}
async function selectItem(item, isLatest) {
  if (switchCollapse && !(await switchCollapse)) return;
  if (!isLatest()) return;
  if (!current() || resource.state.loading) return;
  const intent = ++selectionIntent;
  if (selected.value === item.id && editor.value) {
    // Keep the source alive for the existing details Transition to finish.
    // Pending/dirty/deletion states still use the original close guard.
    if (editor.value.canCloseSafely())
      await editor.value.select(item.id, false, true);
    else await collapseForSwitch();
    return;
  }
  const previous = editor.value;
  if (previous && !(await previous.collapseForSwitch())) return;
  if (intent !== selectionIntent || !current() || !isLatest()) return;
  // The outgoing source stays alive until its real after-leave callback.
  clearSelection();
  const activeIntent = selectionIntent;
  if (item.boardId !== item.board.id) return;
  selected.value = item.id;
  selectedItem.value = item;
  const viewer = createHttpActionItems(item.boardId, {
    actorId: actor.actorId,
    isCurrent: current,
    onDenied: sourceDenied,
    onChanged: () => {
      read();
      emit('changed', item.boardId);
    },
  });
  source.value = viewer;
  ++sourceGeneration.value;
  // Only use the fresh original-board list/capabilities, never the target role.
  if (!isLatest()) return;
  await viewer.refresh();
  if (
    activeIntent !== selectionIntent ||
    !current() ||
    !isLatest() ||
    source.value !== viewer ||
    !viewer.isCurrent()
  )
    return;
  await nextTick();
  if (
    activeIntent !== selectionIntent ||
    !current() ||
    !isLatest() ||
    source.value !== viewer
  )
    return;
  await editor.value?.select(item.id, false, false);
}
function sourceDenied(id) {
  clearVerifiedRows();
  const deniedId = id || selectedItem.value?.boardId;
  // A known denial invalidates cached rows/totals immediately, including while
  // the replacement aggregate read is delayed or fails.
  resource.state.data = null;
  clearSelection();
  if (deniedId && deniedId !== props.boardId) emit('source-denied', deniedId);
  read();
}
function itemMissing(id) {
  forgetVerifiedRow(id);
  missingItems.value.add(id);
  if (selected.value !== id || !selectedItem.value) return;
  // Keep only the pending command's routing identity, never deleted item text.
  const { boardId, board } = selectedItem.value;
  selectedItem.value = { id, boardId, board, missing: true };
  read();
}
async function refresh() {
  if (!current()) return;
  await Promise.allSettled([source.value?.refresh(true), read()]);
}
function foreground() {
  if (document.visibilityState !== 'hidden') return refresh();
}
onCalendarChange(() => {
  if (current()) read();
});
onMounted(() => {
  read();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
});
onBeforeUnmount(() => {
  clearVerifiedRows();
  clearSelection();
  resource.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
defineExpose({
  get visible() {
    return visible.value;
  },
  get closeDisabled() {
    return Boolean(editor.value?.closeDisabled);
  },
  leave,
  collapseForSwitch,
  refresh,
  get loading() {
    return resource.state.loading || Boolean(source.value?.loading.value);
  },
});
</script>
<template>
  <section
    v-if="visible"
    class="inherited-action-items"
    :aria-label="t('app.series.inheritedItems')"
  >
    <div class="action-items-section-heading">
      <div class="action-items-section-copy">
        <h3>{{ t('app.series.inheritedItems') }}</h3>
        <p class="hint">{{ t('app.series.inheritedIntro') }}</p>
      </div>
      <button
        v-if="!externalRefresh"
        type="button"
        class="text-button"
        :aria-label="t('app.actionItems.refresh')"
        :disabled="resource.state.loading"
        @click="foreground"
      >
        <Icon name="refresh" :size="16" />{{ t('app.refreshData') }}
      </button>
    </div>
    <p v-if="resource.state.loading" role="status">{{ t('app.loading') }}</p>
    <p v-if="resource.state.error" class="action-item-notice" role="status">
      {{ t('app.unavailable') }}
    </p>
    <div v-if="groups.length" class="inherited-source-groups">
      <section
        v-for="group in groups"
        :key="group.id"
        class="action-item-group inherited-source-group"
      >
        <header class="action-item-group-heading inherited-source">
          <h4>{{ group.board.name }}</h4>
        </header>
        <ul class="action-item-list inherited-item-list">
          <li
            v-for="item in group.items"
            :key="item.id"
            :class="{
              'is-overdue':
                !item.missing &&
                actionItemOverdue(item, resource.state.data.today),
            }"
          >
            <button
              v-if="!item.missing"
              type="button"
              class="action-item-row"
              :aria-expanded="selected === item.id && expanded"
              :disabled="resource.state.loading"
              @click="select(item)"
            >
              <Icon
                name="right"
                class="action-item-chevron"
                :size="16"
              /><strong>{{ item.title }}</strong>
              <span class="action-item-status" :data-status="item.status">{{
                t(`app.actionItems.status.${item.status}`)
              }}</span>
              <span>{{
                item.assignee
                  ? assigneeLabel(
                      item.assignee,
                      displayedItems
                        .map((entry) => entry.assignee)
                        .filter(Boolean),
                    )
                  : t('app.actionItems.unassigned')
              }}</span>
              <time
                v-if="item.dueDate"
                :datetime="item.dueDate"
                :class="{
                  'action-item-due-overdue': actionItemOverdue(
                    item,
                    resource.state.data.today,
                  ),
                }"
                >{{ formatActionDate(item.dueDate, locale) }}</time
              ><span v-else>{{ t('app.actionItems.noDue') }}</span>
            </button>
            <div
              v-if="source && selected === item.id"
              class="inherited-selected"
              :data-source-board="selectedItem.boardId"
            >
              <ActionItemsDialog
                :key="sourceGeneration"
                :ref="(instance) => bindEditor(item.id, instance)"
                :board="source"
                :only-item-id="selected"
                embedded
                details-only
                :hidden-metadata="
                  item.missing ? [] : ['status', 'assignee', 'dueDate']
                "
                offboard
                @close="clearSelection"
                @board-denied="sourceDenied"
                @settled="pruneSelection"
                @item-missing="itemMissing"
                @expanded="(value) => (expanded = value)"
              />
            </div>
          </li>
        </ul>
      </section>
    </div>
    <p
      v-if="
        !displayedItems.length &&
        !resource.state.loading &&
        !resource.state.error
      "
      class="hint"
    >
      {{ t('app.series.noInherited') }}
    </p>
    <div v-if="resource.state.data?.pagination.pages > 1" class="pagination">
      <button
        class="icon-button"
        :disabled="resource.state.loading || page <= 1"
        :aria-label="t('app.back')"
        @click="changePage(page - 1)"
      >
        <Icon name="back" /></button
      ><span>{{ page }} / {{ resource.state.data.pagination.pages }}</span>
      <button
        class="icon-button"
        :disabled="
          resource.state.loading || page >= resource.state.data.pagination.pages
        "
        :aria-label="t('app.continue')"
        @click="changePage(page + 1)"
      >
        <Icon name="next" />
      </button>
    </div>
  </section>
</template>
