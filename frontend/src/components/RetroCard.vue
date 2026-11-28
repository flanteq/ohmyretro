<script setup>
import {
  groupedChild,
  likedByMe,
  voteCount,
  votesHidden,
  isMine,
} from '../lib/board-visibility';
import {
  ref,
  computed,
  watch,
  nextTick,
  useId,
  onMounted,
  onBeforeUnmount,
} from 'vue';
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
const props = defineProps({
  card: Object,
  board: Object,
  nested: Boolean,
  presentationMode: { type: String, default: 'normal' },
});
const presenting = computed(() => props.presentationMode !== 'normal');
const golden = computed(() =>
  (props.card.text || '').toLowerCase().includes('три спринта назад'),
);
const contentScroll = ref(null),
  composerTarget = ref(null),
  unreadComments = ref(0);
let followingComments = false;
function trackCommentScroll() {
  const node = contentScroll.value;
  if (!node || props.presentationMode !== 'root') return;
  followingComments =
    node.scrollHeight - node.clientHeight - node.scrollTop <= 36;
  if (followingComments) unreadComments.value = 0;
}
async function showLatestComments() {
  await nextTick();
  if (props.presentationMode !== 'root' || !contentScroll.value) return;
  contentScroll.value.scrollTop = contentScroll.value.scrollHeight;
  followingComments = true;
  unreadComments.value = 0;
}
watch(
  () => [
    props.presentationMode,
    props.board.state.presentation?.sessionId,
    props.board.state.presentation?.targetGeneration,
  ],
  async () => {
    unreadComments.value = 0;
    if (props.presentationMode !== 'root') return;
    await nextTick();
    if (contentScroll.value) contentScroll.value.scrollTop = 0;
    trackCommentScroll();
  },
);
const presentationLayoutChange = ref(false);
const presentationCommentsOpen = ref(false);
let modeIntent = 0;
watch(
  [
    () => props.presentationMode,
    () => props.board.state.presentation?.sessionId,
  ],
  () => {
    presentationCommentsOpen.value = false;
  },
);
watch(
  () => props.presentationMode,
  async () => {
    const ticket = ++modeIntent;
    presentationLayoutChange.value = true;
    await nextTick();
    if (ticket === modeIntent) presentationLayoutChange.value = false;
  },
);
const { state, can, command, busy } = props.board;
const { activeEdit, savingEdit } = props.board;
const authorButton = ref(null),
  authorOpen = ref(false),
  authorInfoId = useId();
const cardElement = ref(null);
const anonymous = computed(() => state.board.anonymous === true);
const anonymousLabel = (subject) =>
  t(
    isMine(subject, session.user.id)
      ? 'app.anonymity.you'
      : 'app.anonymity.author',
  );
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
const editing = computed(
  () => !presenting.value && activeEdit.value?.cardId === props.card.id,
);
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
  Boolean(groupedChild(props.card) && can('card:ungroup', props.card)),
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
const effectiveExpanded = computed(() => presenting.value || expanded.value);
const effectiveCommentsOpen = computed(
  () =>
    props.presentationMode === 'root' ||
    (props.presentationMode === 'child'
      ? presentationCommentsOpen.value
      : commentsOpen.value),
);
function toggleComments() {
  if (props.presentationMode === 'child')
    presentationCommentsOpen.value = !presentationCommentsOpen.value;
  else if (!presenting.value) commentsOpen.value = !commentsOpen.value;
}
const canPresent = computed(
  () =>
    !props.card.parent &&
    props.board.canPresent?.value &&
    !state.presentation?.sessionId,
);
watch(
  () => state.presentation?.sessionId,
  (id) => {
    if (id) {
      actionsMenu.value?.close();
      authorOpen.value = false;
    }
  },
);
const linkedItems = computed(() =>
  sourceActionItems(state.actionItems || [], props.card.id),
);
const canCreateActionItem = computed(
  () =>
    props.board.ready.value && state.board.actionItemCapabilities?.canCreate,
);
const footerElement = ref(null),
  linkedItemsButton = ref(null),
  compactFooter = ref(false);
