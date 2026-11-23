import { reactive, onMounted, onBeforeUnmount, watch } from 'vue';
import { groupedChild } from './board-visibility';

export const canPlaceCard = (can, source) =>
  Boolean(
    source &&
    ['card:move', 'card:group', 'card:ungroup'].some((action) =>
      can(action, source),
    ),
  );

// Detach keeps the existing move wire request, but has its own permission.
export function cardDropPermission(source, target) {
  if (!source || !target) return null;
  if (target.kind === 'card') return 'card:group';
  return groupedChild(source) && source.column === target.columnId
    ? 'card:ungroup'
    : 'card:move';
}
export const canDropCard = (can, source, target) => {
  const permission = cardDropPermission(source, target);
  return Boolean(permission && can(permission, source));
};

// The same target resolves the preview and the eventual server command.
export function dropTarget(
  cards,
  sourceId,
  columnId,
  targetId = null,
  locked = () => false,
) {
  const source = cards.find((card) => card.id === sourceId);
  if (!source || locked(source.id)) return null;
  if (targetId) {
    let target = cards.find((card) => card.id === targetId);
    if (groupedChild(target) && !target.parent) return null;
    if (target?.parent)
      target = cards.find((card) => card.id === target.parent);
    if (
      !target ||
      locked(target.id) ||
      target.id === source.id ||
      target.id === source.parent
    )
      return null;
    return { kind: 'card', columnId: target.column, cardId: target.id };
  }
  if (source.column === columnId && !groupedChild(source)) return null;
  return { kind: 'column', columnId };
}

// Only an interior gap belongs to the card above it; space after the last card
// and the side gutters are column targets. Rectangles follow the displayed order.
export function cardAtPoint(rectangles, x, y) {
  let previous = null;
  for (const rect of rectangles) {
    if (y < rect.top) {
      return previous &&
        y >= previous.bottom &&
        x >= previous.left &&
        x < previous.right
        ? previous.id
        : null;
    }
    if (y < rect.bottom)
      return x >= rect.left && x < rect.right ? rect.id : null;
    previous = rect;
  }
  return null;
}

export function useCardDrag(board) {
  const state = reactive({ cardId: null, target: null });
  function clear() {
    if (state.cardId) {
      const source = board.state.cards.find((card) => card.id === state.cardId);
      if (canPlaceCard(board.can, source))
        board.presence('card:release', state.cardId);
      board.grabbed.delete(state.cardId);
    }
    state.cardId = null;
    state.target = null;
  }
  function start(event, card) {
    event.stopPropagation();
    if (
      !canPlaceCard(board.can, card) ||
      board.busy.value ||
      board.isCardLocked(card.id)
    ) {
      event.preventDefault();
      return;
    }
    state.cardId = card.id;
    state.target = null;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/ohmyretro', card.id);
    board.presence('card:grab', card.id);
  }
  function targetAtPointer(event, columnId) {
    const list = event.currentTarget.querySelector('.column-cards');
    const bounds = list.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    let cardId = null;
    if (
      x >= bounds.left &&
      x < bounds.right &&
      y >= bounds.top &&
      y < bounds.bottom
    ) {
      const rectangles = [...list.children]
        .filter((element) => element.matches('[data-card-id]'))
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            id: element.dataset.cardId,
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
          };
        });
      cardId = cardAtPoint(rectangles, x, y);
    }
    return dropTarget(
      board.state.cards,
      state.cardId,
      columnId,
      cardId,
      board.isCardLocked,
    );
  }
  function over(event, columnId) {
    event.stopPropagation();
    if (!state.cardId) return;
    const source = board.state.cards.find((card) => card.id === state.cardId);
    const target = !board.busy.value ? targetAtPointer(event, columnId) : null;
    state.target = canDropCard(board.can, source, target) ? target : null;
    event.dataTransfer.dropEffect = state.target ? 'move' : 'none';
    if (state.target) event.preventDefault();
  }
  function leave(event) {
    if (
      event.relatedTarget &&
      event.currentTarget.contains(event.relatedTarget)
    )
      return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (
      event.clientX >= rect.left &&
      event.clientX < rect.right &&
      event.clientY >= rect.top &&
      event.clientY < rect.bottom
    )
      return;
    state.target = null;
  }
  function outside() {
    state.target = null;
  }
  async function drop(event, columnId) {
    event.stopPropagation();
    event.preventDefault();
    const source = board.state.cards.find((card) => card.id === state.cardId);
    const target = targetAtPointer(event, columnId);
    const allowed = canDropCard(board.can, source, target) && !board.busy.value;
    clear();
    if (!source || !target || !allowed) return;
    await board.command(target.kind === 'card' ? 'card:group' : 'card:move', {
      cardId: source.id,
      fromColumn: source.column,
      toColumn: target.columnId,
      ...(target.kind === 'card' ? { toCard: target.cardId } : {}),
    });
  }
  const escape = (event) => {
    if (event.key === 'Escape') clear();
  };
  watch(
    () => state.cardId && board.isCardLocked(state.cardId),
    (locked) => {
      if (locked) clear();
    },
  );
  watch(
    () =>
      ['card:move', 'card:group', 'card:ungroup'].map((action) =>
        board.can(
          action,
          board.state.cards.find((card) => card.id === state.cardId),
        ),
      ),
    () => {
      if (
        !canPlaceCard(
          board.can,
          board.state.cards.find((card) => card.id === state.cardId),
        )
      )
        clear();
      else if (
        !canDropCard(
          board.can,
          board.state.cards.find((card) => card.id === state.cardId),
          state.target,
        )
      )
        state.target = null;
    },
  );
  watch(
    () => board.state.cards.some((card) => card.id === state.cardId),
    (exists) => {
      if (state.cardId && !exists) clear();
    },
  );
  onMounted(() => {
    document.addEventListener('dragend', clear);
    document.addEventListener('drop', clear);
    document.addEventListener('keydown', escape);
    window.addEventListener('blur', clear);
  });
  onBeforeUnmount(() => {
    clear();
    document.removeEventListener('dragend', clear);
    document.removeEventListener('drop', clear);
    document.removeEventListener('keydown', escape);
    window.removeEventListener('blur', clear);
  });
  return { state, start, over, leave, outside, drop, clear };
}
