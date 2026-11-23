<script setup>
import { computed, ref } from 'vue';
import { t } from '../lib/i18n';
import { sortCards } from '../lib/board-state';
import { effectiveSort, votesHidden, voteCount } from '../lib/board-visibility';
import { columnColor } from '../../../src/columns/column-colors';
import SortMenu from './SortMenu.vue';
import Icon from './Icon.vue';
const props = defineProps({
  board: Object,
  initialSort: { type: String, default: 'time' },
});
defineEmits(['close']);
const search = ref(''),
  sort = ref(props.initialSort);
const groups = computed(() =>
  props.board.state.columns
    .map((column, index) => ({
      column,
      color: columnColor(column.style, index),
      cards: sortCards(
        props.board.state.cards.filter(
          (card) => !card.parent && card.column === column.id,
        ),
        effectiveSort(sort.value, props.board.state.board),
      )
        .map((card) => {
          const children = props.board.state.cards.filter(
            (child) => child.parent === card.id,
          );
          const term = search.value.trim().toLocaleLowerCase();
          const parentMatch = card.text.toLocaleLowerCase().includes(term);
          return {
            card,
            children: children.length,
            childMatch:
              !parentMatch &&
              children.some((child) =>
                child.text.toLocaleLowerCase().includes(term),
              ),
            matches:
              parentMatch ||
              children.some((child) =>
                child.text.toLocaleLowerCase().includes(term),
              ),
          };
        })
        .filter((item) => item.matches),
    }))
    .filter((group) => group.cards.length),
);
const current = computed(() =>
  props.board.state.cards.find(
    (card) => card.id === props.board.state.presentation.targetCardId,
  ),
);
</script>
<template>
  <aside
    id="presentation-cards"
    class="presentation-picker panel"
    :aria-label="t('app.presentation.cards')"
  >
    <div class="presentation-panel-heading">
      <h2><Icon name="presentation" />{{ t('app.presentation.cards') }}</h2>
      <button
        type="button"
        class="icon-button"
        :aria-label="t('app.close')"
        @click="$emit('close')"
      >
        <Icon name="close" />
      </button>
    </div>
    <button
      v-if="board.canPresent.value"
      type="button"
      class="button secondary presentation-stop"
      :class="{
        'comment-pending-control':
          board.commentOnlyBusy?.value && !board.presentationStopping.value,
      }"
      :aria-label="t('app.presentation.stop')"
      :title="t('app.presentation.stop')"
      :disabled="
        !board.ready.value ||
        board.busy.value ||
        board.presentationStopping.value
      "
      @click="board.stopPresentation()"
    >
      <Icon name="stop" :size="16" /><span>{{
        t('app.presentation.stop')
      }}</span>
    </button>
    <label class="presentation-search"
      >{{ t('app.presentation.search')
      }}<input
        v-model="search"
        type="search"
        :placeholder="t('app.presentation.searchHint')"
    /></label>
    <SortMenu v-model="sort" :hide-votes="votesHidden(board.state.board)" />
    <div class="presentation-card-list">
      <section
        v-for="group in groups"
        :key="group.column.id"
        class="presentation-card-group"
        :data-color="group.color"
      >
        <h3><span class="column-dot"></span>{{ group.column.name }}</h3>
        <button
          v-for="item in group.cards"
          :key="item.card.id"
          type="button"
          class="presentation-card-choice"
          :class="{
            'comment-pending-control':
              board.commentOnlyBusy?.value &&
              !board.presentationSwitching.value,
            'was-shown':
              board.state.presentation.visitedRootCardIds.includes(
                item.card.id,
              ) && current?.id !== item.card.id,
          }"
          :aria-current="current?.id === item.card.id ? 'true' : undefined"
          :disabled="
            !board.ready.value ||
            board.busy.value ||
            board.presentationSwitching.value
          "
          @click="board.switchPresentation(item.card.id)"
        >
          <span class="presentation-choice-text">{{ item.card.text }}</span
          ><span class="hint"
            ><template
              v-if="
                !votesHidden(board.state.board) && voteCount(item.card) !== null
              "
              >{{ t('app.byLikes') }}: {{ voteCount(item.card) }} ·
            </template>
            {{ t('app.comments') }}: {{ item.card.comments || 0
            }}<template v-if="item.children">
              · {{ t('app.presentation.stack') }}:
              {{ item.children + 1 }}</template
            ></span
          >
          <span v-if="item.childMatch" class="hint">{{
            t('app.presentation.childMatch')
          }}</span>
          <span
            v-if="current?.id === item.card.id"
            class="presentation-choice-status"
            >{{ t('app.presentation.showing') }}</span
          ><span
            v-else-if="
              board.state.presentation.visitedRootCardIds.includes(item.card.id)
            "
            class="hint"
            >{{ t('app.presentation.shown') }}</span
          >
        </button>
      </section>
      <p v-if="!groups.length" class="hint">
        {{ t('app.presentation.noMatches') }}
      </p>
    </div>
  </aside>
</template>
