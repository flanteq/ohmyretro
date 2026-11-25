import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  apiBlob,
  setApiSessionHooks,
  createBoardApiScope,
} from '../src/lib/api';
let generation, hooks;
const response = (status, payload) => ({
  ok: status < 400,
  status,
  headers: { get: () => null },
  json: async () => payload,
});

describe('binary HTTP session boundary', () => {
  it.each([401, 409])(
    'drops an obsolete bootstrap %s before auth hooks while the published generation is unchanged',
    async (status) => {
      let finish,
        current = true;
      vi.stubGlobal(
        'fetch',
        vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
      );
      const pending = api('/api/preferences', {
        expectedSessionId: 'staged-a',
        isCurrent: () => current,
      });
      expect(fetch.mock.calls[0][1]).not.toHaveProperty('isCurrent');
      current = false;
      finish(
        response(status, {
          code: status === 401 ? 'AUTH_UNAUTHORIZED' : 'SESSION_CHANGED',
        }),
      );
      await expect(pending).rejects.toMatchObject({ cancelled: true });
      expect(hooks.unauthorized).not.toHaveBeenCalled();
      expect(hooks.changed).not.toHaveBeenCalled();
    },
  );
  it.each([401, 409])(
    'retains auth hooks for a current staged bootstrap %s',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            response(status, {
              code: status === 401 ? 'AUTH_UNAUTHORIZED' : 'SESSION_CHANGED',
            }),
          ),
      );
      await expect(
        api('/api/preferences', {
          expectedSessionId: 'staged-a',
          isCurrent: () => true,
        }),
      ).rejects.toMatchObject({ status });
      expect(hooks.unauthorized).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
      expect(hooks.changed).toHaveBeenCalledTimes(status === 409 ? 1 : 0);
    },
  );
  it('fences staged preference bootstrap with the checked me sid without exposing an internal fetch option', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, {})));
    await api('/api/preferences', { expectedSessionId: 'checked-me-sid' });
    expect(fetch.mock.calls[0][1].headers['X-Session-Id']).toBe(
      'checked-me-sid',
    );
    expect(fetch.mock.calls[0][1]).not.toHaveProperty('expectedSessionId');
  });
  it('sends device time zone only for preferences, MyBoards and export requests', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, {})));
    for (const url of [
      '/api/preferences',
      '/api/boards/my?page=1',
      '/api/boards/board/export/status',
      '/api/boards/board/snapshot',
      '/api/action-items/my',
    ])
      await api(url);
    const headers = fetch.mock.calls.map(
      ([, options]) => options.headers['X-Client-Time-Zone'],
    );
    expect(
      headers
        .slice(0, 3)
        .every((value) => typeof value === 'string' && value.length <= 100),
    ).toBe(true);
    expect(headers.slice(3)).toEqual([undefined, undefined]);
  });
  const path = '/api/boards/board/export';
  const options = () => ({
    method: 'POST',
    body: { format: 'pdf', includeAuthors: false, locale: 'en' },
    type: 'application/pdf',
    maxBytes: 8,
  });
  const binary = (chunks, headers = {}) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
          controller.close();
        },
      }),
      { headers: { 'content-type': 'application/pdf', ...headers } },
    );
  it('posts with the existing session header and preserves attachment metadata', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        binary([[37, 80, 68, 70]], {
          'content-disposition': "attachment; filename*=UTF-8''report.pdf",
        }),
      ),
    );
    const result = await apiBlob(path, options());
    expect(await result.blob.text()).toBe('%PDF');
    expect(result.contentDisposition).toContain('report.pdf');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Session-Id': 'sid', 'Content-Type': 'application/json' },
      body: JSON.stringify(options().body),
    });
  });
  it.each([401, 409, 429])(
    'preserves structured %s errors without repeating generation',
    async (status) => {
      const code =
        status === 401
          ? 'AUTH_UNAUTHORIZED'
          : status === 409
            ? 'EXPORT_STATE_CHANGED'
            : 'EXPORT_BUSY';
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          response(status, {
            code,
            message: 'unsafe details',
            correlationId: 'safe-id',
            retryAfterMs: 1000,
          }),
        ),
      );
      await expect(apiBlob(path, options())).rejects.toMatchObject({
        code,
        status,
        correlationId: 'safe-id',
        retryAfterMs: 1000,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(hooks.unauthorized).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
      expect(hooks.changed).not.toHaveBeenCalled();
    },
  );
  it('uses the existing SESSION_CHANGED refresh hook', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(response(409, { code: 'SESSION_CHANGED' })),
    );
    await expect(apiBlob(path, options())).rejects.toMatchObject({
      code: 'SESSION_CHANGED',
    });
    expect(hooks.changed).toHaveBeenCalledTimes(1);
  });
  it('never accepts an HTML error page as a downloadable PDF', async () => {
    const cancel = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(new ReadableStream({ cancel }), {
          headers: { 'content-type': 'text/html' },
        }),
      ),
    );
    await expect(apiBlob(path, options())).rejects.toMatchObject({
      code: 'EXPORT_UNAVAILABLE',
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it.each([{}, { 'content-length': '4' }])(
    'bounds streaming bytes even with missing or inaccurate length %j',
    async (headers) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          binary(
            [
              [1, 2, 3, 4],
              [5, 6, 7, 8, 9],
            ],
            headers,
          ),
        ),
      );
      await expect(apiBlob(path, options())).rejects.toMatchObject({
        code: 'EXPORT_TOO_LARGE',
      });
    },
  );
  it('rejects an excessive advertised length before reading any bytes', async () => {
    const cancel = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(new ReadableStream({ cancel }), {
          headers: { 'content-type': 'application/pdf', 'content-length': '9' },
        }),
      ),
    );
    await expect(apiBlob(path, options())).rejects.toMatchObject({
      code: 'EXPORT_TOO_LARGE',
    });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('ignores old-session bytes after the response body completes', async () => {
    let stream;
    const cancel = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              stream = controller;
            },
            cancel,
          }),
          { headers: { 'content-type': 'application/pdf' } },
        ),
      ),
    );
    const result = apiBlob(path, options());
    await Promise.resolve();
    generation++;
    stream.enqueue(new Uint8Array([1]));
    await expect(result).rejects.toMatchObject({ cancelled: true });
    expect(hooks.unauthorized).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('aborts an in-progress body without returning a partial file', async () => {
    const cancel = vi.fn();
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(new ReadableStream({ cancel }), {
          headers: { 'content-type': 'application/pdf' },
        }),
      ),
    );
    const result = apiBlob(path, { ...options(), signal: controller.signal });
    await Promise.resolve();
    await Promise.resolve();
    controller.abort();
    await expect(result).rejects.toMatchObject({ cancelled: true });
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it('does not request or expose downloads from a suspended session', async () => {
    hooks.capture = () => ({ suspended: true, sessionId: 'sid', generation });
    vi.stubGlobal('fetch', vi.fn());
    await expect(apiBlob(path, options())).rejects.toMatchObject({
      cancelled: true,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('isolates unknown status receipts by URL item and retries their original envelope', async () => {
  const bodies = [];
  let attemptsA = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path, options) => {
      const body = JSON.parse(options.body);
      bodies.push({ path, body });
      if (path.endsWith('/a/status') && attemptsA++ < 2)
        throw new Error('lost response');
      return response(200, {
        ok: true,
        status: 'applied',
        commandId: body.commandId,
      });
    }),
  );
  const scope = createBoardApiScope('actor', () => true);
  const options = {
    boardId: 'board',
    operation: 'action-item:status:set',
    body: { expectedVersion: '1', status: 'done' },
  };
  expect(
    (await scope('/api/boards/board/action-items/a/status', options)).status,
  ).toBe('unknown');
  expect(
    (await scope('/api/boards/board/action-items/b/status', options)).status,
  ).toBe('applied');
  expect(
    (await scope('/api/boards/board/action-items/a/status', options)).status,
  ).toBe('applied');
  expect(bodies[0].body.commandId).toBe(bodies[1].body.commandId);
  expect(bodies[3].body.commandId).toBe(bodies[0].body.commandId);
  expect(bodies[2].body.commandId).not.toBe(bodies[0].body.commandId);
  expect(bodies[3].body.issuedAt).toBe(bodies[0].body.issuedAt);
  expect(bodies[0].body).not.toHaveProperty('actionItemId');
  scope.dispose();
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
