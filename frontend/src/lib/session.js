import { reactive } from 'vue';
import { api, setApiSessionHooks } from './api';
import { t } from './i18n';
import { requestErrorCode } from './request-error';
import {
  prepareDisplayTime,
  commitDisplayTime,
  refreshBusinessDay,
} from './display-time';

export const session = reactive({
  user: null,
  sessionId: null,
  generation: 0,
  suspended: false,
  config: null,
  ready: false,
});
export const toasts = reactive([]);
let pending;
let loggingOut;
let loadSequence = 0;
let navigating = false;
let refreshing;
const hintKey = 'retro-auth-refresh';
export function captureSession() {
  return {
    actorId: session.user?.id,
    sessionId: session.sessionId,
    generation: session.generation,
    suspended: session.suspended,
  };
}
function sameSession(captured) {
  return (
    captured?.actorId === session.user?.id &&
    captured?.sessionId === session.sessionId &&
    captured?.generation === session.generation
  );
}
export function isSessionCurrent(captured) {
  return !session.suspended && sameSession(captured);
}
function hint(sessionId) {
  try {
    localStorage.setItem(
      hintKey,
      JSON.stringify({ sessionId, nonce: Date.now() + Math.random() }),
    );
  } catch {
    // Cross-tab hints are optional; server checks and foreground refresh remain.
  }
}
function navigateSession(returnTo) {
  if (navigating) return;
  navigating = true;
  session.suspended = true;
  session.generation++;
  loadSequence++;
  const redirect = safeRedirect(
    returnTo ??
      (window.location.pathname === '/'
        ? new URLSearchParams(window.location.search).get('redirect')
        : window.location.pathname +
          window.location.search +
          window.location.hash),
  );
  window.location.assign(`/?redirect=${encodeURIComponent(redirect)}`);
}
export function endSession(event = {}, captured = captureSession()) {
  if (!sameSession(captured)) return;
  if (event.sessionId && event.sessionId !== captured.sessionId) return;
  navigateSession();
}
export function refreshSession(captured = captureSession()) {
  if (!isSessionCurrent(captured)) return;
  refreshBusinessDay();
  if (!refreshing)
    refreshing = loadSession(true)
      .catch(report)
      .finally(() => {
        refreshing = null;
      });
  return refreshing;
}
export function logout() {
  if (!loggingOut) {
    const captured = captureSession();
    loggingOut = api('/api/auth/logout', {
      method: 'POST',
      body: { expectedSessionId: captured.sessionId },
    })
      .then(() => {
        hint(captured.sessionId);
        if (sameSession(captured)) navigateSession();
      })
      .catch((error) => {
        loggingOut = null;
        report(error);
      });
  }
  return loggingOut;
}
export async function loadSession(force = false, acceptLogin = false) {
  if (force) pending = null;
  if (!pending) {
    const sequence = ++loadSequence;
    const generation = session.generation;
    const request = Promise.all([api('/api/auth/me'), api('/api/ui')])
      .then(([auth, config]) => {
        if (sequence !== loadSequence)
          return pending === request ? undefined : pending;
        if (generation !== session.generation) return;
        if (
          session.ready &&
          !acceptLogin &&
          (session.sessionId !== auth.sessionId ||
            session.user?.id !== auth.user?.sub)
        ) {
          navigateSession(
            auth.user?.sub && auth.user.sub !== session.user?.id
              ? '/myboards'
              : undefined,
          );
          return;
        }
        const displayTime = prepareDisplayTime(config);
        session.user = auth.user ? { ...auth.user, id: auth.user.sub } : null;
        if (session.ready && session.sessionId !== (auth.sessionId || null)) {
          session.generation++;
          hint(auth.sessionId || null);
        }
        session.sessionId = auth.sessionId || null;
        session.config = config;
        commitDisplayTime(displayTime);
        session.ready = true;
      })
      .catch((error) => {
        if (sequence === loadSequence) pending = null;
        throw error;
      });
    pending = request;
  }
  return pending;
}
setApiSessionHooks({
  capture: captureSession,
  isCurrent: isSessionCurrent,
  unauthorized: (captured) => endSession({}, captured),
  changed: refreshSession,
});
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === hintKey) refreshSession();
  });
  window.addEventListener('focus', () => refreshSession());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') refreshSession();
  });
}
export function notify(message, error = false) {
  const id = Date.now() + Math.random();
  toasts.push({ id, message, error });
  setTimeout(() => {
    const index = toasts.findIndex((item) => item.id === id);
    if (index >= 0) toasts.splice(index, 1);
  }, 6000);
}
export function report(error) {
  if (error?.cancelled || session.suspended) return;
  const code = requestErrorCode(error, 'UNKNOWN_ERROR');
  if (['COMMAND_CANCELLED', 'SESSION_CHANGED'].includes(code)) return;
  const translated = t(`errors.${code}`);
  notify(
    code === 'NETWORK_ERROR'
      ? t('app.networkError')
      : translated !== `errors.${code}`
        ? translated
        : t('app.unavailable'),
    true,
  );
}
export function safeRedirect(value) {
  return typeof value === 'string' &&
    /^\/(?:myboards|profile|my-action-items(?:\?item=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?|board\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\?item=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)$/i.test(
      value,
    )
    ? value
    : '/myboards';
}
