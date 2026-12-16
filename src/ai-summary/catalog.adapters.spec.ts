import {
  validateSavedProviderOverride,
  validateProviderOverride,
} from '../../scripts/ai-summary-config.cjs';
import { syntheticAiSummary, testConfig } from '../../test/config-fixture';
import {
  catalogEndpoint,
  catalogQuery,
  parseCatalogPage,
} from './catalog.adapters';
import { AiCrypto } from './crypto';
import { profileAad, RouteResolver } from './route';
import type { PersonalConnection, ProfileRow } from './types';

const json = (v: unknown) => Buffer.from(JSON.stringify(v));
const connection = (
  overrides: Partial<PersonalConnection> = {},
): PersonalConnection => ({
  source: 'user_override',
  provider: 'openai-compatible',
  baseUrl: 'https://llm.example.invalid/v1',
  authMode: 'none',
  transportMode: 'direct',
  apiTrustProfile: 'public',
  profileRevision: '1',
  credentialGeneration: '0',
  ...overrides,
});
describe('C5 bounded catalogue contract and partial personal readiness', () => {
  it('returns only the OpenAI embedding IDs present in the official catalog', () => {
    const data = [
      { id: 'gpt-4o' },
      { id: 'text-embedding-3-small', created: 1, owned_by: 'openai' },
      { id: 'text-embedding-3-large', created: 1, owned_by: 'openai' },
      { id: 'text-embedding-ada-002', created: 1, owned_by: 'openai' },
      { id: 'text-embedding-future', type: 'embedding' },
    ];
    const parse = (rows: typeof data) =>
      parseCatalogPage('openai-compatible', json({ data: rows }), 1, {
        officialOpenAi: true,
      });
    expect(parse(data).models).toEqual([
      { id: 'text-embedding-3-small' },
      { id: 'text-embedding-3-large' },
      { id: 'text-embedding-ada-002' },
    ]);
    expect(parse(data.slice(0, 1))).toMatchObject({
      models: [],
      invalid: false,
      allInvalid: false,
    });
  });
  it('requires explicit embedding metadata on compatible catalogs', () => {
    const parse = (data: unknown[]) =>
      parseCatalogPage('openai-compatible', json({ data }), 1, {
        officialOpenAi: false,
      });
    expect(
      parse([
        { id: 'embeddings-in-name-only' },
        { id: 'text-embedding-3-small', owned_by: 'openai' },
        { id: 'chat', architecture: { output_modalities: ['text'] } },
        {
          id: 'bad-metadata',
          architecture: { output_modalities: 'embeddings' },
        },
        { id: 'negative', type: 'non-embedding' },
        {
          id: 'text-only',
          type: 'embedding',
          architecture: { output_modalities: ['text'] },
        },
        { id: 'alias', type: 'embedding' },
        {
          id: 'vendor/alias',
          name: 'Embedding model',
          architecture: { output_modalities: ['embeddings'] },
        },
      ]),
    ).toMatchObject({
      models: [
        { id: 'alias' },
        { id: 'vendor/alias', label: 'Embedding model' },
      ],
      invalid: false,
      allInvalid: false,
    });
    expect(parse([{ id: 'unknown' }])).toMatchObject({
      models: [],
      invalid: false,
      allInvalid: false,
    });
    expect(parse([{ type: 'embedding' }])).toMatchObject({
      models: [],
      invalid: true,
      allInvalid: true,
    });
  });
  const cfg = testConfig({ ai: { summary: syntheticAiSummary() } }),
    crypto = new AiCrypto(cfg.ai!.summary),
    resolver = new RouteResolver(cfg, crypto);
  const profile = (override: Partial<ProfileRow> = {}): ProfileRow => ({
    user_id: 'owner',
    revision: '1',
    provider_override: {
      provider: 'openai-compatible',
      baseUrl: 'https://llm.example.invalid/v1',
      authMode: 'none',
    },
    transport_mode: 'direct',
    credential_generation: '1',
    secret_envelope: null,
    ...override,
  });
  it('allows model omission only in saved validator; keeps ready/global routes strict', () => {
    const saved = {
      provider: 'openai-compatible',
      baseUrl: 'https://llm.example.invalid/v1',
      authMode: 'none',
    };
    expect(validateSavedProviderOverride(saved)).toEqual(saved);
    expect(() => validateProviderOverride(saved)).toThrow();
    const raw = syntheticAiSummary();
    expect(() =>
      testConfig({
        ai: {
          summary: { ...raw, default: { ...raw.default, model: undefined } },
        },
      }),
    ).toThrow();
    for (const model of ['', null, '\n', 'я'.repeat(129)])
      expect(() =>
        validateSavedProviderOverride({ ...saved, model }),
      ).toThrow();
    expect(
      validateSavedProviderOverride({ ...saved, model: 'manual-alias' }).model,
    ).toBe('manual-alias');
  });
  it('derives Cloudflare URL and still requires its own account and fixed auth', () => {
    expect(
      validateSavedProviderOverride({
        provider: 'cloudflare-workers-ai',
        accountId: 'own',
        authMode: 'bearer',
      }),
    ).toEqual({
      provider: 'cloudflare-workers-ai',
      accountId: 'own',
      authMode: 'bearer',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/own/ai/run',
    });
    for (const accountId of ['', undefined, '../other'])
      expect(() =>
        validateSavedProviderOverride({
          provider: 'cloudflare-workers-ai',
          accountId,
          authMode: 'bearer',
        }),
      ).toThrow();
    expect(() =>
      validateSavedProviderOverride({
        provider: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        authMode: 'none',
      }),
    ).toThrow();
  });
  it('derives the fixed account endpoint for a named Cloudflare embedding profile', () => {
    const saved = {
      provider: 'cloudflare-workers-ai',
      accountId: 'own',
      authMode: 'bearer',
    };
    const baseUrl = 'https://api.cloudflare.com/client/v4/accounts/own/ai/v1';
    expect(validateSavedProviderOverride(saved, 'embedding')).toEqual({
      ...saved,
      baseUrl,
    });
    for (const route of [
      { ...saved, baseUrl: baseUrl.replace('/ai/v1', '/ai/run') },
      { ...saved, baseUrl: baseUrl.replace('/own/', '/other/') },
      {
        ...saved,
        baseUrl: baseUrl.replace('api.cloudflare.com', 'other.invalid'),
      },
      { ...saved, accountId: 'own\n' },
      { ...saved, authMode: 'none' },
    ])
      expect(() => validateSavedProviderOverride(route, 'embedding')).toThrow();
    expect(() =>
      validateSavedProviderOverride({ ...saved, baseUrl }),
    ).toThrow();
  });
  it('partial personal remains personal; no ready route or system fallback', () => {
    const p = profile();
    expect(resolver.personalReadiness('owner', p)).toEqual({
      credentialsReady: true,
      modelSelected: false,
      generationRouteReady: false,
      canDiscoverModels: true,
      reason: 'AI_MODEL_REQUIRED',
    });
    expect(() => resolver.resolve('owner', p, true)).toThrow(
      'AI_MODEL_REQUIRED',
    );
    expect(resolver.personalReadiness('owner', null)).toBeNull();
  });
  it('none ignores a retained malformed envelope, required key must decrypt', () => {
    const p = profile({
      secret_envelope: {
        v: 1,
        keyId: 'missing',
        nonce: 'bad',
        ciphertext: 'bad',
        tag: 'bad',
      },
    });
    expect(resolver.personalConnection('owner', p).credentials).toEqual({});
    p.provider_override = {
      ...p.provider_override!,
      authMode: 'bearer',
      model: 'manual',
    };
    expect(resolver.personalReadiness('owner', p)).toMatchObject({
      credentialsReady: false,
      modelSelected: true,
      reason: 'AI_CREDENTIAL_INVALID',
    });
    p.secret_envelope = crypto.seal(
      { apiKey: 'synthetic-own' },
      profileAad('owner', '1'),
    );
    expect(resolver.personalReadiness('owner', p)).toMatchObject({
      credentialsReady: true,
      generationRouteReady: true,
      canDiscoverModels: true,
      reason: null,
    });
    const off = new RouteResolver(
      { ...cfg, ai: { summary: { ...cfg.ai!.summary, enabled: false } } },
      crypto,
    );
    expect(off.personalReadiness('owner', p)?.reason).toBe('AI_DISABLED');
  });
  it('catalogue grant is separate from base readiness and model identity is not cached', () => {
    const base = 'https://api.cloudflare.com/client/v4/accounts/own/ai/run',
      raw = syntheticAiSummary();
    const config = testConfig({
      ai: {
        summary: {
          ...raw,
          egress: {
            requireProxy: false,
            rules: [
              {
                id: 'run-only',
                endpointOrigin: 'https://api.cloudflare.com',
                basePath: '/client/v4/accounts/own/ai/run',
                allowPublicAddresses: true,
              },
            ],
          },
        },
      },
    });
    const r = new RouteResolver(config, new AiCrypto(config.ai!.summary));
    const p = profile({
      provider_override: {
        provider: 'cloudflare-workers-ai',
        accountId: 'own',
        baseUrl: base,
        authMode: 'bearer',
        model: '@cf/test/model',
      },
    });
    p.secret_envelope = crypto.seal(
      { apiKey: 'synthetic-own' },
      profileAad('owner', '1'),
    );
    expect(r.personalReadiness('owner', p)).toMatchObject({
      generationRouteReady: true,
      canDiscoverModels: true,
      reason: null,
    });
    const first = r.personalConnection('owner', p).connection;
    p.revision = '2';
    p.provider_override!.model = '@cf/another/model';
    expect(r.catalogFingerprint('owner', first)).toBe(
      r.catalogFingerprint(
        'owner',
        r.personalConnection('owner', p).connection,
      ),
    );
  });
  it('builds fixed paths and only server pagination fields with bounded encoded cursors', () => {
    expect(catalogEndpoint(connection()).pathname).toBe('/v1/models');
    expect(catalogQuery('openai-compatible', 1).toString()).toBe('');
    const cursor = 'opaque&after_id=attack ? /';
    expect(catalogQuery('anthropic', 2, cursor).get('after_id')).toBe(cursor);
    expect(catalogQuery('anthropic', 2, cursor).toString()).toContain('%26');
    expect(() => catalogQuery('anthropic', 2, 'a'.repeat(513))).toThrow();
    const cf = connection({
      provider: 'cloudflare-workers-ai',
      accountId: 'own',
      baseUrl: 'https://api.cloudflare.com/client/v4/accounts/own/ai/run',
    });
    expect(catalogEndpoint(cf).href).toBe(
      'https://api.cloudflare.com/client/v4/accounts/own/ai/models/search',
    );
    expect(catalogQuery(cf.provider, 3).toString()).toBe(
      'page=3&per_page=100&task=Text+Generation',
    );
    expect(catalogQuery(cf.provider, 1).get('task')).toBe('Text Generation');
    expect(catalogQuery('anthropic', 1).has('task')).toBe(false);
    const embedding = {
      ...cf,
      baseUrl: cf.baseUrl.replace('/ai/run', '/ai/v1'),
    };
    expect(catalogEndpoint(embedding, 'embedding')).toEqual(
      catalogEndpoint(cf),
    );
    expect(
      catalogQuery(cf.provider, 1, undefined, 'embedding').toString(),
    ).toBe('page=1&per_page=100&task=Text+Embeddings');
    expect(() => catalogEndpoint(cf, 'embedding')).toThrow(
      'AI_CATALOG_UNAVAILABLE',
    );
    expect(() => catalogEndpoint(embedding)).toThrow('AI_CATALOG_UNAVAILABLE');
    expect(() =>
      catalogEndpoint({ ...embedding, accountId: 'other' }, 'embedding'),
    ).toThrow('AI_CATALOG_UNAVAILABLE');
  });
  it('selects Cloudflare catalog rows with the Text Embeddings task', () => {
    expect(
      parseCatalogPage(
        'cloudflare-workers-ai',
        json({
          success: true,
          result: [
            {
              id: 'opaque-id',
              name: '@cf/vendor/embedding',
              task: { name: 'Text Embeddings' },
            },
            { name: '@cf/vendor/chat', task: { name: 'Text Generation' } },
            {
              name: '@cf/vendor/embedding-metadata-missing',
              type: 'embedding',
            },
          ],
        }),
        1,
        { officialOpenAi: false },
      ),
    ).toMatchObject({
      models: [{ id: '@cf/vendor/embedding' }],
      invalid: false,
      allInvalid: false,
    });
  });
  it('normalizes literal IDs/labels; invalid labels do not lose IDs', () => {
    const page = parseCatalogPage(
      'openai-compatible',
      json({
        data: [
          { id: 'manual', name: '<literal>' },
          { id: 'я'.repeat(128), name: '🧪'.repeat(256) },
          { id: 'valid', name: 'x'.repeat(257) },
          { id: 'valid2', name: 'bad\u0085label' },
          { id: 'bad\n' },
          { id: 'я'.repeat(129) },
        ],
      }),
      1,
    );
    expect(page.models).toEqual([
      { id: 'manual', label: '<literal>' },
      { id: 'я'.repeat(128), label: '🧪'.repeat(256) },
      { id: 'valid' },
      { id: 'valid2' },
    ]);
    expect(page.invalid).toBe(true);
    expect(
      parseCatalogPage('openai-compatible', json({ data: [{ id: null }] }), 1)
        .allInvalid,
    ).toBe(true);
    expect(
      parseCatalogPage('openai-compatible', json({ data: [] }), 1),
    ).toMatchObject({ models: [], more: false, invalid: false });
  });
  it('accepts Anthropic only bounded declared pagination, never next URL', () => {
    const p = parseCatalogPage(
      'anthropic',
      json({
        data: [{ id: 'claude-fixture', display_name: 'Claude' }],
        has_more: true,
        last_id: 'opaque cursor',
        next: 'https://metadata.invalid/',
      }),
      1,
    );
    expect(p).toMatchObject({
      models: [{ id: 'claude-fixture', label: 'Claude' }],
      cursor: 'opaque cursor',
      more: true,
    });
    expect(() =>
      parseCatalogPage(
        'anthropic',
        json({ data: [], has_more: true, last_id: 'a'.repeat(513) }),
        1,
      ),
    ).toThrow();
  });
  it('Cloudflare prefers runnable name, excludes UUIDs and traversal, bounded page metadata', () => {
    const p = parseCatalogPage(
      'cloudflare-workers-ai',
      json({
        success: true,
        result: [
          { id: 'internal-uuid', name: '@cf/team/model', description: 'label' },
          { id: '@cf/id-only/model' },
          { id: 'uuid' },
          { name: '@cf/../bad' },
        ],
        result_info: { page: 1, total_pages: 2 },
      }),
      1,
    );
    expect(p).toMatchObject({
      models: [{ id: '@cf/team/model' }, { id: '@cf/id-only/model' }],
      invalid: true,
      more: true,
    });
    expect(() =>
      parseCatalogPage(
        'cloudflare-workers-ai',
        json({ success: false, result: [] }),
        1,
      ),
    ).toThrow();
    expect(() =>
      parseCatalogPage(
        'cloudflare-workers-ai',
        json({
          success: true,
          result: [],
          result_info: { page: 3, total_pages: 2 },
        }),
        1,
      ),
    ).toThrow();
  });
  it('Cloudflare uses total_count for short pages and keeps Workers Paid properties as optional booleans', () => {
    const result = [
      {
        id: 'catalog-uuid',
        name: '@cf/paid/model',
        properties: [{ property_id: 'require_workers_paid', value: 'true' }],
      },
      {
        name: '@cf/free/model',
        properties: [{ property_id: 'require_workers_paid', value: 'false' }],
      },
      {
        name: '@cf/boolean/model',
        properties: [{ property_id: 'require_workers_paid', value: true }],
      },
      {
        name: '@cf/unknown/model',
        properties: [{ property_id: 'require_workers_paid', value: 'unknown' }],
      },
      { name: '@cf/unspecified/model', properties: [] },
    ];
    const body = (page: number) =>
      json({
        success: true,
        result,
        result_info: {
          count: result.length,
          page,
          per_page: 100,
          total_count: 336,
        },
      });
    expect(parseCatalogPage('cloudflare-workers-ai', body(1), 1)).toMatchObject(
      {
        models: [
          { id: '@cf/paid/model', requiresPaid: true },
          { id: '@cf/free/model', requiresPaid: false },
          { id: '@cf/boolean/model', requiresPaid: true },
          { id: '@cf/unknown/model' },
          { id: '@cf/unspecified/model' },
        ],
        more: true,
        invalid: false,
      },
    );
    expect(parseCatalogPage('cloudflare-workers-ai', body(4), 4).more).toBe(
      false,
    );
    expect(
      parseCatalogPage(
        'openai-compatible',
        json({ data: [{ id: 'other', properties: result[0].properties }] }),
        1,
      ).models,
    ).toEqual([{ id: 'other' }]);
  });
  it.each([
    { page: 2, total_count: 336, per_page: 100 },
    { total_count: -1, per_page: 100 },
    { total_count: '336', per_page: 100 },
    { total_count: 336, per_page: 0 },
    { total_count: 336, per_page: 101 },
    { total_count: 336, per_page: '100' },
  ])(
    'rejects malformed Cloudflare total_count pagination %#',
    (result_info) => {
      expect(() =>
        parseCatalogPage(
          'cloudflare-workers-ai',
          json({ success: true, result: [], result_info }),
          1,
        ),
      ).toThrow('AI_CATALOG_UNAVAILABLE');
    },
  );
  it.each([
    Buffer.from([0xff]),
    Buffer.from('{}'),
    Buffer.from('null'),
    Buffer.alloc(1048577),
  ])('rejects malformed/non-UTF8/envelope/oversized pages %p', (body) => {
    expect(() => parseCatalogPage('openai-compatible', body, 1)).toThrow(
      'AI_CATALOG_UNAVAILABLE',
    );
  });
});
