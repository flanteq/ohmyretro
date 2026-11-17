<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { api, createBoardApiScope } from '../lib/api';
import { boardCommandApplied, boardCommandError } from '../lib/board-command';
import {
  session,
  report,
  captureSession,
  isSessionCurrent,
} from '../lib/session';
import { t, formatDate } from '../lib/i18n';
import Icon from '../components/Icon.vue';
import CreateBoard from '../components/CreateBoard.vue';
import BoardCapacity from '../components/BoardCapacity.vue';
import { createBoardCapacity } from '../lib/board-capacity';
import {
  createdBoardNotice,
  dismissCreatedBoardNotice,
} from '../lib/board-creation';
import Dropdown from '../components/Dropdown.vue';
import ExportMenu from '../components/ExportMenu.vue';
import { confirmAction } from '../lib/confirmation';
import { boardNotice, dismissBoardNotice } from '../lib/board-notice';
const groups = ref([]),
  loading = ref(true),
  failed = ref(false),
  creating = ref(false),
  actionId = ref(null);
const pages = { owner: 1, participant: 1 };
const actorId = session.user.id;
const boardNoticeText = computed(() => {
  const notice = boardNotice.value;
  if (notice?.actorId !== actorId) return '';
  if (notice.code === 'BOARD_CONNECTION_REPLACED' && notice.boardName)
    return t('errors.BOARD_CONNECTION_REPLACED_NAMED').replace(
      '{boardName}',
      () => notice.boardName,
    );
  return t(`errors.${notice.code}`);
});
const actorSession = captureSession();
let disposed = false;
const isCurrent = () => !disposed && isSessionCurrent(actorSession);
const mutate = createBoardApiScope(actorId, isCurrent);
const capacity = createBoardCapacity({ request: api, isCurrent });
const boardsPath = () =>
  `/api/boards/my?ownerPage=${pages.owner}&participantPage=${pages.participant}`;
