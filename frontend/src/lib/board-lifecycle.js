// A missing capability belongs to older servers. Never invent generation zero:
// their strict input validators do not accept expectedLifecycleGeneration.
export function lifecycleGeneration(value) {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,18})$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    throw new Error('PROTOCOL_MISMATCH');
  return value;
}
export function boardGeneration(value) {
  const direct = lifecycleGeneration(value?.lifecycleGeneration);
  const nested = lifecycleGeneration(value?.board?.lifecycleGeneration);
  if (direct !== undefined && nested !== undefined && direct !== nested)
    throw new Error('PROTOCOL_MISMATCH');
  return direct ?? nested;
}
export function expectedLifecycle(generation) {
  const value = lifecycleGeneration(generation);
  return value === undefined ? {} : { expectedLifecycleGeneration: value };
}
// Own undefined marks a captured legacy body in memory; JSON omits the field.
export const capturedLifecycle = (generation) => ({
  expectedLifecycleGeneration: lifecycleGeneration(generation),
});
export function lifecyclePayload(payload, generation) {
  // An already captured body, including an old body without the capability,
  // must be kept by its caller. This helper is for NEW intents only.
  if (Object.hasOwn(payload, 'expectedLifecycleGeneration')) {
    lifecycleGeneration(payload.expectedLifecycleGeneration);
    return { ...payload };
  }
  return { ...payload, ...expectedLifecycle(generation) };
}
export const sameLifecycle = (left, right) =>
  left === right ||
  ((left === undefined || left === '0') &&
    (right === undefined || right === '0'));
export const staleLifecycle = () =>
  Object.assign(new Error('BOARD_LIFECYCLE_STALE'), {
    code: 'BOARD_LIFECYCLE_STALE',
    status: 409,
  });
export function assertLifecycle(generation, value) {
  const next = boardGeneration(value);
  if (generation !== undefined && next === undefined)
    throw new Error('PROTOCOL_MISMATCH');
  if (!sameLifecycle(generation, next)) throw staleLifecycle();
  return next;
}
// Mounted-resource fence, deliberately not shared across boards or actors.
export function createBoardLifecycle() {
  let generation,
    known = false,
    epoch = 0;
  return {
    get generation() {
      return generation;
    },
    get epoch() {
      return epoch;
    },
    current(ticket) {
      return ticket === epoch;
    },
    observe(value) {
      const next = boardGeneration(value);
      if (known && generation !== undefined && next === undefined)
        throw new Error('PROTOCOL_MISMATCH');
      if (
        known &&
        generation !== undefined &&
        next !== undefined &&
        BigInt(next) < BigInt(generation)
      )
        throw staleLifecycle();
      const changed = known && !sameLifecycle(generation, next);
      known = true;
      generation = next;
      if (changed) epoch++;
      return changed;
    },
  };
}
