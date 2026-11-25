import { randomUUID } from 'node:crypto';
import { RateLimitError } from '../auth/rate-limiter';
import {
  businessInput,
  COMMAND_CAPACITY,
  COMMAND_WINDOW,
  CommandInput,
  validateCommand,
  validateUnseen,
} from './board-command.types';

export { BOARD_PROTOCOL } from './board-protocol';
export const PRESENTATION_GRACE_MS = 15000;
export const PRESENTATION_MEMO_LIMIT = 128;
export const PRESENTATION_REACTION_COOLDOWN_MS = 8000;
export const PRESENTATION_REACTION_TTL_MS = 3000;
export const PRESENTATION_REACTIONS = [
  'like',
  'dislike',
  'heart',
  'angry',
  'celebrate',
  'clap',
  'think',
] as const;
export type PresentationState = {
  version: number;
  sessionId: string | null;
  targetCardId: string | null;
  leaderLostDeadline: number | null;
  targetGeneration: number | null;
  visitedRootCardIds: string[];
};
export type PresentationStart = CommandInput & {
  epoch: string;
  expectedVersion: number;
  targetCardId: string;
};
export type PresentationStop = CommandInput & {
  epoch: string;
  sessionId: string;
  expectedTargetGeneration: number;
};
export type PresentationSwitch = PresentationStop & { targetCardId: string };
export type PresentationHandSet = CommandInput & {
  epoch: string;
  sessionId: string;
  raised: boolean;
  expectedHandRevision: string | null;
};
export type PresentationHandLower = Omit<PresentationHandSet, 'raised'> & {
  userId: string;
};
export type PresentationReaction = PresentationStop & {
  emoji: (typeof PRESENTATION_REACTIONS)[number];
};
type PresentationInput =
  | PresentationStart
  | PresentationStop
  | PresentationHandSet
  | PresentationHandLower
  | PresentationReaction;
export type PresentationHand = {
  raised: boolean;
  revision: string;
  raisedAt: number | null;
};
export type PresentationHandChange = {
  sessionId: string;
  version: number;
  userId: string;
  raised: boolean;
  revision: string | null;
  raisedAt: number | null;
};
export type PresentationHands = {
  sessionId: string | null;
  version: number;
  entries: { userId: string; revision: string; raisedAt: number | null }[];
  ownHand: { raised: boolean; revision: string | null } | null;
};
export type PresentationHandPlan = {
  boardId: string;
  sessionId: string;
  userId: string;
  baseRevision: string | null;
  hand: PresentationHand;
  changed: boolean;
  replayed: boolean;
  memo?: Memo;
};
export type PresentationReactionSignal = {
  sessionId: string;
  targetGeneration: number;
  eventId: string;
  actorId: string;
  emoji: (typeof PRESENTATION_REACTIONS)[number];
  createdAt: number;
  expiresAt: number;
};
export type PresentationReactionPlan = {
  boardId: string;
  actor: string;
  replayed: boolean;
  signal?: PresentationReactionSignal;
  memo?: Memo;
};
export type LostPresentationLeader = {
  userId: string;
  authSessionId: string;
  expiresAt: number;
  lostAt?: number;
  terminal?: boolean;
};
type Operation =
  | 'presentation:start'
  | 'presentation:stop'
  | 'presentation:switch'
  | 'presentation:hand:set'
  | 'presentation:hand:lower'
  | 'presentation:reaction';
type Memo = {
  key: string;
  scope: string;
  fingerprint: string;
  retainUntil: number;
  changed: boolean;
  targetCardId: string | null;
};
export type PresentationPlan = {
  epoch: string;
  boardId: string;
  baseVersion: number;
  state: PresentationState;
  lostLeaders: readonly LostPresentationLeader[];
  changed: boolean;
  replayed: boolean;
  targetCardId: string | null;
  memo?: Memo;
};
const idle = (): PresentationState => ({
  version: 0,
  sessionId: null,
  targetCardId: null,
  leaderLostDeadline: null,
  targetGeneration: null,
  visitedRootCardIds: [],
});

