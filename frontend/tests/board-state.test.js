import { describe, expect, it } from 'vitest';
import {
  applyBoardEvent,
  sortCards,
  emptyPresentation,
  validPresentation,
} from '../src/lib/board-state';
const initial = () => ({
  board: {},
  cards: [
    { id: 'parent', column: 'a', text: 'Parent', likes: [] },
    { id: 'child', column: 'a', parent: 'parent' },
  ],
  comments: [{ id: 'comment', card: 'parent', text: 'Text' }],
  users: [{ id: 'user', role: 'participant', status: 'online' }],
  icebreakers: [],
});
describe('board events', () => {
  it('applies authoritative timer settings without changing timer, phase or visibility', () => {
    const state = initial();
    state.board = {
      phase: 'discussion',
      hide_ideas: true,
      timers: { is_running: true },
    };
    applyBoardEvent(state, 'state:board:timer-settings', {
      id: 'board',
      timer_auto_transition: false,
    });
    expect(state.board).toEqual({
      phase: 'discussion',
      hide_ideas: true,
      timers: { is_running: true },
      timer_auto_transition: false,
    });
    applyBoardEvent(state, 'state:board:timer-settings', {
      timer_auto_transition: 'true',
    });
    expect(state.board.timer_auto_transition).toBe(false);
  });
  it('applies a phase and its reset timer together', () => {
    const state = initial();
    state.board.timers = {
      duration_minutes: 7,
      is_running: true,
      started_at: '2026-11-12T08:00:00Z',
    };
    const timer = { duration_minutes: 7, is_running: false, started_at: null };
    applyBoardEvent(state, 'state:board:phase', {
      phase: 'voting',
      timers: timer,
    });
    expect(state.board.phase).toBe('voting');
    expect(state.board.timers).toEqual(timer);
    applyBoardEvent(state, 'state:board:phase', {
      phase: 'closed',
      timers: null,
    });
    expect(state.board.timers).toBeNull();
  });
  it('removes a card and its comments and releases its children', () => {
    const state = initial();
    applyBoardEvent(state, 'event:card:delete', {
      card: { id: 'parent' },
      affectedChildren: [{ id: 'child', parent: null, column: 'a' }],
    });
    expect(state.cards).toEqual([{ id: 'child', column: 'a', parent: null }]);
    expect(state.comments).toEqual([]);
  });
  it('moves a group while preserving full card data', () => {
    const state = initial();
    applyBoardEvent(state, 'event:card:move', {
      card: { id: 'parent', column: 'b' },
      affectedChildren: [{ id: 'child', column: 'b' }],
      extraData: {},
    });
    expect(state.cards.map((card) => card.column)).toEqual(['b', 'b']);
    expect(state.cards[0].text).toBe('Parent');
  });
  it('handles duplicate creation and like notifications', () => {
    const state = initial();
    applyBoardEvent(state, 'event:card:create', {
      id: 'parent',
      column: 'a',
      text: 'Parent',
      likes: [],
    });
    applyBoardEvent(state, 'event:card:like', {
      id: 'parent',
      likes: ['user'],
    });
    expect(state.cards).toHaveLength(2);
    expect(state.cards[0].likes).toEqual(['user']);
  });
  it('keeps offline users for author attribution and updates their roles', () => {
    const state = initial();
    applyBoardEvent(state, 'event:client:left', { id: 'user' });
    applyBoardEvent(state, 'event:role:set', {
      client: 'user',
      role: 'moderator',
    });
    expect(state.users[0]).toEqual({
      id: 'user',
      status: 'offline',
      role: 'moderator',
    });
  });
  it('sorts a copy without changing server state', () => {
    const cards = [
      { id: 'a', created: '2026-01-01', likes: [] },
      { id: 'b', created: '2026-01-02', likes: ['u'] },
    ];
    expect(sortCards(cards, 'like').map((card) => card.id)).toEqual(['b', 'a']);
    expect(cards.map((card) => card.id)).toEqual(['a', 'b']);
  });
});

it('updates card text without losing votes/comments and ignores an old lease release', () => {
  const state = initial();
  state.cards[0].comments = 2;
  state.cards[0].likes = ['user'];
  applyBoardEvent(state, 'event:card:update', {
    id: 'parent',
    text: 'Changed',
  });
  expect(state.cards[0]).toMatchObject({
    text: 'Changed',
    comments: 2,
    likes: ['user'],
    column: 'a',
  });
  const old = { cardId: 'parent', editId: 'old', userId: 'user', name: 'User' };
  const next = { ...old, editId: 'new' };
  applyBoardEvent(state, 'event:card:editing', old);
  applyBoardEvent(state, 'event:card:editing', next);
  applyBoardEvent(state, 'event:card:editing', { ...old, released: true });
  expect(state.edits).toEqual([next]);
  applyBoardEvent(state, 'event:card:editing', { ...next, released: true });
  expect(state.edits).toEqual([]);
});

it('late comment snapshots cannot restore the text from before an edit', () => {
  const state = initial();
  applyBoardEvent(state, 'event:card:update', {
    id: 'parent',
    text: 'Edited text',
  });
  applyBoardEvent(state, 'event:comment:create', {
    card: { id: 'parent', text: 'Old text', comments: 1 },
    comment: { id: 'new', card: 'parent', text: 'Comment' },
  });
  expect(state.cards[0]).toMatchObject({ text: 'Edited text', comments: 1 });
  applyBoardEvent(state, 'event:comment:delete', {
    card: { id: 'parent', text: 'Old text', comments: 0 },
    comment: { id: 'new' },
  });
  expect(state.cards[0]).toMatchObject({ text: 'Edited text', comments: 0 });
});

