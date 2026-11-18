<script setup>
import { ref, computed, watch, nextTick, useId } from 'vue';
import Icon from './Icon.vue';
import Avatar from './Avatar.vue';
import Dropdown from './Dropdown.vue';
import { confirmAction } from '../lib/confirmation';
import { t } from '../lib/i18n';
import { session, report } from '../lib/session';
import { boardCommandApplied } from '../lib/board-command';
import { INPUT_LIMITS, validateText } from '../lib/input-validation';
import {
  sourceActionItems,
  actionItemCounts,
  actionItemRatio,
} from '../lib/action-items';
import { canPlaceCard } from '../lib/useCardDrag';
const props = defineProps({ card: Object, board: Object, nested: Boolean });
const { state, can, command, busy } = props.board;
const { activeEdit, savingEdit } = props.board;
const authorButton = ref(null),
  authorOpen = ref(false),
  authorInfoId = useId();
watch(authorOpen, (open, _, onCleanup) => {
  if (!open) return;
  const outside = (event) => {
    if (!authorButton.value?.contains(event.target)) authorOpen.value = false;
  };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside, true);
  onCleanup(() => {
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('focusin', outside, true);
  });
});
const editInput = ref(null);
const editing = computed(() => activeEdit.value?.cardId === props.card.id);
const editLease = computed(
  () =>
    state.edits.find((edit) => edit.cardId === props.card.id) ||
    (!props.card.parent &&
      state.edits.find((edit) =>
        state.cards.some(
          (card) => card.id === edit.cardId && card.parent === props.card.id,
        ),
      )),
);
const locked = computed(() => props.board.isCardLocked(props.card.id));
const canMove = computed(() => can('card:move', props.card));
const canGroup = computed(() => can('card:group', props.card));
const canUngroup = computed(() =>
  Boolean(props.card.parent && can('card:ungroup', props.card)),
);
async function editCard() {
  if (await props.board.beginEdit(props.card)) {
    await nextTick();
    editInput.value?.focus({ preventScroll: true });
  }
}
function cancelCardEdit() {
  if (!savingEdit.value) props.board.cancelEdit();
}
const actionsMenu = ref(null),
  actionView = ref('actions');
function showView(view) {
  actionView.value = view;
  actionsMenu.value?.focusFirst();
}
function runAction(callback) {
  actionsMenu.value?.close(true);
  return callback();
}
const expanded = ref(false),
  liking = ref(false),
  removingComment = ref(null),
  commentsOpen = ref(false),
  commentText = ref('');
