import { reactive, onMounted, onBeforeUnmount, watch } from 'vue';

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
  if (source.column === columnId && !source.parent) return null;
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
      if (board.can('card:move')) board.presence('card:release', state.cardId);
      board.grabbed.delete(state.cardId);
    }
    state.cardId = null;
    state.target = null;
  }
  function start(event, card) {
    event.stopPropagation();
    if (
      !board.can('card:move') ||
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
    const target =
      board.can('card:move') && !board.busy.value
        ? targetAtPointer(event, columnId)
        : null;
    state.target = target || null;
    event.dataTransfer.dropEffect = target ? 'move' : 'none';
    if (target) event.preventDefault();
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
    const allowed = board.can('card:move') && !board.busy.value;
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
    () => board.can('card:move'),
    (allowed) => {
      if (!allowed) clear();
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
