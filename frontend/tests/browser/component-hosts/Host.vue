<script setup>
import { reactive, ref, computed } from 'vue';
import RetroCard from '../../../src/components/RetroCard.vue';
import ActionItemsDialog from '../../../src/components/ActionItemsDialog.vue';
import ConfirmationDialog from '../../../src/components/ConfirmationDialog.vue';
import { useCardDrag } from '../../../src/lib/useCardDrag';
import { can as policyCan } from '../../../src/lib/policy';
import { applyBoardEvent } from '../../../src/lib/board-state';
import { actionItemCounts } from '../../../src/lib/action-items';
import { session } from '../../../src/lib/session';
import { locale } from '../../../src/lib/i18n';
import {
  BOARD_POLICY,
  GLOBAL_POLICY,
  PHASE_POLICY,
} from '../../../../src/boards/boards.policy';
import '../../../src/style.css';

// Synthetic board state, real components and current client permissions. These
// bundles are served only by Playwright interception, never by the product.
const af = document.body.dataset.host === 'af';
const actor = af ? '11111111-1111-1111-1111-111111111111' : 'user';
const boardId = '22222222-2222-2222-2222-222222222222';
const itemId = '33333333-3333-3333-3333-333333333333';
Object.assign(session, {
  user: { id: actor, name: 'Example' },
  sessionId: 'component-session',
  generation: 1,
  ready: true,
  suspended: false,
});
locale.value = 'ru';
const role = ref('owner');
const commands = [],
  presences = [];
const locked = reactive(new Set());
const item = (id, sourceCardId, status = 'open') => ({
  id,
  boardId,
  sourceCardId,
  status,
  title: 'Synthetic commitment',
  description: '',
  version: '1',
  assigneeId: actor,
  assignee: { id: actor, name: 'Example' },
  dueDate: '2099-12-31',
});
const state = reactive({
  board: {
    id: boardId,
    name: 'Component board',
    phase: 'discussion',
    anonymous: false,
    hide_ideas: false,
    hide_votes: false,
    max_likes: 5,
    actionItemCapabilities: { canCreate: true },
  },
  columns: [
    { id: 'one', name: 'First column', style: 'mint' },
    { id: 'two', name: 'Second column', style: 'coral' },
  ],
  cards: [
    {
      id: 'source',
      column: 'one',
      author: actor,
      text: 'Source idea',
      likes: [],
    },
    {
      id: 'child',
      column: 'one',
      parent: 'source',
      author: actor,
      text: 'Child idea',
      likes: [],
    },
    {
      id: 'target',
      column: 'two',
      author: 'foreign',
      text: 'Target idea',
      likes: [],
    },
    {
      id: 'other',
      column: 'two',
      author: actor,
      text: 'Other idea',
      likes: [],
    },
  ],
  users: [{ id: actor, name: 'Example', role: 'owner' }],
  comments: [],
  edits: [],
  actionItems: af
    ? [
        item('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'source', 'done'),
        item('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'source'),
        item(itemId, 'child'),
      ]
    : [],
  actionItemAuthority: 0,
  today: '2026-11-18',
  timeZone: 'UTC',
  presentation: { sessionId: null },
});
const board = {
  state,
  ready: ref(true),
  myRole: role,
  busy: ref(false),
  activeEdit: ref(null),
  savingEdit: ref(false),
  editUsable: ref(true),
  grabbed: reactive(new Set()),
  visibilityEpoch: ref(0),
  canPresent: ref(false),
  isCurrent: () => true,
  isCardLocked: (id) => locked.has(id),
  can: (action, subject) =>
    policyCan(
      { global: GLOBAL_POLICY, board: BOARD_POLICY, phase: PHASE_POLICY },
      role.value,
      state.board.phase,
      actor,
      action,
      subject,
    ),
  command: async (event, payload) => {
    commands.push({ event, payload: structuredClone(payload) });
    return {
      ok: true,
      status: 'applied',
      result: { refs: { boardId, actionItemId: payload.actionItemId } },
    };
  },
  presence: (event, cardId) => {
    presences.push({ event, cardId });
  },
  beginEdit: async () => false,
  cancelEdit: () => {
    board.activeEdit.value = null;
  },
  saveEdit: async () => {},
};
board.drag = useCardDrag(board);
const tasks = ref(null);
board.openActionItems = (cardId) => tasks.value.openList(cardId);
board.createActionItem = (card) => tasks.value.create(card);
const counts = computed(() => actionItemCounts(state.actionItems));
window.r7g = {
  board,
  role,
  locale,
  commands,
  presences,
  locked,
  erase: (id) =>
    applyBoardEvent(state, 'event:action-item:delete', { boardId, id }),
};
</script>
<template>
  <main style="padding: 16px">
    <button
      v-if="af"
      class="action-items-trigger"
      @click="board.openActionItems()"
    >
      {{ counts.done }}/{{ counts.total }}
    </button>
    <div
      class="retro-columns"
      style="display: flex; gap: 16px; align-items: flex-start"
    >
      <section
        v-for="column in state.columns"
        :key="column.id"
        class="retro-column"
        :data-column="column.id"
        style="flex: 1; min-width: 0"
        @dragover="board.drag.over($event, column.id)"
        @drop="board.drag.drop($event, column.id)"
        @dragleave="board.drag.leave"
      >
        <h2>{{ column.name }}</h2>
        <div
          class="column-cards"
          style="
            min-height: 650px;
            display: flex;
            flex-direction: column;
            gap: 14px;
          "
        >
          <RetroCard
            v-for="card in state.cards.filter(
              (c) => c.column === column.id && !c.parent,
            )"
            :key="card.id"
            :card="card"
            :board="board"
          />
        </div>
      </section>
    </div>
    <ActionItemsDialog
      v-if="af"
      ref="tasks"
      :board="board"
    /><ConfirmationDialog />
  </main>
</template>
