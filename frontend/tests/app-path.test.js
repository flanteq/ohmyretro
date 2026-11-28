import { afterEach, describe, expect, it, vi } from 'vitest';
import { appPath, logicalPath, readBasePath } from '../src/lib/app-path';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('runtime application paths', () => {
  it('defaults missing metadata to root without guessing the current location', () => {
    expect(readBasePath()).toBe('');
    expect(readBasePath({})).toBe('');
    expect(readBasePath({ querySelector: () => null })).toBe('');
  });

  it.each(['', '/retro', '/tools/retro'])(
    'reads the canonical HTML bootstrap %j before the first request',
    async (prefix) => {
      const querySelector = vi.fn(() => ({ getAttribute: () => prefix }));
      vi.stubGlobal('document', { querySelector });
      const runtime = await import('../src/lib/app-path');
      expect(runtime.basePath).toBe(prefix);
      expect(querySelector).toHaveBeenCalledWith(
        'meta[name="ohmyretro-base-path"]',
      );
      expect(runtime.appPath('/api/ui')).toBe(`${prefix}/api/ui`);
      expect(runtime.appPath('/')).toBe(`${prefix}/`);
      expect(runtime.appPath('/socket.io')).toBe(`${prefix}/socket.io`);
    },
  );

  it.each(['', '/retro', '/tools/retro'])(
    'maps only browser pathname boundaries for %j, preserving logical routes',
    (prefix) => {
      expect(appPath('/board/id?item=item', prefix)).toBe(
        `${prefix}/board/id?item=item`,
      );
      expect(logicalPath(`${prefix}/board/id`, prefix)).toBe('/board/id');
      expect(logicalPath(`${prefix}/`, prefix)).toBe('/');
      if (prefix) {
        expect(logicalPath(prefix, prefix)).toBe('/');
        expect(logicalPath(`${prefix}x/board/id`, prefix)).toBe(null);
        expect(logicalPath('/board/id', prefix)).toBe(null);
      }
    },
  );
});

describe('mounted API transport retains logical request classification', () => {
  it.each(['', '/retro', '/tools/retro'])(
    'prefixes initial bootstrap, session requests and Blob export once at %j',
    async (prefix) => {
      vi.stubGlobal('document', {
        createElement: () => ({}),
        querySelector: () => ({ getAttribute: () => prefix }),
      });
      const transport = await import('../src/lib/api');
      const hooks = {
        capture: () => ({ sessionId: 'current-sid' }),
        isCurrent: () => true,
        unauthorized: vi.fn(),
      };
      transport.setApiSessionHooks(hooks);
      const fetch = vi.fn().mockImplementation(async (path) =>
        path.endsWith('/export')
          ? new Response('%PDF', {
              headers: { 'Content-Type': 'application/pdf' },
            })
          : new Response('{}', {
              headers: { 'Content-Type': 'application/json' },
            }),
      );
      vi.stubGlobal('fetch', fetch);
      for (const path of [
        '/api/auth/me',
        '/api/ui',
        '/api/preferences',
        '/api/boards/my?page=1',
        '/api/users/avatar',
      ])
        await transport.api(path);
      const result = await transport.apiBlob('/api/boards/id/export', {
        type: 'application/pdf',
        maxBytes: 8,
        method: 'POST',
        body: { format: 'pdf' },
      });
      expect(await result.blob.text()).toBe('%PDF');
      expect(fetch.mock.calls.map(([path]) => path)).toEqual([
        `${prefix}/api/auth/me`,
        `${prefix}/api/ui`,
        `${prefix}/api/preferences`,
        `${prefix}/api/boards/my?page=1`,
        `${prefix}/api/users/avatar`,
        `${prefix}/api/boards/id/export`,
      ]);
      const headers = fetch.mock.calls.map(([, options]) => options.headers);
      expect(headers.slice(0, 2).map((value) => value['X-Session-Id'])).toEqual(
        [undefined, undefined],
      );
      for (const header of headers.slice(2))
        expect(header['X-Session-Id']).toBe('current-sid');
      for (const index of [2, 3, 5])
        expect(headers[index]['X-Client-Time-Zone']).toEqual(
          expect.any(String),
        );
      for (const index of [0, 1, 4])
        expect(headers[index]['X-Client-Time-Zone']).toBeUndefined();
      fetch.mockResolvedValue(new Response('{}', { status: 401 }));
      await expect(transport.api('/api/boards/my')).rejects.toMatchObject({
        status: 401,
      });
      expect(hooks.unauthorized).toHaveBeenCalledTimes(1);
      await expect(transport.api('/api/auth/ldap')).rejects.toMatchObject({
        status: 401,
      });
      expect(hooks.unauthorized).toHaveBeenCalledTimes(1);
      transport.setApiSessionHooks(undefined);
    },
  );
});
