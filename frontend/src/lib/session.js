import { reactive } from 'vue';
import { api } from './api';
import { t } from './i18n';

export const session = reactive({ user: null, config: null, ready: false });
export const toasts = reactive([]);
let pending;
let loggingOut;
export function logout() {
  if (!loggingOut)
    loggingOut = api('/api/auth/logout', { method: 'POST' })
      .then(() => window.location.assign('/'))
      .catch((error) => {
        loggingOut = null;
        report(error);
      });
  return loggingOut;
}
export async function loadSession(force = false) {
  if (force) pending = null;
  if (!pending)
    pending = Promise.all([api('/api/auth/me'), api('/api/ui')])
      .then(([auth, config]) => {
        session.user = auth.user ? { ...auth.user, id: auth.user.sub } : null;
        session.config = config;
        session.ready = true;
      })
      .catch((error) => {
        pending = null;
        throw error;
      });
  return pending;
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
  const code = error?.message || error;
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
  if (
    typeof value !== 'string' ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    /[\\\u0000-\u0020]/.test(value)
  )
    return '/myboards';
  if (value.split(/[?#]/, 1)[0] === '/') return '/myboards';
  return value;
}