it('applies final-family unique votes and every explicit child[] without altering old siblings, comments or Action Items', () => {
  const state = initial();
  state.cards = [
    { id: 'target', column: 'b', likes: ['u1'] },
    { id: 'target-child', parent: 'target', column: 'b', likes: ['u2'] },
    { id: 'incoming', column: 'a', likes: ['u1', 'u3'], text: 'Own idea' },
    {
      id: 'incoming-child',
      parent: 'incoming',
      column: 'a',
      likes: ['u2', 'u3'],
    },
    { id: 'unrelated', column: 'a', likes: ['u1'] },
  ];
  state.actionItems = [{ id: 'ai', sourceCardId: 'incoming-child' }];
  const spent = (user) =>
    state.cards.filter((card) => card.likes.includes(user)).length;
  expect(spent('u1')).toBe(3);
  const payload = {
    card: { id: 'incoming', parent: 'target', column: 'b', likes: [] },
    affectedChildren: [
      { id: 'target-child', parent: 'target', column: 'b', likes: [] },
      { id: 'incoming-child', parent: 'target', column: 'b', likes: [] },
    ],
    extraData: {
      fromParent: null,
      toParent: { id: 'target', likes: ['u1', 'u2', 'u3'] },
    },
  };
  applyBoardEvent(state, 'event:card:group', payload);
  applyBoardEvent(state, 'event:card:group', payload);
  expect(
    state.cards
      .filter((card) => card.parent === 'target')
      .every((card) => card.likes.length === 0),
  ).toBe(true);
  expect(state.cards.find((card) => card.id === 'incoming').text).toBe(
    'Own idea',
  );
  expect(spent('u1')).toBe(2);
  expect(spent('u2')).toBe(1);
  expect(spent('u3')).toBe(1);
  expect(state.actionItems).toEqual([
    { id: 'ai', sourceCardId: 'incoming-child' },
  ]);
  expect(state.comments).toEqual([
    { id: 'comment', card: 'parent', text: 'Text' },
  ]);
  applyBoardEvent(state, 'event:card:move', {
    card: { id: 'incoming-child', parent: null, column: 'b', likes: [] },
    affectedChildren: [],
    extraData: { fromParent: { id: 'target', likes: ['u1', 'u2', 'u3'] } },
  });
  expect(state.cards.find((card) => card.id === 'target').likes).toEqual([
    'u1',
    'u2',
    'u3',
  ]);
  expect(
    state.cards.find((card) => card.id === 'incoming-child').likes,
  ).toEqual([]);
});

it('reparenting a child preserves former root/sibling votes and settles new family likes', () => {
  const state = initial();
  state.cards = [
    { id: 'old-root', likes: ['u1'] },
    { id: 'old-sibling', parent: 'old-root', likes: ['u2'] },
    { id: 'child', parent: 'old-root', likes: ['u3'] },
    { id: 'new-root', likes: ['u4'] },
    { id: 'new-sibling', parent: 'new-root', likes: ['u5'] },
  ];
  applyBoardEvent(state, 'event:card:group', {
    card: { id: 'child', parent: 'new-root', likes: [] },
    affectedChildren: [{ id: 'new-sibling', likes: [] }],
    extraData: {
      fromParent: { id: 'old-root', likes: ['u1'] },
      toParent: { id: 'new-root', likes: ['u3', 'u4', 'u5'] },
    },
  });
  expect(state.cards.find((card) => card.id === 'old-root').likes).toEqual([
    'u1',
  ]);
  expect(state.cards.find((card) => card.id === 'old-sibling').likes).toEqual([
    'u2',
  ]);
  expect(state.cards.find((card) => card.id === 'new-root').likes).toEqual([
    'u3',
    'u4',
    'u5',
  ]);
  expect(state.cards.find((card) => card.id === 'new-sibling').likes).toEqual(
    [],
  );
});

it('presentation state is independent from card data, with an inactive version tombstone', () => {
  const state = initial(),
    cards = state.cards;
  const active = {
    version: 1,
    sessionId: '11111111-1111-4111-8111-111111111111',
    targetCardId: '22222222-2222-4222-8222-222222222222',
    targetGeneration: 1,
    visitedRootCardIds: ['22222222-2222-4222-8222-222222222222'],
    leaderLostDeadline: null,
  };
  expect(validPresentation(active)).toBe(true);
  applyBoardEvent(state, 'state:presentation', active);
  expect(state.presentation).toEqual(active);
  expect(state.cards).toBe(cards);
  applyBoardEvent(state, 'state:presentation', {
    ...emptyPresentation(),
    version: 2,
  });
  expect(state.presentation).toEqual({ ...emptyPresentation(), version: 2 });
});
it('presentation validator rejects partial or unsafe states', () => {
  expect(validPresentation(emptyPresentation())).toBe(true);
  for (const value of [
    null,
    [],
    { ...emptyPresentation(), version: -1 },
    { ...emptyPresentation(), sessionId: 'bad' },
    {
      ...emptyPresentation(),
      targetCardId: '22222222-2222-4222-8222-222222222222',
    },
    { ...emptyPresentation(), leaderLostDeadline: 123 },
  ])
    expect(validPresentation(value)).toBe(false);
});
