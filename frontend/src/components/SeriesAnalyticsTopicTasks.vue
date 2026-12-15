<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  watch,
} from 'vue';
import { locale, t } from '../lib/i18n';
import { formatCreatedDate } from '../lib/my-boards-search';
import ActionItemDetails from './ActionItemDetails.vue';
import ActionItemList from './ActionItemList.vue';

const props = defineProps({
  resource: { type: Object, required: true },
  topicKey: { type: String, required: true },
  outside: Boolean,
  active: Boolean,
});
const emit = defineEmits(['count', 'open']);
const list = ref(null);
const { state } = props.resource;
const page = shallowRef(null);
// A direct link can point beyond the current cursor. Keep that task separate
// until its own page arrives, without changing the order or cursor of the list.
const extraTask = computed(() => {
  const task = page.value?.linkedTask;
  return task && !page.value.rows.some((item) => item.id === task.id)
    ? task
    : null;
});
const items = computed(() => {
  const rows = page.value?.rows ?? [];
  return extraTask.value ? [...rows, extraTask.value] : rows;
});
const loading = ref(false);
const failed = ref(false);
const expanded = shallowRef(null);
function isExpanded(item) {
  return (
    expanded.value?.taskId === item.id &&
    expanded.value.cardId === item.sourceCard.cardId
  );
}
function expand(item) {
  expanded.value = { taskId: item.id, cardId: item.sourceCard.cardId };
}
const moderationRevision = computed(() =>
  props.outside &&
  state.data?.canModerate &&
  state.data.moderationRevision === state.moderation?.revision
    ? state.moderation?.revision
    : null,
);
let controller;
let pages = 0;
function publish(result, length) {
  const focused = document.activeElement;
  const row = list.value?.contains(focused)
    ? focused.closest('.action-item-list > li')
    : null;
  const index = row ? Array.from(row.parentElement.children).indexOf(row) : -1;
  page.value = result;
  if (expanded.value && !items.value.some(isExpanded)) expanded.value = null;
  pages = length;
  emit('count', result?.total ?? 0);
  if (index >= 0 && result?.rows.length) {
    nextTick(() => {
      if (focused.isConnected || document.activeElement !== document.body)
        return;
      const rows = list.value?.querySelectorAll('.action-item-row');
      rows?.[Math.min(index, rows.length - 1)]?.focus();
    });
  }
}
async function read(append = false, retry = true, target = null) {
  controller?.abort();
  const request = new AbortController();
  controller = request;
  const generationId = state.data?.report?.generationId;
  const revision = moderationRevision.value;
  const taskId = target?.taskId ?? extraTask.value?.id;
  const cardId = target?.cardId ?? extraTask.value?.sourceCard.cardId;
  loading.value = true;
  failed.value = false;
  let result = append ? page.value : null;
  let loaded = append ? pages : 0;
  try {
    // Rebuild only pages already opened. Commit the new chain together so
    // a metadata change does not reset scroll position or the expanded task.
    const wanted = append ? pages + 1 : Math.max(1, pages);
    do {
      const next = await props.resource.loadTopicTasks(props.topicKey, {
        generationId,
        moderationRevision: revision,
        taskId: result ? undefined : taskId,
        after: result?.nextAfter,
        revision: result?.revision,
        signal: request.signal,
      });
      if (!next || request.signal.aborted || target?.signal.aborted) return;
      if (next.linkedTask && next.linkedTask.sourceCard.cardId !== cardId)
        next.linkedTask = null;
      if (!result && next.revision === page.value?.revision) {
        if (!target) return;
        result = { ...page.value, linkedTask: next.linkedTask };
        loaded = pages;
        break;
      }
      result = result
        ? {
            ...next,
            linkedTask: result.linkedTask,
            rows: [...result.rows, ...next.rows],
          }
        : next;
      loaded++;
    } while (result.nextAfter && loaded < wanted);
    publish(result, loaded);
    if (target) {
      if (!result.linkedTask) return false;
      const index = items.value.findIndex(
        (item) =>
          item.id === target.taskId && item.sourceCard.cardId === target.cardId,
      );
      if (index < 0) return false;
      expand(items.value[index]);
      emit('open');
      await nextTick();
      const row = list.value?.querySelectorAll('.action-item-row')[index];
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'center' });
      return true;
    }
  } catch (error) {
    if (request.signal.aborted) return;
    if ([401, 403, 404, 409].includes(error.status)) {
      publish(null, 0);
      if (error.status === 409 && retry && !target?.signal.aborted)
        return read(false, false, target);
      if (target) return false;
    } else {
      // If the digest has changed never get stuck displaying older pages.
      if (!append && result) publish(result, loaded);
      failed.value = true;
    }
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}
watch(
  [() => state.data, moderationRevision, () => props.topicKey],
  ([data, revision, key], previous) => {
    if (!data?.report?.generationId || (props.outside && !revision)) {
      controller?.abort();
      publish(null, 0);
      return;
    }
    const [last, priorRevision, priorKey] = previous;
    if (
      last &&
      (key !== priorKey ||
        data.canModerate !== last.canModerate ||
        data.reportState !== last.reportState ||
        data.report.generationId !== last.report?.generationId ||
        data.moderationRevision !== last.moderationRevision ||
        revision !== priorRevision)
    )
      publish(null, 0);
    read();
  },
  { immediate: true },
);
onBeforeUnmount(() => controller?.abort());
function toggle(item) {
  if (isExpanded(item)) expanded.value = null;
  else expand(item);
}
defineExpose({
  openLinkedTask(row, signal) {
    return read(false, true, {
      taskId: row.linkedTaskId,
      cardId: row.cardId,
      signal,
    });
  },
});
</script>
<template>
  <div v-if="active && page" ref="list" class="topic-tasks">
    <ActionItemList
      hide-heading
      :items="items"
      :is-expanded="isExpanded"
      @toggle="toggle"
    >
      <template #context="{ item }">
        <span class="task-meeting action-item-retro">
          <template v-if="item.sourceCard.meetingName">
            {{ item.sourceCard.meetingName }}
            <span aria-hidden="true"> · </span>
          </template>
          <time :datetime="item.sourceCard.meetingDate">{{
            formatCreatedDate(item.sourceCard.meetingDate, locale)
          }}</time>
        </span>
      </template>
      <template #default="{ item }">
        <Transition :key="item.sourceCard.cardId" name="action-item-expansion">
          <div v-if="isExpanded(item)" class="action-item-expansion">
            <div class="action-item-expansion-content">
              <ActionItemDetails
                :item="item"
                :hidden-metadata="['status', 'assignee', 'dueDate']"
                read-only
                hide-source
              >
                <template #after-description>
                  <p
                    v-if="!item.description"
                    class="action-item-description muted"
                  >
                    {{ t('app.analytics.noTaskDescription') }}
                  </p>
                </template>
              </ActionItemDetails>
            </div>
          </div>
        </Transition>
      </template>
    </ActionItemList>
    <p v-if="failed" role="status">{{ t('app.analytics.tasksReadError') }}</p>
    <button
      v-if="failed || page.nextAfter"
      class="button secondary"
      type="button"
      :disabled="loading || state.busy"
      @click="read(!failed)"
    >
      {{ failed ? t('app.retry') : t('app.analytics.moreCards') }}
    </button>
  </div>
</template>
<style scoped>
.topic-tasks {
  container: topic-tasks / inline-size;
}
.topic-tasks > .button {
  margin-block-start: var(--space-3);
}
/* The inspector already provides the panel around the task rows. */
.topic-tasks > .action-item-group {
  padding: 0;
  border: 0;
  background: transparent;
}
.action-item-expansion-content {
  min-width: 0;
}
/* The description is the only detail. Include the list inset in its lower gap. */
.topic-tasks :deep(.action-item-detail) {
  padding-block: var(--space-2)
    calc(var(--space-2) - var(--action-item-row-inset));
}
/* The split view can be narrower than the board dialog on a wide viewport. */
@container topic-tasks (max-width: 700px) {
  .topic-tasks :deep(.action-item-placeholder) {
    display: none;
  }
  .topic-tasks :deep(.action-item-row) {
    grid-template-columns: 16px minmax(0, 1fr);
    gap: var(--space-1) var(--space-2);
  }
  .topic-tasks :deep(.action-item-row > :nth-child(n + 3)) {
    grid-column: 2;
  }
  .topic-tasks :deep(.action-item-detail) {
    padding-inline-start: 30px;
  }
}
</style>
