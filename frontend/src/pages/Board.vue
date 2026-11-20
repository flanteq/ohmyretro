<script setup>
import {
  ref,
  reactive,
  computed,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
} from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, createBoardApiScope } from '../lib/api';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import { confirmAction } from '../lib/confirmation';
import { useBoard } from '../lib/useBoard';
import { session, notify, report } from '../lib/session';
import { t } from '../lib/i18n';
import {
  claimCreatedBoard,
  showCreatedBoardCapacity,
} from '../lib/board-creation';
import {
  INPUT_LIMITS,
  validateText,
  isIntegerInRange,
} from '../lib/input-validation';
import { useCardDrag } from '../lib/useCardDrag';
import { actionItemRatio, actionItemCounts } from '../lib/action-items';
import { useCardMotion } from '../lib/useCardMotion';
import { columnColor } from '../../../src/columns/column-colors';
import ParticipantsPanel from '../components/ParticipantsPanel.vue';
import PhaseControls from '../components/PhaseControls.vue';
import SortMenu from '../components/SortMenu.vue';
import { sortCards } from '../lib/board-state';
import Icon from '../components/Icon.vue';
import RetroCard from '../components/RetroCard.vue';
import ExportMenu from '../components/ExportMenu.vue';
import Dropdown from '../components/Dropdown.vue';
import ContinueRetro from '../components/ContinueRetro.vue';
import SeriesContinuationAction from '../components/SeriesContinuationAction.vue';
import SeriesHistoryDialog from '../components/SeriesHistoryDialog.vue';
import ActionItemsDialog from '../components/ActionItemsDialog.vue';
import { createBoardDeletion } from '../lib/board-delete';
const router = useRouter();
const route = useRoute(),
  boardId = route.params.id.toLowerCase();
let createdBoard = claimCreatedBoard(boardId);
const board = useBoard(boardId);
const actionItemsDialog = ref(null),
  continuing = ref(false),
  historyOpen = ref(false);
board.openActionItems = (cardId) => actionItemsDialog.value?.openList(cardId);
board.createActionItem = (card) => actionItemsDialog.value?.create(card);
board.revealedSource = ref(null);
board.revealSource = async (card) => {
  board.revealedSource.value = card.id;
  await nextTick();
  const element = document.querySelector(`[data-card-id="${card.id}"]`);
  element?.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: 'auto',
  });
  element?.querySelector('.action-item-marker')?.focus({ preventScroll: true });
};
const draftActorId = session.user.id;
const mutate = createBoardApiScope(session.user.id, board.isCurrent);
const deleteBoard = createBoardDeletion({ mutate, isCurrent: board.isCurrent });
const deletingBoard = ref(false);
async function removeBoard() {
  if (deletingBoard.value) return;
  deletingBoard.value = true;
  try {
    const outcome = await deleteBoard(boardId);
    if (!outcome || !board.isCurrent()) return;
    if (boardCommandApplied(outcome)) router.replace('/myboards');
    else report(boardCommandError(outcome));
  } catch (error) {
    report(error);
  } finally {
    deletingBoard.value = false;
  }
}
onBeforeUnmount(() => mutate.dispose());
board.drag = useCardDrag(board);
const drag = board.drag;
const peopleOpen = ref(window.matchMedia('(min-width: 1101px)').matches);
const toolbarMedia = window.matchMedia('(max-width: 760px)');
const mobileToolbar = ref(toolbarMedia.matches);
const updateToolbarMedia = () => (mobileToolbar.value = toolbarMedia.matches);
toolbarMedia.addEventListener('change', updateToolbarMedia);
onBeforeUnmount(() =>
  toolbarMedia.removeEventListener('change', updateToolbarMedia),
);
function leaveSidebar(element) {
  // Closing controls must leave the keyboard focus on their toolbar trigger.
  if (element.contains(document.activeElement))
    document
      .querySelector(`[aria-controls="${element.dataset.panel}"]`)
      ?.focus({ preventScroll: true });
  element.inert = true;
  element.setAttribute('aria-hidden', 'true');
}
function enterSidebar(element) {
  element.inert = false;
  element.removeAttribute('aria-hidden');
}
const columnsViewport = ref(null),
  scrollbarHeight = ref(0);
