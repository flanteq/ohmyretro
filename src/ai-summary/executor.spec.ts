import type { AiProxy } from '../../scripts/ai-summary-config.cjs';
import { NativeSummaryExecutor } from './executor';
import {
  AI_FIXTURE_INPUT,
  AI_FIXTURE_TEXT,
  fixturePermit,
  fixtureRoute,
  fixtureTransportConfig,
  generateTransportTls,
  latch,
  localConnectProxy,
  localProvider,
  localSocksProxy,
} from '../../test/ai-transport-fixtures';

describe('R16b3 real local HTTP/TLS/CONNECT/SOCKS transport', () => {
  it('rejects malformed canonical input before DNS, sockets or any send', async () => {
    const resolve = jest.fn(() => Promise.resolve(['127.0.0.1']));
    const base = 'https://provider.test/v1';
    const executor = new NativeSummaryExecutor(
      fixtureTransportConfig(base),
      resolve,
    );
    await expect(executor.preflight(fixtureRoute(base), '[]')).rejects.toThrow(
      'AI_CONTEXT_INVALID',
    );
    expect(resolve).not.toHaveBeenCalled();
  });
  it.each([
    ['127.0.0.1', '8.8.8.8'],
    ['8.8.8.8', '127.0.0.1'],
  ])(
    'requires every plaintext authenticated proxy DNS answer to match explicit CIDR: %p %p',
    async (first, second) => {
      const proxy: AiProxy = {
        type: 'http',
        host: 'proxy.test',
        port: 8123,
        trustProfile: 'public',
        allowPublicAddresses: true,
        allowedCidrs: ['127.0.0.1/32'],
        allowInsecureAuth: true,
        auth: { username: 'synthetic', password: 'synthetic-password' },
      };
      const base = 'https://provider.test/v1',
        executor = new NativeSummaryExecutor(
          fixtureTransportConfig(base, proxy),
          (host) =>
            Promise.resolve(
              host === 'proxy.test' ? [first, second] : ['127.0.0.1'],
            ),
        );
      await expect(
        executor.preflight(
          fixtureRoute(base, 'openai-compatible', {
            transportMode: 'global_proxy',
          }),
          AI_FIXTURE_INPUT,
        ),
      ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    },
  );
  let certs: Awaited<ReturnType<typeof generateTransportTls>>;
  const cleanup: (() => Promise<void>)[] = [];
  beforeAll(async () => {
    certs = await generateTransportTls();
  }, 30000);
  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
  });
  const loopback = () => Promise.resolve(['127.0.0.1']);
  async function run(
    executor: NativeSummaryExecutor,
    permit: ReturnType<typeof fixturePermit>,
    signal = new AbortController().signal,
  ) {
    const p = await executor.preflight(permit.route, permit.input, signal);
    try {
      return await executor.execute(permit, signal, p);
    } finally {
      p.dispose();
    }
  }
  it('prepares no TCP sockets, pins DNS once, then preserves original Host/TLS hostname and masked auth', async () => {
    const server = await localProvider({
      tls: certs.api,
      expectedApiKey: 'synthetic-api-key',
    });
    cleanup.push(server.close);
    const base = `https://provider.test:${server.port}/v1`,
      config = fixtureTransportConfig(base, null, { api: certs.apiCa }),
      lookup = jest.fn(loopback),
      executor = new NativeSummaryExecutor(config, lookup),
      permit = fixturePermit(fixtureRoute(base));
    const preparation = await executor.preflight(permit.route, permit.input);
    expect(server.sockets.size).toBe(0);
    expect(server.captured).toHaveLength(0);
    expect(lookup).toHaveBeenCalledTimes(1);
    lookup.mockImplementation(() => Promise.resolve(['169.254.169.254']));
    expect(
      await executor.execute(permit, new AbortController().signal, preparation),
    ).toEqual({ kind: 'success', text: AI_FIXTURE_TEXT });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(server.captured[0]).toMatchObject({
      path: '/v1/chat/completions',
      host: `provider.test:${server.port}`,
      authMatches: true,
      headers: { authorization: '[REDACTED]' },
    });
    expect(JSON.stringify(server.captured)).not.toContain('synthetic-api-key');
    expect(
      JSON.parse(
        (
          server.captured[0].body as {
            messages: { role: string; content: string }[];
          }
        ).messages.find((message) => message.role === 'user')!.content,
      ),
    ).toEqual({
      schemaVersion: 'summary-provider-input-v1',
      columns: [{ id: 'column', name: 'Плюсы', position: 0, cardCount: 1 }],
      cards: [
        {
          id: 'card',
          createdAt: '2026-11-26T00:00:00.123456Z',
          text: 'Полезная идея',
          columnId: 'column',
          parentId: null,
        },
      ],
      engagement: [{ cardId: 'card', voteCount: 2, commentCount: 1 }],
    });
    expect(
      await executor.execute(permit, new AbortController().signal, preparation),
    ).toMatchObject({ kind: 'permanent' });
  });
  it.each(['anthropic', 'cloudflare-workers-ai'] as const)(
    'sends the exact %s native protocol to an isolated TLS mock',
    async (provider) => {
      const server = await localProvider({
        tls: certs.api,
        provider,
        expectedApiKey: 'synthetic-api-key',
      });
      cleanup.push(server.close);
      const base =
        provider === 'anthropic'
          ? `https://api.anthropic.com:${server.port}/v1`
          : `https://api.cloudflare.com:${server.port}/client/v4/accounts/account/ai/run`;
      const executor = new NativeSummaryExecutor(
        fixtureTransportConfig(base, null, { api: certs.apiCa }),
        loopback,
      );
      expect(
        await run(executor, fixturePermit(fixtureRoute(base, provider))),
      ).toEqual({ kind: 'success', text: AI_FIXTURE_TEXT });
      expect(server.captured[0].authMatches).toBe(true);
      expect(server.captured[0].path).toBe(
        provider === 'anthropic'
          ? '/v1/messages'
          : '/client/v4/accounts/account/ai/run/@cf/test/model',
      );
    },
  );
  it('allows only explicit local HTTP/no-auth without silently changing TLS/auth', async () => {
    const server = await localProvider();
    cleanup.push(server.close);
    const base = `http://127.0.0.1:${server.port}/v1`,
      executor = new NativeSummaryExecutor(fixtureTransportConfig(base));
    expect(
      await run(executor, fixturePermit(fixtureRoute(base))),
    ).toMatchObject({ kind: 'success' });
    expect(server.captured[0].authMatches).toBe(true);
    await expect(
      executor.preflight(
        fixtureRoute(base, 'openai-compatible', { authMode: 'bearer' }),
        AI_FIXTURE_INPUT,
      ),
    ).rejects.toThrow('AI_TRANSPORT_FORBIDDEN');
    expect(server.captured).toHaveLength(1);
  });
  it.each([
    ['http', false],
    ['http', true],
    ['https', false],
    ['https', true],
    ['socks5', false],
    ['socks5', true],
  ] as const)(
    'uses pinned %s proxy auth=%s without remote DNS or credential crossover',
    async (type, authenticated) => {
      const api = await localProvider({
        tls: certs.api,
        expectedApiKey: 'synthetic-api-key',
      });
      cleanup.push(api.close);
      const auth = authenticated
        ? { username: 'пользователь', password: 'synthetic-proxy-password' }
        : undefined;
      const proxy =
        type === 'socks5'
          ? await localSocksProxy({ auth })
          : await localConnectProxy({
              auth,
              ...(type === 'https' ? { tls: certs.proxy } : {}),
            });
      cleanup.push(proxy.close);
      const settings: AiProxy = {
        type,
        host: 'proxy.test',
        port: proxy.port,
        trustProfile: 'proxy',
        allowPublicAddresses: false,
        allowedCidrs: ['127.0.0.1/32'],
        allowInsecureAuth: authenticated,
        ...(auth ? { auth } : {}),
      };
      const base = `https://provider.test:${api.port}/v1`,
        executor = new NativeSummaryExecutor(
          fixtureTransportConfig(base, settings, {
            api: certs.apiCa,
            proxy: certs.proxyCa,
          }),
          loopback,
        ),
        route = fixtureRoute(base, 'openai-compatible', {
          transportMode: 'global_proxy',
        });
      expect(await run(executor, fixturePermit(route, settings))).toEqual({
        kind: 'success',
        text: AI_FIXTURE_TEXT,
      });
      expect(proxy.captured).toHaveLength(1);
      expect(proxy.captured[0]).toMatchObject({
        target: `127.0.0.1:${api.port}`,
        authMatches: true,
      });
      expect(proxy.captured[0].remoteDns).not.toBe(true);
      expect(api.captured[0]).toMatchObject({
        host: `provider.test:${api.port}`,
        authMatches: true,
      });
      expect(api.captured[0].headers).not.toHaveProperty('proxy-authorization');
      const capture = JSON.stringify([api.captured, proxy.captured]);
      expect(capture).not.toContain('synthetic-api-key');
      expect(capture).not.toContain('synthetic-proxy-password');
    },
  );
  it.each([
    'wrong API CA',
    'wrong API host',
    'expired API cert',
    'wrong proxy CA',
  ] as const)(
    'fails closed for %s with no provider body or fallback',
    async (failure) => {
      const api = await localProvider({
        tls: failure === 'expired API cert' ? certs.expired : certs.api,
        expectedApiKey: 'synthetic-api-key',
      });
      cleanup.push(api.close);
      const proxy = await localConnectProxy({ tls: certs.proxy });
      cleanup.push(proxy.close);
      const settings: AiProxy = {
        type: 'https',
        host: 'proxy.test',
        port: proxy.port,
        trustProfile: 'proxy',
        allowPublicAddresses: false,
        allowedCidrs: ['127.0.0.1/32'],
        allowInsecureAuth: false,
      };
      const base = `https://${failure === 'wrong API host' ? 'wrong.test' : 'provider.test'}:${api.port}/v1`,
        executor = new NativeSummaryExecutor(
          fixtureTransportConfig(base, settings, {
            api: failure === 'wrong API CA' ? certs.proxyCa : certs.apiCa,
            proxy: failure === 'wrong proxy CA' ? certs.apiCa : certs.proxyCa,
          }),
          loopback,
        );
      expect(
        await run(
          executor,
          fixturePermit(
            fixtureRoute(base, 'openai-compatible', {
              transportMode: 'global_proxy',
            }),
            settings,
          ),
        ),
      ).toMatchObject({ kind: 'permanent' });
      expect(api.captured).toHaveLength(0);
      expect(proxy.captured).toHaveLength(failure === 'wrong proxy CA' ? 0 : 1);
    },
  );
  it('does not bypass a rejected authenticated proxy and does not retry authentication', async () => {
    const api = await localProvider({ tls: certs.api });
    cleanup.push(api.close);
    const proxy = await localConnectProxy({ status: 407 });
    cleanup.push(proxy.close);
    const settings: AiProxy = {
      type: 'http',
      host: 'proxy.test',
      port: proxy.port,
      trustProfile: 'public',
      allowPublicAddresses: false,
      allowedCidrs: ['127.0.0.1/32'],
      allowInsecureAuth: false,
    };
    const base = `https://provider.test:${api.port}/v1`,
      executor = new NativeSummaryExecutor(
        fixtureTransportConfig(base, settings, { api: certs.apiCa }),
        loopback,
      );
    expect(
      await run(
        executor,
        fixturePermit(
          fixtureRoute(base, 'openai-compatible', {
            transportMode: 'global_proxy',
          }),
          settings,
        ),
      ),
    ).toMatchObject({ kind: 'permanent' });
    expect(proxy.captured).toHaveLength(1);
    expect(api.captured).toHaveLength(0);
  });
  it.each(['redirect', 'oversized', 'compressed', 'malformed'] as const)(
    'rejects %s without a second request',
    async (mode) => {
      const api = await localProvider({
        tls: certs.api,
        expectedApiKey: 'synthetic-api-key',
      });
      cleanup.push(api.close);
      api.reply(
        mode === 'redirect'
          ? {
              status: 302,
              headers: { Location: 'https://metadata.google.internal/' },
              body: {},
            }
          : mode === 'oversized'
            ? { raw: Buffer.alloc(1048577, 120) }
            : mode === 'compressed'
              ? {
                  headers: { 'Content-Encoding': 'gzip' },
                  raw: Buffer.from('not a gzip body'),
                }
              : { raw: Buffer.from('{invalid') },
      );
      const base = `https://provider.test:${api.port}/v1`,
        lookup = jest.fn(loopback),
        executor = new NativeSummaryExecutor(
          fixtureTransportConfig(base, null, { api: certs.apiCa }),
          lookup,
        );
      expect(
        await run(executor, fixturePermit(fixtureRoute(base))),
      ).toMatchObject({ kind: 'permanent' });
      expect(api.captured).toHaveLength(1);
      expect(lookup).toHaveBeenCalledTimes(1);
    },
  );
  it('aborts an in-flight response, closes sockets and never resends an ambiguous request', async () => {
    const api = await localProvider({
      tls: certs.api,
      expectedApiKey: 'synthetic-api-key',
    });
    cleanup.push(api.close);
    const gate = latch();
    api.reply({ gate: gate.wait });
    const base = `https://provider.test:${api.port}/v1`,
      executor = new NativeSummaryExecutor(
        fixtureTransportConfig(base, null, { api: certs.apiCa }),
        loopback,
      ),
      abort = new AbortController();
    const outcome = run(
      executor,
      fixturePermit(fixtureRoute(base)),
      abort.signal,
    );
    await api.waitFor(1);
    abort.abort();
    expect(await outcome).toMatchObject({
      kind: 'unknown',
      code: 'AI_DELIVERY_UNKNOWN',
    });
    gate.release();
    expect(api.captured).toHaveLength(1);
  });
  it('cancels DNS-only preparation without creating a socket or retaining late preparation', async () => {
    const api = await localProvider({ tls: certs.api });
    cleanup.push(api.close);
    const base = `https://provider.test:${api.port}/v1`,
      entered = latch();
    let observedAbort = false;
    const executor = new NativeSummaryExecutor(
      fixtureTransportConfig(base, null, { api: certs.apiCa }),
      (_host, signal) =>
        new Promise<string[]>((_, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              observedAbort = true;
              reject(new Error('fixture DNS cancelled'));
            },
            { once: true },
          );
          entered.release();
        }),
    );
    const abort = new AbortController(),
      pending = executor.preflight(
        fixtureRoute(base),
        AI_FIXTURE_INPUT,
        abort.signal,
      );
    await entered.wait;
    abort.abort();
    await expect(pending).rejects.toThrow();
    expect(observedAbort).toBe(true);
    expect(api.sockets.size).toBe(0);
    expect(api.captured).toHaveLength(0);
  });
});
