<script setup>
import {
  ref,
  computed,
  watch,
  onMounted,
  onBeforeUnmount,
  nextTick,
} from 'vue';
import { useRoute, useRouter, onBeforeRouteLeave } from 'vue-router';
import { api, createBoardApiScope, cancelledRequest } from '../lib/api';
import { createActionItemDeletion } from '../lib/action-item-deletion';
import {
  captureSession,
  isSessionCurrent,
  session,
  report,
} from '../lib/session';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import {
  isUuid,
  formatActionDate,
  actionItemOverdue,
  actionItemMatchesFilter,
} from '../lib/action-items';
import { t, locale, formatDate } from '../lib/i18n';
import Icon from '../components/Icon.vue';
import ActionItemDetails from '../components/ActionItemDetails.vue';
import ChoiceDropdown from '../components/ChoiceDropdown.vue';
const route = useRoute(),
  router = useRouter(),
  actor = captureSession();
const items = ref([]),
  loading = ref(true),
  loaded = ref(false),
  failed = ref(false),
  stale = ref(false),
  page = ref(1),
  pagination = ref({ total: 0, page: 1, pages: 1 });
const filter = ref('all'),
  sort = ref('retro_date'),
  todayUtc = ref(''),
  displayedQuery = ref('');
const queryKey = computed(() => `${filter.value}:${sort.value}:${page.value}`);
const filters = computed(() =>
  ['all', 'overdue', 'unfinished'].map((value) => ({
    value,
    label: t(`app.actionItems.personalFilter.${value}`),
  })),
);
const sorts = computed(() =>
  ['retro_date', 'deadline'].map((value) => ({
    value,
    label: t(`app.actionItems.personalSort.${value}`),
  })),
);
const isOverdue = (item) => actionItemOverdue(item, todayUtc.value);
const sectionStart = (index) =>
  index === 0 ||
  isOverdue(items.value[index]) !== isOverdue(items.value[index - 1]);
const selected = ref(null),
  detail = ref(null),
  detailLoading = ref(false),
  unavailable = ref(false),
  animateDetails = ref(false),
  saving = ref(false),
  pendingStatus = ref(null),
  statusUnknown = ref(false),
  statusExpired = ref(false);
let disposed = false,
  sequence = 0,
  detailSequence = 0,
  accessEpoch = 0;
const current = () => !disposed && isSessionCurrent(actor);
const mutate = createBoardApiScope(actor.actorId, current);
const deletion = createActionItemDeletion({
  isCurrent: current,
  command: (_operation, intent) =>
    mutate(
      `/api/boards/${intent.boardId}/action-items/${intent.actionItemId}`,
      {
        boardId: intent.boardId,
        operation: 'action-item:delete',
        method: 'DELETE',
        body: {
          expectedVersion: intent.expectedVersion,
          confirmed: intent.confirmed,
        },
      },
    ),
  readCurrent: async (id) => {
    const epoch = accessEpoch;
    const result = await api(`/api/action-items/my/${id}`);
    if (!current() || epoch !== accessEpoch) throw cancelledRequest();
    if (result.todayUtc) todayUtc.value = result.todayUtc;
    if (selected.value === id) detail.value = result.actionItem;
    return result.actionItem;
  },
  forget: forgetItem,
  onReadError: (error, id) => {
    if (error.status === 404) forgetItem(id);
    else if (error.status === 403 && error.code === 'ACCESS_DENIED') {
      pendingStatus.value = null;
      statusUnknown.value = false;
      deletion.clear();
      forgetItem(id);
    }
  },
  report,
});
const deleting = deletion.busy,
  deleteUnknown = deletion.unknown,
  deleteExpired = deletion.expired;
