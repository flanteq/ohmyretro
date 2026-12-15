import { InputError } from '../common/runtime-validation';
import { AI_ERROR_STATUS, AiSummaryError } from '../ai-summary/errors';
import { ANALYTICS_HTTP_STATUS } from '../ai-analytics/http-errors';
import { randomUUID } from 'node:crypto';
import { parseLifecycleGeneration } from './trash/board-lifecycle';
import { createHmac } from 'node:crypto';

export type CommandInput = {
  commandId: string;
  issuedAt: number;
  joinRequestId?: string;
  expectedLifecycleGeneration?: string;
};
export type CleanupRef = { cardId: string; editId: string; socketId: string };
export class BoardCapacityError extends Error {
  constructor(readonly capacityScope: 'per-board' | 'concurrent-boards') {
    super('BOARD_CAPACITY');
  }
}
export const COMMAND_RETENTION = 24 * 60 * 60 * 1000;
export const COMMAND_WINDOW = 10 * 60 * 1000;
export const COMMAND_CAPACITY = 10000;
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMMAND_ID =
  /^(\d{13}):[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validateCommand(input: CommandInput) {
  if (
    !input ||
    !Number.isSafeInteger(input.issuedAt) ||
    typeof input.commandId !== 'string' ||
    input.commandId.length > 64 ||
    !COMMAND_ID.test(input.commandId) ||
    Number(input.commandId.split(':')[0]) !== input.issuedAt
  )
    throw new Error('PROTOCOL_MISMATCH');
  parseLifecycleGeneration(input.expectedLifecycleGeneration);
}
export function validateUnseen(input: CommandInput, now = Date.now()) {
  if (input.issuedAt < now - COMMAND_WINDOW) throw new Error('COMMAND_EXPIRED');
  if (input.issuedAt > now + 120000) throw new Error('COMMAND_CLOCK_SKEW');
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return (value as unknown[]).map(canonical);
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .filter((key) => object[key] !== undefined)
        .map((key) => [key, canonical(object[key])]),
    );
  }
  return value;
}
export function commandFingerprint(
  operation: string,
  business: unknown,
  secret: string,
) {
  if (!secret) throw new Error('AUTH_UNAUTHORIZED');
  return createHmac('sha256', secret)
    .update('ohmyretro-command-v1\0')
    .update(operation)
    .update('\0')
    .update(JSON.stringify(canonical(business)))
    .digest('hex');
}
const rawBusinessInputs = new WeakMap<object, Record<string, unknown>>();
export function canonicalBoardInput(input: unknown) {
  if (!input || typeof input !== 'object') return input;
  const source = input as Record<string, unknown>;
  const boardId =
    typeof source.boardId === 'string'
      ? source.boardId.toLowerCase()
      : source.boardId;
  const admissionId =
    typeof source.admissionId === 'string'
      ? source.admissionId.toLowerCase()
      : source.admissionId;
  if (boardId === source.boardId && admissionId === source.admissionId)
    return input;
  const canonicalInput = {
    ...source,
    boardId,
    ...(admissionId === undefined ? {} : { admissionId }),
  };
  rawBusinessInputs.set(canonicalInput, businessInput(source));
  return canonicalInput;
}
export function businessInput(input: object): Record<string, unknown> {
  const raw = rawBusinessInputs.get(input);
  if (raw) return raw;
  const transport = new Set([
    'commandId',
    'issuedAt',
    'joinRequestId',
    'subscriptionId',
    'epoch',
    'requestId',
  ]);
  return Object.fromEntries(
    Object.entries(input).filter(([key]) => !transport.has(key)),
  );
}
const SAFE_CODES = new Set([
  'TIMER_ALREADY_EXPIRED',
  'BOARD_CUE_STALE',
  'BOARD_LIFECYCLE_STALE',
  'BOARD_TRASH_FORBIDDEN',
  'BOARD_TRASH_NOT_FOUND',
  'BOARD_NOT_TRASHED',
  'BOARD_TRASH_EXPIRED',
  'BOARD_TRASH_CONFIRMATION_REQUIRED',
  'PREFERENCES_VERSION_CONFLICT',
  'BOARD_VISIBILITY_LOCKED',
  'PRESENTATION_FORBIDDEN',
  'PRESENTATION_ALREADY_ACTIVE',
  'PRESENTATION_STALE',
  'PRESENTATION_TARGET_INVALID',
  'PRESENTATION_TARGET_LOCKED',
  'PRESENTATION_HAND_FORBIDDEN',
  'PRESENTATION_HAND_STALE',
  'SERIES_GUEST_FORBIDDEN',
  'SERIES_NOT_FOUND',
  'SERIES_CONTINUE_FORBIDDEN',
  'SERIES_PARENT_NOT_CLOSED',
  'SERIES_CONTINUATION_STALE',
  'SERIES_CONTINUATION_CONFLICT',
  'ACTION_ITEM_NOT_FOUND',
  'ACTION_ITEM_VERSION_CONFLICT',
  'ACTION_ITEM_CREATE_FORBIDDEN',
  'ACTION_ITEM_UPDATE_FORBIDDEN',
  'ACTION_ITEM_STATUS_FORBIDDEN',
  'ACTION_ITEMS_GUEST_FORBIDDEN',
  'ACTION_ITEM_ASSIGNEE_INVALID',
  'ACTION_ITEM_LIMIT',
  'BOARD_DELETE_CONFIRMATION_REQUIRED',
  'BOARD_DELETE_CONFIRMATION_CHANGED',
  'EXPORT_FORBIDDEN',
  'EXPORT_NOT_CLOSED',
  'EXPORT_STATE_CHANGED',
  'EXPORT_TOO_LARGE',
  'EXPORT_BUSY',
  'EXPORT_TIMEOUT',
  'EXPORT_UNAVAILABLE',
  'VALIDATION_ERROR',
  'COMMENT_TEXT_TOO_LONG',
  'LIKES_INVALID_LIMIT',
  'BOARD_PASSWORD_TOO_LONG',
  'USERNAME_EMPTY',
  'AUTH_IDENTITY_INVALID',
  'ORIGIN_FORBIDDEN',
  'GUESTS_FORBIDDEN',
  'AVATAR_NO_FILE',
  'AVATAR_TOO_LARGE',
  'AVATAR_INVALID_IMAGE',
  'AVATAR_DIMENSIONS',
  'AVATAR_UPLOAD_ABORTED',
  'AUTH_UNAUTHORIZED',
  'AUTH_UNAVAILABLE',
  'SESSION_CHANGED',
  'RATE_LIMITED',
  'ACCESS_DENIED',
  'BOARD_NOT_FOUND',
  'BOARD_JOIN_FORBIDDEN',
  'BOARD_NOT_JOINED',
  'BOARD_CONNECTION_REPLACED',
  'BOARD_CONNECTION_EXPIRED',
  'BOARD_CAPACITY',
  'BOARD_INVALID_PASSWORD',
  'BOARD_EMPTY_NAME',
  'BOARD_TOO_LESS_COLUMNS',
  'BOARD_NOT_ALL_COLUMN_NAMES',
  'BOARD_INVALID_COLUMN_COLOR',
  'BOARD_DELETE_FORBIDDEN',
  'BOARD_CLOSE_FORBIDDEN',
  'BOARD_REOPEN_FORBIDDEN',
  'BOARD_MANAGE_FORBIDDEN',
  'BOARD_INVALID_TYPE',
  'ROLE_OWNER_IMMUTABLE',
  'ROLE_SET_MODERATOR_DENIED',
  'ACTION_NOT_ALLOWED_IN_PHASE',
  'CARD_NOT_FOUND',
  'CARD_EMPTY_TEXT',
  'CARD_TEXT_TOO_LONG',
  'CARD_EDIT_LOCKED',
  'CARD_EDIT_EXPIRED',
  'CARD_EDIT_ALREADY_ACTIVE',
  'CARD_CREATE_FORBIDDEN',
  'CARD_EDIT_FORBIDDEN',
  'CARD_DELETE_FORBIDDEN',
  'CARD_MOVE_FORBIDDEN',
  'ACTION_ITEM_DELETE_FORBIDDEN',
  'CARD_LIKE_FORBIDDEN',
  'COMMENT_NOT_FOUND',
  'COMMENT_EMPTY_TEXT',
  'COMMENT_CHILD_CARD',
  'COMMENT_CREATE_FORBIDDEN',
  'COMMENT_DELETE_FORBIDDEN',
  'LIKE_CHILD_CARD',
  'LIKE_LIMIT_REACHED',
  'PHASE_BOARD_CLOSED',
  'PHASE_INVALID_TRANSITION',
  'PHASE_INVALID_TARGET',
  'TIMER_INVALID_DURATION',
  'PROTOCOL_MISMATCH',
  'COMMAND_EXPIRED',
  'COMMAND_CLOCK_SKEW',
  'COMMAND_ID_REUSED',
  'COMMAND_CAPACITY',
  'COMMAND_BUSY',
  'COMMIT_UNKNOWN',
  'SERVER_ERROR',
]);
export function isPublicErrorCode(code: string) {
  return (
    SAFE_CODES.has(code) ||
    Object.hasOwn(AI_ERROR_STATUS, code) ||
    Object.hasOwn(ANALYTICS_HTTP_STATUS, code)
  );
}
export function commandError(error: unknown, commandId?: string) {
  const failure = error as
    | { message?: unknown; commitUnknown?: unknown; retryAfterMs?: number }
    | null
    | undefined;
  const raw = typeof failure?.message === 'string' ? failure.message : '';
  const code = failure?.commitUnknown
    ? 'COMMIT_UNKNOWN'
    : isPublicErrorCode(raw)
      ? raw
      : 'SERVER_ERROR';
  const correlationId = randomUUID();
  if (code === 'SERVER_ERROR') {
    const sqlstate = (error as { code?: unknown } | null)?.code;
    console.error('[api]', {
      correlationId,
      code,
      errorClass:
        error instanceof TypeError
          ? 'TypeError'
          : error instanceof Error
            ? 'Error'
            : 'Unknown',
      ...(typeof sqlstate === 'string' && /^[0-9A-Z]{5}$/.test(sqlstate)
        ? { sqlstate }
        : {}),
    });
  }
  return {
    ok: false as const,
    correlationId,
    ...(error instanceof InputError || error instanceof AiSummaryError
      ? { details: error.details }
      : {}),
    status: failure?.commitUnknown ? 'unknown' : 'rejected',
    commandId:
      typeof commandId === 'string' && COMMAND_ID.test(commandId)
        ? commandId
        : undefined,
    code,
    message: code,
    retryable: !!failure?.commitUnknown,
    serverTime: Date.now(),
    ...(code === 'BOARD_CAPACITY' && error instanceof BoardCapacityError
      ? { capacityScope: error.capacityScope }
      : {}),
    ...(typeof failure?.retryAfterMs === 'number'
      ? { retryAfterMs: failure.retryAfterMs }
      : {}),
  };
}

