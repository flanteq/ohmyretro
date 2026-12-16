import * as https from 'node:https';
import type { AiProxy } from '../../scripts/ai-summary-config.cjs';
import { NativeAnalyticsProvider } from '../ai-analytics/provider';
import { testConfig } from '../../test/config-fixture';
import {
  fixtureRoute,
  fixtureTransportConfig,
  generateTransportTls,
  localProvider,
  localConnectProxy,
  localSocksProxy,
  latch,
  type ProviderReply,
} from '../../test/ai-transport-fixtures';
import { NativeCatalogExecutor } from './catalog.executor';
import { AiCrypto } from './crypto';
import { profileAad, RouteResolver } from './route';
import type { PersonalConnection, ProfileRow } from './types';

describe('C5 real native GET wire, bounded provider pages and inherited transport', () => {
  let tls: Awaited<ReturnType<typeof generateTransportTls>>;
  const cleanup: (() => Promise<void>)[] = [];
  beforeAll(async () => {
    tls = await generateTransportTls();
  }, 30000);
  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
  });
  const connection = (
    baseUrl: string,
    extra: Partial<PersonalConnection> = {},
  ): PersonalConnection => ({
    source: 'user_override',
    provider: 'openai-compatible',
    baseUrl,
    authMode: baseUrl.startsWith('https') ? 'bearer' : 'none',
    transportMode: 'direct',
    apiTrustProfile: 'public',
    profileRevision: '1',
    credentialGeneration: '1',
    ...extra,
  });
  const signal = () => new AbortController().signal;
  const lookup = () => Promise.resolve(['127.0.0.1']);
  async function api(secure = false) {
    const p = await localProvider(
      secure ? { tls: tls.api, expectedApiKey: 'synthetic-own' } : {},
    );
    cleanup.push(p.close);
    return {
      ...p,
      replies: {
        push: (...replies: ProviderReply[]) => replies.forEach(p.reply),
      },
    };
  }
  it('GET sends no POST body/length, keeps original Host and ignores a retained key in none mode', async () => {
    const p = await api(),
      base = `http://127.0.0.1:${p.port}/v1`;
    p.replies.push({
      body: {
        data: [
          { id: 'manual', name: 'literal' },
          { id: 'manual', name: 'later' },
          { id: 'other' },
        ],
      },
    });
    const out = await new NativeCatalogExecutor(
      fixtureTransportConfig(base),
    ).list(connection(base), { apiKey: 'must-not-send' }, signal());
    expect(out).toEqual({
      models: [{ id: 'manual', label: 'literal' }, { id: 'other' }],
      complete: true,
    });
    expect(p.captured[0]).toMatchObject({
      method: 'GET',
      path: '/v1/models',
      host: `127.0.0.1:${p.port}`,
    });
    expect(p.captured[0].headers['content-length']).toBeUndefined();
    expect(p.captured[0].headers.authorization).toBeUndefined();
  });
  it('uses the embedding egress policy and filters the normal GET catalog', async () => {
    const p = await api(true),
      base = `https://provider.test:${p.port}/v1`,
      settings = fixtureTransportConfig(base, null, { api: tls.apiCa }),
      summary = { ...settings, enabled: false },
      credentials = { apiKey: 'synthetic-own' },
      executor = new NativeCatalogExecutor(summary, lookup);
    await expect(
      executor.list(connection(base), credentials, signal()),
    ).rejects.toThrow('AI_DISABLED');
    await expect(
      executor.list(connection(base), credentials, signal(), {
        ...settings,
        egress: { ...settings.egress, rules: [] },
      }),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    expect(p.captured).toHaveLength(0);
    p.replies.push({
      body: {
        data: [
          { id: 'chat', architecture: { output_modalities: ['text'] } },
          { id: 'local-vector', type: 'embedding' },
        ],
      },
    });
    await expect(
      executor.list(connection(base), credentials, signal(), settings),
    ).resolves.toEqual({
      models: [{ id: 'local-vector' }],
      complete: true,
    });
    expect(p.captured).toHaveLength(1);
    expect(p.captured[0]).toMatchObject({
      method: 'GET',
      path: '/v1/models',
      authMatches: true,
      headers: { authorization: '[REDACTED]' },
    });
  });
  it('TLS and Anthropic version/header retained; opaque cursor encoded, DNS rechecked each page', async () => {
    const p = await api(true),
      base = `https://provider.test:${p.port}/v1`,
      resolve = jest.fn(lookup);
    p.replies.push(
      {
        body: {
          data: [{ id: 'first', display_name: 'First' }],
          has_more: true,
          last_id: 'a&b /?',
        },
      },
      { body: { data: [{ id: 'second' }], has_more: false } },
    );
    const out = await new NativeCatalogExecutor(
      fixtureTransportConfig(base, null, { api: tls.apiCa }),
      resolve,
    ).list(
      connection(base, { provider: 'anthropic', authMode: 'api_key' }),
      { apiKey: 'synthetic-own' },
      signal(),
    );
    expect(out.models.map((x) => x.id)).toEqual(['first', 'second']);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(p.captured[0]).toMatchObject({
      authMatches: true,
      headers: { 'anthropic-version': '2026-10-21' },
    });
    expect(p.captured[1].path).toBe(
      '/v1/models?limit=100&after_id=a%26b+%2F%3F',
    );
  });
  it('Cloudflare uses saved personal Bearer credentials, total_count pages and canonical scoped GET paths', async () => {
    const paths: string[] = [];
    const authMatches: boolean[] = [];
    const server = https.createServer(tls.api, (req, res) => {
      paths.push(req.url!);
      authMatches.push(
        req.headers.authorization === 'Bearer synthetic-personal-cf-key' &&
          req.headers['x-auth-key'] === undefined &&
          req.headers['x-api-key'] === undefined,
      );
      const page = paths.length;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          result: [
            {
              id: 'uuid',
              name: `@cf/own/model-${page}`,
              properties: [
                {
                  property_id: 'require_workers_paid',
                  value: String(page === 1),
                },
              ],
            },
          ],
          result_info: { page, per_page: 100, total_count: 101 },
        }),
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(443, '127.0.0.1', resolve);
    });
    cleanup.push(
      () =>
        new Promise<void>((resolve, reject) =>
          server.close((e) => (e ? reject(e) : resolve())),
        ),
    );
    const base =
      'https://api.cloudflare.com/client/v4/accounts/synthetic-own/ai/run';
    const resolve = jest.fn(lookup);
    const cfg = fixtureTransportConfig(base, null, { api: tls.apiCa });
    const settings = {
      ...cfg,
      egress: {
        ...cfg.egress,
        rules: [
          {
            ...cfg.egress.rules[0],
            basePath: '/client/v4/accounts/synthetic-own/ai',
          },
        ],
      },
    };
    const crypto = new AiCrypto(settings),
      profile: ProfileRow = {
        user_id: 'synthetic-owner',
        revision: '1',
        provider_override: {
          provider: 'cloudflare-workers-ai',
          accountId: 'synthetic-own',
          baseUrl: base,
          authMode: 'bearer',
        },
        transport_mode: 'direct',
        credential_generation: '1',
        secret_envelope: crypto.seal(
          { apiKey: 'synthetic-personal-cf-key' },
          profileAad('synthetic-owner', '1'),
        ),
      },
      saved = new RouteResolver(
        { ...testConfig(), ai: { summary: settings } },
        crypto,
      ).personalConnection('synthetic-owner', profile);
    expect(
      await new NativeCatalogExecutor(settings, resolve).list(
        saved.connection,
        saved.credentials,
        signal(),
      ),
    ).toEqual({
      models: [
        { id: '@cf/own/model-1', requiresPaid: true },
        { id: '@cf/own/model-2', requiresPaid: false },
      ],
      complete: true,
    });
    expect(paths).toEqual([
      '/client/v4/accounts/synthetic-own/ai/models/search?page=1&per_page=100&task=Text+Generation',
      '/client/v4/accounts/synthetic-own/ai/models/search?page=2&per_page=100&task=Text+Generation',
    ]);
    expect(authMatches).toEqual([true, true]);
    await expect(
      new NativeCatalogExecutor(cfg, resolve).list(
        connection(base, {
          provider: 'cloudflare-workers-ai',
          accountId: 'synthetic-own',
        }),
        { apiKey: 'synthetic-own' },
        signal(),
      ),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    expect(paths).toHaveLength(2);
    expect(resolve).toHaveBeenCalledTimes(2);
  });
  it('uses the account embedding endpoint and Analytics policy for catalog and inference', async () => {
    const accountId = 'synthetic-own';
    const model = '@cf/vendor/embedding';
    const aiPath = `/client/v4/accounts/${accountId}/ai`;
    const base = `https://api.cloudflare.com${aiPath}/v1`;
    const credentials = { apiKey: 'synthetic-embedding-key' };
    const captured: unknown[] = [];
    const server = https.createServer(tls.api, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        captured.push({
          method: req.method,
          path: req.url,
          authMatches:
            req.headers.authorization === `Bearer ${credentials.apiKey}`,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify(
            req.method === 'GET'
              ? {
                  success: true,
                  result: [
                    { name: model, task: { name: 'Text Embeddings' } },
                    {
                      name: '@cf/vendor/chat',
                      task: { name: 'Text Generation' },
                    },
                  ],
                }
              : {
                  data: [
                    { index: 1, embedding: [0, 1] },
                    { index: 0, embedding: [1, 0] },
                  ],
                  usage: { prompt_tokens: 4 },
                },
          ),
        );
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(443, '127.0.0.1', resolve);
    });
    cleanup.push(
      () =>
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        ),
    );
    const settings = fixtureTransportConfig(base, null, { api: tls.apiCa });
    const analytics = {
      ...settings,
      egress: {
        ...settings.egress,
        rules: [{ ...settings.egress.rules[0], basePath: aiPath }],
      },
    };
    const saved = connection(base, {
      provider: 'cloudflare-workers-ai',
      accountId,
    });
    const executor = new NativeCatalogExecutor(settings, lookup);
    await expect(
      executor.list(saved, credentials, signal(), settings),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    expect(captured).toHaveLength(0);
    await expect(
      executor.list(saved, credentials, signal(), analytics),
    ).resolves.toEqual({ models: [{ id: model }], complete: true });
    const route = fixtureRoute(base, 'cloudflare-workers-ai', {
      accountId,
      model,
    });
    const beforeSend = jest.fn(() => {
      expect(captured).toHaveLength(1);
      return Promise.resolve();
    });
    const control = { signal: signal(), beforeSend };
    const denied = new NativeAnalyticsProvider(
      {
        ...analytics,
        egress: { ...analytics.egress, rules: [] },
      },
      lookup,
    );
    await expect(
      denied.embed(route, credentials, ['idea'], undefined, control),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    const provider = new NativeAnalyticsProvider(analytics, lookup);
    await expect(
      provider.embed(
        { ...route, accountId: 'other' },
        credentials,
        ['idea'],
        undefined,
        control,
      ),
    ).rejects.toThrow('ANALYTICS_PROVIDER_ROUTE');
    expect(beforeSend).not.toHaveBeenCalled();
    const input = ['Идея', 'Ещё идея'];
    await expect(
      provider.embed(route, credentials, input, 2, control),
    ).resolves.toMatchObject({
      vectors: [
        [1, 0],
        [0, 1],
      ],
      inputTokens: 4,
    });
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(captured).toEqual([
      {
        method: 'GET',
        path: `${aiPath}/models/search?page=1&per_page=100&task=Text+Embeddings`,
        authMatches: true,
        body: '',
      },
      {
        method: 'POST',
        path: `${aiPath}/v1/embeddings`,
        authMatches: true,
        body: JSON.stringify({ model, input }),
      },
    ]);
  });
  it.each(['http', 'https', 'socks5'] as const)(
    'retains %s proxy target pin/credentials and GET wire',
    async (type) => {
      const p = await api(true),
        auth = { username: 'synthetic', password: 'synthetic-password' };
      const proxy =
        type === 'socks5'
          ? await localSocksProxy({ auth })
          : await localConnectProxy({
              ...(type === 'https' ? { tls: tls.proxy } : {}),
              auth,
            });
      cleanup.push(proxy.close);
      const cfg: AiProxy = {
        type,
        host: 'proxy.test',
        port: proxy.port,
        trustProfile: 'proxy',
        allowPublicAddresses: false,
        allowedCidrs: ['127.0.0.1/32'],
        allowInsecureAuth: true,
        auth,
      };
      const base = `https://provider.test:${p.port}/v1`;
      p.replies.push({ body: { data: [{ id: 'through-proxy' }] } });
      const result = await new NativeCatalogExecutor(
        fixtureTransportConfig(base, cfg, {
          api: tls.apiCa,
          proxy: tls.proxyCa,
        }),
        lookup,
      ).list(
        connection(base, { transportMode: 'global_proxy' }),
        { apiKey: 'synthetic-own', proxy: cfg },
        signal(),
      );
      expect(result.models).toEqual([{ id: 'through-proxy' }]);
      expect(p.captured[0].method).toBe('GET');
    },
  );
  it.each([301, 401, 403, 404, 429, 500])(
    'never follows/retries HTTP %s and keeps safe upstream error',
    async (status) => {
      const p = await api(),
        base = `http://127.0.0.1:${p.port}/v1`;
      p.replies.push({
        status,
        body: { secret: 'never-return' },
        headers: { Location: 'http://169.254.169.254/', 'Retry-After': '120' },
      });
      await expect(
        new NativeCatalogExecutor(fixtureTransportConfig(base)).list(
          connection(base),
          {},
          signal(),
        ),
      ).rejects.toThrow('AI_CATALOG_UNAVAILABLE');
      expect(p.captured).toHaveLength(1);
    },
  );
  it.each([
    { raw: Buffer.from([0xff]) },
    { body: { data: [{ id: '\n' }] } },
    { raw: Buffer.alloc(1048577) },
    { body: { data: [] }, headers: { 'Content-Encoding': 'gzip' } },
  ])('rejects unsafe first response %#', async (reply) => {
    const p = await api(),
      base = `http://127.0.0.1:${p.port}/v1`;
    p.replies.push(reply);
    await expect(
      new NativeCatalogExecutor(fixtureTransportConfig(base)).list(
        connection(base),
        {},
        signal(),
      ),
    ).rejects.toThrow('AI_CATALOG_UNAVAILABLE');
  });
  it('accepts genuine empty, mixed invalid as incomplete and partial later failure', async () => {
    const p = await api(true),
      base = `https://provider.test:${p.port}/v1`,
      e = new NativeCatalogExecutor(
        fixtureTransportConfig(base, null, { api: tls.apiCa }),
        lookup,
      ),
      c = connection(base, { provider: 'anthropic', authMode: 'api_key' });
    p.replies.push({ body: { data: [], has_more: false } });
    expect(await e.list(c, { apiKey: 'synthetic-own' }, signal())).toEqual({
      models: [],
      complete: true,
    });
    p.replies.push(
      {
        body: {
          data: [{ id: 'good' }, { id: null }],
          has_more: true,
          last_id: 'cursor',
        },
      },
      { status: 500, body: { data: [] } },
    );
    expect(await e.list(c, { apiKey: 'synthetic-own' }, signal())).toEqual({
      models: [{ id: 'good' }],
      complete: false,
    });
  });
  it('stops cycles, bounded pages, model cap and aggregate byte cap without retries', async () => {
    const p = await api(true),
      base = `https://provider.test:${p.port}/v1`,
      e = new NativeCatalogExecutor(
        fixtureTransportConfig(base, null, { api: tls.apiCa }),
        lookup,
      ),
      c = connection(base, { provider: 'anthropic', authMode: 'api_key' });
    p.replies.push(
      { body: { data: [{ id: 'one' }], has_more: true, last_id: 'same' } },
      { body: { data: [{ id: 'two' }], has_more: true, last_id: 'same' } },
    );
    expect(await e.list(c, { apiKey: 'synthetic-own' }, signal())).toEqual({
      models: [{ id: 'one' }, { id: 'two' }],
      complete: false,
    });
    for (let i = 0; i < 5; i++)
      p.replies.push({
        body: {
          data: [{ id: `page-${i}` }],
          has_more: true,
          last_id: `cursor-${i}`,
        },
      });
    expect(
      (await e.list(c, { apiKey: 'synthetic-own' }, signal())).models,
    ).toHaveLength(5);
    expect(p.captured).toHaveLength(7);
    p.replies.push({
      body: {
        data: Array.from({ length: 501 }, (_, i) => ({ id: `id-${i}` })),
        has_more: false,
      },
    });
    const capped = await e.list(c, { apiKey: 'synthetic-own' }, signal());
    expect(capped.complete).toBe(false);
    expect(capped.models).toHaveLength(500);
    expect(capped.models).toContainEqual({ id: 'id-499' });
    for (let i = 0; i < 3; i++)
      p.replies.push({
        body: {
          data: [{ id: `large-${i}` }],
          has_more: true,
          last_id: `large-cursor-${i}`,
          ignored: 'x'.repeat(720000),
        },
      });
    expect(await e.list(c, { apiKey: 'synthetic-own' }, signal())).toEqual({
      models: [{ id: 'large-0' }, { id: 'large-1' }],
      complete: false,
    });
  });
  it('abort destroys held real GET and absolute budget aborts DNS across all pages', async () => {
    const p = await api(),
      base = `http://127.0.0.1:${p.port}/v1`,
      hold = latch(),
      abort = new AbortController();
    p.replies.push({ body: { data: [] }, gate: hold.wait });
    const request = new NativeCatalogExecutor(
      fixtureTransportConfig(base),
    ).list(connection(base), {}, abort.signal);
    await p.waitFor(1);
    abort.abort();
    await expect(request).rejects.toThrow('AI_CATALOG_UNAVAILABLE');
    hold.release();
    const abortDns = jest.fn(
      (_host: string, s: AbortSignal) =>
        new Promise<readonly string[]>((_resolve, reject) =>
          s.addEventListener(
            'abort',
            () => reject(new Error('private-error')),
            { once: true },
          ),
        ),
    );
    const target = 'https://provider.test/v1';
    await expect(
      new NativeCatalogExecutor(fixtureTransportConfig(target), abortDns).list(
        connection(target),
        { apiKey: 'synthetic-own' },
        signal(),
      ),
    ).rejects.toThrow('AI_CATALOG_UNAVAILABLE');
  }, 15000);
  it('rejects mixed DNS/metadata pin, insecure auth and TLS mismatch before sending GET', async () => {
    const p = await api(true),
      base = `https://provider.test:${p.port}/v1`;
    await expect(
      new NativeCatalogExecutor(
        fixtureTransportConfig(base, null, { api: tls.apiCa }),
        () => Promise.resolve(['127.0.0.1', '169.254.169.254']),
      ).list(connection(base), { apiKey: 'synthetic-own' }, signal()),
    ).rejects.toThrow('AI_ENDPOINT_FORBIDDEN');
    await expect(
      new NativeCatalogExecutor(fixtureTransportConfig(base), lookup).list(
        connection(base),
        { apiKey: 'synthetic-own' },
        signal(),
      ),
    ).rejects.toThrow('AI_TRANSPORT_FORBIDDEN');
    const insecure = `http://127.0.0.1:${p.port}/v1`;
    await expect(
      new NativeCatalogExecutor(fixtureTransportConfig(insecure)).list(
        connection(insecure, { authMode: 'bearer' }),
        { apiKey: 'synthetic-own' },
        signal(),
      ),
    ).rejects.toThrow('AI_TRANSPORT_FORBIDDEN');
    expect(p.captured).toHaveLength(0);
  });
});
