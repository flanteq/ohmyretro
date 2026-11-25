import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ api: vi.fn(), hooks: vi.fn() }));
vi.mock('../src/lib/api', () => ({ api: h.api, setApiSessionHooks: h.hooks }));
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
let auth, assign;
beforeEach(async () => {
  vi.resetModules();
  h.api.mockReset();
  h.hooks.mockClear();
  assign = vi.fn();
  vi.stubGlobal('window', {
    location: {
      pathname: '/board/11111111-1111-1111-1111-111111111111',
      search: '',
      hash: '',
      assign,
    },
    addEventListener: vi.fn(),
  });
  vi.stubGlobal('document', {
    createElement: () => ({}),
    addEventListener: vi.fn(),
    visibilityState: 'visible',
  });
  vi.stubGlobal('localStorage', { setItem: vi.fn() });
  auth = await import('../src/lib/session');
});
afterEach(() => vi.unstubAllGlobals());
const principal = (sessionId = 'one', sub = 'actor') => ({
  user: { sub, name: 'A', type: 'guest' },
  sessionId,
});
async function bootstrap() {
  h.api.mockImplementation((path) =>
    Promise.resolve(path.endsWith('/me') ? principal() : { providers: {} }),
  );
  await auth.loadSession();
}
describe('session lifecycle', () => {
  it('waits for UI timezone before publishing the first session', async () => {
    const ui = deferred();
    h.api.mockImplementation((path) =>
      path.endsWith('/me') ? Promise.resolve(principal()) : ui.promise,
    );
    const pending = auth.loadSession();
    const clock = await import('../src/lib/display-time');
    expect(auth.session.ready).toBe(false);
    expect(clock.displayTimeZone.value).toBeNull();
    expect(
      clock.formatInstant('2026-11-19T00:30:00Z', 'en', {
        dateStyle: 'medium',
      }),
    ).toBe('');
    ui.resolve({
      displayTimeZone: 'America/Los_Angeles',
      serverTime: Date.parse('2026-11-19T00:30:00Z'),
    });
    await pending;
    expect(auth.session.ready).toBe(true);
    expect(clock.displayTimeZone.value).toBe('America/Los_Angeles');
    expect(clock.businessToday.value).toBe('2026-11-18');
  });
  it('cannot publish a stale UI timezone or clock after a newer forced load', async () => {
    const old = deferred();
    h.api
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValueOnce({
        displayTimeZone: 'Pacific/Kiritimati',
        serverTime: Date.parse('2026-11-20T00:00:00Z'),
      })
      .mockResolvedValueOnce(principal())
      .mockResolvedValueOnce({
        displayTimeZone: 'America/Los_Angeles',
        serverTime: Date.parse('2026-11-19T00:30:00Z'),
      });
    const first = auth.loadSession(),
      second = auth.loadSession(true);
    await second;
    old.resolve(principal());
    await first;
    const clock = await import('../src/lib/display-time');
    expect(auth.session.config.displayTimeZone).toBe('America/Los_Angeles');
    expect(clock.displayTimeZone.value).toBe('America/Los_Angeles');
    expect(clock.businessToday.value).toBe('2026-11-18');
  });
  it('keeps the last working timezone when UI refresh fails validation', async () => {
    h.api.mockImplementation((path) =>
      Promise.resolve(
        path.endsWith('/me')
          ? principal()
          : {
              displayTimeZone: 'Europe/Moscow',
              serverTime: Date.parse('2026-11-19T00:30:00Z'),
            },
      ),
    );
    await auth.loadSession();
    h.api.mockImplementation((path) =>
      Promise.resolve(
        path.endsWith('/me')
          ? principal()
          : { displayTimeZone: 'Invalid/Zone' },
      ),
    );
    await expect(auth.loadSession(true)).rejects.toThrow();
    const clock = await import('../src/lib/display-time');
    expect(clock.displayTimeZone.value).toBe('Europe/Moscow');
    expect(auth.session.config.displayTimeZone).toBe('Europe/Moscow');
    expect(auth.session.ready).toBe(true);
  });
  it('keeps the latest forced me result when older requests finish later', async () => {
    const first = deferred(),
      second = deferred();
    h.api
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({})
      .mockImplementationOnce(() => second.promise)
      .mockResolvedValueOnce({});
    const a = auth.loadSession(),
      b = auth.loadSession(true);
    second.resolve(principal('new'));
    await b;
    first.resolve(principal('old'));
    await a;
    expect(auth.session.sessionId).toBe('new');
    expect(auth.session.user.id).toBe('actor');
    expect(assign).not.toHaveBeenCalled();
  });
  it('never POSTs from terminal events and ignores a foreign session event', async () => {
    await bootstrap();
    h.api.mockClear();
    auth.endSession({ sessionId: 'foreign' });
    expect(assign).not.toHaveBeenCalled();
    auth.endSession({ sessionId: 'one', reason: 'expired' });
    expect(h.api).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledTimes(1);
    expect(auth.session.suspended).toBe(true);
  });
  it('sends expected sid for explicit logout and keeps failed revoke visible as failure', async () => {
    await bootstrap();
    h.api.mockRejectedValueOnce(new Error('NETWORK_ERROR'));
    await auth.logout();
    expect(h.api).toHaveBeenLastCalledWith('/api/auth/logout', {
      method: 'POST',
      body: { expectedSessionId: 'one' },
    });
    expect(assign).not.toHaveBeenCalled();
    expect(auth.session.suspended).toBe(false);
  });
  it('keeps the current editor scope live while durable logout is unresolved or fails', async () => {
    await bootstrap();
    const captured = auth.captureSession();
    const revoke = deferred();
    h.api.mockImplementationOnce(() => revoke.promise);
    const pendingLogout = auth.logout();
    expect(auth.isSessionCurrent(captured)).toBe(true);
    expect(assign).not.toHaveBeenCalled();
    revoke.reject(new Error('HTTP_503'));
    await pendingLogout;
    expect(auth.isSessionCurrent(captured)).toBe(true);
    expect(assign).not.toHaveBeenCalled();
  });
  it('invalidates same-user replacement session before accepting old callbacks', async () => {
    await bootstrap();
    const old = auth.captureSession();
    h.api.mockImplementation((path) =>
      Promise.resolve(path.endsWith('/me') ? principal('two') : {}),
    );
    await auth.loadSession(true);
    expect(auth.isSessionCurrent(old)).toBe(false);
    expect(assign).toHaveBeenCalledTimes(1);
    // The old mounted identity is retained only until navigation/unmount.
    expect(auth.session.sessionId).toBe('one');
    expect(assign).toHaveBeenCalledWith(
      '/?redirect=%2Fboard%2F11111111-1111-1111-1111-111111111111',
    );
  });
  it('does not turn unavailable me into logout', async () => {
    await bootstrap();
    h.api.mockRejectedValueOnce(new Error('HTTP_503'));
    await expect(auth.loadSession(true)).rejects.toThrow('HTTP_503');
    expect(auth.session.suspended).toBe(false);
    expect(assign).not.toHaveBeenCalled();
  });
  it('settles an in-flight me after terminal navigation without resurrecting the session', async () => {
    await bootstrap();
    const waiting = deferred();
    h.api
      .mockImplementationOnce(() => waiting.promise)
      .mockResolvedValueOnce({});
    const refresh = auth.loadSession(true);
    auth.endSession({ sessionId: 'one' });
    waiting.resolve(principal());
    await expect(refresh).resolves.toBeUndefined();
    expect(auth.session.suspended).toBe(true);
  });
  it('remounts an anonymous cross-tab login at My Boards instead of its stale board redirect', async () => {
    window.location.pathname = '/';
    window.location.search =
      '?redirect=/board/11111111-1111-1111-1111-111111111111';
    h.api.mockImplementation((path) =>
      Promise.resolve(
        path.endsWith('/me') ? { user: null, sessionId: null } : {},
      ),
    );
    await auth.loadSession();
    h.api.mockImplementation((path) =>
      Promise.resolve(path.endsWith('/me') ? principal() : {}),
    );
    await auth.loadSession(true);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith('/?redirect=%2Fmyboards');
    expect(auth.session.user).toBeNull();
  });
  it('keeps the existing board return path when refreshed auth becomes anonymous', async () => {
    await bootstrap();
    h.api.mockImplementation((path) =>
      Promise.resolve(
        path.endsWith('/me') ? { user: null, sessionId: null } : {},
      ),
    );
    await auth.loadSession(true);
    expect(assign).toHaveBeenCalledWith(
      '/?redirect=%2Fboard%2F11111111-1111-1111-1111-111111111111',
    );
  });
  it('remounts a passive board tab at My Boards when another identity replaces its cookie', async () => {
    await bootstrap();
    const old = auth.captureSession();
    h.api.mockClear();
    h.api.mockImplementation((path) =>
      Promise.resolve(path.endsWith('/me') ? principal('two', 'actor-b') : {}),
    );
    await auth.loadSession(true);
    expect(assign).toHaveBeenCalledWith('/?redirect=%2Fmyboards');
    expect(auth.isSessionCurrent(old)).toBe(false);
    expect(auth.session.user.id).toBe('actor');
    expect(
      h.api.mock.calls.every(([path]) =>
        ['/api/auth/me', '/api/ui'].includes(path),
      ),
    ).toBe(true);
  });
  it('accepts the initiating tab explicit login without redirecting or suspending it', async () => {
    h.api.mockImplementation((path) =>
      Promise.resolve(
        path.endsWith('/me') ? { user: null, sessionId: null } : {},
      ),
    );
    await auth.loadSession();
    h.api.mockImplementation((path) =>
      Promise.resolve(path.endsWith('/me') ? principal('two', 'actor-b') : {}),
    );
    await auth.loadSession(true, true);
    expect(assign).not.toHaveBeenCalled();
    expect(auth.session.suspended).toBe(false);
    expect(auth.session.user.id).toBe('actor-b');
    expect(auth.session.sessionId).toBe('two');
  });
  it.each([
    'https://example.test',
    '//example.test',
    '/\\example',
    '/%2f%2fevil',
    '/board/not-a-uuid',
    '/unknown',
    '/myboards?x=1',
  ])('rejects unsafe or unapproved redirect %s', (value) => {
    expect(auth.safeRedirect(value)).toBe('/myboards');
  });
  it('preserves the approved profile return path', () => {
    expect(auth.safeRedirect('/profile')).toBe('/profile');
  });
  it('preserves only the allowlisted item deep links', () => {
    const id = '11111111-1111-1111-1111-111111111111';
    for (const path of [
      `/my-action-items?item=${id}`,
      `/board/${id}?item=${id}`,
      '/my-action-items',
    ])
      expect(auth.safeRedirect(path)).toBe(path);
    for (const path of [
      '/my-action-items?item=bad',
      `/my-action-items?item=${id}&redirect=//evil`,
      '/my-action-items?redirect=/profile',
      '/my-action-items#foreign',
    ])
      expect(auth.safeRedirect(path)).toBe('/myboards');
  });
});
