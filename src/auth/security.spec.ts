import { RateLimiter } from './rate-limiter';
import { safeAuthRedirect } from './oauth-state.store';
import { testSettings } from '../../test/auth-fixture';
import { stub } from '../../test/test-types';
import type { IncomingMessage } from 'node:http';

describe('R4 Origin, proxy and bounded request budgets', () => {
  it('uses the resolved capacity snapshot instead of ambient ENV', () => {
    expect(testSettings().limits).toMatchObject({
      maxConcurrentBoards: 20,
      maxUsersPerBoard: 50,
    });
    expect(
      testSettings({ boards: { maxConcurrent: 2, maxConnectionsPerBoard: 3 } })
        .limits,
    ).toMatchObject({
      maxConcurrentBoards: 2,
      maxUsersPerBoard: 3,
      sockets: 5000,
      socketsPerSession: 16,
    });
  });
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
      expect(() =>
        testSettings({ app: { trustedProxyCidrs: [value] } }),
      ).toThrow('CONFIG_INVALID app.trustedProxyCidrs');
    },
  );
  it('ignores untrusted forwarded IP and trusts only configured immediate peers', () => {
    {
      const settings = testSettings({
        app: { trustedProxyCidrs: ['172.21.0.1/32'] },
      });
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
    '/my-series//foreign.invalid',
    '/my-series/%41',
  ])('rejects ambiguous OAuth destination %s', (value) => {
    expect(safeAuthRedirect(value)).toBe('/myboards');
  });
  it('preserves profile, board and series return paths', () => {
    expect(safeAuthRedirect('/profile')).toBe('/profile');
    expect(safeAuthRedirect('/my-series')).toBe('/my-series');
    for (const section of ['board', 'my-series']) {
      const path = `/${section}/11111111-1111-4111-8111-111111111111`;
      expect(safeAuthRedirect(path)).toBe(path);
    }
  });
});
