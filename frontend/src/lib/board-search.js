import { sortCards } from './board-state';
import { effectiveSort } from './board-visibility';

const excerpt = (text) => {
  const characters = [...text];
  return characters.length > 180
    ? `${characters.slice(0, 179).join('')}…`
    : text;
};

// Only pass the display projection (board.state), never the backing rawState.
// Results deliberately carry no identity, comment, vote or draft metadata.
export function boardSearchGroups(view, query, sort = 'time') {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return [];
  const children = new Map();
  for (const card of view.cards) {
    if (!card.parent) continue;
    if (!children.has(card.parent)) children.set(card.parent, []);
    children.get(card.parent).push(card);
  }
  return view.columns
    .map((column, index) => ({
      column: { id: column.id, name: column.name, style: column.style },
      index,
      items: sortCards(
        view.cards.filter((card) => !card.parent && card.column === column.id),
        effectiveSort(sort, view.board),
      ).flatMap((root) => {
        const rootMatch = root.text.toLocaleLowerCase().includes(term);
        const target = rootMatch
          ? root
          : children
              .get(root.id)
              ?.find((child) => child.text.toLocaleLowerCase().includes(term));
        return target
          ? [
              {
                rootId: root.id,
                targetId: target.id,
                text: excerpt(root.text),
                childMatch: !rootMatch,
              },
            ]
          : [];
      }),
    }))
    .filter((group) => group.items.length);
}

// A result is only a navigation hint. Recheck its relationship after every await.
export function resolveBoardSearchTarget(view, result) {
  const root = view.cards.find(
    (card) => card.id === result.rootId && !card.parent,
  );
  const target = view.cards.find((card) => card.id === result.targetId);
  return root && target && (target.id === root.id || target.parent === root.id)
    ? { root, target }
    : null;
}

// Bounds already include the card's visual layers and focus-ring clearance.
// Oversized cards align at the start rather than hiding their beginning.
export function boardSearchScrollOffset(start, end, visibleStart, visibleEnd) {
  if (visibleEnd <= visibleStart) return 0;
  if (end - start > visibleEnd - visibleStart || start < visibleStart)
    return start - visibleStart;
  return end > visibleEnd ? end - visibleEnd : 0;
}
