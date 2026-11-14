import {
  createBoardIntent,
  canAttemptBoardIntent,
  observeBoardServerTime,
  boardTime,
  BOARD_RETRY_WINDOW,
  commandIdentity,
  boardCommandFailure,
} from './board-command';

let sessionHooks;
export function setApiSessionHooks(hooks) {
  sessionHooks = hooks;
}
export function cancelledRequest() {
  return Object.assign(new Error('COMMAND_CANCELLED'), { cancelled: true });
}
function protectedPath(path) {
  return !/^\/api\/(?:auth\/(?:me|guest|ldap|logout|google(?:\/callback)?|github(?:\/callback)?)|ui|health)(?:[/?]|$)/.test(
    path,
  );
}

function observeTime(response, payload) {
  const date = response.headers?.get?.('date');
  if (date) observeBoardServerTime(Date.parse(date));
  if (Number.isSafeInteger(payload?.serverTime))
    observeBoardServerTime(payload.serverTime);
}
export async function api(path, { body, ...options } = {}) {
  const protectedRequest = protectedPath(path);
  const captured = sessionHooks?.capture();
  if (protectedRequest && captured?.suspended) throw cancelledRequest();
  let response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      ...options,
      ...(body !== undefined
        ? { body: body instanceof FormData ? body : JSON.stringify(body) }
        : {}),
      headers: {
        ...(protectedRequest && captured?.sessionId
          ? { 'X-Session-Id': captured.sessionId }
          : {}),
        ...(body !== undefined && !(body instanceof FormData)
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...options.headers,
      },
    });
  } catch {
    if (protectedRequest && captured && !sessionHooks?.isCurrent(captured))
      throw cancelledRequest();
    throw new Error('NETWORK_ERROR');
  }
  const payload = await response.json().catch(() => ({}));
  if (protectedRequest && captured && !sessionHooks?.isCurrent(captured))
    throw cancelledRequest();
  observeTime(response, payload);
  if (!response.ok) {
    const error = new Error(
      typeof payload.message === 'string'
        ? payload.message
        : `HTTP_${response.status}`,
    );
    error.status = response.status;
    error.outcome = payload;
    if (protectedRequest && response.status === 401)
      sessionHooks?.unauthorized(captured);
    if (
      protectedRequest &&
      response.status === 409 &&
      (payload.code || payload.message) === 'SESSION_CHANGED'
    )
      sessionHooks?.changed(captured);
    throw error;
  }
  return payload;
}

// Opt-in for persistent board operations only. No auth/avatar/general GET retry.
export async function boardApi(
  path,
  {
    actorId,
    boardId = null,
    operation,
    body = {},
    intent,
    autoAttempts = 0,
    isCurrent = () => true,
    ...options
  },
) {
  const captured =
    intent || createBoardIntent(actorId, boardId, operation, body);
  let manualRemaining = intent && autoAttempts >= 2 ? 1 : 0;
  let outcome = boardCommandFailure(
    'COMMIT_UNKNOWN',
    'unknown',
    captured.commandId,
  );
  if (boardTime() - captured.issuedAt > BOARD_RETRY_WINDOW)
    return {
      ...boardCommandFailure('COMMAND_EXPIRED', 'rejected', captured.commandId),
      intent: captured,
      autoAttempts,
    };
  while (
    canAttemptBoardIntent(captured, autoAttempts) ||
    (manualRemaining > 0 &&
      boardTime() - captured.issuedAt <= BOARD_RETRY_WINDOW)
  ) {
    if (!isCurrent())
      return boardCommandFailure(
        'COMMAND_CANCELLED',
        'cancelled',
        captured.commandId,
      );
    if (autoAttempts < 2) autoAttempts++;
    else manualRemaining--;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const payload = await api(path, {
        ...options,
        signal: controller.signal,
        method: options.method || 'POST',
        body: {
          ...captured.payload,
          commandId: captured.commandId,
          issuedAt: captured.issuedAt,
        },
      });
      if (!isCurrent())
        return boardCommandFailure(
          'COMMAND_CANCELLED',
          'cancelled',
          captured.commandId,
        );
      outcome =
        payload.commandId !== captured.commandId
          ? boardCommandFailure(
              'PROTOCOL_MISMATCH',
              'unknown',
              captured.commandId,
            )
          : {
              ...payload,
              commandId: captured.commandId,
              ok: payload.ok !== false,
              status: payload.status || 'applied',
            };
    } catch (error) {
      if (!isCurrent())
        return boardCommandFailure(
          'COMMAND_CANCELLED',
          'cancelled',
          captured.commandId,
        );
      const received = error.outcome;
      if (received?.commandId && received.commandId !== captured.commandId)
        outcome = boardCommandFailure(
          'PROTOCOL_MISMATCH',
          'unknown',
          captured.commandId,
        );
      else if (
        received?.status === 'rejected' ||
        (error.status >= 400 &&
          error.status < 500 &&
          received?.status !== 'unknown')
      )
        outcome = {
          ...received,
          ok: false,
          status: 'rejected',
          code: received?.code || error.message,
          retryable: false,
        };
      else
        outcome = {
          ...boardCommandFailure(
            'COMMIT_UNKNOWN',
            'unknown',
            captured.commandId,
          ),
          ...received,
          ok: false,
          status: 'unknown',
        };
    } finally {
      clearTimeout(timeout);
    }
    if (outcome.status !== 'unknown') return outcome;
  }
  return { ...outcome, intent: captured, autoAttempts };
}

// This cache belongs to a mounted caller, not to a browser identity/session store.
export function createBoardApiScope(actorId, isCurrent) {
  const pending = new Map();
  let disposed = false;
  const current = () => !disposed && isCurrent();
  const mutate = async (path, options) => {
    const key = commandIdentity(
      [options.boardId ?? null, options.operation],
      options.body || {},
    );
    const outcome = await boardApi(path, {
      ...options,
      actorId,
      ...pending.get(key),
      isCurrent: current,
    });
    if (!current())
      return boardCommandFailure('COMMAND_CANCELLED', 'cancelled');
    if (outcome.status === 'unknown' || outcome.code === 'COMMAND_EXPIRED')
      pending.set(key, {
        intent: outcome.intent,
        autoAttempts: outcome.autoAttempts,
      });
    else pending.delete(key);
    return outcome;
  };
  mutate.dispose = () => {
    disposed = true;
    pending.clear();
  };
  return mutate;
}
