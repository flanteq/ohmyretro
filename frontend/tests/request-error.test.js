import { expect, it } from 'vitest';
import { requestError, requestErrorCode } from '../src/lib/request-error';

it('prefers code over legacy message and keeps receipt/diagnostic metadata', () => {
  const outcome = {
    code: 'VALIDATION_ERROR',
    message: 'unsafe internal message',
    status: 'rejected',
    commandId: 'command',
    requestId: 'request',
    correlationId: 'server-correlation',
    retryAfterMs: 1000,
    retryable: false,
    serverTime: 123,
    details: { issues: [{ field: 'minutes', code: 'OUT_OF_RANGE' }] },
    stream: { revision: 4 },
  };
  expect(requestError(outcome)).toMatchObject({
    ...outcome,
    message: 'VALIDATION_ERROR',
    outcome,
  });
});
it('supports old machine messages and uses a safe fallback for arbitrary data', () => {
  expect(requestErrorCode(new Error('CARD_NOT_FOUND'))).toBe('CARD_NOT_FOUND');
  expect(requestErrorCode({ message: ['invalid text'] }, 'HTTP_400')).toBe(
    'HTTP_400',
  );
  expect(requestErrorCode({ message: 'SELECT secret FROM users' })).toBe(
    'NETWORK_ERROR',
  );
  expect(
    requestError({ status: 'cancelled', code: 'COMMAND_CANCELLED' }),
  ).toMatchObject({
    cancelled: true,
  });
});

it('preserves only recognized admission capacity scopes', () => {
  for (const capacityScope of ['per-board', 'concurrent-boards'])
    expect(
      requestError({ code: 'BOARD_CAPACITY', capacityScope }).capacityScope,
    ).toBe(capacityScope);
  for (const capacityScope of [undefined, null, 'unsafe', { board: 'private' }])
    expect(
      requestError({ code: 'BOARD_CAPACITY', capacityScope }),
    ).not.toHaveProperty('capacityScope');
});
