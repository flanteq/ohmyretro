import { stub } from '../../test/test-types';
import { AuthController } from './auth.controller';
import { unitHandle, testSettings } from '../../test/auth-fixture';
describe('Durable explicit logout', () => {
  const response = () => ({ json: jest.fn(), clearCookie: jest.fn() });
  it('revokes exactly the expected session without clearing a replacement cookie', async () => {
    const session = unitHandle('user');
    const sessions = { revoke: jest.fn().mockResolvedValue(true) };
    const controller = new AuthController(
      stub({}),
      stub(sessions),
      testSettings(),
    );
    const res = response();
    await controller.logout(
      stub({ auth: { user: { sub: 'user', session }, isAuthenticated: true } }),
      stub(res),
      { expectedSessionId: session.id },
    );
    expect(sessions.revoke).toHaveBeenCalledWith(session);
    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      ok: true,
      revoked: true,
      sessionId: session.id,
    });
  });
  it('does not revoke a newer cookie session when an old tab logs out', async () => {
    const sessions = { revoke: jest.fn() };
    const controller = new AuthController(
      stub({}),
      stub(sessions),
      testSettings(),
    );
    const res = response();
    await controller.logout(
      stub({ auth: { user: { session: unitHandle('user') } } }),
      stub(res),
      { expectedSessionId: 'older' },
    );
    expect(sessions.revoke).not.toHaveBeenCalled();
    expect(res.clearCookie).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({
      ok: true,
      revoked: false,
      sessionId: 'older',
    });
  });
  it('propagates durable revoke failure', async () => {
    const session = unitHandle();
    const sessions = {
      revoke: jest.fn().mockRejectedValue(new Error('database unavailable')),
    };
    const controller = new AuthController(
      stub({}),
      stub(sessions),
      testSettings(),
    );
    const res = response();
    await expect(
      controller.logout(stub({ auth: { user: { session } } }), stub(res), {
        expectedSessionId: session.id,
      }),
    ).rejects.toThrow();
    expect(res.json).not.toHaveBeenCalled();
  });
});