// Queue ownership and SQL/auth barriers belong to the caller. Preparing a plan
// is side-effect free; install only after confirmed COMMIT and final guards.
export class BoardPresentation {
  private closed = false;
  private readonly states = new Map<string, PresentationState>();
  private readonly lost = new Map<string, readonly LostPresentationLeader[]>();
  private readonly memos = new Map<string, Memo>();
  private readonly hands = new Map<
    string,
    { sessionId: string; version: number; users: Map<string, PresentationHand> }
  >();
  private readonly reactionCooldowns = new Map<string, number>();
  private readonly reactionRooms = new Map<
    string,
    { tokens: number; at: number }
  >();
  private readonly pendingReactions = new Set<string>();
  private readonly handRates = new Map<
    string,
    { tokens: number; at: number }
  >();
  constructor(
    readonly epoch: string,
    private readonly now: () => number = Date.now,
    private readonly fingerprint: (
      operation: string,
      business: unknown,
    ) => string = () => {
      throw new Error('AUTH_UNAUTHORIZED');
    },
  ) {}
  read(boardId: string): PresentationState {
    const state = this.states.get(boardId) ?? idle();
    return { ...state, visitedRootCardIds: [...state.visitedRootCardIds] };
  }
  lostLeaders(boardId: string) {
    return (this.lost.get(boardId) ?? []).map((leader) => ({ ...leader }));
  }
  activeBoards() {
    return [...this.states]
      .filter(([, state]) => state.sessionId !== null)
      .map(([boardId]) => boardId);
  }
  private plan(
    boardId: string,
    patch: Partial<PresentationState>,
  ): PresentationPlan {
    if (this.closed) throw new Error('PRESENTATION_STALE');
    const state = this.read(boardId);
    if (!Number.isSafeInteger(state.version + 1))
      throw new Error('COMMAND_CAPACITY');
    return {
      epoch: this.epoch,
      boardId,
      baseVersion: state.version,
      state: { ...state, ...patch, version: state.version + 1 },
      changed: true,
      replayed: false,
      targetCardId: state.targetCardId,
      lostLeaders: [],
    };
  }
  private intent(
    boardId: string,
    actor: string,
    operation: Operation,
    input: PresentationInput,
  ) {
    validateCommand(input);
    if (this.closed || input.epoch.toLowerCase() !== this.epoch)
      throw new Error('PRESENTATION_STALE');
    const scope = `${boardId}:${actor}`;
    const key = `${scope}:${input.commandId}`;
    const fingerprint = this.fingerprint(operation, {
      ...businessInput(input),
      epoch: input.epoch,
    });
    const now = this.now();
    for (const [memoKey, memo] of this.memos)
      if (memo.retainUntil <= now) this.memos.delete(memoKey);
    const accepted = this.memos.get(key);
    if (accepted) {
      if (accepted.fingerprint !== fingerprint)
        throw new Error('COMMAND_ID_REUSED');
      return { accepted, key, scope, fingerprint };
    }
    validateUnseen(input, now);
    if (
      this.memos.size >= COMMAND_CAPACITY ||
      [...this.memos.values()].filter((memo) => memo.scope === scope).length >=
        PRESENTATION_MEMO_LIMIT
    )
      throw new Error('COMMAND_CAPACITY');
    return { accepted: null, key, scope, fingerprint };
  }
  private replay(boardId: string, memo: Memo): PresentationPlan {
    const state = this.read(boardId);
    return {
      epoch: this.epoch,
      boardId,
      baseVersion: state.version,
      state,
      lostLeaders: this.lostLeaders(boardId),
      changed: memo.changed,
      replayed: true,
      targetCardId: memo.targetCardId,
    };
  }
  prepareStart(
    boardId: string,
    actor: string,
    input: PresentationStart,
  ): PresentationPlan {
    const intent = this.intent(boardId, actor, 'presentation:start', input);
    if (intent.accepted) return this.replay(boardId, intent.accepted);
    const state = this.read(boardId);
    if (state.version !== input.expectedVersion)
      throw new Error('PRESENTATION_STALE');
    if (state.sessionId) throw new Error('PRESENTATION_ALREADY_ACTIVE');
    const plan = this.plan(boardId, {
      sessionId: randomUUID(),
      targetCardId: input.targetCardId.toLowerCase(),
      leaderLostDeadline: null,
      targetGeneration: 1,
      visitedRootCardIds: [input.targetCardId.toLowerCase()],
    });
    plan.targetCardId = plan.state.targetCardId;
    plan.memo = {
      ...intent,
      changed: true,
      targetCardId: plan.targetCardId,
      retainUntil: Math.max(this.now(), input.issuedAt) + COMMAND_WINDOW + 1,
    };
    return plan;
  }
  prepareStop(
    boardId: string,
    actor: string,
    input: PresentationStop,
  ): PresentationPlan {
    const intent = this.intent(boardId, actor, 'presentation:stop', input);
    if (intent.accepted) return this.replay(boardId, intent.accepted);
    const state = this.read(boardId);
    if (state.sessionId && state.sessionId !== input.sessionId.toLowerCase())
      throw new Error('PRESENTATION_STALE');
    if (
      state.sessionId &&
      state.targetGeneration !== input.expectedTargetGeneration
    )
      throw new Error('PRESENTATION_STALE');
    const plan: PresentationPlan = state.sessionId
      ? this.prepareSystemStop(boardId)!
      : {
          epoch: this.epoch,
          boardId,
          baseVersion: state.version,
          state,
          changed: false,
          replayed: false,
          targetCardId: null,
          lostLeaders: [],
        };
    plan.memo = {
      ...intent,
      changed: plan.changed,
      targetCardId: plan.targetCardId,
      retainUntil: Math.max(this.now(), input.issuedAt) + COMMAND_WINDOW + 1,
    };
    return plan;
  }
  prepareSwitch(
    boardId: string,
    actor: string,
    input: PresentationSwitch,
  ): PresentationPlan {
    const intent = this.intent(boardId, actor, 'presentation:switch', input);
    if (intent.accepted) return this.replay(boardId, intent.accepted);
    const state = this.assertActive(boardId, input);
    const targetCardId = input.targetCardId.toLowerCase();
    const changed = state.targetCardId !== targetCardId;
    if (changed && !Number.isSafeInteger(state.targetGeneration! + 1))
      throw new Error('COMMAND_CAPACITY');
    const plan: PresentationPlan = changed
      ? this.plan(boardId, {
          targetCardId,
          targetGeneration: state.targetGeneration! + 1,
          visitedRootCardIds: [
            ...new Set([...state.visitedRootCardIds, targetCardId]),
          ],
        })
      : {
          epoch: this.epoch,
          boardId,
          baseVersion: state.version,
          state,
          lostLeaders: this.lostLeaders(boardId),
          changed: false,
          replayed: false,
          targetCardId,
        };
    plan.targetCardId = targetCardId;
    plan.lostLeaders = this.lostLeaders(boardId);
    plan.memo = {
      ...intent,
      changed,
      targetCardId,
      retainUntil: Math.max(this.now(), input.issuedAt) + COMMAND_WINDOW + 1,
    };
    return plan;
  }
  private assertActive(
    boardId: string,
    input: { sessionId: string; expectedTargetGeneration?: number },
  ) {
    const state = this.read(boardId);
    if (
      !state.sessionId ||
      state.sessionId !== input.sessionId.toLowerCase() ||
      (input.expectedTargetGeneration !== undefined &&
        state.targetGeneration !== input.expectedTargetGeneration) ||
      (state.leaderLostDeadline !== null &&
        state.leaderLostDeadline <= this.now())
    )
      throw new Error('PRESENTATION_STALE');
    return state;
  }
  prepareSystemStop(boardId: string): PresentationPlan | null {
    return this.read(boardId).sessionId
      ? this.plan(boardId, {
          sessionId: null,
          targetCardId: null,
          leaderLostDeadline: null,
          targetGeneration: null,
          visitedRootCardIds: [],
        })
      : null;
  }
  prepareLeaderLoss(
    boardId: string,
    leaders: readonly LostPresentationLeader[],
  ): PresentationPlan | null {
    const state = this.read(boardId);
    if (!state.sessionId || state.leaderLostDeadline !== null) return null;
    const deadline = Math.min(
      Math.max(
        ...leaders.map((leader) => leader.lostAt ?? this.now()),
        this.now() - PRESENTATION_GRACE_MS,
      ) + PRESENTATION_GRACE_MS,
      ...leaders.map((leader) => leader.expiresAt),
    );
    if (deadline <= this.now()) return this.prepareSystemStop(boardId);
    const plan = this.plan(boardId, { leaderLostDeadline: deadline });
    plan.lostLeaders = leaders.map((leader) => ({ ...leader }));
    return plan;
  }
  prepareLeaderRestore(boardId: string): PresentationPlan | null {
    const state = this.read(boardId);
    if (!state.sessionId || state.leaderLostDeadline === null) return null;
    return state.leaderLostDeadline <= this.now()
      ? this.prepareSystemStop(boardId)
      : this.plan(boardId, { leaderLostDeadline: null });
  }
  prepareDeadline(
    boardId: string,
    sessionId: string,
    version: number,
  ): PresentationPlan | null {
    const state = this.read(boardId);
    return state.sessionId === sessionId &&
      state.version === version &&
      state.leaderLostDeadline !== null &&
      state.leaderLostDeadline <= this.now()
      ? this.prepareSystemStop(boardId)
      : null;
  }
  commit(plan: PresentationPlan): PresentationState {
    if (this.closed || plan.epoch !== this.epoch)
      throw new Error('PRESENTATION_STALE');
    if (plan.replayed) return this.read(plan.boardId);
    if (this.read(plan.boardId).version !== plan.baseVersion)
      throw new Error('PRESENTATION_STALE');
    if (plan.changed) {
      const previous = this.read(plan.boardId);
      this.states.set(plan.boardId, {
        ...plan.state,
        visitedRootCardIds: [...plan.state.visitedRootCardIds],
      });
      this.lost.set(
        plan.boardId,
        plan.lostLeaders.map((leader) => ({ ...leader })),
      );
      if (previous.sessionId !== plan.state.sessionId) {
        this.hands.delete(plan.boardId);
        if (plan.state.sessionId)
          this.hands.set(plan.boardId, {
            sessionId: plan.state.sessionId,
            version: 0,
            users: new Map(),
          });
      }
    }
    if (plan.memo) this.memos.set(plan.memo.key, plan.memo);
    return this.read(plan.boardId);
  }
  readHands(boardId: string, userId: string): PresentationHands {
    const state = this.hands.get(boardId);
    if (!state)
      return { sessionId: null, version: 0, entries: [], ownHand: null };
    const own = state.users.get(userId);
    return {
      sessionId: state.sessionId,
      version: state.version,
      entries: [...state.users]
        .filter(([, hand]) => hand.raised)
        .map(([userId, hand]) => ({
          userId,
          revision: hand.revision,
          raisedAt: hand.raisedAt,
        })),
      ownHand: {
        raised: own?.raised ?? false,
        revision: own?.revision ?? null,
      },
    };
  }
  private takeBucket(
    map: Map<string, { tokens: number; at: number }>,
    key: string,
    refill: number,
    burst: number,
  ) {
    const now = this.now();
    for (const [id, bucket] of map) if (now - bucket.at > 60000) map.delete(id);
    let bucket = map.get(key);
    if (!bucket) {
      if (map.size >= COMMAND_CAPACITY) throw new RateLimitError(1000);
      bucket = { tokens: burst, at: now };
      map.set(key, bucket);
    }
    bucket.tokens = Math.min(
      burst,
      bucket.tokens + Math.max(0, now - bucket.at) * refill,
    );
    bucket.at = now;
    if (bucket.tokens < 1)
      throw new RateLimitError(Math.ceil((1 - bucket.tokens) / refill));
    bucket.tokens--;
  }
  admitHand(
    boardId: string,
    actor: string,
    input: PresentationHandSet | PresentationHandLower,
    operation:
      | 'presentation:hand:set'
      | 'presentation:hand:lower' = 'presentation:hand:set',
  ) {
    if (this.intent(boardId, actor, operation, input).accepted) return;
    this.takeBucket(
      this.handRates,
      `${boardId}:${actor}:${operation}`,
      1 / 1000,
      2,
    );
  }
  prepareHand(
    boardId: string,
    actor: string,
    input: PresentationHandSet | PresentationHandLower,
    operation:
      | 'presentation:hand:set'
      | 'presentation:hand:lower' = 'presentation:hand:set',
  ): PresentationHandPlan {
    const lower = operation === 'presentation:hand:lower';
    const intent = this.intent(boardId, actor, operation, input);
    const userId = lower
      ? (input as PresentationHandLower).userId.toLowerCase()
      : actor;
    const state = this.hands.get(boardId);
    const previous = state?.users.get(userId);
    if (intent.accepted)
      return {
        boardId,
        sessionId: input.sessionId,
        userId,
        baseRevision: null,
        hand: { raised: false, revision: '', raisedAt: null },
        changed: intent.accepted.changed,
        replayed: true,
      };
    this.assertActive(boardId, input);
    const baseRevision = previous?.revision ?? null;
    if (input.expectedHandRevision !== baseRevision)
      throw new Error('PRESENTATION_HAND_STALE');
    const raised = lower ? false : (input as PresentationHandSet).raised;
    const changed = (previous?.raised ?? false) !== raised;
    return {
      boardId,
      sessionId: input.sessionId.toLowerCase(),
      userId,
      baseRevision,
      changed,
      replayed: false,
      hand: changed
        ? {
            raised,
            revision: randomUUID(),
            raisedAt: raised ? this.now() : null,
          }
        : (previous ?? { raised: false, revision: '', raisedAt: null }),
      memo: {
        ...intent,
        changed,
        targetCardId: null,
        retainUntil: Math.max(this.now(), input.issuedAt) + COMMAND_WINDOW + 1,
      },
    };
  }
  commitHand(plan: PresentationHandPlan): PresentationHandChange | null {
    if (this.closed) throw new Error('PRESENTATION_STALE');
    if (plan.replayed) return null;
    this.assertActive(plan.boardId, plan);
    const state = this.hands.get(plan.boardId)!;
    if ((state.users.get(plan.userId)?.revision ?? null) !== plan.baseRevision)
      throw new Error('PRESENTATION_HAND_STALE');
    let change: PresentationHandChange | null = null;
    if (plan.changed) {
      if (!Number.isSafeInteger(state.version + 1))
        throw new Error('COMMAND_CAPACITY');
      // Re-raise appends to FIFO, even when two accepts have the same millisecond.
      state.users.delete(plan.userId);
      state.users.set(plan.userId, { ...plan.hand });
      change = {
        sessionId: state.sessionId,
        version: ++state.version,
        userId: plan.userId,
        ...plan.hand,
      };
    }
    if (plan.memo) this.memos.set(plan.memo.key, plan.memo);
    return change;
  }
  removeHand(boardId: string, userId: string): PresentationHandChange | null {
    const state = this.hands.get(boardId),
      hand = state?.users.get(userId);
    if (!state || !hand) return null;
    state.users.delete(userId);
    if (!hand.raised) return null;
    return {
      sessionId: state.sessionId,
      version: ++state.version,
      userId,
      raised: false,
      revision: null,
      raisedAt: null,
    };
  }
  admitReaction(
    boardId: string,
    actor: string,
    input: PresentationReaction,
  ): () => void {
    // Accepted replay bypasses new-intent budgets but still reaches SQL/auth guards.
    if (this.intent(boardId, actor, 'presentation:reaction', input).accepted)
      return () => {};
    this.assertReactionFresh(input);
    this.assertActive(boardId, input);
    this.assertReactionCooldown(boardId, actor);
    if (this.pendingReactions.has(boardId)) throw new RateLimitError(500);
    this.takeBucket(this.reactionRooms, boardId, 2 / 1000, 3);
    this.pendingReactions.add(boardId);
    return () => this.pendingReactions.delete(boardId);
  }
  private assertReactionFresh(input: PresentationReaction) {
    const now = this.now();
    if (input.issuedAt < now - 5000) throw new Error('COMMAND_EXPIRED');
    if (input.issuedAt > now + 2000) throw new Error('COMMAND_CLOCK_SKEW');
  }
  private assertReactionCooldown(boardId: string, actor: string) {
    const now = this.now();
    for (const [key, until] of this.reactionCooldowns)
      if (until <= now) this.reactionCooldowns.delete(key);
    const until = this.reactionCooldowns.get(`${boardId}:${actor}`) ?? 0;
    if (until > now) throw new RateLimitError(until - now);
    if (this.reactionCooldowns.size >= COMMAND_CAPACITY)
      throw new RateLimitError(1000);
  }
  prepareReaction(
    boardId: string,
    actor: string,
    input: PresentationReaction,
  ): PresentationReactionPlan {
    const intent = this.intent(boardId, actor, 'presentation:reaction', input);
    if (intent.accepted) return { boardId, actor, replayed: true };
    this.assertActive(boardId, input);
    this.assertReactionFresh(input);
    this.assertReactionCooldown(boardId, actor);
    const createdAt = this.now();
    return {
      boardId,
      actor,
      replayed: false,
      signal: {
        sessionId: input.sessionId.toLowerCase(),
        targetGeneration: input.expectedTargetGeneration,
        eventId: randomUUID(),
        actorId: actor,
        emoji: input.emoji,
        createdAt,
        expiresAt: createdAt + PRESENTATION_REACTION_TTL_MS,
      },
      memo: {
        ...intent,
        changed: true,
        targetCardId: null,
        retainUntil: createdAt + 15000,
      },
    };
  }
  commitReaction(
    plan: PresentationReactionPlan,
  ): PresentationReactionSignal | null {
    if (this.closed) throw new Error('PRESENTATION_STALE');
    if (plan.replayed) return null;
    const signal = plan.signal!;
    this.assertActive(plan.boardId, {
      sessionId: signal.sessionId,
      expectedTargetGeneration: signal.targetGeneration,
    });
    if (signal.expiresAt <= this.now()) throw new Error('COMMAND_EXPIRED');
    this.reactionCooldowns.set(
      `${plan.boardId}:${plan.actor}`,
      this.now() + PRESENTATION_REACTION_COOLDOWN_MS,
    );
    this.memos.set(plan.memo!.key, plan.memo!);
    return { ...signal };
  }
  delete(boardId: string) {
    this.states.delete(boardId);
    this.lost.delete(boardId);
    this.hands.delete(boardId);
    this.reactionRooms.delete(boardId);
    this.pendingReactions.delete(boardId);
    for (const key of this.reactionCooldowns.keys())
      if (key.startsWith(`${boardId}:`)) this.reactionCooldowns.delete(key);
    for (const key of this.handRates.keys())
      if (key.startsWith(`${boardId}:`)) this.handRates.delete(key);
    for (const [key, memo] of this.memos)
      if (key.startsWith(`${boardId}:`)) this.memos.delete(memo.key);
  }
  destroy() {
    this.closed = true;
    this.states.clear();
    this.lost.clear();
    this.memos.clear();
    this.hands.clear();
    this.reactionCooldowns.clear();
    this.reactionRooms.clear();
    this.pendingReactions.clear();
    this.handRates.clear();
  }
}
