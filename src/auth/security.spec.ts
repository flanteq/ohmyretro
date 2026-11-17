import { SecuritySettings } from './security.settings';
import { Logger } from '@nestjs/common';
import { RateLimiter } from './rate-limiter';
import { safeAuthRedirect } from './oauth-state.store';
import { testSettings } from '../../test/auth-fixture';
import { stub } from '../../test/test-types';
import type { IncomingMessage } from 'node:http';

describe('R4 Origin, proxy and bounded request budgets', () => {
  it('uses 30 boards and 50 connections by default and accepts trimmed decimal integers', () => {
    const beforeBoards = process.env.MAX_CONCURRENT_BOARDS;
    const beforeUsers = process.env.MAX_USERS_PER_BOARD;
    try {
      delete process.env.MAX_CONCURRENT_BOARDS;
      delete process.env.MAX_USERS_PER_BOARD;
      expect(testSettings().limits).toMatchObject({
        maxConcurrentBoards: 30,
        maxUsersPerBoard: 50,
      });
      process.env.MAX_CONCURRENT_BOARDS = ' 2 ';
      process.env.MAX_USERS_PER_BOARD = '003';
      expect(testSettings().limits).toMatchObject({
        maxConcurrentBoards: 2,
        maxUsersPerBoard: 3,
        sockets: 5000,
        socketsPerSession: 16,
      });
    } finally {
      if (beforeBoards === undefined) delete process.env.MAX_CONCURRENT_BOARDS;
      else process.env.MAX_CONCURRENT_BOARDS = beforeBoards;
      if (beforeUsers === undefined) delete process.env.MAX_USERS_PER_BOARD;
      else process.env.MAX_USERS_PER_BOARD = beforeUsers;
    }
  });
  it.each([
    '',
    ' ',
    '0',
    '-1',
    '1.5',
    '1e2',
    '0x10',
    'Infinity',
    'NaN',
    '4junk',
    '9007199254740992',
  ])(
    'falls back for invalid capacity %p without logging the supplied value',
    (value) => {
      const beforeBoards = process.env.MAX_CONCURRENT_BOARDS;
      const beforeUsers = process.env.MAX_USERS_PER_BOARD;
      const warning = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => {});
      try {
        process.env.MAX_CONCURRENT_BOARDS = value;
        process.env.MAX_USERS_PER_BOARD = value;
        expect(testSettings().limits).toMatchObject({
          maxConcurrentBoards: 30,
          maxUsersPerBoard: 50,
        });
        expect(warning.mock.calls).toEqual([
          ['MAX_CONCURRENT_BOARDS invalid; using 30'],
          ['MAX_USERS_PER_BOARD invalid; using 50'],
        ]);
      } finally {
        warning.mockRestore();
        if (beforeBoards === undefined)
          delete process.env.MAX_CONCURRENT_BOARDS;
        else process.env.MAX_CONCURRENT_BOARDS = beforeBoards;
        if (beforeUsers === undefined) delete process.env.MAX_USERS_PER_BOARD;
        else process.env.MAX_USERS_PER_BOARD = beforeUsers;
      }
    },
  );
  it('permits only same-origin polling GET metadata without Origin', () => {
    const settings = testSettings();
    const request = (
      headers: Record<string, string>,
      method = 'GET',
      url = '/socket.io/?transport=polling&sid=existing',
    ) =>
      stub<IncomingMessage>({
        method,
        url,
        headers: { host: 'localhost:3000', ...headers },
        socket: { remoteAddress: '127.0.0.1' },
      });
    const metadata = {
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
    };
    expect(settings.engineAllowed(request(metadata))).toBe(true);
    expect(
      settings.engineAllowed(
        request({
          ...metadata,
          'sec-fetch-site': 'same-site',
          referer: 'http://localhost:3000/',
        }),
      ),
    ).toBe(false);
    expect(
      settings.engineAllowed(
        request({ referer: 'http://localhost:3000/board/example' }),
      ),
    ).toBe(true);
    expect(settings.engineAllowed(request(metadata, 'POST'))).toBe(false);
    expect(
      settings.engineAllowed(
        request(
          { ...metadata, upgrade: 'websocket' },
          'GET',
          '/socket.io/?transport=websocket',
        ),
      ),
    ).toBe(false);
    expect(
      settings.engineAllowed(
        request({ ...metadata, origin: 'https://foreign.invalid' }),
      ),
    ).toBe(false);
    expect(
      settings.engineAllowed(request({ ...metadata, host: 'foreign.invalid' })),
    ).toBe(false);
  });
  it.each(['1.2.3.4/32/garbage', '0.0.0.0/0', '::/0'])(
    'rejects malformed or unrestricted trusted proxy %s',
    (value) => {
      const before = process.env.APP_TRUSTED_PROXY_CIDRS;
      process.env.APP_TRUSTED_PROXY_CIDRS = value;
      try {
        expect(() => new SecuritySettings()).toThrow(
          'APP_TRUSTED_PROXY_CIDRS_INVALID',
        );
      } finally {
        if (before === undefined) delete process.env.APP_TRUSTED_PROXY_CIDRS;
        else process.env.APP_TRUSTED_PROXY_CIDRS = before;
      }
    },
  );
  it('ignores untrusted forwarded IP and trusts only configured immediate peers', () => {
    const before = process.env.APP_TRUSTED_PROXY_CIDRS;
    process.env.APP_TRUSTED_PROXY_CIDRS = '172.21.0.1/32';
    try {
      const settings = new SecuritySettings();
      expect(
        settings.ip(
          stub({
            socket: { remoteAddress: '192.0.2.1' },
            headers: { 'x-forwarded-for': '198.51.100.1' },
          }),
        ),
      ).toBe('192.0.2.1');
      expect(
        settings.ip(
          stub({
            socket: { remoteAddress: '::ffff:172.21.0.1' },
            headers: { 'x-forwarded-for': '198.51.100.1' },
          }),
        ),
      ).toBe('198.51.100.1');
      expect(
        settings.ip(
          stub({
            socket: { remoteAddress: '172.21.0.1' },
            headers: { 'x-forwarded-for': 'forged, 198.51.100.1' },
          }),
        ),
      ).toBe('198.51.100.1');
    } finally {
      if (before === undefined) delete process.env.APP_TRUSTED_PROXY_CIDRS;
      else process.env.APP_TRUSTED_PROXY_CIDRS = before;
    }
  });
  it('keeps mutation and lease service budgets separate and refills after time', () => {
    const limiter = new RateLimiter();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      for (let i = 0; i < 60; i++) limiter.take('durable', 'actor:board');
      expect(() => limiter.take('durable', 'actor:board')).toThrow(
        'RATE_LIMITED',
      );
      expect(() => limiter.take('heartbeat', 'socket')).not.toThrow();
      expect(() => limiter.take('progress', 'socket')).not.toThrow();
      clock.mockReturnValue(2000);
      expect(() => limiter.take('durable', 'actor:board')).not.toThrow();
    } finally {
      clock.mockRestore();
    }
  });
  it('bounds pending work before queues and releases all admission slots', () => {
    const limiter = new RateLimiter();
    const releases = Array.from({ length: 32 }, () =>
      limiter.admit('actor', 'board'),
    );
    expect(() => limiter.admit('actor', 'board')).toThrow('RATE_LIMITED');
    releases.forEach((release) => release());
    expect(() => limiter.admit('actor', 'board')()).not.toThrow();
  });
  it.each([
    'https://foreign.invalid',
    '//foreign.invalid',
    '/\\evil',
    '/%2f%2fhost',
    '/board/%41',
    '/profile?redirect=evil',
  ])('rejects ambiguous OAuth destination %s', (value) => {
    expect(safeAuthRedirect(value)).toBe('/myboards');
  });
  it('preserves profile and exact board return paths', () => {
    expect(safeAuthRedirect('/profile')).toBe('/profile');
    const path = '/board/11111111-1111-4111-8111-111111111111';
    expect(safeAuthRedirect(path)).toBe(path);
  });
});