async function removeItem(item) {
  if (saving.value || pendingStatus.value || deleting.value) return;
  await deletion.remove(item);
  if (current()) await load();
}
async function retryDelete() {
  if (saving.value) return;
  await deletion.retry();
  if (current()) await load();
}
function forgetItem(id) {
  deletion.noticeDeleted(id);
  accessEpoch++;
  sequence++;
  detailSequence++;
  loading.value = false;
  detailLoading.value = false;
  animateDetails.value = false;
  items.value = items.value.filter((item) => item.id !== id);
  if (detail.value?.id === id) detail.value = null;
  if (selected.value === id) {
    selected.value = null;
    const query = { ...route.query };
    delete query.item;
    router.replace({ query });
    nextTick(() => {
      if (document.activeElement === document.body)
        document
          .querySelector(
            '.personal-action-item-list .action-item-row, .my-action-items-page .page-heading button',
          )
          ?.focus({ preventScroll: true });
    });
  }
}
const people = computed(() =>
  items.value.map((item) => item.assignee).filter(Boolean),
);
function clear() {
  items.value = [];
  detail.value = null;
  selected.value = null;
  pendingStatus.value = null;
  statusUnknown.value = false;
  statusExpired.value = false;
  deletion.clear();
  sequence++;
  detailSequence++;
}
watch(
  () => [
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
  ],
  () => {
    if (!current()) {
      clear();
      mutate.dispose();
    }
  },
  { flush: 'sync' },
);
async function readDetail() {
  const id = selected.value;
  if (!current() || !id) return;
  const request = ++detailSequence,
    epoch = accessEpoch,
    query = queryKey.value;
  detailLoading.value = true;
  unavailable.value = false;
  if (detail.value) {
    animateDetails.value = false;
    detail.value = { ...detail.value, capabilities: null };
  }
  try {
    const result = await api(`/api/action-items/my/${id}`);
    if (
      current() &&
      request === detailSequence &&
      selected.value === id &&
      epoch === accessEpoch &&
      query === queryKey.value
    ) {
      if (
        !actionItemMatchesFilter(
          result.actionItem,
          filter.value,
          todayUtc.value,
        )
      ) {
        const nextQuery = { ...route.query };
        delete nextQuery.item;
        await router.replace({ query: nextQuery });
        return;
      }
      detail.value = result.actionItem;
      if (result.todayUtc) todayUtc.value = result.todayUtc;
    }
  } catch (error) {
    if (!current() || request !== detailSequence) return;
    if ([403, 404].includes(error.status)) {
      deletion.noticeDeleted(id);
      if (error.code === 'ACCESS_DENIED') {
        pendingStatus.value = null;
        statusUnknown.value = false;
        statusExpired.value = false;
        deletion.clear();
      }
      // A read authorized before this denial must never restore any old rows.
      // A new post-denial read captures the new epoch and may show regranted access.
      accessEpoch++;
      animateDetails.value = false;
      detail.value = null;
      unavailable.value = true;
      items.value = items.value.filter((item) => item.id !== id);
    } else {
      stale.value = true;
      report(error);
    }
  } finally {
    if (request === detailSequence) detailLoading.value = false;
  }
}
async function load() {
  if (!current()) return;
  const request = ++sequence,
    epoch = accessEpoch,
    query = queryKey.value;
  loading.value = true;
  failed.value = false;
  if (detail.value) {
    animateDetails.value = false;
    detail.value = { ...detail.value, capabilities: null };
  }
  try {
    const result = await api(
      `/api/action-items/my?page=${page.value}&filter=${filter.value}&sort=${sort.value}`,
    );
    if (
      !current() ||
      request !== sequence ||
      epoch !== accessEpoch ||
      query !== queryKey.value
    )
      return;
    items.value = result.items;
    pagination.value = result.pagination;
    page.value = result.pagination.page;
    todayUtc.value = result.todayUtc || '';
    displayedQuery.value = queryKey.value;
    stale.value = false;
    // An absent row can have moved to another page. Only strict personal detail
    // determines whether an open assignment is still available.
    if (selected.value) await readDetail();
  } catch (error) {
    if (!current() || request !== sequence) return;
    failed.value = !items.value.length;
    stale.value = true;
    report(error);
  } finally {
    if (request === sequence) {
      loading.value = false;
      loaded.value = true;
    }
  }
}
function select(id) {
  if (saving.value || deleting.value) return;
  const query = { ...route.query };
  if (selected.value === id) delete query.item;
  else query.item = id;
  router.push({ query });
}
watch([filter, sort], () => {
  page.value = 1;
  detailSequence++;
  selected.value = null;
  detail.value = null;
  detailLoading.value = false;
  unavailable.value = false;
  const query = { ...route.query };
  delete query.item;
  if (route.query.item) router.replace({ query });
  load();
});
function enterDetails(element) {
  element.inert = false;
}
function leaveDetails(element) {
  if (element.contains(document.activeElement)) {
    const row = element.previousElementSibling;
    const target = row?.matches('.action-item-row')
      ? row
      : document.querySelector('.my-action-items-page .page-heading button');
    target?.focus({ preventScroll: true });
  }
  element.inert = true;
}
watch(
  () => route.query.item,
  (id) => {
    detailSequence++;
    detailLoading.value = false;
    animateDetails.value = true;
    detail.value = null;
    unavailable.value = false;
    selected.value = isUuid(id) ? id.toLowerCase() : null;
    if (selected.value) readDetail();
  },
  { immediate: true },
);
async function status(value) {
  if (
    saving.value ||
    deleting.value ||
    deleteUnknown.value ||
    stale.value ||
    detailLoading.value ||
    !detail.value?.capabilities?.allowedStatuses.includes(value)
  )
    return;
  pendingStatus.value = {
    actionItemId: detail.value.id,
    boardId: detail.value.boardId,
    expectedVersion: detail.value.version,
    status: value,
  };
  await submitStatus();
}
async function submitStatus() {
  const intent = pendingStatus.value;
  if (!intent || saving.value || statusExpired.value || !current()) return;
  saving.value = true;
  try {
    const outcome = await mutate(
      `/api/boards/${intent.boardId}/action-items/${intent.actionItemId}/status`,
      {
        boardId: intent.boardId,
        operation: 'action-item:status:set',
        body: {
          expectedVersion: intent.expectedVersion,
          status: intent.status,
        },
      },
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
      forgetItem(intent.actionItemId);
    await load();
    await nextTick();
    if (document.activeElement === document.body)
      document
        .querySelector('.personal-action-item-tools .choice-trigger')
        ?.focus({ preventScroll: true });
  } finally {
    saving.value = false;
  }
}
function foreground() {
  if (current() && document.visibilityState !== 'hidden') load();
}
function changePage(value) {
  if (saving.value || deleting.value) return;
  page.value = value;
  load();
}
onBeforeRouteLeave(
  () =>
    !current() ||
    (!saving.value &&
      !deleting.value &&
      !deletion.confirming.value &&
      !statusUnknown.value &&
      !deleteUnknown.value),
);
onMounted(() => {
  document.title = `${t('app.actionItems.myTitle')} · OhMyRetro`;
  load();
  window.addEventListener('focus', foreground);
  window.addEventListener('online', foreground);
  document.addEventListener('visibilitychange', foreground);
});
onBeforeUnmount(() => {
  disposed = true;
  clear();
  mutate.dispose();
  window.removeEventListener('focus', foreground);
  window.removeEventListener('online', foreground);
  document.removeEventListener('visibilitychange', foreground);
});
</script>
<template>
  <div
    class="workspace-page my-action-items-page"
    :aria-busy="loading || detailLoading || saving"
  >
    <RouterLink to="/myboards" class="text-button"
      ><Icon name="back" />{{ t('app.boards') }}</RouterLink
    >
    <div class="page-heading">
      <div>
        <h1>{{ t('app.actionItems.myTitle') }}</h1>
        <p class="muted">{{ t('app.actionItems.myIntro') }}</p>
      </div>
      <button
        type="button"
        class="button secondary"
        :disabled="loading || saving"
        @click="load"
      >
        <Icon name="refresh" />{{ t('app.actionItems.refresh') }}
      </button>
    </div>
    <div class="personal-action-item-tools action-item-list-toolbar">
      <div class="choice-field">
        <span>{{ t('app.actionItems.personalFilterLabel') }}</span
        ><ChoiceDropdown
          v-model="filter"
          :label="t('app.actionItems.personalFilterLabel')"
          :options="filters"
          :disabled="saving"
        />
      </div>
      <div class="choice-field">
        <span>{{ t('app.sorting') }}</span
        ><ChoiceDropdown
          v-model="sort"
          :label="t('app.sorting')"
          :options="sorts"
          :disabled="saving"
        />
      </div>
    </div>
    <p v-if="stale" role="status" class="connection-banner">
      {{ t('app.actionItems.stale') }}
    </p>
    <p v-if="loading && (!loaded || displayedQuery !== queryKey)" role="status">
      {{ t('app.loading') }}
    </p>
    <div v-else-if="failed" class="empty-state">
      <h2>{{ t('app.unavailable') }}</h2>
      <button class="button secondary" @click="load">
        {{ t('app.retry') }}
      </button>
    </div>
    <template v-else>
      <div v-if="!items.length" class="empty-state">
        <Icon name="checklist" :size="32" />
        <h2>
          {{
            t(
              filter === 'all'
                ? 'app.actionItems.myEmpty'
                : 'app.actionItems.filteredItemsEmpty',
            )
          }}
        </h2>
        <p>{{ t('app.actionItems.myEmptyHint') }}</p>
      </div>
      <ul v-else class="action-item-list personal-action-item-list">
        <template v-for="(item, index) in items" :key="item.id">
          <li v-if="sectionStart(index)" class="action-item-section-heading">
            <h2 :class="{ 'danger-text': isOverdue(item) }">
              {{
                t(
                  isOverdue(item)
                    ? 'app.actionItems.overdueSection'
                    : 'app.actionItems.otherSection',
                )
              }}
            </h2>
          </li>
          <li :class="{ 'is-overdue': isOverdue(item) }">
            <p class="hint">
              {{ item.board.name
              }}<time
                v-if="item.board.createdAt"
                :datetime="item.board.createdAt"
              >
                · {{ formatDate(item.board.createdAt) }}</time
              >
            </p>
            <button
              type="button"
              class="action-item-row"
              :aria-expanded="selected === item.id"
              @click="select(item.id)"
            >
              <Icon
                :name="selected === item.id ? 'down' : 'right'"
                :size="16"
              /><strong>{{ item.title }}</strong
              ><span class="action-item-status" :data-status="item.status">{{
                t(`app.actionItems.status.${item.status}`)
              }}</span
              ><time
                v-if="item.dueDate"
                :datetime="item.dueDate"
                :class="{ 'action-item-due-overdue': isOverdue(item) }"
                ><span class="action-item-calendar-date">{{
                  formatActionDate(item.dueDate, locale)
                }}</span></time
              ><span v-else>{{ t('app.actionItems.noDue') }}</span>
            </button>
            <Transition
              name="action-item-expansion"
              :css="animateDetails"
              @before-enter="enterDetails"
              @before-leave="leaveDetails"
            >
              <div
                v-if="selected === item.id && detail"
                class="action-item-expansion"
              >
                <div class="action-item-expansion-content">
                  <ActionItemDetails
                    :item="detail"
                    :people="people"
                    :disabled="
                      stale ||
                      saving ||
                      deleting ||
                      deleteUnknown ||
                      detailLoading ||
                      Boolean(pendingStatus)
                    "
                    personal
                    :source-interactive="false"
                    :today-utc="todayUtc"
                    @status="status"
                    @delete="removeItem"
                  />
                </div></div
            ></Transition>
          </li>
        </template>
      </ul>
      <div v-if="pagination.pages > 1" class="pagination">
        <button
          type="button"
          class="icon-button"
          :aria-label="t('app.back')"
          :disabled="page <= 1 || saving"
          @click="changePage(page - 1)"
        >
          <Icon name="back" /></button
        ><span>{{ page }} / {{ pagination.pages }}</span
        ><button
          type="button"
          class="icon-button"
          :aria-label="t('app.continue')"
          :disabled="page >= pagination.pages || saving"
          @click="changePage(page + 1)"
        >
          <Icon name="next" />
        </button>
      </div>
    </template>
    <p v-if="detailLoading && !detail" role="status" class="visually-hidden">
      {{ t('app.actionItems.loadingDetails') }}
    </p>
    <p v-if="unavailable" class="action-item-notice" role="status">
      {{ t('app.actionItems.unavailable') }}
    </p>
    <Transition
      name="action-item-expansion"
      :css="animateDetails"
      @before-enter="enterDetails"
      @before-leave="leaveDetails"
    >
      <section
        v-if="
          loaded &&
          displayedQuery === queryKey &&
          detail &&
          !items.some((item) => item.id === selected)
        "
        class="action-item-expansion"
      >
        <div class="action-item-expansion-content">
          <p class="hint">{{ detail.board?.name }}</p>
          <button
            type="button"
            class="action-item-row action-item-fallback-row"
            aria-expanded="true"
            @click="select(detail.id)"
          >
            <Icon name="down" :size="16" /><strong>{{ detail.title }}</strong>
          </button>
          <ActionItemDetails
            :item="detail"
            :people="people"
            :disabled="
              stale ||
              saving ||
              deleting ||
              deleteUnknown ||
              detailLoading ||
              Boolean(pendingStatus)
            "
            personal
            :source-interactive="false"
            :today-utc="todayUtc"
            @status="status"
            @delete="removeItem"
          />
        </div></section
    ></Transition>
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
        :disabled="saving || statusExpired"
        @click="submitStatus"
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
        :disabled="saving || deleting || deleteExpired"
        @click="retryDelete"
      >
        {{ t('app.actionItems.retryDelete') }}
      </button>
    </div>
  </div>
</template>
