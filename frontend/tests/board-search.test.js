import { describe, expect, it } from 'vitest';
import {
  boardSearchGroups,
  resolveBoardSearchTarget,
  boardSearchScrollOffset,
} from '../src/lib/board-search';
import { projectBoardView } from '../src/lib/board-visibility';

const card = (id, text, overrides = {}) => ({
  id,
  text,
  column: 'one',
  parent: null,
  created: '2026-11-25T12:00:00Z',
  ...overrides,
});

describe('search navigation visual bounds', () => {
  it('keeps already visible cards stationary, including their clearance', () => {
    expect(boardSearchScrollOffset(6, 106, 0, 200)).toBe(0);
    expect(boardSearchScrollOffset(0, 200, 0, 200)).toBe(0);
  });
  it('scrolls the first/last edge with focus and collapsed stack clearance', () => {
    expect(boardSearchScrollOffset(-4, 104, 0, 200)).toBe(-4);
    expect(boardSearchScrollOffset(120, 208, 0, 200)).toBe(8);
    expect(boardSearchScrollOffset(306, 466, 100, 400)).toBe(66);
  });
  it('aligns oversized cards at their beginning and ignores an empty scrollport', () => {
    expect(boardSearchScrollOffset(-20, 480, 0, 200)).toBe(-20);
    expect(boardSearchScrollOffset(150, 650, 0, 200)).toBe(150);
    expect(boardSearchScrollOffset(0, 40, 100, 100)).toBe(0);
  });
});
const view = (cards, board = {}) => ({
  board: { phase: 'discussion', ...board },
  columns: [
    { id: 'one', name: 'Ideas' },
    { id: 'two', name: 'Next' },
  ],
  cards,
  comments: [],
  edits: [],
});

describe('local search over the projected board', () => {
  it('keeps column/sort order and deduplicates stacks without mutating cards', () => {
    const state = view([
      card('a', 'Parent', { likes: ['x'] }),
      card('c', 'RELease child', { parent: 'a' }),
      card('d', 'RELease second child', { parent: 'a' }),
      card('b', 'RELease root', { likes: ['x', 'y'] }),
      card('z', 'RELease next', { column: 'two' }),
    ]);
    const before = JSON.stringify(state);
    const groups = boardSearchGroups(state, '  release  ', 'like');
    expect(groups.map((group) => group.column.id)).toEqual(['one', 'two']);
    expect(groups[0].items).toEqual([
      { rootId: 'b', targetId: 'b', text: 'RELease root', childMatch: false },
      { rootId: 'a', targetId: 'c', text: 'Parent', childMatch: true },
    ]);
    expect(JSON.stringify(state)).toBe(before);
    expect(boardSearchGroups(state, ' ')).toEqual([]);
  });
  it('never searches hidden text or reveals the hidden parent of an own child', () => {
    const raw = view(
      [
        card('hidden', 'hidden needle', { author: 'other' }),
        card('own', 'visible needle', { author: 'me', parent: 'hidden' }),
      ],
      { phase: 'brainstorm', hide_ideas: true, anonymous: true },
    );
    const state = { ...raw, ...projectBoardView(raw, 'me') };
    expect(boardSearchGroups(state, 'hidden')).toEqual([]);
    const groups = boardSearchGroups(state, 'needle');
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toEqual([
      {
        rootId: 'own',
        targetId: 'own',
        text: 'visible needle',
        childMatch: false,
      },
    ]);
    expect(JSON.stringify(groups)).not.toMatch(/hidden|author|isMine|other/);
    expect(
      resolveBoardSearchTarget(state, { rootId: 'hidden', targetId: 'own' }),
    ).toBeNull();
  });
  it('does not search authors, comments, unsaved edits or draft metadata', () => {
    const state = view([
      card('a', 'Published', { author: 'needle', draft: 'needle' }),
    ]);
    state.comments.push({ card: 'a', text: 'needle' });
    state.edits.push({ cardId: 'a', text: 'needle' });
    expect(boardSearchGroups(state, 'needle')).toEqual([]);
    expect(boardSearchGroups(state, 'published')[0].items).toEqual([
      { rootId: 'a', targetId: 'a', text: 'Published', childMatch: false },
    ]);
  });
  it('uses effective sort when vote totals are hidden and supports comment sorting', () => {
    const state = view(
      [
        card('a', 'needle', { likes: [], comments: 1 }),
        card('b', 'needle', { likes: ['x'], comments: 3 }),
      ],
      { phase: 'voting', hide_votes: true },
    );
    expect(
      boardSearchGroups(state, 'needle', 'like')[0].items.map(
        (item) => item.rootId,
      ),
    ).toEqual(['a', 'b']);
    expect(
      boardSearchGroups(state, 'needle', 'comments')[0].items.map(
        (item) => item.rootId,
      ),
    ).toEqual(['b', 'a']);
  });
  it('invalidates deleted or regrouped results instead of selecting a different destination', () => {
    const state = view([
      card('a', 'Parent'),
      card('b', 'needle', { parent: 'a' }),
      card('c', 'Other'),
    ]);
    const result = boardSearchGroups(state, 'needle')[0].items[0];
    expect(resolveBoardSearchTarget(state, result)?.target.id).toBe('b');
    state.cards[1].parent = 'c';
    expect(resolveBoardSearchTarget(state, result)).toBeNull();
    state.cards[1].parent = 'a';
    state.cards = state.cards.filter((item) => item.id !== 'a');
    expect(resolveBoardSearchTarget(state, result)).toBeNull();
    state.cards = [card('a', 'Parent')];
    expect(resolveBoardSearchTarget(state, result)).toBeNull();
  });
  it('treats punctuation and markup as literal text and prefers a matching root', () => {
    const state = view([
      card('a', '<img> 50%_ [x]'),
      card('b', '<img>', { parent: 'a' }),
    ]);
    expect(boardSearchGroups(state, '[x]')[0].items[0].targetId).toBe('a');
    expect(boardSearchGroups(state, '<img>')[0].items[0].childMatch).toBe(
      false,
    );
    expect(boardSearchGroups(state, '.*')).toEqual([]);
  });
  it('limits only the preview to 180 Unicode characters and searches the full published text', () => {
    const prefix = '😀'.repeat(180);
    const state = view([card('a', `${prefix}needle`)]);
    const result = boardSearchGroups(state, 'needle')[0].items[0];
    expect(result).toEqual({
      rootId: 'a',
      targetId: 'a',
      text: `${'😀'.repeat(179)}…`,
      childMatch: false,
    });
    expect([...result.text]).toHaveLength(180);
    expect(state.cards[0].text).toBe(`${prefix}needle`);
    state.cards[0].text = prefix;
    expect(boardSearchGroups(state, '😀')[0].items[0].text).toBe(prefix);
  });
});
