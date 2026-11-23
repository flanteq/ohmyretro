import { describe, expect, it } from 'vitest';
import {
  dropTarget,
  cardAtPoint,
  canDropCard,
  canPlaceCard,
  cardDropPermission,
} from '../src/lib/useCardDrag';
import { columnColor } from '../../src/columns/column-colors';

const cards = [
  { id: 'a', column: 'one', parent: null },
  { id: 'b', column: 'two', parent: null },
  { id: 'child', column: 'two', parent: 'b' },
];
describe('pointer hit areas', () => {
  const rectangles = [
    { id: 'first', top: 20, bottom: 120, left: 10, right: 210 },
    { id: 'second', top: 143, bottom: 243, left: 10, right: 210 },
    { id: 'third', top: 254, bottom: 354, left: 10, right: 210 },
  ];
  it('assigns the entire gap to the upper card, switching only at the next card top', () => {
    for (let y = 119; y < 143; y++)
      expect(cardAtPoint(rectangles, 100, y)).toBe('first');
    expect(cardAtPoint(rectangles, 100, 143)).toBe('second');
    expect(cardAtPoint(rectangles, 100, 253)).toBe('second');
    expect(cardAtPoint(rectangles, 100, 254)).toBe('third');
  });
  it('leaves space before/after the cards and side gutters for moving to a column', () => {
    expect(cardAtPoint(rectangles, 100, 19)).toBeNull();
    expect(cardAtPoint(rectangles, 100, 354)).toBeNull();
    expect(cardAtPoint(rectangles, 9, 132)).toBeNull();
    expect(cardAtPoint(rectangles, 210, 132)).toBeNull();
    expect(cardAtPoint(rectangles, 9, 60)).toBeNull();
    expect(cardAtPoint([], 100, 132)).toBeNull();
  });
});
describe('drop target resolution', () => {
  it('extracts projected own children without treating them as standalone group targets', () => {
    const projected = [
      ...cards,
      { id: 'own-child', parent: null, groupedChild: true, column: 'one' },
    ];
    const target = dropTarget(projected, 'own-child', 'one');
    expect(target).toEqual({ kind: 'column', columnId: 'one' });
    expect(cardDropPermission(projected.at(-1), target)).toBe('card:ungroup');
    expect(dropTarget(projected, 'b', 'one', 'own-child')).toBeNull();
  });
  it('distinguishes moving, grouping and ungrouping in the same column', () => {
    expect(dropTarget(cards, 'a', 'two')).toEqual({
      kind: 'column',
      columnId: 'two',
    });
    expect(dropTarget(cards, 'a', 'two', 'b')).toEqual({
      kind: 'card',
      columnId: 'two',
      cardId: 'b',
    });
    expect(dropTarget(cards, 'child', 'two')).toEqual({
      kind: 'column',
      columnId: 'two',
    });
    expect(dropTarget(cards, 'a', 'two', 'child')).toEqual(
      dropTarget(cards, 'a', 'two', 'b'),
    );
  });
  it('rejects missing sources, self drops, same-column no-ops and the current parent', () => {
    expect(dropTarget(cards, 'gone', 'two')).toBeNull();
    expect(dropTarget(cards, 'a', 'one')).toBeNull();
    expect(dropTarget(cards, 'a', 'one', 'a')).toBeNull();
    expect(dropTarget(cards, 'child', 'two', 'b')).toBeNull();
    expect(dropTarget(cards, 'b', 'two', 'child')).toBeNull();
  });
});
it('restores saved legacy column colors and accepts only known presets', () => {
  expect(columnColor('border-success-subtle bg-success-subtle')).toBe('mint');
  expect(columnColor('border-danger-subtle bg-danger-subtle')).toBe('coral');
  expect(columnColor('border-primary-subtle bg-primary-subtle')).toBe('blue');
  expect(columnColor('violet')).toBe('violet');
  expect(columnColor('unknown', 1)).toBe('coral');
});

it('rejects both a locked drag source and a locked grouping target', () => {
  const locked = (id) => ['a', 'b'].includes(id);
  expect(dropTarget(cards, 'a', 'two', null, locked)).toBeNull();
  expect(dropTarget(cards, 'child', 'one', 'a', locked)).toBeNull();
});

describe('placement permissions', () => {
  const [root, target, child] = cards;
  const group = { kind: 'card', cardId: target.id, columnId: target.column };
  const sameColumn = { kind: 'column', columnId: child.column };
  const otherColumn = { kind: 'column', columnId: root.column };
  const allowed =
    (...actions) =>
    (action) =>
      actions.includes(action);

  it('classifies actual detach separately from normal move using current source placement', () => {
    expect(cardDropPermission(root, group)).toBe('card:group');
    expect(cardDropPermission(child, sameColumn)).toBe('card:ungroup');
    expect(cardDropPermission(child, otherColumn)).toBe('card:move');
    expect(cardDropPermission(target, sameColumn)).toBe('card:move');
    expect(cardDropPermission(null, sameColumn)).toBeNull();
    expect(cardDropPermission(child, null)).toBeNull();
  });

  it('checks group-only capabilities without granting normal move', () => {
    const discussion = allowed('card:group', 'card:ungroup');
    expect(canPlaceCard(discussion, root)).toBe(true);
    expect(canDropCard(discussion, root, group)).toBe(true);
    expect(canDropCard(discussion, child, sameColumn)).toBe(true);
    expect(canDropCard(discussion, root, sameColumn)).toBe(false);
    expect(canDropCard(discussion, target, sameColumn)).toBe(false);
    expect(canDropCard(discussion, child, otherColumn)).toBe(false);
  });

  it('rechecks individual current permissions, rather than treating a grab as permission for every drop', () => {
    expect(canPlaceCard(allowed('card:move'), root)).toBe(true);
    expect(canDropCard(allowed('card:move'), root, group)).toBe(false);
    expect(canDropCard(allowed('card:group'), child, sameColumn)).toBe(false);
    expect(canDropCard(allowed('card:ungroup'), child, sameColumn)).toBe(true);
    expect(canDropCard(allowed('card:move'), child, otherColumn)).toBe(true);
    expect(canPlaceCard(allowed(), root)).toBe(false);
    expect(canDropCard(allowed(), root, group)).toBe(false);
    // The source became a standalone root while a drag was pending.
    expect(
      canDropCard(
        allowed('card:ungroup'),
        { ...child, parent: null },
        sameColumn,
      ),
    ).toBe(false);
  });
});
