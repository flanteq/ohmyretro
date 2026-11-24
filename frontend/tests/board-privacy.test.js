import { describe, expect, it } from 'vitest';
import {
  anonymousSnapshot,
  anonymousFrame,
  anonymousReaction,
  sourceRead,
} from '../src/lib/board-privacy';
import { applyBoardEvent, sortCards } from '../src/lib/board-state';
import {
  isMine,
  likedByMe,
  voteCount,
  projectBoardView,
  canConfigureVisibility,
} from '../src/lib/board-visibility';
import { can } from '../src/lib/policy';
const card = (id = 'one', mine = true) => ({
  id,
  text: 'Idea',
  column: 'a',
  parent: null,
  created: '2026-01-01',
  comments: 1,
  children: 0,
  isMine: mine,
  likesCount: 2,
  likedByMe: true,
});
const dirty = {
  author: 'foreign-user',
  authorId: 'foreign-user',
  name: 'Name',
  avatar: '/secret-avatar',
  likes: ['foreign-voter'],
  socketId: 'foreign-socket',
};
describe('anonymous client projections', () => {
  it('preserves an own grouped child when Blind hides its foreign root and forbids new child comments', () => {
    const state = {
      board: { anonymous: true, phase: 'brainstorm', hide_ideas: true },
      cards: [
        { ...card('root', false), children: 1 },
        { ...card('child'), parent: 'root' },
      ],
      comments: [
        { id: 'reply', card: 'child', isMine: false, text: 'Existing reply' },
      ],
      edits: [{ cardId: 'child', editing: true }],
    };
    const view = projectBoardView(state, 'me');
    expect(view.cards).toHaveLength(1);
    expect(view.cards[0]).toMatchObject({
      id: 'child',
      parent: null,
      groupedChild: true,
      isMine: true,
    });
    expect(view.comments).toEqual(state.comments);
    expect(view.edits).toEqual(state.edits);
    expect(
      can(
        { global: { 'comment:create': ['owner'] } },
        'owner',
        'brainstorm',
        'me',
        'comment:create',
        view.cards[0],
      ),
    ).toBe(false);
  });
  it('retains named assignees while discarding source authors in mixed-series and personal task reads', () => {
    const item = {
      id: 'task',
      assignee: { id: 'executor', name: 'Executor' },
      sourceCard: {
        id: 'idea',
        text: 'Idea',
        author: 'secret-author',
        avatar: '/secret',
      },
    };
    const result = sourceRead({
      items: [item],
      actionItem: item,
      sections: { tasks: { items: [item], pagination: { page: 1 } } },
    });
    expect(JSON.stringify(result)).not.toMatch(/secret-author|\/secret/);
    expect(result.actionItem.assignee).toEqual(item.assignee);
    expect(result.sections.tasks.items[0].sourceCard).toEqual({
      id: 'idea',
      text: 'Idea',
    });
  });
  it('uses only personalized self flags for policy, votes and Blind while normal boards retain authors', () => {
    expect(isMine({ author: 'other', isMine: true }, 'me')).toBe(true);
    expect(isMine({ author: 'me', isMine: false }, 'me')).toBe(false);
    expect(isMine({ author: 'me' }, 'me')).toBe(true);
    const state = {
      board: {
        anonymous: true,
        phase: 'brainstorm',
        hide_ideas: true,
        hide_votes: true,
      },
      cards: [card(), card('other', false)],
      comments: [],
      edits: [],
    };
    const view = projectBoardView(state, 'me');
    expect(view.cards.map((item) => item.id)).toEqual(['one']);
    expect(voteCount(view.cards[0])).toBeNull();
    expect(likedByMe(view.cards[0], 'me')).toBe(true);
    expect(voteCount(state.cards[0])).toBe(2);
    expect(
      canConfigureVisibility(state.board, 'votes', state.cards, true),
    ).toBe(true);
    state.board.hide_votes = false;
    expect(
      canConfigureVisibility(state.board, 'votes', state.cards, true),
    ).toBe(false);
    const policy = {
      board: { participant: ['card:edit:own'] },
      phase: { brainstorm: { 'card:edit:own': ['participant'] } },
    };
    expect(
      can(policy, 'participant', 'brainstorm', 'me', 'card:edit', card()),
    ).toBe(true);
    expect(
      can(
        policy,
        'participant',
        'brainstorm',
        'me',
        'card:edit',
        card('other', false),
      ),
    ).toBe(false);
    expect(
      sortCards([card(), { ...card('higher'), likesCount: 3 }], 'like')[0].id,
    ).toBe('higher');
  });
  it('cleans snapshot, lease, own lease and buffered nested DTOs before retaining them', () => {
    const snapshot = anonymousSnapshot({
      board: { anonymous: true },
      cards: [{ ...card(), ...dirty }],
      comments: [
        { id: 'c', card: 'one', text: 'Comment', isMine: false, ...dirty },
      ],
      edits: [{ cardId: 'one', editing: true, editId: 'foreign', ...dirty }],
      ownEdit: { cardId: 'one', editId: 'own', ...dirty },
    });
    expect(snapshot.cards).toEqual([card()]);
    expect(snapshot.comments[0]).toEqual({
      id: 'c',
      card: 'one',
      text: 'Comment',
      isMine: false,
    });
    expect(snapshot.edits).toEqual([{ cardId: 'one', editing: true }]);
    expect(snapshot.ownEdit).toEqual({ cardId: 'one', editId: 'own' });
    const frame = anonymousFrame(
      {
        changes: [
          {
            event: 'event:card:group',
            payload: {
              card: { ...card(), ...dirty },
              affectedChildren: [{ ...card('child'), ...dirty }],
              extraData: { toParent: { ...card('parent'), ...dirty } },
            },
          },
        ],
      },
      true,
    );
    expect(JSON.stringify(frame)).not.toMatch(
      /foreign-user|foreign-voter|foreign-socket|secret-avatar/,
    );
    const beforeSnapshot = anonymousFrame({
      changes: [
        { event: 'event:card:create', payload: { ...card(), ...dirty } },
      ],
    });
    expect(beforeSnapshot.changes[0].payload).toEqual(card());
    expect(
      anonymousReaction({ eventId: 'event', actorId: 'foreign-user' }),
    ).toEqual({ eventId: 'event' });
  });
  it('full replacement removes stale allowed fields, partial updates preserve content and drop identity', () => {
    const state = {
      board: { anonymous: true },
      cards: [{ ...card(), ...dirty, old_parent: 'old' }],
      comments: [],
      edits: [],
    };
    applyBoardEvent(state, 'event:card:create', card());
    expect(state.cards).toEqual([card()]);
    state.cards[0].author = 'legacy';
    applyBoardEvent(state, 'event:card:update', { id: 'one', text: 'Edited' });
    applyBoardEvent(state, 'event:card:like', {
      id: 'one',
      column: 'a',
      likesCount: 4,
      likedByMe: false,
      ...dirty,
    });
    applyBoardEvent(state, 'event:comment:create', {
      card: { id: 'one', text: 'Stale', comments: 2 },
      comment: { id: 'c', card: 'one', text: 'Reply', isMine: true, ...dirty },
    });
    expect(state.cards[0]).toEqual({
      ...card(),
      text: 'Edited',
      likesCount: 4,
      likedByMe: false,
      comments: 2,
    });
    expect(state.comments[0]).toEqual({
      id: 'c',
      card: 'one',
      text: 'Reply',
      isMine: true,
    });
    applyBoardEvent(state, 'event:card:move', {
      card: { id: 'one', column: 'b', parent: 'parent', from_parent: null },
    });
    expect(state.cards[0]).toMatchObject({
      text: 'Edited',
      isMine: true,
      column: 'b',
      parent: 'parent',
      likesCount: 4,
    });
  });
  it('public occupancy has no private token and own lease is independent of another socket', () => {
    const state = { board: { anonymous: true }, edits: [] };
    applyBoardEvent(state, 'event:card:editing', {
      cardId: 'one',
      editing: true,
      ...dirty,
      editId: 'private',
    });
    expect(state.edits).toEqual([{ cardId: 'one', editing: true }]);
    expect(state.ownEdit).toBeUndefined();
    applyBoardEvent(state, 'state:edit:own', {
      cardId: 'one',
      editId: 'own',
      ...dirty,
    });
    expect(state.ownEdit).toEqual({ cardId: 'one', editId: 'own' });
    applyBoardEvent(state, 'state:edit:own', null);
    expect(state.ownEdit).toBeNull();
    applyBoardEvent(state, 'event:card:editing', {
      cardId: 'one',
      editing: false,
    });
    expect(state.edits).toEqual([]);
  });
});
