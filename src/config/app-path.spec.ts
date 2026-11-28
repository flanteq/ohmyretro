import {
  normalizeBasePath,
  appPath,
  logicalPath,
} from '../../scripts/app-path.cjs';
import { validateConfig } from '../../scripts/app-config.cjs';
import { testConfig } from '../../test/config-fixture';
import { renderShell } from '../frontend/shell';
import { avatarVersionUrl } from '../auth/avatar.util';
import { testSettings } from '../../test/auth-fixture';
import { stub } from '../../test/test-types';
import { OAuthGuard } from '../auth/oauth.guard';
import { AuthContextMiddleware } from '../auth/auth.middleware';
import { NotFoundException } from '@nestjs/common';

describe('Installation basePath configuration and projections', () => {
  it.each(['', '/retro', '/tools/retro'])(
    'refuses non-origin-form targets before authentication even without the application guard under %p',
    async (basePath) => {
      const authenticate = jest.fn().mockResolvedValue(null);
      const take = jest.fn();
      const middleware = new AuthContextMiddleware(
        stub({ authenticate }),
        testSettings({ app: { basePath } }),
        stub({ take }),
      );
      for (const originalUrl of [
        `http://localhost:3000${basePath}/API/auth/guest`,
        `https://foreign.invalid${basePath}/api/auth/guest`,
        `//localhost:3000${basePath}/api/auth/guest`,
      ]) {
        const next = jest.fn();
        await middleware.use(
          stub({
            originalUrl,
            method: 'POST',
            headers: { origin: 'http://localhost:3000' },
          }),
          stub({}),
          next,
        );
        expect(next).toHaveBeenCalledWith(expect.any(NotFoundException));
      }
      expect(authenticate).not.toHaveBeenCalled();
      expect(take).not.toHaveBeenCalled();
      const next = jest.fn();
      const req = stub<import('express').Request>({
        originalUrl: `${basePath}/API/AUTH/GUEST?KeepCase=AaB`,
        method: 'POST',
        headers: { origin: 'http://localhost:3000' },
        socket: { remoteAddress: '127.0.0.1' },
      });
      const original = req.originalUrl;
      await middleware.use(req, stub({}), next);
      expect(next).toHaveBeenCalledWith();
      expect(req.originalUrl).toBe(original);
      expect(take).toHaveBeenCalledWith('guest', '127.0.0.1');
    },
  );
  it.each(['', '/google', '/tools/retro'])(
    'consumes a denied uppercase OAuth callback using the route provider under %p',
    async (basePath) => {
      const config = testConfig({ app: { basePath } });
      const enabled = validateConfig({
        ...config,
        auth: {
          ...config.auth,
          google: {
            enabled: true,
            clientId: 'synthetic',
            clientSecret: 'synthetic',
            callbackUrl: `http://localhost:3000${basePath}/api/auth/google/callback`,
          },
        },
      });
      const consume = jest.fn().mockResolvedValue(false);
      const guard = new OAuthGuard(stub({ consume }), enabled);
      const redirect = jest.fn();
      const req = {
        originalUrl: `${basePath}/API/AUTH/GOOGLE/CALLBACK`,
        query: { error: 'denied', state: 'synthetic-proof' },
      };
      expect(
        await guard.canActivate(
          stub({
            switchToHttp: () => ({
              getRequest: () => req,
              getResponse: () => ({ redirect }),
            }),
          }),
        ),
      ).toBe(false);
      expect(consume).toHaveBeenCalledWith(req, 'synthetic-proof');
      expect(redirect).toHaveBeenCalledWith(
        `${basePath}/?authError=AUTH_OAUTH_FAILED`,
      );
    },
  );
  it.each([
    [undefined, ''],
    ['', ''],
    ['/', ''],
    ['/retro', '/retro'],
    ['/retro/', '/retro'],
    ['/tools/retro/', '/tools/retro'],
  ])('normalizes %p to %p', (input, expected) => {
    expect(normalizeBasePath(input)).toBe(expected);
    expect(testConfig({ app: { basePath: input } }).app.basePath).toBe(
      expected,
    );
  });
  it.each([
    null,
    false,
    12,
    {},
    '//',
    'retro',
    '/retro//',
    '/foo.bar',
    '/.',
    '/..',
    '/a/../b',
    '/a//b',
    '/a%2fb',
    '/a%252fb',
    '/a\\b',
    '/a?x',
    '/a#x',
    '/a b',
    '/а',
    'https://example.invalid/retro',
    `/${'a'.repeat(65)}`,
    `/${'a/'.repeat(256)}a`,
  ])('rejects unsafe config %p safely', (basePath) => {
    expect(() => testConfig({ app: { basePath: basePath as string } })).toThrow(
      'CONFIG_INVALID app.basePath',
    );
  });
  it('keeps root callback compatibility and validates enabled mounted callbacks only', () => {
    const config = testConfig();
    const google = {
      enabled: true,
      clientId: 'synthetic',
      clientSecret: 'synthetic',
      callbackUrl: 'http://localhost:3000/custom-callback',
    };
    expect(
      validateConfig({ ...config, auth: { ...config.auth, google } }).auth
        .google.callbackUrl,
    ).toBe(google.callbackUrl);
    const mounted = {
      ...config,
      app: { ...config.app, basePath: '/retro' },
      auth: { ...config.auth, google },
    };
    expect(() => validateConfig(mounted)).toThrow(
      'CONFIG_INVALID auth.google.callbackUrl',
    );
    mounted.auth.google.callbackUrl =
      'http://localhost:3000/retro/api/auth/google/callback';
    expect(validateConfig(mounted).auth.google.callbackUrl).toBe(
      mounted.auth.google.callbackUrl,
    );
    mounted.auth.google.enabled = false;
    mounted.auth.google.callbackUrl = google.callbackUrl + '?unused=true';
    expect(validateConfig(mounted).auth.google.enabled).toBe(false);
  });
  it('strips only an exact prefix boundary and preserves query-independent classification', () => {
    expect(logicalPath('/retro', '/retro/api/auth/me?ignored=/api')).toBe(
      '/api/auth/me',
    );
    expect(logicalPath('/retro', '/retro')).toBe('/');
    for (const path of ['/retrox/api', '/api', '/retro%2fapi', '//retro/api'])
      expect(logicalPath('/retro', path)).toBeNull();
    for (const basePath of ['', '/retro', '/tools/retro'])
      for (const target of [
        'http://localhost:3000/API/auth/guest',
        'https://host.invalid/api/auth/guest',
        '//host.invalid/API/auth/guest',
        'api/auth/guest',
        '*',
      ])
        expect(logicalPath(basePath, target)).toBeNull();
    expect(appPath('/tools/retro', '/api/ui')).toBe('/tools/retro/api/ui');
  });
  it('renders the same safe shell projection for single and nested prefixes without changing root bytes', () => {
    const html =
      '<head><base id="ohmyretro-base" href="/" /><meta name="ohmyretro-base-path" content="" /><script src="./assets/main.js"></script></head>';
    expect(renderShell(html, '')).toBe(html);
    for (const base of ['/retro', '/tools/retro']) {
      const rendered = renderShell(html, base);
      expect(rendered).toContain(`href="${base}/"`);
      expect(rendered).toContain(`content="${base}"`);
      expect(rendered).toContain('src="./assets/main.js"');
    }
    expect(() => renderShell('<head></head>', '/retro')).toThrow(
      'SPA_SHELL_INVALID',
    );
    expect(avatarVersionUrl('id', 'version', '/tools/retro')).toBe(
      '/tools/retro/avatars/id/version.png?t=version',
    );
    expect(avatarVersionUrl('id', null, '/retro')).toBeNull();
  });
  it('preserves cookie policy and rejects an unmounted Engine.IO target', () => {
    const settings = testSettings({ app: { basePath: '/retro' } });
    expect(settings.cookie().path).toBe('/');
    expect(
      settings.engineAllowed(
        stub({
          url: '/socket.io/?transport=polling',
          headers: { origin: 'http://localhost:3000' },
        }),
      ),
    ).toBe(false);
    expect(
      settings.engineAllowed(
        stub({
          url: '/retro/socket.io/?transport=polling',
          headers: { origin: 'http://localhost:3000' },
        }),
      ),
    ).toBe(true);
    expect(
      settings.engineAllowed(
        stub({
          url: '/retro/socket.io/../?transport=polling',
          headers: { origin: 'http://localhost:3000' },
        }),
      ),
    ).toBe(false);
  });
});
