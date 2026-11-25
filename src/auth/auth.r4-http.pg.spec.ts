import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { Global, Module, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { r1Describe, r1Fixture } from '../../test/r1-fixture';
import { BoardsModule } from '../boards/boards.module';
import { AuthModule } from './auth.module';
import { AuthService } from './auth.service';
import { AuthContextMiddleware } from './auth.middleware';
import { SessionService } from './session.service';
import { SecuritySettings } from './security.settings';
import { RateLimiter } from './rate-limiter';
import { OAuthStateStore } from './oauth-state.store';
import type { Request, Response } from 'express';
import { stub } from '../../test/test-types';

r1Describe('R4 real HTTP admission, cookie, upload and OAuth state', () => {
  let f: Awaited<ReturnType<typeof r1Fixture>>,
    app: INestApplication,
    base: string;
  const origin = 'http://localhost:3000';
  beforeAll(async () => {
    f = await r1Fixture();
    @Global()
    @Module({
      providers: [{ provide: 'PG_POOL', useValue: f.pool }],
      exports: ['PG_POOL'],
    })
    class Database {}
    const module = await Test.createTestingModule({
      imports: [
        AppConfigModule.register(testConfig()),
        Database,
        BoardsModule,
        AuthModule,
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use(cookieParser());
    const middleware = new AuthContextMiddleware(
      app.get(SessionService),
      app.get(SecuritySettings),
      app.get(RateLimiter),
    );
    app.use(middleware.use.bind(middleware));
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });
  async function login() {
    const response = await fetch(base + '/api/auth/guest', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Synthetic' }),
    });
    const body = (await response.json()) as {
      user: { sub: string };
      sessionId: string;
      token?: string;
    };
    expect(response.status).toBe(201);
    expect(body.token).toBeUndefined();
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    return {
      body,
      cookie,
      headers: {
        Cookie: cookie,
        Origin: origin,
        'X-Session-Id': body.sessionId,
      },
    };
  }
  it('requires exact origin before guest creation and projects a noncredential sessionId', async () => {
    const wrong = await fetch(base + '/api/auth/guest', {
      method: 'POST',
      headers: {
        Origin: 'https://foreign.invalid',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ username: 'blocked' }),
    });
    expect(wrong.status).toBe(403);
    const missing = await fetch(base + '/api/auth/guest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'blocked' }),
    });
    expect(missing.status).toBe(403);
    const signed = await login();
    const me = await fetch(base + '/api/auth/me', {
      headers: { Cookie: signed.cookie },
    });
    expect(me.headers.get('cache-control')).toBe('private, no-store');
    const body = (await me.json()) as {
      user: Record<string, unknown>;
      sessionId: string;
    };
    expect(body.sessionId).toBe(signed.body.sessionId);
    expect(Object.keys(body.user).sort()).toEqual([
      'avatarUrl',
      'name',
      'sub',
      'type',
    ]);
  });
  it('fences changed sessions and preserves another session after logout without clearing cookies', async () => {
    const a = await login(),
      b = await login();
    const changed = await fetch(base + '/api/boards/my', {
      headers: { ...a.headers, 'X-Session-Id': b.body.sessionId },
    });
    expect(changed.status).toBe(409);
    const mismatch = await fetch(base + '/api/auth/logout', {
      method: 'POST',
      headers: { ...a.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedSessionId: b.body.sessionId }),
    });
    expect(((await mismatch.json()) as { revoked: boolean }).revoked).toBe(
      false,
    );
    const logout = await fetch(base + '/api/auth/logout', {
      method: 'POST',
      headers: { ...a.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedSessionId: a.body.sessionId }),
    });
    expect(logout.headers.get('set-cookie')).toBeNull();
    expect(((await logout.json()) as { revoked: boolean }).revoked).toBe(true);
    const old = await fetch(base + '/api/boards/my', { headers: a.headers });
    expect(old.status).toBe(401);
    const other = await fetch(base + '/api/auth/me', {
      headers: { Cookie: b.cookie },
    });
    expect(((await other.json()) as { sessionId: string }).sessionId).toBe(
      b.body.sessionId,
    );
  });
  it('rejects anonymous and guest multipart before parsing invalid fields', async () => {
    const data = new FormData();
    data.append('unexpected', new Blob(['text']), 'file.png');
    const anonymous = await fetch(base + '/api/users/avatar', {
      method: 'POST',
      headers: { Origin: origin },
      body: data,
    });
    expect(anonymous.status).toBe(401);
    const guest = await login();
    const forbidden = await fetch(base + '/api/users/avatar', {
      method: 'POST',
      headers: guest.headers,
      body: data,
    });
    expect(forbidden.status).toBe(403);
  });
  it('accepts one real PNG, changes same-millisecond content version, and rejects fake PNG', async () => {
    const issued = await app.get(AuthService).loginOAuth({
      profile: {
        provider: 'github',
        id: randomUUID(),
        displayName: 'Avatar synthetic',
      },
    });
    const headers = {
      Cookie: `token=${issued.token}`,
      Origin: origin,
      'X-Session-Id': issued.sessionId,
    };
    async function upload(buffer: Buffer) {
      const data = new FormData();
      data.append(
        'avatar',
        new Blob([new Uint8Array(buffer)], { type: 'image/png' }),
        'image.png',
      );
      return fetch(base + '/api/users/avatar', {
        method: 'POST',
        headers,
        body: data,
      });
    }
    const first = await upload(
      await sharp({
        create: { width: 8, height: 8, channels: 4, background: 'red' },
      })
        .png()
        .toBuffer(),
    );
    expect(first.status).toBe(201);
    const a = (await first.json()) as { avatarUrl: string };
    expect(a.avatarUrl).toMatch(/\?t=[a-f0-9]{64}$/);
    const second = await upload(
      await sharp({
        create: { width: 8, height: 8, channels: 4, background: 'blue' },
      })
        .png()
        .toBuffer(),
    );
    expect(second.status).toBe(201);
    expect(((await second.json()) as { avatarUrl: string }).avatarUrl).not.toBe(
      a.avatarUrl,
    );
    const fake = await upload(Buffer.from('this is not png'));
    expect(fake.status).toBe(400);
  });
  it('consumes browser/provider-bound OAuth state once and keeps safe redirect', async () => {
    const store = app.get(OAuthStateStore);
    let cookieName = '',
      browser = '';
    const req = stub<Request>({
      originalUrl: '/api/auth/google',
      query: { redirect: '/board/' + randomUUID() },
      headers: {},
      res: {
        cookie: (name: string, value: string) => {
          cookieName = name;
          browser = value;
        },
      },
    });
    const state = await new Promise<string>((resolve, reject) =>
      store.store(req, (error, state) =>
        error ? reject(error) : resolve(state!),
      ),
    );
    function callback(provider = 'google', proof = browser) {
      return stub<Request>({
        originalUrl: `/api/auth/${provider}/callback`,
        headers: { cookie: `${cookieName}=${proof}` },
        res: { clearCookie: () => {} },
      });
    }
    expect(await store.consume(callback('github'), state)).toBe(false);
    expect(await store.consume(callback('google', 'foreign'), state)).toBe(
      false,
    );
    expect(await store.consume(callback(), state)).toBe(true);
    expect(await store.consume(callback(), state)).toBe(false);
  });
});
