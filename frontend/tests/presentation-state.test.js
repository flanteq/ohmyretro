import { describe, it, expect } from 'vitest';
import {
  applyBoardEvent,
  emptyPresentation,
  validPresentation,
} from '../src/lib/board-state';
import {
  emptyPresentationHands,
  validPresentationHands,
  validHandDelta,
  applyHandDelta,
  validReaction,
  REACTION_KEYS,
} from '../src/lib/presentation-state';
const id = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const showing = (generation = 1) => ({
  version: generation,
  sessionId: id(1),
  targetCardId: id(generation + 10),
  targetGeneration: generation,
  visitedRootCardIds: Array.from({ length: generation }, (_, i) => id(i + 11)),
  leaderLostDeadline: null,
});
const delta = (version, userId = id(2), raised = true) => ({
  sessionId: id(1),
  version,
  userId,
  raised,
  revision: id(version + 30),
  raisedAt: raised ? 1000 : null,
});
const state = () => ({
  presentation: showing(),
  presentationHands: emptyPresentationHands(id(1)),
});
describe('presentation v2 runtime state', () => {
  it('requires target generation and a deduplicated visited set including the current root', () => {
    expect(validPresentation(showing(2))).toBe(true);
    for (const patch of [
      { targetGeneration: null },
      { targetGeneration: 0 },
      { visitedRootCardIds: [] },
      { visitedRootCardIds: [id(11), id(11)] },
    ])
      expect(validPresentation({ ...showing(), ...patch })).toBe(false);
    expect(
      validPresentation({
        ...emptyPresentation(),
        visitedRootCardIds: [id(11)],
      }),
    ).toBe(false);
  });
  it('keeps hands through Switch and clears them atomically on end/new show', () => {
    const value = state();
    applyHandDelta(value, delta(1), id(2));
    const hands = value.presentationHands;
    applyBoardEvent(value, 'state:presentation', showing(2));
    expect(value.presentationHands).toBe(hands);
    applyBoardEvent(value, 'state:presentation', {
      ...emptyPresentation(),
      version: 3,
    });
    expect(value.presentationHands).toEqual(emptyPresentationHands());
    applyBoardEvent(value, 'state:presentation', {
      ...showing(),
      sessionId: id(9),
      version: 4,
    });
    expect(value.presentationHands).toEqual(emptyPresentationHands(id(9)));
  });
  it('uses server FIFO order even when timestamps match, and re-raise appends', () => {
    const value = state();
    applyHandDelta(value, delta(1, id(5)), id(2));
    applyHandDelta(value, delta(2, id(3)), id(2));
    expect(
      value.presentationHands.entries.map((entry) => entry.userId),
    ).toEqual([id(5), id(3)]);
    applyHandDelta(value, delta(3, id(5), false), id(2));
    applyHandDelta(value, delta(4, id(5)), id(2));
    expect(
      value.presentationHands.entries.map((entry) => entry.userId),
    ).toEqual([id(3), id(5)]);
  });
  it('preserves the own tombstone and ignores duplicate/old-instance deltas', () => {
    const value = state();
    applyHandDelta(value, delta(1), id(2));
    applyHandDelta(value, delta(2, id(2), false), id(2));
    expect(value.presentationHands.ownHand).toEqual({
      raised: false,
      revision: id(32),
    });
    expect(applyHandDelta(value, delta(1), id(2))).toBe('ignored');
    expect(
      applyHandDelta(value, { ...delta(3), sessionId: id(9) }, id(2)),
    ).toBe('ignored');
    expect(value.presentationHands.entries).toEqual([]);
  });
  it('rejects a list version gap without modifying state', () => {
    const value = state(),
      before = value.presentationHands;
    expect(applyHandDelta(value, delta(2), id(2))).toBe('gap');
    expect(value.presentationHands).toBe(before);
  });
  it('validates snapshot own state, current session, unique identities and false deltas', () => {
    const value = emptyPresentationHands(id(1));
    expect(validPresentationHands(value, showing())).toBe(true);
    expect(
      validPresentationHands({ ...value, ownHand: null }, showing()),
    ).toBeFalsy();
    expect(validPresentationHands(emptyPresentationHands(), showing())).toBe(
      false,
    );
    expect(
      validPresentationHands(
        { ...value, entries: [delta(1), delta(1)] },
        showing(),
      ),
    ).toBe(false);
    expect(validHandDelta(delta(1, id(2), false))).toBe(true);
    expect(validHandDelta({ ...delta(1, id(2), false), raisedAt: 1000 })).toBe(
      false,
    );
  });
});
describe('transient reaction fences', () => {
  const event = {
    sessionId: id(1),
    targetGeneration: 1,
    eventId: id(20),
    actorId: id(2),
    emoji: 'like',
    createdAt: 1000,
    expiresAt: 4000,
  };
  it('offers the seven agreed reactions in order and accepts their live signals', () => {
    expect(REACTION_KEYS).toEqual([
      'like',
      'dislike',
      'heart',
      'angry',
      'celebrate',
      'clap',
      'think',
    ]);
    for (const emoji of REACTION_KEYS)
      expect(validReaction({ ...event, emoji }, showing(), 2000)).toBe(true);
  });
  it.each(['dislike', 'angry'])(
    'keeps session, target and TTL fences for %s',
    (emoji) => {
      const reaction = { ...event, emoji };
      for (const patch of [
        { sessionId: id(9) },
        { targetGeneration: 2 },
        { expiresAt: 2000 },
        { expiresAt: 5000 },
      ])
        expect(validReaction({ ...reaction, ...patch }, showing(), 2000)).toBe(
          false,
        );
      expect(validReaction(reaction, emptyPresentation(), 2000)).toBe(false);
      expect(
        validReaction({ ...reaction, emoji: 'sad' }, showing(), 2000),
      ).toBe(false);
    },
  );
  it('accepts only the live instance/generation and server TTL', () => {
    expect(validReaction(event, showing(), 2000)).toBe(true);
    for (const patch of [
      { sessionId: id(9) },
      { targetGeneration: 2 },
      { emoji: '<script>' },
      { expiresAt: 2000 },
      { expiresAt: 5000 },
      { createdAt: 5000 },
      { actorId: 'unknown' },
    ])
      expect(validReaction({ ...event, ...patch }, showing(), 2000)).toBe(
        false,
      );
    expect(validReaction(event, emptyPresentation(), 2000)).toBe(false);
  });
});
