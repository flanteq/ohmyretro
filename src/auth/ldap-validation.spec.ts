import { AuthGuard } from '@nestjs/passport';
import { ValidatedLdapGuard } from './auth.controller';
import { stub } from '../../test/test-types';
import type { ExecutionContext } from '@nestjs/common';

describe('R5 LDAP pre-provider validation', () => {
  it('does not call provider for malformed input and preserves raw valid password', () => {
    const provider = jest
      .spyOn(AuthGuard('ldap').prototype, 'canActivate')
      .mockReturnValue(false);
    const guard = new ValidatedLdapGuard(
      stub({ auth: { ldap: { enabled: true } } }),
    );
    const context = (body: unknown) =>
      stub<ExecutionContext>({
        switchToHttp: () => ({ getRequest: () => ({ body }) }),
      });
    for (const body of [
      null,
      [],
      { username: ' ', password: 'secret' },
      { username: 'x', password: 'x'.repeat(4097) },
      { username: 'x', password: 'a\0b' },
    ])
      expect(() => guard.canActivate(context(body))).toThrow();
    expect(provider).not.toHaveBeenCalled();
    const body = { username: '  я  ', password: '  raw password  ' };
    void guard.canActivate(context(body));
    expect(provider).toHaveBeenCalledTimes(1);
    expect(body).toEqual({ username: 'я', password: '  raw password  ' });
    provider.mockRestore();
  });
});
