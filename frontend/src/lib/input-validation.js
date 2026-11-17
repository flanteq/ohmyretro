import { requestError } from './request-error';

export const INPUT_LIMITS = Object.freeze({
  guestName: 80,
  ldapUsername: 100,
  ldapPasswordBytes: 4096,
  boardName: 150,
  columnName: 100,
  cardText: 8000,
  commentText: 4000,
  boardPasswordBytes: 72,
  timerMinutes: 240,
  likes: 1000,
});
const encoder = new TextEncoder();
export const utf8Bytes = (value) => encoder.encode(value).byteLength;
export const isIntegerInRange = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

function invalid(field, issue, code = 'VALIDATION_ERROR', max) {
  return requestError({
    ok: false,
    status: 'rejected',
    code,
    message: code,
    retryable: false,
    details: {
      issues: [{ field, code: issue, ...(max !== undefined ? { max } : {}) }],
    },
  });
}

// Names count after trim; card/comment text count before trim. Never truncate.
export function validateText(
  value,
  {
    field,
    max,
    name = false,
    emptyCode = 'VALIDATION_ERROR',
    longCode = 'VALIDATION_ERROR',
  },
) {
  if (typeof value !== 'string') return invalid(field, 'INVALID_TYPE');
  if (value.includes('\0')) return invalid(field, 'INVALID_VALUE');
  if ((name ? value.trim() : value).length > max)
    return invalid(field, 'TEXT_TOO_LONG', longCode, max);
  if (!value.trim()) return invalid(field, 'REQUIRED', emptyCode);
  return null;
}

export function validateBoardPassword(value) {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return invalid('password', 'INVALID_TYPE');
  if (!value.trim() || value.includes('\0'))
    return invalid('password', 'INVALID_VALUE');
  return utf8Bytes(value) > INPUT_LIMITS.boardPasswordBytes
    ? invalid(
        'password',
        'TEXT_TOO_LONG',
        'BOARD_PASSWORD_TOO_LONG',
        INPUT_LIMITS.boardPasswordBytes,
      )
    : null;
}

export function validateLdapPassword(value) {
  if (typeof value !== 'string') return invalid('password', 'INVALID_TYPE');
  if (value.includes('\0')) return invalid('password', 'INVALID_VALUE');
  if (!value.length) return invalid('password', 'REQUIRED');
  return utf8Bytes(value) > INPUT_LIMITS.ldapPasswordBytes
    ? invalid(
        'password',
        'TEXT_TOO_LONG',
        'VALIDATION_ERROR',
        INPUT_LIMITS.ldapPasswordBytes,
      )
    : null;
}