watch(
  columnsViewport,
  (element, _, onCleanup) => {
    if (!element) return;
    const measure = () => {
      scrollbarHeight.value = element.offsetHeight - element.clientHeight;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    onCleanup(() => observer.disconnect());
  },
  { flush: 'post' },
);
const {
  state,
  status,
  ready,
  busy,
  failure,
  readFailure,
  myRole,
  usedLikes,
  can,
  command,
} = board;
const connectionFailure = computed(() => readFailure.value || failure.value);
const exportIsCurrent = () =>
  board.isCurrent() && ready.value && state.board.phase === 'closed';
const exportEnabled = computed(
  () => ready.value && state.board.phase === 'closed',
);
watch([ready, failure], ([connected, error]) => {
  if (connected) createdBoard = null;
  if (board.isCurrent() && showCreatedBoardCapacity(createdBoard, error)) {
    createdBoard = null;
    router.replace('/myboards');
  }
});
const connectionFailureText = computed(() => {
  const error = connectionFailure.value;
  if (!error)
    return t(
      status.value === 'offline' ? 'app.serverOffline' : 'app.serverConnecting',
    );
  if (error.message === 'BOARD_CAPACITY')
    return t(
      error.capacityScope === 'concurrent-boards'
        ? 'errors.BOARD_CONCURRENT_CAPACITY'
        : 'errors.BOARD_CAPACITY',
    );
  return ['PROTOCOL_MISMATCH', 'RATE_LIMITED'].includes(error.message)
    ? t(`errors.${error.message}`)
    : t('app.unavailable');
});
const loading = ref(true),
  loadFailed = ref(false),
  needsAccess = ref(false),
  password = ref(''),
  joining = ref(false);
const boardName = ref(''),
  minutes = ref(10),
  limit = ref(10),
  controls = ref(false),
  now = ref(Date.now());
const sort = ref(localStorage.getItem('retro-sort') || 'time');
watch(sort, (value) => localStorage.setItem('retro-sort', value));
watch(
  () => state.board.max_likes,
  (value) => {
    limit.value = value || 0;
  },
);
watch(
  () => [state.board.phase, state.board.timers?.duration_minutes],
  ([, duration]) => {
    if (duration > 0) minutes.value = duration;
  },
  { immediate: true },
);
const drafts = reactive({});
const draftKey = (id) => `retro-card:${draftActorId}:${boardId}:${id}`;
watch(
  () => state.columns,
  (columns) => {
    columns.forEach((column) => {
      if (!(column.id in drafts))
        drafts[column.id] = localStorage.getItem(draftKey(column.id)) || '';
    });
  },
);
watch(
  drafts,
  (values) =>
    Object.entries(values).forEach(([id, text]) =>
      text
        ? localStorage.setItem(draftKey(id), text)
        : localStorage.removeItem(draftKey(id)),
    ),
  { deep: true },
);
const roots = (columnId) =>
  sortCards(
    state.cards.filter((card) => card.column === columnId && !card.parent),
    sort.value,
  );
useCardMotion(
  columnsViewport,
  () =>
    state.columns.map((column) => [
      column.id,
      roots(column.id).map((card) => card.id),
    ]),
  () => drag.state.cardId,
);
const timerSeconds = computed(() => {
  const value = state.board.timers;
  if (!value?.duration_minutes) return 0;
  if (!value.is_running) return value.duration_minutes * 60;
  return Math.max(
    0,
    Math.ceil(
      (new Date(value.started_at).getTime() +
        value.duration_minutes * 60000 -
        now.value) /
        1000,
    ),
  );
});
const timerWarning = computed(
  () =>
    state.board.timers?.is_running &&
    timerSeconds.value > 0 &&
    timerSeconds.value <= 60,
);
const timer = computed(() => {
  const seconds = timerSeconds.value;
  return state.board.timers?.is_running && seconds <= 0
    ? t('app.timerOver')
    : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
});
let clock;
onMounted(async () => {
  await load();
  if (!board.isCurrent()) return;
  clock = setInterval(() => {
    now.value = Date.now();
  }, 1000);
});
onBeforeUnmount(() => clearInterval(clock));
async function load() {
  loading.value = true;
  loadFailed.value = false;
  try {
    const result = await api(`/api/boards/${boardId}/view`);
    if (!board.isCurrent()) return;
    boardName.value = result.board.name;
    needsAccess.value = result.needsAccess;
    document.title = `${boardName.value} · OhMyRetro`;
    if (!result.needsAccess) board.connect();
  } catch (error) {
    if (!board.isCurrent()) return;
    loadFailed.value = true;
    report(error);
    if ([403, 404].includes(error.status)) router.replace('/myboards');
  } finally {
    loading.value = false;
  }
}
async function join() {
  joining.value = true;
  try {
    const outcome = await mutate('/api/boards/auth', {
      boardId,
      operation: 'board:auth',
      method: 'POST',
      body: { boardId, password: password.value },
    });
    if (!boardCommandApplied(outcome)) {
      if (outcome.status !== 'cancelled') report(boardCommandError(outcome));
      return;
    }
    password.value = '';
    if (outcome.result?.resourceGone || outcome.resourceGone) {
      router.replace('/myboards');
      return;
    }
    await load();
  } catch (error) {
    report(error);
  } finally {
    joining.value = false;
  }
}
async function addCard(columnId) {
  const submitted = drafts[columnId];
  const invalid = validateText(submitted, {
    field: 'text',
    max: INPUT_LIMITS.cardText,
    emptyCode: 'CARD_EMPTY_TEXT',
    longCode: 'CARD_TEXT_TOO_LONG',
  });
  if (invalid) {
    report(invalid);
    return;
  }
  const text = submitted.trim();
  if (
    text &&
    boardCommandApplied(await command('card:create', { columnId, text })) &&
    drafts[columnId] === submitted
  )
    drafts[columnId] = '';
}
async function copy() {
  try {
    await navigator.clipboard.writeText(location.href);
    notify(t('app.copied'));
  } catch {
    notify(t('app.copiedFail'), true);
  }
}
async function changeClosed() {
  const reopen = state.board.phase === 'closed';
  if (
    !(await confirmAction(t(reopen ? 'app.reopen' : 'app.confirmClose'), {
      confirmLabel: t(reopen ? 'app.reopen' : 'app.finishRetro'),
    }))
  )
    return;
  await board.runExclusive(() =>
    mutate(`/api/boards/${boardId}/${reopen ? 'reopen' : 'close'}`, {
      boardId,
      operation: reopen ? 'board:reopen' : 'board:close',
      method: 'POST',
    }),
  );
}
</script>
<template>
  <div v-if="loading" class="loading-state" role="status">
    {{ t('app.loading') }}
  </div>
  <div v-else-if="loadFailed" class="empty-state">
    <h1>{{ t('app.unavailable') }}</h1>
    <button class="button secondary" @click="load">{{ t('app.retry') }}</button>
  </div>
  <div v-else-if="needsAccess" class="access-page">
    <section class="panel access-panel">
      <Icon name="lock" :size="32" /><span class="eyebrow">{{
        t('app.locked')
      }}</span>
      <h1>{{ boardName }}</h1>
      <p class="muted">{{ t('ui.hints.boardPassword1') }}</p>
      <form class="form-stack" @submit.prevent="join">
        <label
          >{{ t('app.password')
          }}<input
            v-model="password"
            type="password"
            autocomplete="current-password"
            required
            autofocus /></label
        ><button class="button primary" :disabled="joining">
          {{ joining ? t('app.joining') : t('ui.buttons.joinBoard')
          }}<Icon name="next" />
        </button>
      </form>
    </section>
  </div>
  <div v-else class="board-page" :data-connection="status">
    <div class="board-heading">
      <div class="board-heading-title">
        <RouterLink
          to="/myboards"
          class="icon-button"
          :aria-label="t('app.back')"
          ><Icon name="back"
        /></RouterLink>
        <div class="board-title-line">
          <h1>{{ state.board.name || boardName }}</h1>
          <span v-if="status !== 'paused'" class="phase-label">{{
            state.board.phase
              ? t(`ui.phase.${state.board.phase}`)
              : t('app.loading')
          }}</span>
        </div>
      </div>
    </div>
    <div v-if="!ready || readFailure" class="connection-banner" role="status">
      <span>{{ connectionFailureText }}</span
      ><button class="text-button" @click="board.retry">
        {{
          t(
            connectionFailure?.message === 'PROTOCOL_MISMATCH'
              ? 'app.refresh'
              : 'app.retry',
          )
        }}
      </button>
    </div>
    <section
      v-if="ready && state.board.phase === 'created'"
      class="phase-launch panel"
      aria-labelledby="phase-launch-title"
    >
      <div>
        <h2 id="phase-launch-title">{{ t('app.readyToStart') }}</h2>
        <p class="hint">
          {{
            can('board:manage:phase')
              ? t('app.startHint')
              : t('app.waitForFacilitator')
          }}
        </p>
      </div>
      <button
        v-if="can('board:manage:phase')"
        class="button primary"
        :disabled="busy"
        @click="command('phase:set', { targetPhase: 'brainstorm' })"
      >
        <Icon name="play" />{{
          busy ? t('app.saving') : t('app.startBrainstorm')
        }}
      </button>
    </section>
    <section
      v-if="state.board.phase === 'created' && state.icebreakers.length"
      class="warmup panel"
      :aria-label="t('app.question')"
    >
      <h2><Icon name="sparkles" :size="18" />{{ t('app.question') }}</h2>
      <div class="warmup-questions">
        <p v-for="question in state.icebreakers" :key="question">
          {{ t(question) }}
        </p>
      </div>
      <button
        v-if="can('board:manage:icebreaker')"
        class="text-button"
        :disabled="busy"
        @click="command('icebreaker:renew')"
      >
        <Icon name="refresh" :size="15" />{{ t('app.renew') }}
      </button>
    </section>
    <div class="board-toolbar">
      <button
        class="button secondary participants-toggle"
        :class="{ active: peopleOpen }"
        :aria-expanded="peopleOpen"
        :aria-label="`${t('app.people')}: ${state.users.length}`"
        aria-controls="board-participants"
        @click="peopleOpen = !peopleOpen"
      >
        <Icon name="users" :size="16" />
        <span class="participants-label">{{ t('app.people') }}</span>
        <span class="count">{{ state.users.length }}</span>
      </button>
      <span
        v-if="state.board.timers?.duration_minutes"
        class="timer-pill"
        :class="{
          'is-warning': timerWarning,
          'is-stopped': !state.board.timers.is_running,
        }"
        :title="
          t(
            !state.board.timers.is_running
              ? 'app.timerStopped'
              : timerWarning
                ? 'app.timerLastMinute'
                : 'app.timer',
          )
        "
        :aria-label="`${t('app.timer')}: ${timer}`"
        ><Icon
          :name="state.board.timers.is_running ? 'clock' : 'stop'"
          :size="16"
        />{{ timer }}</span
      >
      <SortMenu v-model="sort" />
      <span
        v-if="state.board.phase === 'voting'"
        class="votes-pill"
        :aria-label="`${t('app.remaining')}: ${state.board.max_likes ? Math.max(0, state.board.max_likes - usedLikes) : '∞'}`"
        ><Icon name="like" :size="16" /><span class="votes-label"
          >{{ t('app.remaining') }}:</span
        >
        <strong>{{
          state.board.max_likes
            ? Math.max(0, state.board.max_likes - usedLikes)
            : '∞'
        }}</strong></span
      >
      <div class="board-toolbar-actions">
        <button
          type="button"
          class="button secondary action-items-trigger"
          :disabled="!ready"
          :aria-label="`${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${actionItemCounts(state.actionItems).done} / ${t('app.actionItems.total')} ${actionItemCounts(state.actionItems).total}`"
          aria-haspopup="dialog"
          @click="actionItemsDialog.openList()"
        >
          <Icon name="checklist" :size="16" /><span
            >{{ t('app.actionItems.title') }} ·
            {{ actionItemRatio(state.actionItems) }}</span
          >
        </button>
        <button
          v-if="state.board.series"
          type="button"
          class="button secondary series-history-trigger"
          :title="state.board.series.name"
          :disabled="!ready"
          aria-haspopup="dialog"
          :aria-label="`${t('app.series.history')}: ${state.board.series.name}`"
          @click="historyOpen = true"
        >
          <Icon name="boards" :size="16" /><span>{{
            state.board.series.name
          }}</span>
        </button>
        <ExportMenu
          v-show="exportEnabled"
          class="board-toolbar-export"
          :board-id="boardId"
          :role="myRole"
          :is-current="exportIsCurrent"
          :export-enabled="exportEnabled"
          :keep-visible="mobileToolbar"
          :compact="mobileToolbar"
        />
        <Dropdown
          v-if="mobileToolbar"
          class="board-mobile-actions"
          trigger-class="icon-button"
          :label="t('app.actions')"
          align="end"
        >
          <template #trigger><Icon name="more" :size="20" /></template>
          <template #default="{ close }">
            <button
              type="button"
              role="menuitem"
              :disabled="!ready"
              :aria-label="`${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${actionItemCounts(state.actionItems).done} / ${t('app.actionItems.total')} ${actionItemCounts(state.actionItems).total}`"
              @click="
                close(true);
                actionItemsDialog.openList();
              "
            >
              <Icon name="checklist" :size="16" /><span
                >{{ t('app.actionItems.title') }} ·
                {{ actionItemRatio(state.actionItems) }}</span
              >
            </button>
            <button
              v-if="state.board.series"
              type="button"
              role="menuitem"
              :disabled="!ready"
              :aria-label="`${t('app.series.history')}: ${state.board.series.name}`"
              @click="
                close(true);
                historyOpen = true;
              "
            >
              <Icon name="boards" :size="16" /><span>{{
                t('app.series.history')
              }}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              @click="
                close(true);
                copy();
              "
            >
              <Icon name="copy" :size="16" /><span>{{
                t('app.copyLink')
              }}</span>
            </button>
          </template>
        </Dropdown>
        <button
          :aria-label="t('app.copyLink')"
          class="button secondary board-copy-trigger"
          @click="copy"
        >
          <Icon name="copy" :size="16" /><span>{{ t('app.copyLink') }}</span>
        </button>
        <button
          v-if="can('board:manage')"
          class="button secondary controls-toggle"
          :class="{ active: controls }"
          :aria-label="t('app.settings')"
          :aria-expanded="controls"
          aria-controls="board-controls"
          @click="controls = !controls"
        >
          <Icon name="settings" :size="16" /><span>{{
            t('app.settings')
          }}</span>
        </button>
      </div>
    </div>
    <div
      class="board-body"
      :style="{ '--columns-scrollbar-height': `${scrollbarHeight}px` }"
      @dragleave="drag.leave"
      @dragover="drag.outside"
      @dragenter="drag.outside"
    >
      <Transition
        name="sidebar"
        @before-enter="enterSidebar"
        @before-leave="leaveSidebar"
      >
        <div
          v-if="peopleOpen"
          class="board-sidebar people-sidebar"
          data-panel="board-participants"
        >
          <ParticipantsPanel :board="board" />
        </div>
      </Transition>
      <div
        ref="columnsViewport"
        class="columns"
        :style="{ '--column-count': Math.max(state.columns.length, 1) }"
      >
        <section
          v-for="(column, index) in state.columns"
          :key="column.id"
          class="retro-column"
          :class="{
            'is-drop-column':
              drag.state.target?.kind === 'column' &&
              drag.state.target.columnId === column.id,
          }"
          :data-color="columnColor(column.style, index)"
          :data-column-id="column.id"
          @dragover="drag.over($event, column.id)"
          @dragenter="drag.over($event, column.id)"
          @drop="drag.drop($event, column.id)"
        >
          <div class="column-heading">
            <span class="column-dot"></span>
            <h2>{{ column.name }}</h2>
            <span class="count">{{
              state.cards.filter((card) => card.column === column.id).length
            }}</span>
          </div>
          <div
            v-if="
              drag.state.target?.kind === 'column' &&
              drag.state.target.columnId === column.id
            "
            class="column-drop-overlay"
            role="status"
          >
            <span class="column-drop-cue"
              ><Icon name="columns" :size="18" />{{ t('app.dropMove') }}</span
            >
          </div>
          <div class="column-cards">
            <div v-if="!roots(column.id).length" class="empty-column">
              <Icon name="sparkles" :size="24" />
              <p>{{ t('app.noCards') }}</p>
            </div>
            <RetroCard
              v-for="card in roots(column.id)"
              :key="card.id"
              :card="card"
              :board="board"
            />
          </div>
          <form
            v-if="can('card:create')"
            class="card-composer"
            @submit.prevent="addCard(column.id)"
          >
            <textarea
              v-model="drafts[column.id]"
              :placeholder="t('ui.placeholders.newCard')"
              :aria-label="`${t('app.addCard')} · ${column.name}`"
              rows="3"
              :maxlength="INPUT_LIMITS.cardText"
              required
              @keydown.ctrl.enter.prevent="addCard(column.id)"
              @keydown.meta.enter.prevent="addCard(column.id)"
            ></textarea>
            <div>
              <span class="hint">⌘ / Ctrl + Enter</span
              ><button
                class="icon-button composer-submit"
                :disabled="busy || !drafts[column.id]?.trim()"
                :aria-label="t('app.addCard')"
              >
                <Icon name="plus" />
              </button>
            </div>
          </form>
        </section>
      </div>
      <Transition
        name="sidebar"
        @before-enter="enterSidebar"
        @before-leave="leaveSidebar"
      >
        <div
          v-if="controls && can('board:manage')"
          class="board-sidebar controls-sidebar"
          data-panel="board-controls"
        >
          <aside id="board-controls" class="board-aside panel">
            <section v-if="can('board:manage')">
              <h2><Icon name="settings" />{{ t('app.manage') }}</h2>
              <section
                class="control-section"
                aria-labelledby="meeting-controls-title"
              >
                <h3 id="meeting-controls-title">{{ t('app.meetingFlow') }}</h3>
                <SeriesContinuationAction
                  v-if="
                    !state.board.isGuest &&
                    (state.board.continuation?.canContinue ||
                      (state.board.series &&
                        ['owner', 'moderator'].includes(myRole)))
                  "
                  :board-id="boardId"
                  :is-current="board.isCurrent"
                  :disabled="!ready"
                  :refresh-key="`${state.board.phase}:${myRole}:${state.actionItemAuthority || 0}:${state.board.continuation?.canContinue}:${state.board.series?.id || ''}`"
                  @continue="continuing = true"
                />
                <PhaseControls
                  v-if="state.board.phase !== 'created'"
                  :board="board"
                  @finish="changeClosed"
                />
                <template v-if="can('board:manage:timer')">
                  <label>
                    {{ t('app.timer') }}
                    <div class="input-row">
                      <input
                        v-model.number="minutes"
                        type="number"
                        min="1"
                        :max="INPUT_LIMITS.timerMinutes"
                        :aria-label="t('app.minutes')"
                      />
                      <button
                        class="icon-button"
                        :disabled="
                          busy ||
                          !isIntegerInRange(
                            minutes,
                            1,
                            INPUT_LIMITS.timerMinutes,
                          )
                        "
                        :aria-label="t('app.start')"
                        @click="command('timer:start', { minutes })"
                      >
                        <Icon name="play" />
                      </button>
                      <button
                        class="icon-button"
                        :disabled="busy"
                        :aria-label="t('app.stop')"
                        @click="command('timer:stop')"
                      >
                        <Icon name="stop" />
                      </button>
                    </div>
                  </label>
                  <small class="timer-flow-hint">{{
                    t('app.timerAutoAdvance')
                  }}</small>
                </template>
                <button
                  v-if="myRole === 'owner' && state.board.phase === 'closed'"
                  class="button secondary full-width"
                  :disabled="busy"
                  @click="changeClosed"
                >
                  {{ t('app.reopen') }}
                </button>
              </section>
              <section
                class="control-section"
                aria-labelledby="voting-controls-title"
              >
                <h3 id="voting-controls-title">{{ t('ui.phase.voting') }}</h3>
                <label>
                  {{ t('ui.labels.likesLimit') }}
                  <div class="input-row">
                    <input
                      v-model.number="limit"
                      type="number"
                      min="0"
                      :max="INPUT_LIMITS.likes"
                      :aria-label="t('ui.labels.likesLimit')"
                    />
                    <button
                      class="icon-button"
                      :disabled="
                        busy || !isIntegerInRange(limit, 0, INPUT_LIMITS.likes)
                      "
                      :aria-label="t('app.save')"
                      @click="command('likes:limit', { limit })"
                    >
                      <Icon name="check" />
                    </button>
                  </div>
                </label>
                <p class="hint">0 = {{ t('app.unlimited') }}</p>
              </section>
              <section v-if="myRole === 'owner'" class="control-section">
                <button
                  type="button"
                  class="button secondary danger-text full-width"
                  :disabled="busy || deletingBoard"
                  @click="removeBoard"
                >
                  <Icon name="delete" :size="16" />{{
                    t('app.actionItems.deleteBoard')
                  }}
                </button>
              </section>
            </section>
          </aside>
        </div>
      </Transition>
    </div>
    <p v-if="can('card:move')" class="board-move-hint hint">
      {{ t('app.moveHint') }}
    </p>
    <ActionItemsDialog ref="actionItemsDialog" :board="board" />
    <ContinueRetro
      v-if="continuing"
      :board-id="boardId"
      @close="continuing = false"
      @denied="
        continuing = false;
        board.retry();
      "
    />
    <SeriesHistoryDialog
      v-if="historyOpen"
      :board-id="boardId"
      @close="historyOpen = false"
      @denied="
        historyOpen = false;
        board.retry();
      "
    />
  </div>
</template>
