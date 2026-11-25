import { testConfig, fixtureFingerprint } from './config-fixture';
import { UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { AuthUser } from '../src/auth/auth.context';
import { SessionService, SessionHandle } from '../src/auth/session.service';
import { SecuritySettings } from '../src/auth/security.settings';
import { RateLimiter } from '../src/auth/rate-limiter';
import { stub } from './test-types';
export function testSettings(options: Parameters<typeof testConfig>[0] = {}) {
  return new SecuritySettings(testConfig(options));
}
export function unitHandle(sub = 'unit'): SessionHandle {
  return {
    id: randomUUID(),
    sub,
    expiresAt: Date.now() + 3600000,
    revoked: false,
    generation: 0,
    pending: 0,
    sockets: 0,
  };
}
export function unitSessions(): SessionService {
  return stub<SessionService>({
    fingerprint: fixtureFingerprint,
    setTerminal: jest.fn(),
    current: (h: SessionHandle | undefined) => {
      if (!h || h.revoked || h.expiresAt <= Date.now())
        throw new UnauthorizedException('AUTH_UNAUTHORIZED');
    },
    lock: jest.fn().mockResolvedValue(undefined),
    final: jest.fn().mockResolvedValue(undefined),
    attach: jest.fn(),
    detach: jest.fn(),
    onModuleDestroy: jest.fn(),
    read: async <T>(
      _user: AuthUser,
      operation: (client: import('pg').PoolClient) => Promise<T>,
    ) =>
      operation(
        stub({
          query: (sql: string) =>
            Promise.resolve({
              rows: sql.includes('count(*)') ? [{ count: 0 }] : [],
              rowCount: 0,
            }),
        }),
      ),
  });
}
export const testRates = () => new RateLimiter();
const tokens = new WeakMap<AuthUser, string>();
export function registeredToken(user: AuthUser) {
  const token = tokens.get(user);
  if (!token) throw new Error('Fixture principal must be registered');
  return token;
}
export async function registerPrincipal(
  user: AuthUser,
  pool: Pool,
  sessions: SessionService,
) {
  const issued = await sessions.transaction((client) =>
    sessions.issue(user, client),
  );
  const identity = await sessions.authenticate(issued.token);
  if (!identity) throw new Error('Fixture session registration failed');
  user.session = identity.session;
  tokens.set(user, issued.token);
  return user;
}
