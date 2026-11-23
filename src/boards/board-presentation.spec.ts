import { randomUUID } from 'node:crypto';
import { boardShape } from '../common/runtime-validation';
import { projectPresentation, projectEvent } from './board-projections';
import {
  BoardPresentation,
  BOARD_PROTOCOL,
  PRESENTATION_GRACE_MS,
  PRESENTATION_MEMO_LIMIT,
} from './board-presentation';
import { COMMAND_WINDOW } from './board-command.types';

describe('R9 transient presentation plans and protocol', () => {
  const previousJwtSecret = process.env.JWT_SECRET;
  beforeAll(() => {
    process.env.JWT_SECRET = 'r9-unit-only-synthetic-signing-key';
  });
  afterAll(() => {
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
  });
  let now: number;
  let state: BoardPresentation;
  let boardId: string, actor: string, cardId: string;
  beforeEach(() => {
    now = Date.UTC(2026, 10, 20);
    state = new BoardPresentation(randomUUID(), () => now);
    boardId = randomUUID();
    actor = randomUUID();
    cardId = randomUUID();
  });
  const command = () => ({
    commandId: `${now}:${randomUUID()}`,
    issuedAt: now,
  });
  const start = () => ({
    ...command(),
    epoch: state.epoch,
    expectedVersion: state.read(boardId).version,
    targetCardId: cardId,
  });

  it('stages without publication/state changes and preserves a stopped version fence', () => {
    const input = start();
    const plan = state.prepareStart(boardId, actor, input);
    expect(state.read(boardId)).toEqual({
      version: 0,
      sessionId: null,
      targetCardId: null,
      leaderLostDeadline: null,
      targetGeneration: null,
      visitedRootCardIds: [],
    });
    const active = state.commit(plan);
    expect(active).toEqual({
      version: 1,
      sessionId: active.sessionId,
      targetCardId: cardId,
      leaderLostDeadline: null,
      targetGeneration: 1,
      visitedRootCardIds: [cardId],
    });
    expect(active.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    state.commit(
      state.prepareStop(boardId, actor, {
        ...command(),
        epoch: state.epoch,
        sessionId: active.sessionId!,
        expectedTargetGeneration: active.targetGeneration!,
      }),
    );
    expect(state.read(boardId)).toEqual({
      version: 2,
      sessionId: null,
      targetCardId: null,
      leaderLostDeadline: null,
      targetGeneration: null,
      visitedRootCardIds: [],
    });
    expect(() =>
      state.prepareStart(boardId, actor, { ...start(), expectedVersion: 0 }),
    ).toThrow('PRESENTATION_STALE');
    const replay = state.prepareStart(boardId, actor, input);
    expect(replay.replayed).toBe(true);
    state.commit(replay);
    expect(state.read(boardId).sessionId).toBeNull();
  });

  it('does not memoize an abandoned transaction plan and rejects a competing staged start', () => {
    const input = start(),
      abandoned = state.prepareStart(boardId, actor, input);
    const retried = state.prepareStart(boardId, actor, input);
    expect(retried.replayed).toBe(false);
    expect(retried.state.sessionId).not.toBe(abandoned.state.sessionId);
    state.commit(retried);
    expect(() => state.commit(abandoned)).toThrow('PRESENTATION_STALE');
    expect(() => state.prepareStart(boardId, actor, start())).toThrow(
      'PRESENTATION_ALREADY_ACTIVE',
    );
  });

  it('fences epochs and immutable intent, and never lets an old stop end a new session', () => {
    const input = start();
    const first = state.commit(state.prepareStart(boardId, actor, input));
    expect(() =>
      state.prepareStop(boardId, actor, {
        commandId: input.commandId,
        issuedAt: input.issuedAt,
        epoch: input.epoch,
        sessionId: first.sessionId!,
        expectedTargetGeneration: first.targetGeneration!,
      }),
    ).toThrow('COMMAND_ID_REUSED');
    expect(() =>
      state.prepareStart(boardId, actor, {
        ...input,
        targetCardId: randomUUID(),
      }),
    ).toThrow('COMMAND_ID_REUSED');
    expect(() =>
      state.prepareStart(boardId, actor, { ...input, epoch: randomUUID() }),
    ).toThrow('PRESENTATION_STALE');
    state.commit(state.prepareSystemStop(boardId)!);
    const second = state.commit(state.prepareStart(boardId, actor, start()));
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(() =>
      state.prepareStop(boardId, actor, {
        ...command(),
        epoch: state.epoch,
        sessionId: first.sessionId!,
        expectedTargetGeneration: first.targetGeneration!,
      }),
    ).toThrow('PRESENTATION_STALE');
    expect(state.read(boardId)).toEqual(second);
    const replacement = new BoardPresentation(randomUUID(), () => now);
    expect(() => replacement.commit(state.prepareSystemStop(boardId)!)).toThrow(
      'PRESENTATION_STALE',
    );
    const latePlan = state.prepareSystemStop(boardId)!;
    state.destroy();
    expect(() => state.commit(latePlan)).toThrow('PRESENTATION_STALE');
  });

  it('keeps one absolute grace deadline, cancels it for a timely leader and ignores an old callback', () => {
    state.commit(state.prepareStart(boardId, actor, start()));
    const lost = {
      userId: actor,
      authSessionId: randomUUID(),
      expiresAt: now + 100000,
    };
    const pending = state.commit(state.prepareLeaderLoss(boardId, [lost])!);
    expect(pending.leaderLostDeadline).toBe(now + PRESENTATION_GRACE_MS);
    now += 10000;
    expect(state.prepareLeaderLoss(boardId, [lost])).toBeNull();
    const restored = state.commit(state.prepareLeaderRestore(boardId)!);
    expect(restored.sessionId).toBe(pending.sessionId);
    expect(restored.leaderLostDeadline).toBeNull();
    now += 6000;
    expect(
      state.prepareDeadline(boardId, pending.sessionId!, pending.version),
    ).toBeNull();
    expect(state.read(boardId).sessionId).toBe(restored.sessionId);
  });

  it('expires at the absolute deadline even if a join began earlier, and respects session expiry', () => {
    state.commit(state.prepareStart(boardId, actor, start()));
    const pending = state.commit(
      state.prepareLeaderLoss(boardId, [
        { userId: actor, authSessionId: randomUUID(), expiresAt: now + 5000 },
      ])!,
    );
    expect(pending.leaderLostDeadline).toBe(now + 5000);
    now += 5000;
    const stopped = state.commit(state.prepareLeaderRestore(boardId)!);
    expect(stopped.sessionId).toBeNull();
    const next = state.commit(state.prepareStart(boardId, actor, start()));
    expect(
      state.prepareDeadline(boardId, pending.sessionId!, pending.version),
    ).toBeNull();
    expect(state.read(boardId)).toEqual(next);
  });

  it('bounds accepted memos and prunes only after the accepted intent window', () => {
    for (let index = 0; index < PRESENTATION_MEMO_LIMIT; index++)
      state.commit(
        state.prepareStop(boardId, actor, {
          ...command(),
          epoch: state.epoch,
          sessionId: randomUUID(),
          expectedTargetGeneration: 1,
        }),
      );
    expect(() =>
      state.prepareStop(boardId, actor, {
        ...command(),
        epoch: state.epoch,
        sessionId: randomUUID(),
        expectedTargetGeneration: 1,
      }),
    ).toThrow('COMMAND_CAPACITY');
    now += COMMAND_WINDOW + 2;
    expect(() =>
      state.prepareStop(boardId, actor, {
        ...command(),
        epoch: state.epoch,
        sessionId: randomUUID(),
        expectedTargetGeneration: 1,
      }),
    ).not.toThrow();
  });

  it('requires the supported join protocol and strict presentation fields, projecting only public state', () => {
    const binding = {
      boardId,
      joinRequestId: randomUUID(),
      requestId: randomUUID(),
      admissionId: randomUUID(),
      admissionMode: 'enter',
    };
    expect(() => boardShape('board:join', binding)).toThrow(
      'PROTOCOL_MISMATCH',
    );
    expect(() =>
      boardShape('board:join', { ...binding, boardProtocol: BOARD_PROTOCOL }),
    ).not.toThrow();
    expect(() =>
      boardShape('presentation:start', {
        ...binding,
        ...start(),
        expectedVersion: -1,
      }),
    ).toThrow('VALIDATION_ERROR');
    expect(() =>
      boardShape('presentation:stop', {
        ...binding,
        ...command(),
        epoch: state.epoch,
        sessionId: 'bad',
      }),
    ).toThrow('VALIDATION_ERROR');
    const publicState = state.read(boardId);
    expect(
      projectPresentation({
        ...publicState,
        authSessionId: 'PRIVATE',
        role: 'owner',
        lostLeaders: ['PRIVATE'],
      }),
    ).toEqual(publicState);
    expect(
      projectEvent('state:presentation', { ...publicState, secret: 'PRIVATE' }),
    ).toEqual(publicState);
  });

  it('switches atomically, fences delayed stop including ABA, and preserves grace generation and visited IDs', () => {
    const first = state.commit(state.prepareStart(boardId, actor, start()));
    const secondCard = randomUUID();
    const switchInput = {
      ...command(),
      epoch: state.epoch,
      sessionId: first.sessionId!,
      expectedTargetGeneration: 1,
      targetCardId: secondCard,
    };
    const prepared = state.prepareSwitch(boardId, actor, switchInput);
    expect(state.read(boardId)).toEqual(first);
    const second = state.commit(prepared);
    expect(second).toMatchObject({
      sessionId: first.sessionId,
      targetGeneration: 2,
      visitedRootCardIds: [cardId, secondCard],
    });
    expect(() =>
      state.prepareStop(boardId, actor, {
        ...command(),
        epoch: state.epoch,
        sessionId: first.sessionId!,
        expectedTargetGeneration: 1,
      }),
    ).toThrow('PRESENTATION_STALE');
    const restored = state.commit(
      state.prepareSwitch(boardId, actor, {
        ...switchInput,
        ...command(),
        expectedTargetGeneration: 2,
        targetCardId: cardId,
      }),
    );
    expect(restored.targetGeneration).toBe(3);
    expect(restored.visitedRootCardIds).toEqual([cardId, secondCard]);
    expect(() =>
      state.prepareStop(boardId, actor, {
        ...command(),
        epoch: state.epoch,
        sessionId: first.sessionId!,
        expectedTargetGeneration: 1,
      }),
    ).toThrow('PRESENTATION_STALE');
    state.commit(state.prepareSwitch(boardId, actor, switchInput));
    expect(state.read(boardId)).toEqual(restored);
    const lost = state.commit(
      state.prepareLeaderLoss(boardId, [
        { userId: actor, authSessionId: randomUUID(), expiresAt: now + 100000 },
      ])!,
    );
    expect(lost.targetGeneration).toBe(3);
    expect(lost.visitedRootCardIds).toEqual(restored.visitedRootCardIds);
    state.commit(state.prepareSystemStop(boardId)!);
    expect(state.read(boardId).visitedRootCardIds).toEqual([]);
  });

  it('keeps FIFO hands even at equal timestamps, rejects stale moderation and clears at session end', () => {
    const active = state.commit(state.prepareStart(boardId, actor, start()));
    const other = randomUUID();
    const hand = (raised: boolean, expectedHandRevision: string | null) => ({
      ...command(),
      epoch: state.epoch,
      sessionId: active.sessionId!,
      raised,
      expectedHandRevision,
    });
    expect(state.readHands(boardId, actor)).toEqual({
      sessionId: active.sessionId,
      version: 0,
      entries: [],
      ownHand: { raised: false, revision: null },
    });
    const firstInput = hand(true, null);
    const first = state.commitHand(
      state.prepareHand(boardId, actor, firstInput),
    )!;
    state.commitHand(state.prepareHand(boardId, other, hand(true, null)));
    expect(
      state.readHands(boardId, actor).entries.map((h) => h.userId),
    ).toEqual([actor, other]);
    const lower = {
      ...command(),
      epoch: state.epoch,
      sessionId: active.sessionId!,
      userId: actor,
      expectedHandRevision: first.revision,
    };
    const lowered = state.commitHand(
      state.prepareHand(boardId, other, lower, 'presentation:hand:lower'),
    )!;
    state.commitHand(
      state.prepareHand(boardId, actor, hand(true, lowered.revision)),
    );
    expect(
      state.readHands(boardId, actor).entries.map((h) => h.userId),
    ).toEqual([other, actor]);
    expect(() =>
      state.prepareHand(
        boardId,
        other,
        { ...lower, ...command() },
        'presentation:hand:lower',
      ),
    ).toThrow('PRESENTATION_HAND_STALE');
    expect(
      state.commitHand(state.prepareHand(boardId, actor, firstInput)),
    ).toBeNull();
    state.commit(
      state.prepareSwitch(boardId, actor, {
        ...command(),
        epoch: state.epoch,
        sessionId: active.sessionId!,
        expectedTargetGeneration: 1,
        targetCardId: randomUUID(),
      }),
    );
    expect(state.readHands(boardId, actor).entries).toHaveLength(2);
    expect(state.removeHand(boardId, actor)).toMatchObject({
      raised: false,
      revision: null,
      raisedAt: null,
    });
    expect(state.readHands(boardId, actor).ownHand).toEqual({
      raised: false,
      revision: null,
    });
    state.commit(state.prepareSystemStop(boardId)!);
    expect(state.readHands(boardId, actor)).toEqual({
      sessionId: null,
      version: 0,
      entries: [],
      ownHand: null,
    });
  });

  it.each([
    'like',
    'dislike',
    'heart',
    'angry',
    'celebrate',
    'clap',
    'think',
  ] as const)(
    'accepts and projects the %s reaction with the existing signal shape and TTL',
    (emoji) => {
      const active = state.commit(state.prepareStart(boardId, actor, start()));
      const input = {
        ...command(),
        epoch: state.epoch,
        sessionId: active.sessionId!,
        expectedTargetGeneration: active.targetGeneration!,
        emoji,
      };
      expect(() =>
        boardShape('presentation:reaction', {
          boardId,
          joinRequestId: randomUUID(),
          ...input,
        }),
      ).not.toThrow();
      const release = state.admitReaction(boardId, actor, input);
      const signal = state.commitReaction(
        state.prepareReaction(boardId, actor, input),
      )!;
      release();
      expect(projectEvent('event:presentation:reaction', signal)).toEqual({
        sessionId: active.sessionId,
        targetGeneration: active.targetGeneration,
        eventId: expect.any(String) as string,
        actorId: actor,
        emoji,
        createdAt: now,
        expiresAt: now + 3000,
      });
    },
  );

  it.each(['unknown', 'dislike ', 'angry ', '👎', '', null, 1])(
    'rejects an unknown reaction value %p at the wire boundary',
    (emoji) => {
      const active = state.commit(state.prepareStart(boardId, actor, start()));
      expect(() =>
        boardShape('presentation:reaction', {
          boardId,
          joinRequestId: randomUUID(),
          ...command(),
          epoch: state.epoch,
          sessionId: active.sessionId,
          expectedTargetGeneration: active.targetGeneration,
          emoji,
        }),
      ).toThrow('VALIDATION_ERROR');
    },
  );

  it.each(['heart', 'dislike', 'angry'] as const)(
    'deduplicates %s before cooldown, retains cooldown through stop/start and drops stale target intents',
    (emoji) => {
      let active = state.commit(state.prepareStart(boardId, actor, start()));
      const reaction = () => ({
        ...command(),
        epoch: state.epoch,
        sessionId: active.sessionId!,
        expectedTargetGeneration: active.targetGeneration!,
        emoji,
      });
      const input = reaction();
      const release = state.admitReaction(boardId, actor, input);
      const signal = state.commitReaction(
        state.prepareReaction(boardId, actor, input),
      )!;
      release();
      expect(signal).toMatchObject({
        emoji,
        actorId: actor,
        createdAt: now,
        expiresAt: now + 3000,
      });
      expect(() => state.admitReaction(boardId, actor, input)).not.toThrow();
      expect(
        state.commitReaction(state.prepareReaction(boardId, actor, input)),
      ).toBeNull();
      expect(() =>
        state.admitReaction(boardId, actor, { ...input, emoji: 'like' }),
      ).toThrow('COMMAND_ID_REUSED');
      expect(() => state.admitReaction(boardId, actor, reaction())).toThrow(
        'RATE_LIMITED',
      );
      state.commit(state.prepareSystemStop(boardId)!);
      active = state.commit(state.prepareStart(boardId, actor, start()));
      expect(() => state.admitReaction(boardId, actor, reaction())).toThrow(
        'RATE_LIMITED',
      );
      now += 8000;
      expect(() => state.admitReaction(boardId, actor, input)).not.toThrow();
      const next = reaction();
      state.admitReaction(boardId, actor, next)();
      expect(() =>
        state.prepareReaction(boardId, actor, {
          ...reaction(),
          expectedTargetGeneration: 99,
        }),
      ).toThrow('PRESENTATION_STALE');
      const old = reaction();
      now += 5001;
      expect(() => state.admitReaction(boardId, otherActor(), old)).toThrow(
        'COMMAND_EXPIRED',
      );
      function otherActor() {
        return randomUUID();
      }
    },
  );

  it('never infers self versus moderator operation from body extras and rejects forged wire identity', () => {
    const active = state.commit(state.prepareStart(boardId, actor, start()));
    const other = randomUUID();
    const hand = {
      ...command(),
      epoch: state.epoch,
      sessionId: active.sessionId!,
      raised: true,
      expectedHandRevision: null,
    };
    const raised = state.commitHand(state.prepareHand(boardId, other, hand))!;
    const forged = { ...hand, ...command(), userId: other };
    const selfPlan = state.prepareHand(boardId, actor, forged);
    expect(selfPlan.userId).toBe(actor);
    state.commitHand(selfPlan);
    expect(state.readHands(boardId, other).ownHand).toEqual({
      raised: true,
      revision: raised.revision,
    });
    const binding = { boardId, joinRequestId: randomUUID() };
    expect(() =>
      boardShape('presentation:hand:set', { ...binding, ...forged }),
    ).toThrow('VALIDATION_ERROR');
    expect(() =>
      boardShape('presentation:reaction', {
        ...binding,
        ...command(),
        epoch: state.epoch,
        sessionId: active.sessionId,
        expectedTargetGeneration: 1,
        emoji: 'heart',
        actorId: other,
      }),
    ).toThrow('VALIDATION_ERROR');
  });
});
