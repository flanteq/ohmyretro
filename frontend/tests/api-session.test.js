import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, setApiSessionHooks } from '../src/lib/api';
let generation, hooks;
const response = (status, payload) => ({
  ok: status < 400,
  status,
  headers: { get: () => null },
  json: async () => payload,
});
beforeEach(() => {
  generation = 0;
  hooks = {
    capture: () => ({ sessionId: 'sid', generation }),
    isCurrent: (c) => c.generation === generation,
    unauthorized: vi.fn(),
    changed: vi.fn(),
  };
  setApiSessionHooks(hooks);
});
afterEach(() => {
  setApiSessionHooks(undefined);
  vi.unstubAllGlobals();
});
describe('HTTP session boundary', () => {
  it('uses the structured code and preserves error metadata without retrying', async () => {
    const outcome = {
      code: 'VALIDATION_ERROR',
      message: 'unsafe server detail',
      correlationId: 'separate-from-command',
      retryAfterMs: 2000,
      retryable: false,
      commandId: 'original-command',
      details: {
        issues: [{ field: 'text', code: 'TEXT_TOO_LONG', max: 8000 }],
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(400, outcome)));
    await expect(
      api('/api/boards', { method: 'POST', body: {} }),
    ).rejects.toMatchObject({
      ...outcome,
      message: 'VALIDATION_ERROR',
      status: 400,
      outcome,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(hooks.unauthorized).not.toHaveBeenCalled();
  });
  it('sends expected sid on protected calls, leaving bootstrap/login public', async () => {
    const fetch = vi.fn().mockResolvedValue(response(200, {}));
    vi.stubGlobal('fetch', fetch);
    await api('/api/users/avatar', { method: 'DELETE' });
    expect(fetch.mock.calls[0][1].headers['X-Session-Id']).toBe('sid');
    await api('/api/auth/me');
    await api('/api/auth/ldap', {
      method: 'POST',
      body: { username: 'a', password: 'b' },
    });
    expect(fetch.mock.calls[1][1].headers['X-Session-Id']).toBeUndefined();
    expect(fetch.mock.calls[2][1].headers['X-Session-Id']).toBeUndefined();
  });
  it.each([200, 401])(
    'ignores stale %s after session generation changes',
    async (status) => {
      let finish;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
      );
      const result = api('/api/boards/my');
      generation++;
      finish(response(status, { message: 'AUTH_UNAUTHORIZED' }));
      await expect(result).rejects.toMatchObject({ cancelled: true });
      expect(hooks.unauthorized).not.toHaveBeenCalled();
    },
  );
  it('distinguishes protected401, login401, session409 and rate429', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(response(401, { message: 'AUTH_UNAUTHORIZED' })),
    );
    await expect(api('/api/boards/my')).rejects.toMatchObject({ status: 401 });
    expect(hooks.unauthorized).toHaveBeenCalledTimes(1);
    await expect(
      api('/api/auth/ldap', { method: 'POST', body: {} }),
    ).rejects.toMatchObject({ status: 401 });
    expect(hooks.unauthorized).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValue(
      response(409, { code: 'SESSION_CHANGED', message: 'SESSION_CHANGED' }),
    );
    await expect(api('/api/boards/my')).rejects.toMatchObject({ status: 409 });
    expect(hooks.changed).toHaveBeenCalledTimes(1);
    fetch.mockResolvedValue(
      response(429, {
        code: 'RATE_LIMITED',
        message: 'RATE_LIMITED',
        retryAfterMs: 1000,
      }),
    );
    await expect(api('/api/boards/my')).rejects.toMatchObject({
      status: 429,
      outcome: { retryAfterMs: 1000 },
    });
    expect(hooks.unauthorized).toHaveBeenCalledTimes(1);
  });
});
