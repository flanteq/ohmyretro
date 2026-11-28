import { requestError } from './request-error';
import { lifecyclePayload } from './board-lifecycle';

let serverOffset = 0;
export function boardUuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
}
export const BOARD_RETRY_WINDOW = 10 * 60 * 1000;

export function observeBoardServerTime(value) {
  if (Number.isSafeInteger(value) && value > 0)
    serverOffset = value - Date.now();
}
export const boardTime = () => Math.round(Date.now() + serverOffset);
const copy = (value) => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
export function createBoardIntent(
  actorId,
  boardId,
  operation,
  payload = {},
  lifecycleGeneration,
) {
  const issuedAt = boardTime();
  return freeze({
    actorId,
    boardId,
    operation,
    payload: copy(lifecyclePayload(payload, lifecycleGeneration)),
    issuedAt,
    commandId: `${issuedAt}:${boardUuid()}`,
  });
}
export function canAttemptBoardIntent(intent, attempts) {
  const age = boardTime() - intent.issuedAt;
  return attempts < 2 && age <= BOARD_RETRY_WINDOW && age >= -2 * 60 * 1000;
}
export function boardCommandFailure(code, status = 'rejected', commandId) {
  return {
    ok: false,
    status,
    code,
    message: code,
    retryable: status === 'unknown',
    commandId,
  };
}
export const boardCommandApplied = (outcome) =>
  outcome?.ok === true && ['applied', 'noop'].includes(outcome.status);
export function boardCommandError(outcome) {
  return requestError(outcome);
}
export function commandIdentity(operation, payload) {
  const canonical = (value) => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, canonical(value[key])]),
      );
    return value;
  };
  return JSON.stringify([operation, canonical(payload)]);
}
