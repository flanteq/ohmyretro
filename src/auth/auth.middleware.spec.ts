import type { Request, Response } from 'express';
import { AuthContextMiddleware } from './auth.middleware';
import type { RateLimiter } from './rate-limiter';
import type { SecuritySettings } from './security.settings';
import type { SessionService } from './session.service';

describe('HTTP route policy', () => {
  it.each(['', '/retro'])(
    'shares route policy at mount %s',
    async (basePath) => {
      const take = jest.fn<void, [bucket: string, key: string]>();
      const setHeader = jest.fn<void, [name: string, value: string]>();
      const authenticate = jest.fn().mockResolvedValue({
        user: { sub: 'synthetic-user' },
        session: { id: 'synthetic-session' },
      });
      const middleware = new AuthContextMiddleware(
        { authenticate } as unknown as SessionService,
        {
          config: { app: { basePath } },
          allowed: () => true,
          ip: () => '192.0.2.1',
        } as unknown as SecuritySettings,
        { take } as unknown as RateLimiter,
      );

      async function policy(target: string, method: 'GET' | 'POST') {
        take.mockClear();
        setHeader.mockClear();
        const request = {
          originalUrl: `${basePath}${target}`,
          method,
          headers: { 'x-session-id': 'synthetic-session' },
        } as unknown as Request;
        const next = jest.fn();
        await middleware.use(
          request,
          { setHeader } as unknown as Response,
          next,
        );
        expect(next.mock.calls).toEqual([[]]);
        expect(request.originalUrl).toBe(`${basePath}${target}`);
        return {
          rate: [...take.mock.calls],
          headers: [...setHeader.mock.calls],
        };
      }

      for (const [route, method, rates] of [
        ['/api/auth/guest', 'POST', ['guest']],
        ['/api/auth/ldap', 'POST', ['ldap']],
        ['/api/auth/google', 'GET', ['oauth']],
        ['/api/boards', 'POST', ['create', 'createIp']],
        ['/api/boards/auth', 'POST', ['password', 'passwordIp']],
        ['/api/auth/me', 'GET', []],
      ] as const) {
        const canonical = await policy(route, method);
        expect(canonical.rate.map(([bucket]) => bucket)).toEqual(rates);
        if (route === '/api/auth/me') {
          expect(canonical.headers).toContainEqual([
            'Cache-Control',
            'private, no-store',
          ]);
        }
        expect(
          await policy(`${route.toUpperCase()}/?context=test`, method),
        ).toEqual(canonical);
      }
    },
  );
});
