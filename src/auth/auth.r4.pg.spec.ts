import { r1Describe, r1Fixture, gate } from '../../test/r1-fixture';
import { AuthService } from './auth.service';
import { SessionService } from './session.service';
import { UsersRepository } from '../users/users.repository';
import { registeredToken } from '../../test/auth-fixture';
import * as jwt from 'jsonwebtoken';

r1Describe('R4 real PostgreSQL sessions and external identities', () => {
  let f: Awaited<ReturnType<typeof r1Fixture>>;
  beforeEach(async () => {
    f = await r1Fixture();
  });
  afterEach(async () => {
    await f?.close();
  });
  it('upserts 24 simultaneous first external logins to one actor and independent sessions', async () => {
    const service = new AuthService(new UsersRepository(f.pool), f.sessions);
    const identities = await Promise.all(
      Array.from({ length: 24 }, () =>
        service.loginOAuth({
          profile: {
            provider: 'google',
            id: 'same-external-id',
            displayName: 'Synthetic',
          },
        }),
      ),
    );
    expect(new Set(identities.map((entry) => entry.user.sub)).size).toBe(1);
    expect(new Set(identities.map((entry) => entry.sessionId)).size).toBe(24);
    const other = await service.loginOAuth({
      profile: {
        provider: 'github',
        id: 'same-external-id',
        displayName: 'Other',
      },
    });
    expect(other.user.sub).not.toBe(identities[0].user.sub);
    await expect(
      service.loginOAuth({
        profile: { provider: 'google', id: '', displayName: 'Invalid' },
      }),
    ).rejects.toThrow('AUTH_IDENTITY_INVALID');
  });
  it('adopts legacy without jti exactly once and persists revoke across restart without extending exp', async () => {
    const actor = await f.user();
    const issued = Math.floor(Date.now() / 1000) - 60;
    const token = jwt.sign(
      {
        sub: actor.sub,
        name: actor.name,
        type: actor.type,
        iat: issued,
        exp: issued + 600,
      },
      f.settings.jwtSecret,
      { algorithm: 'HS256' },
    );
    const identities = await Promise.all(
      Array.from({ length: 12 }, () => f.sessions.authenticate(token)),
    );
    const h = identities[0]!.session;
    expect(
      new Set(identities.map((identity) => identity!.session.id)).size,
    ).toBe(1);
    expect(h.expiresAt).toBe((issued + 600) * 1000);
    await f.sessions.revoke(h);
    const restarted = new SessionService(f.pool, f.settings);
    try {
      expect(await restarted.authenticate(token)).toBeNull();
      expect(
        await restarted.authenticate(registeredToken(actor)),
      ).not.toBeNull();
    } finally {
      restarted.onModuleDestroy();
    }
  });
  it('serializes admitted work before revoke and rejects work reaching the barrier later', async () => {
    const actor = await f.user();
    const entered = gate(),
      finish = gate();
    let revoked = false;
    const running = f.sessions.read(actor, async (client) => {
      entered.release();
      await finish.wait;
      await client.query('SELECT 1');
    });
    await entered.wait;
    const revoke = f.sessions.revoke(actor.session!).then(() => {
      revoked = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(revoked).toBe(false);
    finish.release();
    await running;
    await revoke;
    await expect(
      f.sessions.read(actor, () => Promise.resolve(true)),
    ).rejects.toThrow('AUTH_UNAUTHORIZED');
    expect(await f.sessions.authenticate(registeredToken(actor))).toBeNull();
  });
  it('checks expiry again after SQL before commit and rolls back the write', async () => {
    const actor = await f.user();
    actor.session!.expiresAt = Date.now() + 50;
    await f.pool.query(
      "UPDATE auth_sessions SET expires_at=clock_timestamp()+interval '50 milliseconds' WHERE id=$1",
      [actor.session!.id],
    );
    await expect(
      f.sessions.read(actor, async (client) => {
        await client.query('UPDATE users SET name=$1 WHERE id=$2', [
          'must rollback',
          actor.sub,
        ]);
        await client.query('SELECT pg_sleep(0.08)');
      }),
    ).rejects.toThrow('AUTH_UNAUTHORIZED');
    expect(
      (
        await f.pool.query<{ name: string }>(
          'SELECT name FROM users WHERE id=$1',
          [actor.sub],
        )
      ).rows[0].name,
    ).toBe(actor.name);
  });
});
