import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

describe('Explicit logout', () => {
  const response = () => ({ clearCookie: jest.fn(), json: jest.fn() });
  it('disconnects only the authenticated session and clears its cookie', () => {
    const gateway = { disconnectSession: jest.fn() };
    const controller = new AuthController({} as any, gateway as any);
    const res = response();
    controller.logout(
      {
        cookies: { token: 'own-token' },
        auth: { isAuthenticated: true, user: { sub: 'user' } },
      },
      res as any,
    );
    expect(gateway.disconnectSession).toHaveBeenCalledWith('user', 'own-token');
    expect(res.clearCookie).toHaveBeenCalledWith('token');
    expect(res.json).toHaveBeenCalledWith({ ok: true });
  });
  it('keeps anonymous and invalid-token logout idempotent without disconnecting anyone', () => {
    const gateway = { disconnectSession: jest.fn() };
    const controller = new AuthController({} as any, gateway as any);
    const res = response();
    controller.logout(
      { cookies: { token: 'invalid' }, auth: { isAuthenticated: false } },
      res as any,
    );
    controller.logout(
      { headers: {}, auth: { isAuthenticated: false } },
      res as any,
    );
    expect(gateway.disconnectSession).not.toHaveBeenCalled();
    expect(res.clearCookie).toHaveBeenCalledTimes(2);
  });
  it('issues distinct session tokens for simultaneous logins of the same user', () => {
    const previous = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'token-test-only';
    try {
      const service = new AuthService({} as any);
      const user = { sub: 'user', name: 'User', type: 'guest' } as const;
      const first = service.issueToken(user).token;
      const second = service.issueToken(user).token;
      expect(first).not.toBe(second);
      expect(service.verifyToken(first).sub).toBe(user.sub);
      expect(service.verifyToken(second).sub).toBe(user.sub);
    } finally {
      if (previous === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previous;
    }
  });
});
