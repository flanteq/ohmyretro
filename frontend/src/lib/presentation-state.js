export const REACTION_KEYS = [
  'like',
  'dislike',
  'heart',
  'angry',
  'celebrate',
  'clap',
  'think',
];
export const isPresentationId = (value) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const emptyPresentationHands = (sessionId = null) => ({
  sessionId,
  version: 0,
  entries: [],
  ownHand: sessionId ? { raised: false, revision: null } : null,
});
export function validPresentationHands(value, presentation) {
  if (
    !value ||
    value.sessionId !== presentation.sessionId ||
    !Number.isSafeInteger(value.version) ||
    value.version < 0 ||
    !Array.isArray(value.entries) ||
    value.entries.length > 10000
  )
    return false;
  if (!presentation.sessionId)
    return (
      value.version === 0 && !value.entries.length && value.ownHand === null
    );
  return (
    value.ownHand &&
    typeof value.ownHand.raised === 'boolean' &&
    (value.ownHand.revision === null ||
      isPresentationId(value.ownHand.revision)) &&
    (!value.ownHand.raised || isPresentationId(value.ownHand.revision)) &&
    new Set(value.entries.map((entry) => entry.userId)).size ===
      value.entries.length &&
    value.entries.every(
      (entry) =>
        isPresentationId(entry.userId) &&
        isPresentationId(entry.revision) &&
        positive(entry.raisedAt),
    )
  );
}
export function validHandDelta(value) {
  return Boolean(
    value &&
    isPresentationId(value.sessionId) &&
    positive(value.version) &&
    isPresentationId(value.userId) &&
    isPresentationId(value.revision) &&
    typeof value.raised === 'boolean' &&
    (value.raised ? positive(value.raisedAt) : value.raisedAt === null),
  );
}
export function applyHandDelta(state, delta, actorId) {
  if (delta.sessionId !== state.presentation.sessionId) return 'ignored';
  const hands = state.presentationHands;
  if (delta.version <= hands.version) return 'ignored';
  if (delta.version !== hands.version + 1) return 'gap';
  const entries = hands.entries.filter(
    (entry) => entry.userId !== delta.userId,
  );
  if (delta.raised)
    entries.push({
      userId: delta.userId,
      revision: delta.revision,
      raisedAt: delta.raisedAt,
    });
  state.presentationHands = {
    sessionId: delta.sessionId,
    version: delta.version,
    entries,
    ownHand:
      delta.userId === actorId
        ? { raised: delta.raised, revision: delta.revision }
        : hands.ownHand,
  };
  return 'applied';
}
export function validReaction(value, presentation, now, anonymous = false) {
  return Boolean(
    value &&
    presentation.sessionId &&
    value.sessionId === presentation.sessionId &&
    value.targetGeneration === presentation.targetGeneration &&
    isPresentationId(value.eventId) &&
    (anonymous
      ? !Object.hasOwn(value, 'actorId')
      : isPresentationId(value.actorId)) &&
    REACTION_KEYS.includes(value.emoji) &&
    positive(value.createdAt) &&
    positive(value.expiresAt) &&
    value.expiresAt > now &&
    value.createdAt <= now + 2000 &&
    value.expiresAt > value.createdAt &&
    value.expiresAt - value.createdAt <= 3000,
  );
}
