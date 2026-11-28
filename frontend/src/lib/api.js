import {
  createBoardIntent,
  canAttemptBoardIntent,
  observeBoardServerTime,
  boardTime,
  BOARD_RETRY_WINDOW,
  commandIdentity,
  boardCommandFailure,
} from './board-command';
import { requestError, requestErrorCode } from './request-error';
import { clientTimeZoneHeaders } from './display-time';
import { appPath } from './app-path';
import { lifecycleGeneration } from './board-lifecycle';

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
function assertCurrent({ protectedRequest, captured, requestIsCurrent }) {
  if (requestIsCurrent && !requestIsCurrent()) throw cancelledRequest();
  if (protectedRequest && captured && !sessionHooks?.isCurrent(captured))
    throw cancelledRequest();
}
async function fetchResponse(
  path,
  { body, expectedSessionId, isCurrent: requestIsCurrent, ...options } = {},
) {
  const protectedRequest = protectedPath(path);
  const captured = sessionHooks?.capture();
  const context = { protectedRequest, captured, requestIsCurrent };
  if (protectedRequest && captured?.suspended) throw cancelledRequest();
  assertCurrent(context);
  let response;
  try {
    response = await fetch(appPath(path), {
      credentials: 'same-origin',
      ...options,
      ...(body !== undefined
        ? { body: body instanceof FormData ? body : JSON.stringify(body) }
        : {}),
      headers: {
        ...(/^\/api\/(?:preferences(?:[/?]|$)|boards\/my(?:[/?]|$)|boards\/[^/]+\/export(?:[/?]|$))/.test(
          path,
        )
          ? clientTimeZoneHeaders()
          : {}),
        ...(protectedRequest && (expectedSessionId || captured?.sessionId)
          ? { 'X-Session-Id': expectedSessionId || captured.sessionId }
          : {}),
        ...(body !== undefined && !(body instanceof FormData)
          ? { 'Content-Type': 'application/json' }
          : {}),
        ...options.headers,
      },
    });
  } catch {
    assertCurrent(context);
    throw new Error('NETWORK_ERROR');
  }
  return { response, ...context };
}
function finishResponse(context, payload) {
  const { response, protectedRequest, captured } = context;
  assertCurrent(context);
  observeTime(response, payload);
  if (!response.ok) {
    const error = requestError(payload, `HTTP_${response.status}`);
    error.status = response.status;
    error.outcome = payload;
    if (protectedRequest && response.status === 401)
      sessionHooks?.unauthorized(captured);
    if (
      protectedRequest &&
      response.status === 409 &&
      requestErrorCode(payload) === 'SESSION_CHANGED'
    )
      sessionHooks?.changed(captured);
    throw error;
  }
  return payload;
}
export async function api(path, options = {}) {
  const context = await fetchResponse(path, options);
  const payload = await context.response.json().catch(() => ({}));
  return finishResponse(context, payload);
}

// Binary responses use the same identity fence and error hooks as JSON calls.
// Read a bounded stream: Content-Length alone cannot constrain chunked responses.
export async function apiBlob(path, { type, maxBytes, ...options }) {
  let context;
  try {
    context = await fetchResponse(path, options);
  } catch (error) {
    if (options.signal?.aborted) throw cancelledRequest();
    throw error;
  }
  const { response } = context;
  const check = () => {
    assertCurrent(context);
    if (options.signal?.aborted) throw cancelledRequest();
  };
  try {
    check();
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      check();
      return finishResponse(context, payload);
    }
    if (
      response.headers
        .get('content-type')
        ?.split(';')[0]
        .trim()
        .toLowerCase() !== type ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1 ||
      !response.body?.getReader
    )
      throw requestError(null, 'EXPORT_UNAVAILABLE');
    if (Number(response.headers.get('content-length')) > maxBytes)
      throw requestError(null, 'EXPORT_TOO_LARGE');
  } catch (error) {
    await response.body?.cancel?.().catch(() => {});
    throw error;
  }
  const reader = response.body.getReader();
  const cancel = () => {
    reader.cancel().catch(() => {});
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  const chunks = [];
  let size = 0;
  try {
    check();
    while (true) {
      const { done, value } = await reader.read();
      check();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw requestError(null, 'EXPORT_TOO_LARGE');
      chunks.push(value);
    }
    if (!size) throw requestError(null, 'EXPORT_UNAVAILABLE');
    finishResponse(context);
    return {
      blob: new Blob(chunks, { type }),
      contentDisposition: response.headers.get('content-disposition') || '',
    };
  } catch (error) {
    cancel();
    check();
    if (error.code || error.cancelled) throw error;
    throw requestError(null, 'NETWORK_ERROR');
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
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
    validateReply,
    lifecycleGeneration,
    ...options
  },
) {
  const captured =
    intent ||
    createBoardIntent(actorId, boardId, operation, body, lifecycleGeneration);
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
        payload.commandId !== captured.commandId ||
        (validateReply && !validateReply(payload))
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
    const requestCurrent = () =>
      current() && (!options.isCurrent || options.isCurrent());
    const business = { ...(options.body || {}) };
    const generation = lifecycleGeneration(
      Object.hasOwn(business, 'expectedLifecycleGeneration')
        ? business.expectedLifecycleGeneration
        : options.lifecycleGeneration,
    );
    delete business.expectedLifecycleGeneration;
    const key = commandIdentity(
      [options.boardId ?? null, options.operation, path, generation ?? '0'],
      business,
    );
    const outcome = await boardApi(path, {
      ...options,
      actorId,
      ...pending.get(key),
      isCurrent: requestCurrent,
    });
    if (!requestCurrent())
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