let loadSequence = 0;
async function refreshCapacity() {
  try {
    await capacity.read(boardsPath());
  } catch {
    /* The summary owns its error state. */
  }
}
watch(
  () => [
    session.user?.id,
    session.sessionId,
    session.generation,
    session.suspended,
  ],
  () => {
    if (!isSessionCurrent(actorSession)) capacity.dispose();
  },
  { flush: 'sync' },
);
onBeforeUnmount(() => capacity.dispose());
onBeforeUnmount(() => mutate.dispose());
onBeforeUnmount(() => {
  disposed = true;
});
async function load(group, page) {
  if (group) pages[group] = page;
  const sequence = ++loadSequence;
  loading.value = true;
  failed.value = false;
  try {
    const result = await capacity.read(boardsPath());
    if (isCurrent() && sequence === loadSequence) groups.value = result.columns;
  } catch (error) {
    if (!isCurrent() || sequence !== loadSequence) return;
    failed.value = true;
    report(error);
  } finally {
    if (isCurrent() && sequence === loadSequence) loading.value = false;
  }
}
async function action(board, kind) {
  if (
    !(await confirmAction(
      t(
        kind === 'delete'
          ? 'app.confirmDelete'
          : kind === 'close'
            ? 'app.confirmClose'
            : 'app.reopen',
      ),
      {
        confirmLabel: t(
          kind === 'delete'
            ? 'app.delete'
            : kind === 'close'
              ? 'app.finishRetro'
              : 'app.reopen',
        ),
        danger: kind === 'delete',
      },
    ))
  )
    return;
  actionId.value = board.id;
  try {
    const outcome = await mutate(
      `/api/boards/${board.id}${kind === 'delete' ? '' : `/${kind}`}`,
      {
        boardId: board.id,
        operation: `board:${kind}`,
        method: kind === 'delete' ? 'DELETE' : 'POST',
      },
    );
    if (!boardCommandApplied(outcome)) {
      if (outcome.status !== 'cancelled') report(boardCommandError(outcome));
      return;
    }
    await load();
  } catch (error) {
    report(error);
  } finally {
    actionId.value = null;
  }
}
onMounted(() => {
  document.title = `${t('app.boards')} · OhMyRetro`;
  load();
});
</script>
<template>
  <div class="workspace-page">
    <div
      v-if="boardNotice?.actorId === actorId"
      class="connection-banner board-exit-notice"
      role="status"
      aria-live="polite"
    >
      <span style="min-width: 0; overflow-wrap: anywhere">{{
        boardNoticeText
      }}</span>
      <button
        class="text-button"
        :aria-label="t('app.dismissNotice')"
        @click="dismissBoardNotice(actorId)"
      >
        {{ t('app.close') }}
      </button>
    </div>
    <div
      v-if="createdBoardNotice"
      class="connection-banner board-exit-notice"
      role="status"
      aria-live="polite"
    >
      <span>{{
        t(
          createdBoardNotice.capacityScope === 'concurrent-boards'
            ? 'app.capacity.createdFull'
            : 'app.capacity.createdPerBoard',
        )
      }}</span>
      <button
        class="text-button"
        :aria-label="t('app.dismissNotice')"
        @click="dismissCreatedBoardNotice"
      >
        {{ t('app.close') }}
      </button>
    </div>
    <div class="page-heading">
      <div>
        <span class="eyebrow">YOUR TEAM, YOUR SPACE</span>
        <h1>{{ t('app.boards') }}</h1>
        <p class="muted">{{ t('ui.hints.appDescription') }}</p>
      </div>
      <button class="button primary" @click="creating = true">
        <Icon name="plus" />{{ t('app.newBoard') }}
      </button>
    </div>
    <BoardCapacity :state="capacity.state" @refresh="refreshCapacity" />
    <div v-if="loading" class="loading-state" role="status">
      {{ t('app.loading') }}
    </div>
    <div v-else-if="failed" class="empty-state">
      <h2>{{ t('app.unavailable') }}</h2>
      <button class="button secondary" @click="load()">
        {{ t('app.retry') }}
      </button>
    </div>
    <template v-else
      ><section v-for="group in groups" :key="group.id" class="board-section">
        <div class="section-heading">
          <h2>
            {{ t(`pages.myboards.columns.${group.id}`) }}
            <span class="count">{{ group.pagination.total }}</span>
          </h2>
          <button
            class="icon-button"
            :aria-label="t('ui.buttons.refreshBoards')"
            @click="load()"
          >
            <Icon name="refresh" />
          </button>
        </div>
        <div v-if="!group.boards.length" class="empty-state compact">
          <Icon name="boards" :size="32" />
          <p>{{ t('app.empty') }}</p>
          <span class="hint">{{ t('app.emptyHint') }}</span>
        </div>
        <div v-else class="boards-grid">
          <article
            v-for="(board, index) in group.boards"
            :key="board.id"
            class="board-tile"
            :class="`tone-${index % 4}`"
          >
            <div class="tile-top">
              <span
                class="phase-label"
                :class="{ 'phase-closed': board.phase === 'closed' }"
                >{{ t(`ui.phase.${board.phase}`) }}</span
              ><Icon
                v-if="board.board_type === 'protected'"
                name="lock"
                :size="16"
              />
            </div>
            <RouterLink :to="`/board/${board.id}`" class="board-tile-title">{{
              board.name
            }}</RouterLink>
            <div class="tile-meta">
              <span>{{ board.cards_count }} {{ t('app.cards') }}</span
              ><span>{{ formatDate(board.created_at) }}</span>
            </div>
            <div class="tile-footer">
              <span>{{ board.owner_name || session.user.name }}</span>
              <div
                v-if="board.phase === 'closed' || board.role === 'owner'"
                class="tile-actions"
              >
                <ExportMenu
                  v-if="board.phase === 'closed'"
                  :board-id="board.id"
                  :role="board.role"
                  :is-current="
                    () => isCurrent() && !loading && board.phase === 'closed'
                  "
                  lazy
                  compact
                />
                <Dropdown
                  v-if="board.role === 'owner'"
                  trigger-class="icon-button"
                  :label="t('app.actions')"
                  align="end"
                >
                  <template #trigger>
                    <Icon name="more" />
                  </template>
                  <template #default="{ close }">
                    <button
                      type="button"
                      role="menuitem"
                      :disabled="actionId === board.id"
                      @click="
                        close(true);
                        action(
                          board,
                          board.phase === 'closed' ? 'reopen' : 'close',
                        );
                      "
                    >
                      {{
                        board.phase === 'closed'
                          ? t('app.reopen')
                          : t('app.close')
                      }}</button
                    ><button
                      type="button"
                      role="menuitem"
                      class="danger-text"
                      :disabled="actionId === board.id"
                      @click="
                        close(true);
                        action(board, 'delete');
                      "
                    >
                      <Icon name="delete" :size="16" />{{ t('app.delete') }}
                    </button>
                  </template>
                </Dropdown>
              </div>
            </div>
            <p v-if="board.expires_at" class="hint">
              {{ t('pages.myboards.table.expires') }}:
              {{ formatDate(board.expires_at) }}
            </p>
          </article>
        </div>
        <div v-if="group.pagination.pages > 1" class="pagination">
          <button
            class="icon-button"
            :disabled="group.pagination.page <= 1"
            :aria-label="t('app.back')"
            @click="load(group.id, group.pagination.page - 1)"
          >
            <Icon name="back" /></button
          ><span
            >{{ group.pagination.page }} / {{ group.pagination.pages }}</span
          ><button
            class="icon-button"
            :disabled="group.pagination.page >= group.pagination.pages"
            :aria-label="t('app.continue')"
            @click="load(group.id, group.pagination.page + 1)"
          >
            <Icon name="next" />
          </button>
        </div></section></template
    ><CreateBoard
      v-if="creating"
      :capacity="capacity.state"
      @refresh-capacity="refreshCapacity"
      @close="creating = false"
    />
  </div>
</template>

<style scoped>
.tile-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 4px;
}
</style>
