import { createHmac } from 'node:crypto';

export type CommandInput = {
  commandId: string;
  issuedAt: number;
  joinRequestId?: string;
};
export type CleanupRef = { cardId: string; editId: string; socketId: string };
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
export function commandFingerprint(operation: string, business: unknown) {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('AUTH_UNAUTHORIZED');
  return createHmac('sha256', secret)
    .update('ohmyretro-command-v1\0')
    .update(operation)
    .update('\0')
    .update(JSON.stringify(canonical(business)))
    .digest('hex');
}
export function businessInput(input: object) {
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
  ) as Record<string, unknown>;
}
const SAFE_CODES = new Set([
  'AUTH_UNAUTHORIZED',
  'AUTH_UNAVAILABLE',
  'SESSION_CHANGED',
  'RATE_LIMITED',
  'ACCESS_DENIED',
  'BOARD_NOT_FOUND',
  'BOARD_JOIN_FORBIDDEN',
  'BOARD_NOT_JOINED',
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
export function commandError(error: unknown, commandId?: string) {
  const failure = error as
    | { message?: unknown; commitUnknown?: unknown; retryAfterMs?: number }
    | null
    | undefined;
  const raw = typeof failure?.message === 'string' ? failure.message : '';
  const code = failure?.commitUnknown
    ? 'COMMIT_UNKNOWN'
    : SAFE_CODES.has(raw)
      ? raw
      : 'SERVER_ERROR';
  return {
    ok: false as const,
    status: failure?.commitUnknown ? 'unknown' : 'rejected',
    commandId,
    code,
    message: code,
    retryable: !!failure?.commitUnknown,
    serverTime: Date.now(),
    ...(typeof failure?.retryAfterMs === 'number'
      ? { retryAfterMs: failure.retryAfterMs }
      : {}),
  };
}
