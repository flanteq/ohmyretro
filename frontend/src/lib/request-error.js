const machineCode = (value) =>
  typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value);

export function requestErrorCode(error, fallback = 'NETWORK_ERROR') {
  for (const value of [
    error?.code,
    error?.outcome?.code,
    error?.message,
    error,
  ])
    if (machineCode(value)) return value;
  return fallback;
}

// Keep transport metadata attached; only a locally translated code is displayed.
export function requestError(outcome, fallback = 'NETWORK_ERROR') {
  const code = requestErrorCode(outcome, fallback);
  const error = Object.assign(new Error(code), { code, outcome });
  for (const key of [
    'status',
    'details',
    'retryAfterMs',
    'correlationId',
    'commandId',
    'requestId',
    'joinRequestId',
    'boardId',
    'subscriptionId',
    'epoch',
    'revision',
    'retryable',
    'serverTime',
    'stream',
    'needsSync',
  ])
    if (outcome?.[key] !== undefined) error[key] = outcome[key];
  if (['per-board', 'concurrent-boards'].includes(outcome?.capacityScope))
    error.capacityScope = outcome.capacityScope;
  if (outcome?.status === 'cancelled') error.cancelled = true;
  return error;
}
