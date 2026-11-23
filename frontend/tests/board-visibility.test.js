import { describe, expect, it } from 'vitest';
import { applyBoardEvent } from '../src/lib/board-state';
import {
  canConfigureVisibility,
  effectiveSort,
  groupedChild,
  ideasHidden,
  likedByMe,
  projectBoardView,
  voteCount,
  votesHidden,
} from '../src/lib/board-visibility';

describe('phase-local Blind view', () => {
  it.each(['created', 'brainstorm', 'voting', 'discussion', 'closed'])(
    'uses all raw entities and restores eligibility after the last deletion in %s',
    (phase) => {
      const board = { phase, hide_ideas: false, hide_votes: false };
      const raw = [
        {
          id: 'foreign-child',
          parent: 'foreign-parent',
          author: 'other',
          likes: ['other'],
        },
      ];
      for (const mode of ['ideas', 'votes']) {
        expect(canConfigureVisibility(board, mode, raw)).toBe(false);
        expect(canConfigureVisibility(board, mode, raw, false)).toBe(true);
        expect(
          canConfigureVisibility(
            { ...board, hide_ideas: true, hide_votes: true },
            mode,
            raw,
          ),
        ).toBe(true);
        expect(
          canConfigureVisibility(
            { ...board, hide_ideas: true, hide_votes: true },
            mode,
            raw,
            true,
          ),
        ).toBe(true);
      }
      raw[0].likes = [];
      expect(canConfigureVisibility(board, 'votes', raw)).toBe(true);
      expect(canConfigureVisibility(board, 'ideas', raw)).toBe(false);
      raw.splice(0);
      expect(canConfigureVisibility(board, 'ideas', raw)).toBe(true);
      expect(canConfigureVisibility(board, 'votes', raw)).toBe(true);
      expect(canConfigureVisibility(board, 'ideas')).toBe(false);
      expect(canConfigureVisibility(board, 'votes')).toBe(false);
      expect(
        canConfigureVisibility(board, 'votes', [{ id: 'unknown-likes' }]),
      ).toBe(false);
      expect(canConfigureVisibility(board, 'other', [])).toBe(false);
      expect(canConfigureVisibility({ phase: 'unknown' }, 'ideas', [])).toBe(
        false,
      );
    },
  );
  it('composes each phase with the current independent preference flags', () => {
    const board = { phase: 'created', hide_ideas: true, hide_votes: true };
    expect(ideasHidden(board)).toBe(true);
    expect(votesHidden(board)).toBe(true);
    expect(canConfigureVisibility(board, 'ideas')).toBe(true);
    board.phase = 'brainstorm';
    expect(ideasHidden(board)).toBe(true);
    expect(votesHidden(board)).toBe(true);
    expect(canConfigureVisibility(board, 'votes')).toBe(true);
    board.phase = 'voting';
    expect(ideasHidden(board)).toBe(false);
    expect(votesHidden(board)).toBe(true);
    expect(canConfigureVisibility(board, 'ideas')).toBe(true);
    board.phase = 'discussion';
    expect(votesHidden(board)).toBe(false);
    board.hide_ideas = false;
    board.phase = 'brainstorm';
    expect(ideasHidden(board)).toBe(false);
    board.hide_ideas = true;
    expect(ideasHidden(board)).toBe(true);
  });
  it.each(['created', 'brainstorm'])(
    'projects own children and comments in %s without deleting full ordinary backing state',
    (phase) => {
      const raw = {
        board: { phase, hide_ideas: true, hide_votes: false },
        cards: [
          {
            id: 'foreign',
            author: 'other',
            text: 'Foreign text',
            likes: ['other'],
          },
          {
            id: 'own',
            author: 'me',
            parent: 'foreign',
            text: 'Own child',
            likes: ['me', 'other'],
          },
        ],
        comments: [
          { id: 'a', card: 'foreign', text: 'Foreign comment' },
          { id: 'b', card: 'own', author: 'other', text: 'Visible comment' },
        ],
        edits: [
          { cardId: 'foreign' },
          { cardId: 'own', editId: 'same', userId: 'me' },
        ],
      };
      const before = JSON.stringify(raw);
      const view = projectBoardView(raw, 'me');
      expect(view.cards).toEqual([
        { ...raw.cards[1], parent: null, groupedChild: true },
      ]);
      expect(groupedChild(view.cards[0])).toBe(true);
      expect(view.cards).toHaveLength(1);
      expect(raw.cards).toHaveLength(2);
      // Source-preview lookups use the same visible cards, not the raw cache.
      expect(view.cards.find((card) => card.id === 'foreign')).toBeUndefined();
      expect(view.comments.map((item) => item.id)).toEqual(['b']);
      expect(view.edits).toEqual([raw.edits[1]]);
      expect(JSON.stringify(raw)).toBe(before);
      raw.cards[0].text = 'Latest full event';
      raw.board.hide_ideas = false;
      expect(projectBoardView(raw, 'me').cards).toBe(raw.cards);
      expect(projectBoardView(raw, 'me').cards[0].text).toBe(
        'Latest full event',
      );
    },
  );
  it.each(['created', 'brainstorm', 'voting'])(
    'masks visual totals in %s without altering ordinary likes or the stored sort preference',
    (phase) => {
      const raw = {
        board: { phase, hide_votes: true },
        cards: [{ id: 'a', author: 'other', likes: ['me', 'other'] }],
        comments: [],
        edits: [],
      };
      const view = projectBoardView(raw, 'me');
      expect(likedByMe(view.cards[0], 'me')).toBe(true);
      expect(voteCount(view.cards[0])).toBeNull();
      expect(raw.cards[0].likes).toEqual(['me', 'other']);
      const preference = 'like';
      expect(effectiveSort(preference, raw.board)).toBe('time');
      raw.board.phase = 'discussion';
      expect(effectiveSort(preference, raw.board)).toBe('like');
      raw.board.phase = 'voting';
      expect(effectiveSort(preference, raw.board)).toBe('time');
    },
  );

  it.each([true, false])(
    'uses retained %s flags when returning to preparation without modifying raw data',
    (hidden) => {
      const raw = {
        board: {
          id: 'board',
          phase: 'brainstorm',
          hide_ideas: hidden,
          hide_votes: hidden,
        },
        cards: [{ id: 'foreign', author: 'other', likes: ['other'] }],
        comments: [],
        edits: [],
        actionItems: [],
      };
      const cards = raw.cards;
      applyBoardEvent(raw, 'state:board:phase', {
        id: 'board',
        phase: 'created',
        hide_ideas: hidden,
        hide_votes: hidden,
        timers: null,
      });
      expect(raw.board).toMatchObject({
        phase: 'created',
        hide_ideas: hidden,
        hide_votes: hidden,
      });
      expect(ideasHidden(raw.board)).toBe(hidden);
      expect(votesHidden(raw.board)).toBe(hidden);
      expect(projectBoardView(raw, 'me').cards).toHaveLength(hidden ? 0 : 1);
      expect(raw.cards).toBe(cards);
      expect(raw.cards[0].likes).toEqual(['other']);
    },
  );
  it('keeps votes masked on a backward phase and uses forward reset metadata for both modes', () => {
    const raw = {
      board: {
        id: 'board',
        phase: 'brainstorm',
        hide_ideas: true,
        hide_votes: true,
      },
      cards: [
        { id: 'own', author: 'me', likes: ['me'] },
        { id: 'foreign', author: 'other', likes: ['me', 'other'] },
      ],
      comments: [],
      edits: [],
      actionItems: [],
    };
    applyBoardEvent(raw, 'state:board:phase', {
      id: 'board',
      phase: 'voting',
      hide_ideas: false,
      hide_votes: true,
      timers: null,
    });
    expect(projectBoardView(raw, 'me').cards).toHaveLength(2);
    expect(
      projectBoardView(raw, 'me').cards.every((card) => card.likes === null),
    ).toBe(true);
    applyBoardEvent(raw, 'state:board:phase', {
      id: 'board',
      phase: 'brainstorm',
      hide_ideas: false,
      hide_votes: true,
      timers: null,
    });
    expect(ideasHidden(raw.board)).toBe(false);
    expect(votesHidden(raw.board)).toBe(true);
    expect(effectiveSort('like', raw.board)).toBe('time');
    expect(projectBoardView(raw, 'me').cards[1]).toMatchObject({
      likes: null,
      likedByMe: true,
    });
    expect(raw.cards[1].likes).toEqual(['me', 'other']);
    applyBoardEvent(raw, 'state:board:phase', {
      id: 'board',
      phase: 'discussion',
      hide_ideas: false,
      hide_votes: false,
      timers: null,
    });
    expect(votesHidden(raw.board)).toBe(false);
    expect(effectiveSort('like', raw.board)).toBe('like');
    expect(projectBoardView(raw, 'me').cards).toBe(raw.cards);
  });
});