const linkedItems = computed(() =>
  sourceActionItems(state.actionItems || [], props.card.id),
);
const canCreateActionItem = computed(
  () =>
    props.board.ready.value && state.board.actionItemCapabilities?.canCreate,
);
watch(
  () => props.board.revealedSource?.value,
  (id) => {
    if (
      state.cards.some(
        (card) => card.id === id && card.parent === props.card.id,
      )
    )
      expanded.value = true;
  },
);
const children = computed(() =>
  state.cards.filter((card) => card.parent === props.card.id),
);
const comments = computed(() =>
  state.comments.filter((comment) => comment.card === props.card.id),
);
const author = computed(
  () =>
    state.users.find((user) => user.id === props.card.author) || {
      name: '…',
      id: props.card.author,
    },
);
const otherCards = computed(() =>
  state.cards.filter(
    (card) =>
      card.id !== props.card.id &&
      !card.parent &&
      !props.board.isCardLocked(card.id),
  ),
);
const showActions = computed(
  () =>
    !props.card.parent ||
    props.card.likes?.length ||
    comments.value.length ||
    children.value.length,
);
const showComments = computed(
  () =>
    commentsOpen.value &&
    (comments.value.length || (!props.card.parent && can('comment:create'))),
);
watch(
  () => comments.value.length,
  (count) => {
    if (!count && props.card.parent) commentsOpen.value = false;
  },
);
watch(
  () => children.value.length,
  (count) => {
    if (!count) expanded.value = false;
  },
);
const liked = computed(() => props.card.likes?.includes(session.user.id));
const commentDraftKey = `retro-comment:${session.user.id}:${props.card.id}`;
commentText.value = localStorage.getItem(commentDraftKey) || '';
watch(commentText, (value) =>
  value
    ? localStorage.setItem(commentDraftKey, value)
    : localStorage.removeItem(commentDraftKey),
);
async function addComment() {
  const submitted = commentText.value;
  const invalid = validateText(submitted, {
    field: 'text',
    max: INPUT_LIMITS.commentText,
    emptyCode: 'COMMENT_EMPTY_TEXT',
    longCode: 'COMMENT_TEXT_TOO_LONG',
  });
  if (invalid) {
    report(invalid);
    return;
  }
  const text = submitted.trim();
  if (
    text &&
    boardCommandApplied(
      await command('comment:create', { cardId: props.card.id, text }),
    ) &&
    commentText.value === submitted
  )
    commentText.value = '';
}
async function likeCard() {
  if (liking.value) return;
  liking.value = true;
  try {
    await command('card:like', { cardId: props.card.id, liked: !liked.value });
  } finally {
    liking.value = false;
  }
}
async function removeCard() {
  if (
    await confirmAction(t('app.removeCard'), {
      confirmLabel: t('app.delete'),
      danger: true,
    })
  )
    await command('card:delete', { cardId: props.card.id });
}
async function removeComment(comment) {
  if (busy.value || removingComment.value !== null) return;
  if (
    !(await confirmAction(t('app.removeComment'), {
      confirmLabel: t('app.delete'),
      danger: true,
    }))
  )
    return;
  removingComment.value = comment.id;
  try {
    await command('comment:delete', {
      cardId: props.card.id,
      commentId: comment.id,
    });
  } finally {
    removingComment.value = null;
  }
}
async function move(columnId) {
  const allowed =
    props.card.parent && columnId === props.card.column
      ? canUngroup.value
      : canMove.value;
  if (columnId && allowed && !busy.value && !locked.value)
    await command('card:move', {
      cardId: props.card.id,
      fromColumn: props.card.column,
      toColumn: columnId,
    });
}
async function group(id) {
  const target = state.cards.find((card) => card.id === id);
  if (
    target &&
    canGroup.value &&
    !busy.value &&
    !locked.value &&
    !props.board.isCardLocked(target.id)
  )
    await command('card:group', {
      cardId: props.card.id,
      fromColumn: props.card.column,
      toColumn: target.column,
      toCard: id,
    });
}
</script>
<template>
  <article
    class="retro-card"
    :class="{
      'nested-card': nested,
      'card-grabbed':
        board.grabbed.has(card.id) || board.drag.state.cardId === card.id,
      'is-card-stack': children.length && !expanded,
      'is-drop-card':
        board.drag.state.target?.kind === 'card' &&
        board.drag.state.target.cardId === card.id,
    }"
    :draggable="canPlaceCard(can, card) && !busy && !locked"
    :data-card-id="card.id"
    @dragstart="board.drag.start($event, card)"
    @dragend.stop="board.drag.clear"
  >
    <div class="card-face">
      <span
        v-if="
          board.drag.state.target?.kind === 'card' &&
          board.drag.state.target.cardId === card.id
        "
        class="card-drop-cue"
        role="status"
        ><Icon name="group" :size="14" />{{ t('app.dropGroup') }}</span
      >
      <span v-if="editLease" class="card-edit-badge" role="status"
        ><Icon name="edit" :size="12" />{{ t('app.editingBy') }}
        {{ editLease.name }}</span
      >
      <form
        v-if="editing"
        class="card-edit-form"
        @submit.prevent="board.saveEdit()"
        @keydown.esc.stop.prevent="cancelCardEdit"
      >
        <textarea
          ref="editInput"
          v-model="activeEdit.text"
          :aria-label="t('app.editCard')"
          :maxlength="INPUT_LIMITS.cardText"
          required
          rows="4"
          :disabled="savingEdit"
          @keydown.ctrl.enter.stop.prevent="board.saveEdit()"
          @keydown.meta.enter.stop.prevent="board.saveEdit()"
        />
        <div class="card-edit-actions">
          <button
            type="button"
            class="button secondary"
            :disabled="savingEdit"
            @click="cancelCardEdit"
          >
            {{ t('app.cancel') }}
          </button>
          <button
            class="button primary"
            :disabled="busy || savingEdit || !activeEdit.text.trim()"
          >
            {{ savingEdit ? t('app.saving') : t('app.save') }}
          </button>
        </div>
      </form>
      <p v-else class="card-text">{{ card.text }}</p>
      <div class="card-footer">
        <div class="card-author-container">
          <button
            ref="authorButton"
            type="button"
            class="card-author"
            :aria-label="author.name"
            :title="author.name"
            :aria-expanded="authorOpen"
            :aria-controls="authorOpen ? authorInfoId : undefined"
            @click="authorOpen = !authorOpen"
            @keydown.esc.stop.prevent="authorOpen = false"
          >
            <Avatar :user="author" />
          </button>
          <span v-if="authorOpen" :id="authorInfoId" class="card-author-info">{{
            author.name
          }}</span>
        </div>
        <div v-if="showActions" class="card-actions">
          <button
            v-if="!card.parent || card.likes?.length"
            class="card-action"
            :class="{ selected: liked }"
            :disabled="
              !can('card:like') || liking || Boolean(card.parent && !liked)
            "
            :aria-label="t('ui.tooltips.btnLike')"
            :aria-pressed="liked"
            @click="likeCard"
          >
            <Icon name="like" :size="16" /><span>{{
              card.likes?.length || 0
            }}</span></button
          ><button
            v-if="!card.parent || comments.length"
            class="card-action"
            :class="{ selected: commentsOpen }"
            :aria-expanded="commentsOpen"
            :aria-label="t('app.showComments')"
            @click="commentsOpen = !commentsOpen"
          >
            <Icon name="comments" :size="16" /><span>{{
              comments.length
            }}</span>
          </button>
        </div>
        <div class="card-controls">
          <button
            v-if="children.length"
            class="card-action group-count"
            :aria-expanded="expanded"
            :aria-label="t(expanded ? 'app.hideGroup' : 'app.showGroup')"
            @click="expanded = !expanded"
          >
            <Icon name="group" :size="16" />{{ children.length
            }}<Icon :name="expanded ? 'down' : 'right'" :size="14" />
          </button>
          <button
            v-if="linkedItems.length"
            type="button"
            class="card-action action-item-marker"
            draggable="false"
            :aria-label="`${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${actionItemCounts(linkedItems).done} / ${t('app.actionItems.total')} ${actionItemCounts(linkedItems).total}`"
            :title="`${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${actionItemCounts(linkedItems).done} / ${t('app.actionItems.total')} ${actionItemCounts(linkedItems).total}`"
            aria-haspopup="dialog"
            @pointerdown.stop
            @click.stop="board.openActionItems(card.id)"
            @dragstart.stop.prevent
          >
            <Icon name="checklist" :size="15" /><span>{{
              actionItemRatio(linkedItems)
            }}</span>
          </button>
          <Dropdown
            ref="actionsMenu"
            v-if="
              (!editing || canCreateActionItem) &&
              (can('card:edit', card) ||
                canMove ||
                canGroup ||
                canUngroup ||
                can('card:delete', card) ||
                canCreateActionItem)
            "
            class="card-menu"
            trigger-class="icon-button"
            :label="t('app.actions')"
            align="end"
            @open="actionView = 'actions'"
          >
            <template #trigger>
              <Icon name="more" :size="17" />
            </template>
            <template v-if="actionView === 'actions'">
              <button
                v-if="canCreateActionItem"
                type="button"
                role="menuitem"
                :disabled="busy"
                @click="runAction(() => board.createActionItem(card))"
              >
                <Icon name="checklist" :size="16" /><span>{{
                  t('app.actionItems.fromCard')
                }}</span>
              </button>
              <button
                v-if="can('card:edit', card)"
                type="button"
                role="menuitem"
                :disabled="busy || locked || Boolean(activeEdit)"
                @click="runAction(editCard)"
              >
                <Icon name="edit" :size="16" /><span>{{
                  t('app.editCard')
                }}</span>
              </button>
              <button
                v-if="canMove"
                type="button"
                role="menuitem"
                :disabled="busy || locked"
                @click="showView('move')"
              >
                <Icon name="columns" :size="16" /><span>{{
                  t('app.move')
                }}</span
                ><Icon name="right" :size="14" />
              </button>
              <button
                v-if="canGroup && !nested"
                type="button"
                role="menuitem"
                :disabled="busy || locked || !otherCards.length"
                @click="showView('group')"
              >
                <Icon name="group" :size="16" /><span>{{ t('app.group') }}</span
                ><Icon name="right" :size="14" />
              </button>
              <button
                v-if="canUngroup && nested"
                type="button"
                role="menuitem"
                :disabled="busy || locked"
                @click="runAction(() => move(card.column))"
              >
                <Icon name="group" :size="16" /><span>{{
                  t('app.ungroup')
                }}</span>
              </button>
              <button
                v-if="can('card:delete', card)"
                type="button"
                role="menuitem"
                class="danger-text"
                :disabled="busy || locked"
                @click="runAction(removeCard)"
              >
                <Icon name="delete" :size="16" />{{ t('app.delete') }}
              </button>
            </template>
            <template v-else>
              <button
                type="button"
                role="menuitem"
                class="dropdown-back"
                @click="showView('actions')"
              >
                <Icon name="back" :size="16" /><span>{{ t('app.back') }}</span>
              </button>
              <p class="dropdown-heading">
                {{ t(actionView === 'move' ? 'app.move' : 'app.group') }}
              </p>
              <template v-if="actionView === 'move' && canMove">
                <button
                  v-for="column in state.columns"
                  :key="column.id"
                  type="button"
                  role="menuitem"
                  :disabled="
                    busy || locked || (!nested && column.id === card.column)
                  "
                  @click="runAction(() => move(column.id))"
                >
                  <Icon name="columns" :size="16" /><span>{{
                    column.name
                  }}</span>
                </button>
              </template>
              <template v-else-if="actionView === 'group' && canGroup">
                <button
                  v-for="target in otherCards"
                  :key="target.id"
                  type="button"
                  role="menuitem"
                  :disabled="busy || locked || board.isCardLocked(target.id)"
                  @click="runAction(() => group(target.id))"
                >
                  <Icon name="group" :size="16" /><span>{{
                    target.text.slice(0, 120)
                  }}</span>
                </button>
              </template>
            </template>
          </Dropdown>
        </div>
      </div>
      <Transition
        name="card-group"
        @before-enter="
          (element) => {
            element.inert = false;
          }
        "
        @before-leave="
          (element) => {
            element.inert = true;
          }
        "
      >
        <div v-if="expanded && children.length" class="card-children">
          <div class="card-children-content">
            <RetroCard
              v-for="child in children"
              :key="child.id"
              :card="child"
              :board="board"
              nested
            />
          </div>
        </div>
      </Transition>
      <Transition
        name="card-comments"
        @before-enter="
          (element) => {
            element.inert = false;
          }
        "
        @before-leave="
          (element) => {
            element.inert = true;
          }
        "
      >
        <div v-if="showComments" class="comments">
          <div class="comments-content">
            <div class="comments-divider">
              <span>{{ t('app.comments') }}</span>
            </div>
            <div
              v-for="comment in comments"
              :key="comment.id"
              class="comment-row"
            >
              <div class="comment-heading">
                <span class="comment-author">
                  <span
                    class="comment-name"
                    :title="
                      state.users.find((user) => user.id === comment.author)
                        ?.name
                    "
                    >{{
                      state.users.find((user) => user.id === comment.author)
                        ?.name
                    }}</span
                  ><span>:</span>
                </span>
                <button
                  v-if="can('comment:delete', comment)"
                  class="icon-button danger-text"
                  :disabled="removingComment === comment.id"
                  :aria-label="t('app.delete')"
                  @click="removeComment(comment)"
                >
                  <Icon name="delete" :size="14" />
                </button>
              </div>
              <p>{{ comment.text }}</p>
            </div>
            <form
              v-if="!card.parent && can('comment:create')"
              class="comment-form"
              @submit.prevent="addComment"
            >
              <input
                v-model="commentText"
                :placeholder="t('ui.placeholders.newComment')"
                :aria-label="t('ui.placeholders.newComment')"
                :maxlength="INPUT_LIMITS.commentText"
                required
              /><button
                class="icon-button"
                :disabled="busy || !commentText.trim()"
                :aria-label="t('app.send')"
              >
                <Icon name="next" :size="16" />
              </button>
            </form>
          </div>
        </div>
      </Transition>
    </div>
  </article>
</template>
