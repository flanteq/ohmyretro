<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue';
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
import Dropdown from '../components/Dropdown.vue';
import { confirmAction } from '../lib/confirmation';
const groups = ref([]),
  loading = ref(true),
  failed = ref(false),
  creating = ref(false),
  actionId = ref(null);
const pages = { owner: 1, participant: 1 };
const actorId = session.user.id;
const actorSession = captureSession();
let disposed = false;
const isCurrent = () => !disposed && isSessionCurrent(actorSession);
const mutate = createBoardApiScope(actorId, isCurrent);
onBeforeUnmount(() => mutate.dispose());
onBeforeUnmount(() => {
  disposed = true;
});
async function load(group, page) {
  if (group) pages[group] = page;
  loading.value = true;
  failed.value = false;
  try {
    const result = await api(
      `/api/boards/my?ownerPage=${pages.owner}&participantPage=${pages.participant}`,
    );
    if (isCurrent()) groups.value = result.columns;
  } catch (error) {
    if (!isCurrent()) return;
    failed.value = true;
    report(error);
  } finally {
    loading.value = false;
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
    ><CreateBoard v-if="creating" @close="creating = false" />
  </div>
</template>