const hasCardMenuActions = computed(
  () =>
    (!editing.value || canCreateActionItem.value) &&
    (can('card:edit', props.card) ||
      canMove.value ||
      canGroup.value ||
      canUngroup.value ||
      can('card:delete', props.card) ||
      canPresent.value ||
      canCreateActionItem.value),
);
const linkedItemsLabel = computed(() => {
  const counts = actionItemCounts(linkedItems.value);
  return `${t('app.actionItems.title')}: ${t('app.actionItems.done')} ${counts.done} / ${t('app.actionItems.total')} ${counts.total}`;
});
function contextHasFocus() {
  const trigger = actionsMenu.value?.$el?.querySelector('button');
  return Boolean(
    trigger &&
    (trigger === document.activeElement ||
      trigger.getAttribute('aria-expanded') === 'true'),
  );
}
watch(hasCardMenuActions, (allowed) => {
  if (allowed) return;
  const restore = contextHasFocus();
  actionsMenu.value?.close(restore);
  if (restore && !compactFooter.value)
    nextTick(() =>
      (
        linkedItemsButton.value ||
        authorButton.value ||
        cardElement.value
      )?.focus({
        preventScroll: true,
      }),
    );
});
watch(editing, async (active, previous) => {
  if (!previous || active || presenting.value || can('card:edit', props.card))
    return;
  const focused = document.activeElement;
  const form = editInput.value?.closest('.card-edit-form');
  const card = cardElement.value;
  if (!form?.contains(focused)) return;
  await nextTick();
  if (
    !card?.isConnected ||
    focused.isConnected ||
    editing.value ||
    can('card:edit', props.card) ||
    props.board.isCurrent?.() === false ||
    (document.activeElement !== document.body &&
      document.activeElement !== focused)
  )
    return;
  // A revoked editor has left the DOM. Restore its keyboard position only if
  // the user has not already moved focus, without disturbing allowed saves or
  // cancels, or an own lease retained through demotion.
  const target = [
    linkedItemsButton.value,
    authorButton.value,
    actionsMenu.value?.$el?.querySelector('button'),
    card,
  ].find(
    (element) =>
      element?.isConnected &&
      !element.disabled &&
      element.getAttribute('aria-disabled') !== 'true' &&
      element.getClientRects().length,
  );
  target?.focus({ preventScroll: true });
});
watch(
  [footerElement, () => state.presentation?.sessionId],
  ([element, showing], _, onCleanup) => {
    if (!element || showing || typeof ResizeObserver === 'undefined') return;
    const measure = (width) => {
      const compact = width <= 280;
      if (compact === compactFooter.value) return;
      const restore = contextHasFocus();
      actionsMenu.value?.close(restore);
      compactFooter.value = compact;
      if (restore && !compact && !hasCardMenuActions.value)
        nextTick(() =>
          (
            linkedItemsButton.value ||
            authorButton.value ||
            cardElement.value
          )?.focus({
            preventScroll: true,
          }),
        );
    };
    // Observe width only: footer wrapping may change height without a new mode.
    const observer = new ResizeObserver(([entry]) =>
      measure(entry.contentRect.width),
    );
    observer.observe(element);
    const style = getComputedStyle(element);
    measure(
      element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight),
    );
    onCleanup(() => observer.disconnect());
  },
  { flush: 'post' },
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
watch(
  () => children.value.some((child) => child.id === activeEdit.value?.cardId),
  (containsEdit) => {
    if (containsEdit) expanded.value = true;
  },
  { immediate: true },
);
const comments = computed(() =>
  state.comments.filter((comment) => comment.card === props.card.id),
);
watch(
  () => comments.value.map((comment) => comment.id),
  async (ids, previous = []) => {
    if (props.presentationMode !== 'root') return;
    const added = ids.filter((id) => !previous.includes(id)).length;
    if (!added) return;
    const follow = followingComments;
    if (!follow) unreadComments.value += added;
    await nextTick();
    if (follow && props.presentationMode === 'root') showLatestComments();
  },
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
      !groupedChild(card) &&
      !props.board.isCardLocked(card.id),
  ),
);
const showActions = computed(
  () =>
    !groupedChild(props.card) ||
    voteCount(props.card) ||
    likedByMe(props.card, session.user.id) ||
    comments.value.length ||
    children.value.length,
);
const showComments = computed(
  () =>
    effectiveCommentsOpen.value &&
    (comments.value.length ||
      (!groupedChild(props.card) && can('comment:create', props.card))),
);
watch(
  () => comments.value.length,
  (count) => {
    if (!count && props.card.parent) {
      commentsOpen.value = false;
      presentationCommentsOpen.value = false;
    }
  },
);
watch(
  () => children.value.length,
  (count) => {
    if (!count) expanded.value = false;
  },
);
const localView = {
  capture: () => ({
    expanded: expanded.value,
    commentsOpen: commentsOpen.value,
  }),
  restore: (view) => {
    expanded.value = Boolean(view.expanded && children.value.length);
    commentsOpen.value = Boolean(
      view.commentsOpen && (!props.card.parent || comments.value.length),
    );
  },
};
let unregisterView;
onMounted(() => {
  unregisterView = props.board.registerCardView?.(props.card.id, localView);
});
onBeforeUnmount(() => unregisterView?.());
const liked = computed(() => likedByMe(props.card, session.user.id));
const hiddenVotes = computed(() => votesHidden(state.board));
const visibilityChanging = ref(false);
watch(
  () => props.board.visibilityEpoch?.value,
  () => {
    visibilityChanging.value = true;
    actionsMenu.value?.close();
    authorOpen.value = false;
    actionView.value = 'actions';
    nextTick(() => {
      visibilityChanging.value = false;
    });
  },
  { flush: 'sync' },
);
const commentDraftKey = `retro-comment:${session.user.id}:${props.card.id}`;
commentText.value = localStorage.getItem(commentDraftKey) || '';
watch(commentText, (value) =>
  value
    ? localStorage.setItem(commentDraftKey, value)
    : localStorage.removeItem(commentDraftKey),
);
async function addComment() {
  const submitted = commentText.value;
  const shownSession = state.presentation?.sessionId;
  const shownGeneration = state.presentation?.targetGeneration;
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
  const applied =
    text &&
    boardCommandApplied(
      await command('comment:create', { cardId: props.card.id, text }),
    );
  if (applied && commentText.value === submitted) commentText.value = '';
  if (
    applied &&
    props.presentationMode === 'root' &&
    state.presentation?.sessionId === shownSession &&
    state.presentation?.targetGeneration === shownGeneration
  )
    await showLatestComments();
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
    groupedChild(props.card) && columnId === props.card.column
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
    ref="cardElement"
    tabindex="-1"
    class="retro-card"
    :class="{
      'nested-card': nested,
      'is-golden-card': golden,
      'card-grabbed':
        board.grabbed.has(card.id) || board.drag.state.cardId === card.id,
      'is-card-stack': children.length && !effectiveExpanded,
      'presentation-root': presentationMode === 'root',
      'presentation-child': presentationMode === 'child',
      'is-drop-card':
        board.drag.state.target?.kind === 'card' &&
        board.drag.state.target.cardId === card.id,
    }"
    :draggable="
      !state.presentation?.sessionId &&
      canPlaceCard(can, card) &&
      !busy &&
      !locked
    "
    :data-card-id="card.id"
    @dragstart="
      !state.presentation?.sessionId && board.drag.start($event, card)
    "
    @dragend.stop="board.drag.clear"
  >
    <div class="card-face">
      <div
        ref="contentScroll"
        class="card-content"
        :tabindex="presentationMode === 'root' ? 0 : undefined"
        :role="presentationMode === 'root' ? 'region' : undefined"
        :aria-label="
          presentationMode === 'root'
            ? t('app.presentation.content')
            : undefined
        "
        @scroll="trackCommentScroll"
      ></div>
      <Teleport
        :to="contentScroll || 'body'"
        :disabled="presentationMode !== 'root' || !contentScroll"
      >
        <span
          v-if="
            board.drag.state.target?.kind === 'card' &&
            board.drag.state.target.cardId === card.id
          "
          class="card-drop-cue"
          role="status"
          ><Icon name="group" :size="14" />{{ t('app.dropGroup') }}</span
        >
        <span
          v-if="editLease && !presenting"
          class="card-edit-badge"
          role="status"
          ><Icon name="edit" :size="12" /><template v-if="anonymous">{{
            t('app.anonymity.editing')
          }}</template
          ><template v-else
            >{{ t('app.editingBy') }} {{ editLease.name }}</template
          ></span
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
            :readonly="!board.editUsable.value"
            @keydown.ctrl.enter.stop.prevent="board.saveEdit()"
            @keydown.meta.enter.stop.prevent="board.saveEdit()"
          />
          <p v-if="!board.editUsable.value" class="hint" role="status">
            {{ t('app.presentation.editPaused') }}
          </p>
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
              v-if="board.editUsable.value"
              class="button primary"
              :disabled="busy || savingEdit || !activeEdit.text.trim()"
            >
              {{ savingEdit ? t('app.saving') : t('app.save') }}
            </button>
          </div>
        </form>
        <p v-else class="card-text">{{ card.text }}</p>
        <div
          ref="footerElement"
          class="card-footer"
          :class="{ 'compact-card-footer': compactFooter }"
        >
          <span v-if="anonymous" class="card-author-static">{{
            anonymousLabel(card)
          }}</span>
          <div v-else-if="!presenting" class="card-author-container">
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
            <span
              v-if="authorOpen"
              :id="authorInfoId"
              class="card-author-info"
              >{{ author.name }}</span
            >
          </div>
          <span v-else class="card-author-static"
            ><Avatar :user="author" /><span>{{ author.name }}</span></span
          >
          <div
            v-if="
              (!presenting && showActions) ||
              (presentationMode === 'child' && comments.length)
            "
            class="card-actions"
          >
            <button
              v-if="
                !presenting && (!groupedChild(card) || voteCount(card) || liked)
              "
              class="card-action"
              :class="{ selected: liked }"
              :disabled="
                !can('card:like') ||
                liking ||
                Boolean(groupedChild(card) && !liked)
              "
              :aria-label="
                hiddenVotes
                  ? t(
                      liked
                        ? 'app.visibility.voteCounted'
                        : 'app.visibility.voteAvailable',
                    )
                  : t('ui.tooltips.btnLike')
              "
              :title="
                hiddenVotes
                  ? t(
                      liked
                        ? 'app.visibility.voteCounted'
                        : 'app.visibility.voteAvailable',
                    )
                  : undefined
              "
              :aria-pressed="liked"
              @click="likeCard"
            >
              <Icon name="like" :size="16" /><Icon
                v-if="hiddenVotes && liked"
                name="check"
                :size="13"
              /><span v-else-if="!hiddenVotes && voteCount(card) !== null">{{
                voteCount(card)
              }}</span></button
            ><button
              v-if="
                !presenting
                  ? !groupedChild(card) || comments.length
                  : presentationMode === 'child' && comments.length
              "
              class="card-action"
              :class="{ selected: effectiveCommentsOpen }"
              :aria-expanded="effectiveCommentsOpen"
              :aria-label="t('app.showComments')"
              @click="toggleComments"
            >
              <Icon name="comments" :size="16" /><span>{{
                comments.length
              }}</span>
            </button>
          </div>
          <div v-if="!presenting" class="card-controls">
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
              v-show="!compactFooter"
              ref="linkedItemsButton"
              type="button"
              class="card-action action-item-marker"
              draggable="false"
              :aria-label="linkedItemsLabel"
              :title="linkedItemsLabel"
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
              v-if="hasCardMenuActions || (compactFooter && linkedItems.length)"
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
                  v-if="compactFooter && linkedItems.length"
                  type="button"
                  role="menuitem"
                  class="card-linked-items-menu"
                  :aria-label="linkedItemsLabel"
                  aria-haspopup="dialog"
                  @click="runAction(() => board.openActionItems(card.id))"
                >
                  <Icon name="checklist" :size="16" /><span
                    >{{ t('app.actionItems.title') }} ·
                    {{ actionItemRatio(linkedItems) }}</span
                  >
                </button>
                <template v-if="hasCardMenuActions">
                  <button
                    v-if="canPresent"
                    type="button"
                    role="menuitem"
                    :disabled="busy"
                    @click="runAction(() => board.startPresentation(card.id))"
                  >
                    <Icon name="play" :size="16" /><span>{{
                      t('app.presentation.start')
                    }}</span>
                  </button>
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
                    v-if="canGroup && !groupedChild(card)"
                    type="button"
                    role="menuitem"
                    :disabled="busy || locked || !otherCards.length"
                    @click="showView('group')"
                  >
                    <Icon name="group" :size="16" /><span>{{
                      t('app.group')
                    }}</span
                    ><Icon name="right" :size="14" />
                  </button>
                  <button
                    v-if="canUngroup"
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
              </template>
              <template v-else>
                <button
                  type="button"
                  role="menuitem"
                  class="dropdown-back"
                  @click="showView('actions')"
                >
                  <Icon name="back" :size="16" /><span>{{
                    t('app.back')
                  }}</span>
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
                      busy ||
                      locked ||
                      (!groupedChild(card) && column.id === card.column)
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
          :css="!presenting && !presentationLayoutChange && !visibilityChanging"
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
          <div
            v-if="effectiveExpanded && children.length"
            class="card-children"
          >
            <div class="card-children-content">
              <RetroCard
                v-for="child in children"
                :key="child.id"
                :card="child"
                :board="board"
                :presentation-mode="presenting ? 'child' : 'normal'"
                nested
              />
            </div>
          </div>
        </Transition>
        <Transition
          name="card-comments"
          :css="
            presentationMode !== 'root' &&
            !presentationLayoutChange &&
            !visibilityChanging
          "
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
                    <template v-if="anonymous"
                      >{{ anonymousLabel(comment) }}:</template
                    >
                    <template v-else>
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
                    </template>
                  </span>
                  <button
                    v-if="!presenting && can('comment:delete', comment)"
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
              <Teleport
                :to="composerTarget || 'body'"
                :disabled="presentationMode !== 'root' || !composerTarget"
              >
                <form
                  v-if="!groupedChild(card) && can('comment:create', card)"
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
              </Teleport>
            </div>
          </div>
        </Transition>
      </Teleport>
      <button
        v-if="presentationMode === 'root' && unreadComments"
        type="button"
        class="presentation-new-comments button secondary"
        @click="showLatestComments"
      >
        {{ t('app.presentation.newComments') }} ↓
      </button>
      <div
        ref="composerTarget"
        class="presentation-composer"
        :class="{ 'is-active': presentationMode === 'root' }"
      ></div>
    </div>
  </article>
</template>
