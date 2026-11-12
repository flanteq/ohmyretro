import { describe, expect, it } from 'vitest';
import { applyBoardEvent, sortCards } from '../src/lib/board-state';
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