export function errorStatus(code: string): number {
  if (code === 'BOARD_CUE_STALE') return 409;
  if (code === 'BOARD_LIFECYCLE_STALE' || code === 'BOARD_NOT_TRASHED')
    return 409;
  if (code === 'BOARD_TRASH_FORBIDDEN') return 403;
  if (code === 'BOARD_TRASH_NOT_FOUND') return 404;
  if (code === 'BOARD_TRASH_EXPIRED') return 410;
  if (code === 'BOARD_TRASH_CONFIRMATION_REQUIRED') return 400;
  if (Object.hasOwn(AI_ERROR_STATUS, code)) return AI_ERROR_STATUS[code];
  if (Object.hasOwn(ANALYTICS_HTTP_STATUS, code))
    return ANALYTICS_HTTP_STATUS[code];
  if (code === 'PREFERENCES_VERSION_CONFLICT') return 409;
  if (code === 'ACTION_ITEM_NOT_FOUND') return 404;
  if (
    [
      'BOARD_VISIBILITY_LOCKED',
      'SERIES_PARENT_NOT_CLOSED',
      'SERIES_CONTINUATION_STALE',
      'SERIES_CONTINUATION_CONFLICT',
      'ACTION_ITEM_VERSION_CONFLICT',
      'ACTION_ITEM_LIMIT',
      'BOARD_DELETE_CONFIRMATION_REQUIRED',
      'BOARD_DELETE_CONFIRMATION_CHANGED',
      'PRESENTATION_TARGET_LOCKED',
    ].includes(code)
  )
    return 409;
  if (code === 'SERVER_ERROR') return 500;
  if (
    [
      'AUTH_UNAVAILABLE',
      'COMMIT_UNKNOWN',
      'EXPORT_TIMEOUT',
      'EXPORT_UNAVAILABLE',
    ].includes(code)
  )
    return 503;
  if (
    [
      'RATE_LIMITED',
      'COMMAND_CAPACITY',
      'BOARD_CAPACITY',
      'EXPORT_BUSY',
    ].includes(code)
  )
    return 429;
  if (['AUTH_UNAUTHORIZED', 'AUTH_IDENTITY_INVALID'].includes(code)) return 401;
  if (
    [
      'BOARD_NOT_FOUND',
      'CARD_NOT_FOUND',
      'COMMENT_NOT_FOUND',
      'SERIES_NOT_FOUND',
    ].includes(code)
  )
    return 404;
  if (['AVATAR_TOO_LARGE', 'EXPORT_TOO_LARGE'].includes(code)) return 413;
  if (
    code.endsWith('_FORBIDDEN') ||
    [
      'ACCESS_DENIED',
      'BOARD_INVALID_PASSWORD',
      'ROLE_OWNER_IMMUTABLE',
      'ROLE_SET_MODERATOR_DENIED',
      'GUESTS_FORBIDDEN',
    ].includes(code)
  )
    return 403;
  if (
    [
      'SESSION_CHANGED',
      'EXPORT_NOT_CLOSED',
      'EXPORT_STATE_CHANGED',
      'BOARD_NOT_JOINED',
      'BOARD_CONNECTION_REPLACED',
      'BOARD_CONNECTION_EXPIRED',
      'ACTION_NOT_ALLOWED_IN_PHASE',
      'CARD_EDIT_LOCKED',
      'CARD_EDIT_EXPIRED',
      'CARD_EDIT_ALREADY_ACTIVE',
      'COMMENT_CHILD_CARD',
      'LIKE_CHILD_CARD',
      'LIKE_LIMIT_REACHED',
      'PHASE_BOARD_CLOSED',
      'PHASE_INVALID_TRANSITION',
      'PHASE_INVALID_TARGET',
      'COMMAND_EXPIRED',
      'COMMAND_ID_REUSED',
      'COMMAND_BUSY',
    ].includes(code)
  )
    return 409;
  return 400;
}
