import { AppConfigModule } from '../../src/config/app-config';
import { testConfig } from '../../test/config-fixture';
import { gzipSync, deflateSync, brotliCompressSync } from 'node:zlib';
import { BoardsGateway } from './boards.gateway';
import { BoardsRepository } from './boards.repository';
import { Global, Module, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { io, Socket } from 'socket.io-client';
import { randomUUID } from 'node:crypto';
import * as bcrypt from 'bcrypt';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { BoardsModule } from './boards.module';
import { AuthModule } from '../auth/auth.module';
import { AuthContextMiddleware } from '../auth/auth.middleware';
import { SessionService } from '../auth/session.service';
import { SecuritySettings } from '../auth/security.settings';
import { RateLimiter } from '../auth/rate-limiter';
import { FrontendController } from '../frontend/frontend.controller';
import { gatewayInternals, stub } from '../../test/test-types';

r3Describe('R5 real HTTP and acknowledged WS boundaries', () => {
  let f: Awaited<ReturnType<typeof r3Fixture>>,
    app: INestApplication,
    base: string;
  const origin = 'http://localhost:3000';
  beforeAll(async () => {
    f = await r3Fixture();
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
      controllers: [FrontendController],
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
    if (app) {
      const gateway = app.get(BoardsGateway);
      gateway.server.disconnectSockets(true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(gateway.server.sockets.sockets.size).toBe(0);
      const internals = gatewayInternals(gateway);
      for (const present of internals.boardClients.values())
        if (present.disconnectTimer) clearTimeout(present.disconnectTimer);
      internals.boardClients.clear();
      internals.socketToUser.clear();
    }
    await app?.close();
    await f?.close();
  });
  async function login() {
    const res = await fetch(base + '/api/auth/guest', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Синтетический' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      sessionId: string;
      user: { sub: string };
    };
    return {
      body,
      headers: {
        Cookie: res.headers.get('set-cookie')!.split(';')[0],
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Session-Id': body.sessionId,
      },
    };
  }

  it.each([
    [
      'oversized JSON',
      JSON.stringify({ username: 'PRIVATE_PARSER_BODY'.repeat(120000) }),
      {},
      413,
      'HTTP_413',
    ],
    [
      'malformed JSON',
      '{"username":"PRIVATE_PARSER_BODY",}',
      {},
      400,
      'HTTP_400',
    ],
    [
      'unsupported charset',
      '{"username":"PRIVATE_PARSER_BODY"}',
      { 'Content-Type': 'application/json; charset=iso-8859-1' },
      415,
      'HTTP_415',
    ],
    [
      'unsupported encoding',
      '{"username":"PRIVATE_PARSER_BODY"}',
      { 'Content-Encoding': 'unsupported-test' },
      415,
      'HTTP_415',
    ],
  ] as const)(
    'sanitizes actual parser %s',
    async (_label, body, headers, status, code) => {
      const response = await fetch(base + '/api/auth/guest', {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...headers,
        },
        body,
      });
      expect(response.status).toBe(status);
      const payload = (await response.json()) as {
        code: string;
        message: string;
        correlationId: string;
      };
      expect(payload).toMatchObject({
        code,
        message: code,
        correlationId: expect.any(String) as unknown,
      });
      expect(JSON.stringify(payload)).not.toMatch(
        /PRIVATE_PARSER_BODY|PayloadTooLargeError|SyntaxError|stack|charset=|unsupported-test/,
      );
    },
  );

  it.each([
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
  ] as const)(
    'handles malformed, truncated, valid and oversized %s JSON',
    async (encoding, compress) => {
      const valid = compress(
        Buffer.from(JSON.stringify({ username: 'PRIVATE_DECODER_BODY' })),
      );
      const cases: [string, Buffer, number, string][] = [
        ['malformed', Buffer.from('not compressed'), 400, 'HTTP_400'],
        [
          'truncated',
          valid.subarray(0, Math.floor(valid.length / 2)),
          400,
          'HTTP_400',
        ],
        [
          'valid input validation',
          compress(Buffer.from(JSON.stringify({ username: '' }))),
          400,
          'USERNAME_EMPTY',
        ],
        [
          'expanded oversized',
          compress(
            Buffer.from(
              JSON.stringify({
                username: 'PRIVATE_DECODER_BODY'.repeat(120000),
              }),
            ),
          ),
          413,
          'HTTP_413',
        ],
      ];
      if (encoding === 'deflate')
        cases.push([
          'unsupported dictionary',
          deflateSync(
            Buffer.from(JSON.stringify({ username: 'PRIVATE_DECODER_BODY' })),
            { dictionary: Buffer.from('synthetic dictionary') },
          ),
          400,
          'HTTP_400',
        ]);
      for (const [label, body, status, code] of cases) {
        const response = await fetch(base + '/api/auth/guest', {
          method: 'POST',
          headers: {
            Origin: origin,
            'Content-Type': 'application/json',
            'Content-Encoding': encoding,
          },
          body: new Uint8Array(body),
        });
        expect({ label, status: response.status }).toEqual({ label, status });
        const payload = (await response.json()) as {
          code: string;
          correlationId: string;
        };
        expect(payload.code).toBe(code);
        expect(typeof payload.correlationId).toBe('string');
        expect(JSON.stringify(payload)).not.toMatch(
          /PRIVATE_DECODER_BODY|Decompression|incorrect header|unexpected end|stack|errno/,
        );
      }
      const created = await fetch(base + '/api/auth/guest', {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          'Content-Encoding': encoding,
        },
        body: new Uint8Array(
          compress(
            Buffer.from(JSON.stringify({ username: 'Compressed fixture' })),
          ),
        ),
      });
      expect(created.status).toBe(201);
      expect(await created.json()).toMatchObject({
        user: { name: 'Compressed fixture' },
      });
    },
  );
  it('distinguishes invalid guest input, keeps new raw spaces and legacy bcrypt input, and projects unknown columns', async () => {
    const bad = await fetch(base + '/api/auth/guest', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: '   ' }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: 'USERNAME_EMPTY' });
    const owner = await login();
    const create = async (password: string) =>
      fetch(base + '/api/boards', {
        method: 'POST',
        headers: owner.headers,
        body: JSON.stringify({
          board_name: 'Test',
          columns: ['0', '1'],
          column_names: ['one', 'two'],
          password,
          ...commandIntent(),
        }),
      });
    const tooLong = await create('я'.repeat(37));
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toMatchObject({
      code: 'BOARD_PASSWORD_TOO_LONG',
    });
    const made = await create('  protected  ');
    expect(made.status).toBe(201);
    const board = (await made.json()) as { boardId: string };
    const hash = (await f.boards.getBoardPassword(board.boardId))
      .password_hash!;
    expect(await bcrypt.compare('  protected  ', hash)).toBe(true);
    expect(await bcrypt.compare('protected', hash)).toBe(false);
    const legacy = 'legacy' + 'я'.repeat(40) + '\0tail';
    await f.pool.query('UPDATE boards SET password_hash=$2 WHERE id=$1', [
      board.boardId,
      await bcrypt.hash(legacy, 10),
    ]);
    const participant = await login();
    const joined = await fetch(base + '/api/boards/auth', {
      method: 'POST',
      headers: participant.headers,
      body: JSON.stringify({
        boardId: board.boardId,
        password: legacy,
        ...commandIntent(),
      }),
    });
    expect(joined.status).toBe(201);
    await f.pool.query(
      "ALTER TABLE boards ADD COLUMN internal_sentinel text DEFAULT 'PRIVATE_SENTINEL'",
    );
    const view = await fetch(base + `/api/boards/${board.boardId}/view`, {
      headers: owner.headers,
    });
    expect(view.status).toBe(200);
    expect(JSON.stringify(await view.json())).not.toContain('PRIVATE_SENTINEL');
    const malformed = await fetch(base + '/api/boards/auth', {
      method: 'POST',
      headers: owner.headers,
      body: 'null',
    });
    expect(malformed.status).toBe(400);
    expect(JSON.stringify(await malformed.json())).not.toMatch(
      /TypeError|password_hash|stack/,
    );
  });
  it('whitelists actual controller metadata, nested cursor/refs, board and auth role values', async () => {
    const actor = await login(),
      id = randomUUID(),
      command = commandIntent();
    const sentinel = { internal_sentinel: 'HTTP_PRIVATE_SENTINEL' };
    const result = {
      ok: true as const,
      status: 'applied' as const,
      commandId: command.commandId,
      replayed: false,
      needsSync: false,
      result: {
        refs: { boardId: id, ...sentinel },
        resourceGone: false,
        ...sentinel,
      },
      stream: {
        boardId: id,
        joinRequestId: randomUUID(),
        subscriptionId: randomUUID(),
        epoch: randomUUID(),
        revision: 3,
        ...sentinel,
      },
      value: { id, name: 'Projected', phase: 'closed' as const, ...sentinel },
      ...sentinel,
    };
    const gateway = app.get(BoardsGateway);
    const phase = jest.spyOn(gateway, 'httpPhase').mockResolvedValue(result);
    const deleted = jest.spyOn(gateway, 'httpDelete').mockResolvedValue(result);
    const role = {
      client: actor.body.user.sub,
      role: 'participant' as const,
      ...sentinel,
    };
    const auth = jest
      .spyOn(gateway, 'httpPasswordJoin')
      .mockResolvedValue({ ...result, value: role });
    const hash = await bcrypt.hash('test', 4);
    // The controller uses the application's repository; avoid a real board mutation.
    const repo = app.get(BoardsRepository);
    const current = jest
      .spyOn(repo, 'getBoardById')
      .mockResolvedValue(stub({ id, lifecycle_generation: '0' }));
    const lookup = jest
      .spyOn(repo, 'getBoardPassword')
      .mockResolvedValue({ password_hash: hash });
    try {
      for (const path of [`/${id}/close`, `/${id}/reopen`]) {
        const response = await fetch(base + '/api/boards' + path, {
          method: 'POST',
          headers: actor.headers,
          body: JSON.stringify(command),
        });
        expect(response.status).toBe(201);
        const body = (await response.json()) as Record<string, unknown>;
        expect(JSON.stringify(body)).not.toContain('HTTP_PRIVATE_SENTINEL');
        expect(body).toMatchObject({
          ok: true,
          status: 'applied',
          commandId: command.commandId,
          replayed: false,
          needsSync: false,
          result: { refs: { boardId: id }, resourceGone: false },
          stream: { boardId: id, revision: 3 },
          board: { id, name: 'Projected', phase: 'closed' },
        });
        expect(Object.keys(body)).toEqual(
          expect.arrayContaining([
            'message',
            'board',
            'ok',
            'status',
            'commandId',
            'replayed',
            'result',
            'stream',
            'needsSync',
          ]),
        );
      }
      const joined = await fetch(base + '/api/boards/auth', {
        method: 'POST',
        headers: actor.headers,
        body: JSON.stringify({ ...command, boardId: id, password: 'test' }),
      });
      expect(joined.status).toBe(201);
      const joinedBody = (await joined.json()) as Record<string, unknown>;
      expect(joinedBody).toMatchObject({
        client: role.client,
        role: role.role,
      });
      expect(JSON.stringify(joinedBody)).not.toContain('HTTP_PRIVATE_SENTINEL');
      const removed = await fetch(base + '/api/boards/' + id, {
        method: 'DELETE',
        headers: actor.headers,
        body: JSON.stringify(command),
      });
      expect(removed.status).toBe(200);
      expect(JSON.stringify(await removed.json())).not.toContain(
        'HTTP_PRIVATE_SENTINEL',
      );
    } finally {
      phase.mockRestore();
      deleted.mockRestore();
      auth.mockRestore();
      lookup.mockRestore();
      current.mockRestore();
    }
  });
  it('returns one ACK for null in every WS handler, then permits a valid join', async () => {
    const owner = await login();
    // Board creation uses the real session from HTTP rather than a forged fixture principal.
    const made = await fetch(base + '/api/boards', {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        board_name: 'WS',
        columns: ['0', '1'],
        column_names: ['one', 'two'],
        ...commandIntent(),
      }),
    });
    const created = (await made.json()) as { boardId: string };
    expect(made.status).toBe(201);
    const socket: Socket = io(base, {
      transports: ['websocket'],
      auth: { sessionId: owner.body.sessionId },
      extraHeaders: { Cookie: owner.headers.Cookie, Origin: origin },
      reconnection: false,
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('connect_error', reject);
    });
    const buckets = jest.spyOn(app.get(RateLimiter), 'take');
    const exceptions: unknown[] = [];
    socket.on('exception', (x: unknown) => exceptions.push(x));
    try {
      for (const event of [
        'board:join',
        'board:sync',
        'board:progress',
        'card:edit:start',
        'card:edit:save',
        'card:edit:heartbeat',
        'card:edit:cancel',
        'card:create',
        'card:delete',
        'card:like',
        'card:move',
        'card:group',
        'card:grab',
        'card:release',
        'comment:create',
        'comment:delete',
        'timer:start',
        'timer:stop',
        'likes:limit',
        'role:set',
        'phase:set',
        'icebreaker:renew',
      ]) {
        const ack = (await socket.timeout(3000).emitWithAck(event, null)) as {
          ok: boolean;
          code: string;
        };
        expect(ack).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      }
      const ack = (await socket.timeout(3000).emitWithAck('board:join', {
        admissionId: randomUUID(),
        boardProtocol: 'anonymous-v3' as const,
        admissionMode: 'enter',
        boardId: created.boardId,
        joinRequestId: randomUUID(),
        requestId: randomUUID(),
      })) as { ok: boolean };
      expect(ack.ok).toBe(true);
      expect(exceptions).toEqual([]);
      expect(buckets.mock.calls.map(([kind]) => kind)).toEqual(
        expect.arrayContaining([
          'progress',
          'join',
          'heartbeat',
          'cancel',
          'drag',
        ]),
      );
      let last: { code?: string } = {};
      for (let n = 0; n < 4; n++)
        last = (await socket
          .timeout(3000)
          .emitWithAck('card:edit:heartbeat', null)) as { code?: string };
      expect(last.code).toBe('RATE_LIMITED');
    } finally {
      buckets.mockRestore();
      socket.disconnect();
    }
  }, 30000);
});
