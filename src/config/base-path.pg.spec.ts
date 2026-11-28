import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request } from 'express';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import sharp from 'sharp';
import { AppModule } from '../app.module';
import { configureApplication } from '../bootstrap';
import { DbService } from '../db/db.service';
import { BoardsGateway } from '../boards/boards.gateway';
import { SessionService } from '../auth/session.service';
import { OAuthGuard } from '../auth/oauth.guard';
import { OAuthStateStore } from '../auth/oauth-state.store';
import { registeredToken } from '../../test/auth-fixture';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { testConfig } from '../../test/config-fixture';
import { gatewayInternals, stub } from '../../test/test-types';
import type { AuthUserExtended } from '../auth/auth.context';
import type { OAuthIdentity } from '../auth/identity.types';
import { RateLimiter, RateLimitError } from '../auth/rate-limiter';

r3Describe(
  'BasePath real HTTP, sessions and Socket.IO on isolated PostgreSQL',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    let owner: AuthUserExtended;
    let existingGuest: AuthUserExtended;
    let originalSid: string;
    beforeAll(async () => {
      f = await r3Fixture();
      owner = await f.user('google');
      existingGuest = await f.user('guest');
      originalSid = owner.session!.id;
    });
    afterAll(async () => {
      await f?.close();
    });

    describe.each(['', '/retro', '/tools/retro', '/google'])(
      'mount %p',
      (prefix) => {
        let app: NestExpressApplication, base: string;
        const sockets: Socket[] = [];
        const origin = 'http://localhost:3000';
        const headers = () => ({
          Origin: origin,
          Cookie: `token=${registeredToken(owner)}`,
          'X-Session-Id': originalSid,
          'Content-Type': 'application/json',
        });
        beforeAll(async () => {
          const config = testConfig({ app: { basePath: prefix } });
          const module = await Test.createTestingModule({
            imports: [AppModule.register(config)],
          })
            .overrideProvider('PG_POOL')
            .useValue(f.pool)
            .overrideProvider(DbService)
            .useValue({
              ready: async () => {
                await f.pool.query('SELECT 1');
                return true;
              },
            })
            .compile();
          app = module.createNestApplication<NestExpressApplication>({
            logger: false,
          });
          configureApplication(app, config);
          await app.listen(0, '127.0.0.1');
          base = await app.getUrl();
        });
        afterEach(() => {
          jest.restoreAllMocks();
          for (const socket of sockets.splice(0)) socket.disconnect();
        });
        afterAll(async () => {
          if (app) {
            const gateway = app.get(BoardsGateway);
            gateway.server.disconnectSockets(true);
            const internals = gatewayInternals(gateway);
            for (const present of internals.boardClients.values())
              if (present.disconnectTimer)
                clearTimeout(present.disconnectTimer);
            internals.boardClients.clear();
          }
          await app?.close();
        });

        it('rejects absolute-form and protocol-relative raw targets for every Origin without SQL writes or cookies', async () => {
          const before = (
            await f.pool.query<{ count: string }>('SELECT count(*) FROM users')
          ).rows[0].count;
          const rawPost = (path: string, suppliedOrigin?: string) =>
            new Promise<{ status: number; body: string; cookies: string[] }>(
              (resolve, reject) => {
                const target = new URL(base);
                const body = JSON.stringify({
                  username: 'Raw target must not log in',
                });
                const req = request(
                  {
                    hostname: target.hostname,
                    port: target.port,
                    method: 'POST',
                    path,
                    headers: {
                      'Content-Type': 'application/json',
                      'Content-Length': Buffer.byteLength(body),
                      ...(suppliedOrigin ? { Origin: suppliedOrigin } : {}),
                    },
                  },
                  (res) => {
                    let received = '';
                    res.setEncoding('utf8');
                    res.on('data', (chunk: string) => {
                      received += chunk;
                    });
                    res.once('end', () =>
                      resolve({
                        status: res.statusCode!,
                        body: received,
                        cookies: res.headers['set-cookie'] ?? [],
                      }),
                    );
                  },
                );
                req.once('error', reject);
                req.end(body);
              },
            );
          for (const route of [
            '/api/auth/guest',
            '/API/auth/guest',
            '/ApI/AuTh/GuEsT',
          ])
            for (const target of [
              `http://localhost:3000${prefix}${route}`,
              `https://foreign.invalid${prefix}${route}`,
              `//localhost:3000${prefix}${route}`,
            ])
              for (const suppliedOrigin of [
                undefined,
                'https://foreign.invalid',
                origin,
              ])
                expect(await rawPost(target, suppliedOrigin)).toEqual({
                  status: 404,
                  body: '',
                  cookies: [],
                });
          expect(
            (
              await f.pool.query<{ count: string }>(
                'SELECT count(*) FROM users',
              )
            ).rows[0].count,
          ).toBe(before);
          const permitted = await rawPost(`${prefix}/ApI/AuTh/GuEsT`, origin);
          expect(permitted.status).toBe(201);
          expect(permitted.cookies).toHaveLength(1);
        });

        it('retains the existing root-issued JWT, sid and cookie policy without GET Set-Cookie', async () => {
          const me = await fetch(`${base}${prefix}/api/auth/me`, {
            headers: headers(),
          });
          expect(me.status).toBe(200);
          expect(me.headers.get('set-cookie')).toBeNull();
          expect(await me.json()).toMatchObject({
            sessionId: originalSid,
            user: { sub: owner.sub },
          });
          const oldGuest = await fetch(`${base}${prefix}/api/auth/me`, {
            headers: { Cookie: `token=${registeredToken(existingGuest)}` },
          });
          expect(oldGuest.headers.get('set-cookie')).toBeNull();
          expect(await oldGuest.json()).toMatchObject({
            sessionId: existingGuest.session!.id,
            user: { sub: existingGuest.sub, type: 'guest' },
          });
          const ui = await fetch(`${base}${prefix}/api/ui`);
          expect(await ui.json()).toMatchObject({ basePath: prefix });
          const loggedIn = await fetch(`${base}${prefix}/api/auth/guest`, {
            method: 'POST',
            headers: { Origin: origin, 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'Isolated prefix guest' }),
          });
          expect(loggedIn.status).toBe(201);
          expect(loggedIn.headers.get('set-cookie')).toContain('Path=/;');
          expect(loggedIn.headers.get('set-cookie')).toContain('HttpOnly');
          const replacement = (await loggedIn.json()) as { sessionId: string };
          const replacementCookie = loggedIn.headers
            .get('set-cookie')!
            .split(';')[0];
          const staleLogout = await fetch(`${base}${prefix}/api/auth/logout`, {
            method: 'POST',
            headers: { ...headers(), Cookie: replacementCookie },
            body: JSON.stringify({
              expectedSessionId: existingGuest.session!.id,
            }),
          });
          expect(staleLogout.headers.get('set-cookie')).toBeNull();
          expect(await staleLogout.json()).toMatchObject({ revoked: false });
          expect(
            await (
              await fetch(`${base}${prefix}/api/auth/me`, {
                headers: { Cookie: replacementCookie },
              })
            ).json(),
          ).toMatchObject({ sessionId: replacement.sessionId });
        });

        it('applies Origin, guest budget and session fences to canonical, uppercase and mixed-case routes', async () => {
          const before = (
            await f.pool.query<{ count: string }>('SELECT count(*) FROM users')
          ).rows[0].count;
          const paths = [
            '/api/auth/guest',
            '/API/auth/guest',
            '/api/AUTH/guest',
            '/ApI/AuTh/GuEsT',
          ];
          for (const path of paths)
            for (const invalidOrigin of [
              undefined,
              'https://foreign.invalid',
            ]) {
              const rejected = await fetch(`${base}${prefix}${path}`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(invalidOrigin ? { Origin: invalidOrigin } : {}),
                },
                body: JSON.stringify({ username: 'Rejected route alias' }),
              });
              expect(rejected.status).toBe(403);
              expect(rejected.headers.get('set-cookie')).toBeNull();
            }
          expect(
            (
              await f.pool.query<{ count: string }>(
                'SELECT count(*) FROM users',
              )
            ).rows[0].count,
          ).toBe(before);
          for (const path of paths) {
            const allowed = await fetch(`${base}${prefix}${path}`, {
              method: 'POST',
              headers: headers(),
              body: JSON.stringify({ username: 'Permitted route alias' }),
            });
            expect(allowed.status).toBe(201);
            expect(allowed.headers.get('set-cookie')).toContain('Path=/;');
          }
          const limitedBefore = (
            await f.pool.query<{ count: string }>('SELECT count(*) FROM users')
          ).rows[0].count;
          const limiter = app.get(RateLimiter);
          const original = limiter.take.bind(limiter) as typeof limiter.take;
          const blocked = jest
            .spyOn(limiter, 'take')
            .mockImplementation((kind, key) => {
              if (kind === 'guest') throw new RateLimitError(1000);
              original(kind, key);
            });
          for (const path of paths) {
            const limited = await fetch(`${base}${prefix}${path}`, {
              method: 'POST',
              headers: headers(),
              body: JSON.stringify({ username: 'Budget blocked alias' }),
            });
            expect(limited.status).toBe(429);
            expect(limited.headers.get('set-cookie')).toBeNull();
            expect(limited.headers.get('retry-after')).toBe('1');
          }
          blocked.mockRestore();
          expect(
            (
              await f.pool.query<{ count: string }>(
                'SELECT count(*) FROM users',
              )
            ).rows[0].count,
          ).toBe(limitedBefore);
          for (const path of [
            '/api/boards/my',
            '/API/BOARDS/my',
            '/ApI/BoArDs/My',
          ]) {
            const denied = await fetch(`${base}${prefix}${path}`, {
              headers: { ...headers(), 'X-Session-Id': randomUUID() },
            });
            expect(denied.status).toBe(409);
            expect(denied.headers.get('set-cookie')).toBeNull();
          }
          const board = await f.board(owner);
          const accepted = await fetch(
            `${base}${prefix}/ApI/BoArDs/${board.id.toUpperCase()}/ClOsE`,
            {
              method: 'POST',
              headers: headers(),
              body: JSON.stringify(commandIntent()),
            },
          );
          expect(accepted.status).toBe(201);
          expect(await accepted.json()).toMatchObject({
            ok: true,
            board: { id: board.id, phase: 'closed' },
          });
          const unknownApi = await fetch(`${base}${prefix}/API/no-such-route`, {
            headers: headers(),
          });
          expect(unknownApi.status).toBe(404);
          expect(unknownApi.headers.get('content-type')).toContain(
            'application/json',
          );
        });

        it('keeps current Origin/session guards, close receipts and closed export behavior', async () => {
          const board = await f.board(owner);
          const input = commandIntent();
          const close = (value: Record<string, string>) =>
            fetch(`${base}${prefix}/api/boards/${board.id}/close`, {
              method: 'POST',
              headers: value,
              body: JSON.stringify(input),
            });
          expect(
            (await close({ ...headers(), Origin: 'https://foreign.invalid' }))
              .status,
          ).toBe(403);
          expect(
            (await close({ ...headers(), 'X-Session-Id': randomUUID() }))
              .status,
          ).toBe(409);
          const accepted = await close(headers());
          expect(accepted.status).toBe(201);
          expect(await accepted.json()).toMatchObject({
            ok: true,
            message: 'BOARD_CLOSED',
            replayed: false,
          });
          expect(await (await close(headers())).json()).toMatchObject({
            ok: true,
            replayed: true,
          });
          const report = await fetch(
            `${base}${prefix}/api/boards/${board.id}/export`,
            {
              method: 'POST',
              headers: headers(),
              body: JSON.stringify({ format: 'markdown', locale: 'en' }),
            },
          );
          expect(report.status).toBe(200);
          expect(report.headers.get('content-disposition')).toContain(
            'attachment;',
          );
          expect(await report.text()).toContain('R1 fixture');
        });

        it('mounts avatar upload, HTTP projection, current-session URL and static bytes together', async () => {
          const bytes = await sharp({
            create: { width: 2, height: 2, channels: 4, background: 'red' },
          })
            .png()
            .toBuffer();
          const form = new FormData();
          form.append(
            'avatar',
            new Blob([new Uint8Array(bytes)], { type: 'image/png' }),
            'avatar.png',
          );
          const uploadHeaders: Record<string, string> = headers();
          delete uploadHeaders['Content-Type'];
          const uploaded = await fetch(`${base}${prefix}/api/users/avatar`, {
            method: 'POST',
            headers: uploadHeaders,
            body: form,
          });
          expect(uploaded.status).toBe(201);
          const result = (await uploaded.json()) as { avatarUrl: string };
          expect(result.avatarUrl).toMatch(
            new RegExp(`^${prefix}/avatars/${owner.sub}/[a-f0-9]{64}\\.png`),
          );
          expect((await fetch(base + result.avatarUrl)).status).toBe(200);
          const me = await fetch(`${base}${prefix}/api/auth/me`, {
            headers: headers(),
          });
          expect(await me.json()).toMatchObject({
            user: { avatarUrl: result.avatarUrl },
          });
          const oversized = new FormData();
          oversized.append(
            'avatar',
            new Blob([new Uint8Array(1048577)], { type: 'image/png' }),
            'too-large.png',
          );
          const rejected = await fetch(`${base}${prefix}/API/USERS/AVATAR`, {
            method: 'POST',
            headers: uploadHeaders,
            body: oversized,
          });
          expect(rejected.status).toBe(413);
          expect(await rejected.json()).toMatchObject({
            code: 'AVATAR_TOO_LARGE',
          });
        });

        it('keeps OAuth error redirects mounted and mock success redirects allowlisted after prefixing', async () => {
          const failed = await fetch(`${base}${prefix}/api/auth/google`, {
            redirect: 'manual',
          });
          expect(failed.status).toBe(302);
          expect(failed.headers.get('location')).toBe(
            `${prefix}/?authError=AUTH_OAUTH_FAILED`,
          );
          const board = await f.board(owner);
          const guard = app.get(OAuthGuard);
          const mock = jest
            .spyOn(guard, 'canActivate')
            .mockImplementation((context) => {
              const req = context
                .switchToHttp()
                .getRequest<
                  Request & { oauthRedirect?: string; user?: OAuthIdentity }
                >();
              req.user = {
                profile: {
                  provider: 'google',
                  id: `prefix-${randomUUID()}`,
                  displayName: 'Mock prefix user',
                },
              };
              req.oauthRedirect = `/board/${board.id}`;
              return Promise.resolve(true);
            });
          const success = await fetch(
            `${base}${prefix}/api/auth/google/callback?code=synthetic&state=synthetic`,
            { redirect: 'manual' },
          );
          expect(success.status).toBe(302);
          expect(success.headers.get('location')).toBe(
            `${prefix}/board/${board.id}`,
          );
          expect(success.headers.get('set-cookie')).toContain('Path=/;');
          mock.mockRestore();
          let proof = '',
            cookieName = '';
          const store = app.get(OAuthStateStore);
          const start = stub<Request>({
            originalUrl: `${prefix}/API/AUTH/GITHUB`,
            query: { redirect: `/board/${board.id}` },
            headers: {},
            res: {
              cookie: (name: string, value: string) => {
                cookieName = name;
                proof = value;
              },
            },
          });
          const state = await new Promise<string>((resolve, reject) =>
            store.store(start, (error, value) =>
              error ? reject(error) : resolve(value!),
            ),
          );
          expect(
            (
              await f.pool.query<{ provider: string }>(
                'SELECT provider FROM oauth_login_attempts WHERE redirect_path=$1',
                [`/board/${board.id}`],
              )
            ).rows,
          ).toEqual([{ provider: 'github' }]);
          const clearCookie = jest.fn();
          const callback = stub<Request & { oauthRedirect?: string }>({
            originalUrl: `${prefix}/API/AUTH/GITHUB/CALLBACK`,
            headers: { cookie: `${cookieName}=${proof}` },
            res: { clearCookie },
          });
          expect(await store.consume(callback, state)).toBe(true);
          expect(callback.oauthRedirect).toBe(`/board/${board.id}`);
          expect(clearCookie).toHaveBeenCalledWith(
            cookieName,
            expect.objectContaining({ path: '/' }),
          );
          expect(await store.consume(callback, state)).toBe(false);
        });

        async function connect(actor: AuthUserExtended) {
          const socket = io(base, {
            path: `${prefix}/socket.io`,
            transports: ['polling', 'websocket'],
            upgrade: true,
            reconnection: false,
            forceNew: true,
            auth: { sessionId: actor.session!.id },
            extraHeaders: {
              Origin: origin,
              Cookie: `token=${registeredToken(actor)}`,
            },
          });
          sockets.push(socket);
          await new Promise<void>((resolve, reject) => {
            socket.once('connect', resolve);
            socket.once('connect_error', reject);
          });
          if (socket.io.engine.transport.name !== 'websocket')
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(
                () => reject(new Error('Expected polling upgrade')),
                5000,
              );
              socket.io.engine.once('upgrade', () => {
                clearTimeout(timer);
                resolve();
              });
            });
          return socket;
        }
        it('supports polling upgrade and permitted reconnect, then rechecks revoked role and session', async () => {
          const actor = await f.user('google');
          const board = await f.board(
            owner,
            'brainstorm',
            'isolated-protected',
          );
          await f.boards.roleSet(board.id, actor.sub, 'moderator', 'protected');
          const enter = async (socket: Socket) => {
            const binding = {
              boardId: board.id,
              joinRequestId: randomUUID(),
              requestId: randomUUID(),
              admissionId: randomUUID(),
              admissionMode: 'enter',
              boardProtocol: 'anonymous-v3',
            };
            expect(
              await socket.timeout(5000).emitWithAck('board:join', binding),
            ).toMatchObject({ ok: true });
            return binding;
          };
          const first = await connect(actor);
          const binding = await enter(first);
          expect(
            await first.timeout(5000).emitWithAck('phase:set', {
              ...binding,
              ...commandIntent(),
              targetPhase: 'voting',
            }),
          ).toMatchObject({ ok: true });
          first.disconnect();
          await f.boards.roleSet(board.id, actor.sub, 'readonly', 'protected');
          const second = await connect(actor);
          const resumed = await enter(second);
          expect(
            await second.timeout(5000).emitWithAck('phase:set', {
              ...resumed,
              ...commandIntent(),
              targetPhase: 'discussion',
            }),
          ).toMatchObject({ ok: false, code: 'BOARD_MANAGE_FORBIDDEN' });
          const sessions = app.get(SessionService);
          const identity = await sessions.authenticate(registeredToken(actor));
          await sessions.revoke(identity!.session);
          await expect(connect(actor)).rejects.toMatchObject({
            data: { code: 'AUTH_UNAUTHORIZED' },
          });
        });

        if (prefix)
          it('redirects canonically with query and rejects raw ambiguous paths and root aliases', async () => {
            const redirected = await fetch(`${base}${prefix}?return=1`, {
              redirect: 'manual',
            });
            expect(redirected.status).toBe(308);
            expect(redirected.headers.get('location')).toBe(
              `${prefix}/?return=1`,
            );
            const rawStatus = (path: string) =>
              new Promise<number>((resolve, reject) => {
                const target = new URL(base);
                const req = request(
                  {
                    hostname: target.hostname,
                    port: target.port,
                    path,
                    headers: headers(),
                  },
                  (res) => {
                    res.resume();
                    resolve(res.statusCode!);
                  },
                );
                req.once('error', reject);
                req.end();
              });
            for (const path of [
              '/api/auth/me',
              '/socket.io/?EIO=4&transport=polling',
              '/profile',
              `${prefix}x/api/ui`,
              `${prefix}//api/ui`,
              `${prefix}/../api/ui`,
              `${prefix}/%2fapi/ui`,
              `${prefix}/%252fapi/ui`,
              `${prefix}/a\\b`,
            ])
              expect(await rawStatus(path)).toBe(404);
          });
      },
    );
  },
);
