import { randomBytes } from 'node:crypto';
import {
  DISABLED_AI_SUMMARY,
  normalizeAiSummaryConfig,
  validateProviderOverride,
} from '../../scripts/ai-summary-config.cjs';
import { validateConfig } from '../../scripts/app-config.cjs';

const key = randomBytes(32).toString('base64');
const encryption = {
  activeKeyId: 'k1',
  keys: { k1: key },
  identityKey: randomBytes(32).toString('base64'),
};
const base = () => ({
  version: 1,
  app: { publicOrigins: ['https://retro.example.invalid'] },
  database: {
    host: 'db',
    name: 'retro_ai_config_test',
    user: 'postgres',
    password: '',
  },
  auth: { jwtSecret: 'synthetic-not-production' },
});
const route = {
  provider: 'openai-compatible',
  model: 'local-model',
  baseUrl: 'http://model:11434/v1',
  auth: { mode: 'none' },
};

describe('AI Summary config fail-closed startup', () => {
  it('keeps legacy installations disabled without a key, route or environment override', () => {
    const old = process.env.DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA;
    process.env.DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA = 'true';
    try {
      expect(validateConfig(base()).ai?.summary).toEqual(DISABLED_AI_SUMMARY);
    } finally {
      if (old === undefined)
        delete process.env.DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA;
      else process.env.DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA = old;
    }
  });

  it('normalizes an explicit installation with no implicit egress permission', () => {
    const config = validateConfig({
      ...base(),
      ai: { summary: { enabled: true, encryption, default: route } },
    });
    expect(config.ai?.summary.default?.baseUrl).toBe('http://model:11434/v1');
    expect(config.ai?.summary.egress.rules).toEqual([]);
    expect(Object.isFrozen(config.ai?.summary.encryption?.keys)).toBe(true);
    expect(Object.isFrozen(config.ai?.summary.worker)).toBe(true);
    expect(config.ai?.summary.quotas.systemDailyLimit).toBe(1);
    expect(Object.isFrozen(config.ai?.summary.quotas)).toBe(true);
  });

  it.each([1, 3, 1000])(
    'accepts a bounded integer system daily limit %s',
    (limit) => {
      expect(
        normalizeAiSummaryConfig({ quotas: { systemDailyLimit: limit } })
          .quotas,
      ).toEqual({ systemDailyLimit: limit });
    },
  );

  it.each([0, -1, 1001, 1.5, '2', null, true, NaN, Infinity])(
    'rejects malformed system daily limits %s',
    (limit) => {
      expect(() =>
        normalizeAiSummaryConfig({ quotas: { systemDailyLimit: limit } }),
      ).toThrow('CONFIG_INVALID ai.summary.quotas.systemDailyLimit');
    },
  );

  it('defaults only omitted quota fields and rejects unknown or malformed objects', () => {
    expect(
      normalizeAiSummaryConfig({ quotas: {} }).quotas.systemDailyLimit,
    ).toBe(1);
    expect(DISABLED_AI_SUMMARY.quotas.systemDailyLimit).toBe(1);
    for (const quotas of [null, [], 2, { unlimited: true }])
      expect(() => normalizeAiSummaryConfig({ quotas })).toThrow(
        /^CONFIG_(?:INVALID|UNKNOWN_KEY) ai\.summary\.quotas/,
      );
  });

  it.each([
    { enabled: true },
    { enabled: 'true' },
    { dailyGenerations: 2 },
    { development: { bypassQuota: true } },
    { encryption: { ...encryption, activeKeyId: 'missing' } },
    { encryption: { ...encryption, identityKey: 'not-base64' } },
    { encryption: { ...encryption, keys: { k1: key + '\n' } } },
    {
      encryption: {
        ...encryption,
        keys: Object.fromEntries(
          Array.from({ length: 9 }, (_, i) => [`k${i}`, key]),
        ),
      },
    },
    { worker: { maxAttempts: 999 } },
    { worker: { attemptTimeoutSeconds: 601 } },
    { worker: { attemptTimeoutSeconds: 0 } },
    { enabled: true, encryption, egress: { requireProxy: true } },
    {
      proxy: {
        type: 'https',
        host: 'proxy.invalid',
        port: 443,
        rejectUnauthorized: false,
      },
    },
    {
      egress: {
        rules: [
          {
            id: 'a',
            endpointOrigin: 'http://local/v1',
            basePath: '/',
            allowedCidrs: ['127.0.0.1/32'],
          },
        ],
      },
    },
    {
      egress: {
        rules: [
          {
            id: 'a',
            endpointOrigin: 'http://local',
            basePath: '/v1/../private',
            allowedCidrs: ['127.0.0.1/32'],
          },
        ],
      },
    },
    {
      egress: {
        rules: [
          {
            id: 'a',
            endpointOrigin: 'http://local',
            allowedCidrs: ['10.0.0.0/33'],
          },
        ],
      },
    },
  ])(
    'rejects invalid configured settings without printing their values',
    (input) => {
      expect(() => normalizeAiSummaryConfig(input)).toThrow(
        /^CONFIG_(?:INVALID|UNKNOWN_KEY) ai\.summary/,
      );
    },
  );

  it('requires explicit transport and egress rules without personal proxy overrides', () => {
    const config = normalizeAiSummaryConfig({
      enabled: true,
      encryption,
      proxy: {
        type: 'socks5',
        host: 'corporate-proxy',
        port: 1080,
        auth: { username: 'synthetic', password: 'secret' },
        allowedCidrs: ['10.0.0.8/32'],
        allowInsecureAuth: true,
      },
      egress: {
        requireProxy: true,
        rules: [
          {
            id: 'local',
            endpointOrigin: 'http://model:11434',
            basePath: '/v1',
            allowedCidrs: ['10.0.0.5/32'],
          },
        ],
      },
      default: route,
    });
    expect(config.default?.transport.mode).toBe('global_proxy');
    expect(config.proxy?.auth?.username).toBe('synthetic');
    expect(config.egress.rules[0].allowPublicAddresses).toBe(false);
    expect(() =>
      validateProviderOverride({ ...route, proxy: 'http://mine' }),
    ).toThrow();
  });

  it('requires a separate proxy grant and explicit permission for plaintext credentials', () => {
    const proxy = {
      type: 'http',
      host: 'proxy.invalid',
      port: 8080,
      auth: { username: 'synthetic', password: 'synthetic-password' },
    };
    const settings = { enabled: true, encryption, proxy };
    const invalid = [
      settings,
      { ...settings, proxy: { ...proxy, allowPublicAddresses: true } },
      { ...settings, proxy: { ...proxy, allowedCidrs: ['10.0.0.8/32'] } },
      {
        ...settings,
        proxy: {
          ...proxy,
          allowPublicAddresses: true,
          allowInsecureAuth: true,
        },
      },
      { ...settings, proxy: { ...proxy, allowedCidrs: ['::/129'] } },
    ];
    for (const input of invalid)
      expect(() => normalizeAiSummaryConfig(input)).toThrow(
        /^CONFIG_INVALID ai\.summary\.proxy/,
      );
    const accepted = normalizeAiSummaryConfig({
      ...settings,
      proxy: {
        ...proxy,
        allowedCidrs: ['10.0.0.8/32'],
        allowInsecureAuth: true,
      },
    });
    expect(accepted.proxy?.allowedCidrs).toEqual(['10.0.0.8/32']);
    expect(accepted.proxy?.allowPublicAddresses).toBe(false);
    expect(
      normalizeAiSummaryConfig({
        ...settings,
        proxy: { ...proxy, type: 'https', allowPublicAddresses: true },
      }).proxy?.allowInsecureAuth,
    ).toBe(false);
    expect(() => normalizeAiSummaryConfig({ proxy })).not.toThrow();
  });

  it('validates proxy credentials for the selected wire protocol in UTF-8 bytes', () => {
    const proxy = {
      type: 'socks5',
      host: 'proxy.invalid',
      port: 1080,
      auth: { username: 'ю'.repeat(127) + 'a', password: 'p' },
    };
    expect(normalizeAiSummaryConfig({ proxy }).proxy?.auth?.username).toBe(
      proxy.auth.username,
    );
    expect(() =>
      normalizeAiSummaryConfig({
        proxy: { ...proxy, auth: { username: 'ю'.repeat(128), password: 'p' } },
      }),
    ).toThrow(/^CONFIG_INVALID ai\.summary\.proxy\.auth\.username/);
    expect(() =>
      normalizeAiSummaryConfig({
        proxy: { ...proxy, auth: { username: 'u', password: 'ю'.repeat(128) } },
      }),
    ).toThrow(/^CONFIG_INVALID ai\.summary\.proxy\.auth\.password/);
    expect(() =>
      normalizeAiSummaryConfig({
        proxy: { ...proxy, auth: { username: 'u', password: '' } },
      }),
    ).toThrow(/^CONFIG_INVALID ai\.summary\.proxy\.auth\.password/);
    expect(() =>
      normalizeAiSummaryConfig({
        proxy: {
          ...proxy,
          type: 'http',
          auth: { username: 'u:other', password: 'p' },
        },
      }),
    ).toThrow(/^CONFIG_INVALID ai\.summary\.proxy\.auth\.username/);
  });

  it('binds an explicit chat token parameter to the admin route rule without arbitrary payload fields', () => {
    const rule = {
      id: 'api',
      endpointOrigin: 'https://model.invalid',
      basePath: '/v1',
      allowPublicAddresses: true,
    };
    expect(
      normalizeAiSummaryConfig({ egress: { rules: [rule] } }).egress.rules[0]
        .chatTokenParameter,
    ).toBe('max_tokens');
    expect(
      normalizeAiSummaryConfig({
        egress: {
          rules: [{ ...rule, chatTokenParameter: 'max_completion_tokens' }],
        },
      }).egress.rules[0].chatTokenParameter,
    ).toBe('max_completion_tokens');
    for (const extra of [
      { chatTokenParameter: 'unbounded' },
      { chatTokenParameter: null },
      { headers: { Authorization: 'forbidden' } },
    ])
      expect(() =>
        normalizeAiSummaryConfig({
          egress: { rules: [{ ...rule, ...extra }] },
        }),
      ).toThrow(/^CONFIG_(?:INVALID|UNKNOWN_KEY) ai\.summary\.egress/);
  });

  it('preflights configured CA only when enabled and never disables verification', () => {
    const resolveCa = jest.fn(() => ['synthetic-certificate']);
    const settings = {
      trustProfiles: {
        public: { systemRoots: true },
        corporate: { caFile: 'company.pem' },
      },
    };
    normalizeAiSummaryConfig(settings, { resolveCa });
    expect(resolveCa).not.toHaveBeenCalled();
    const config = normalizeAiSummaryConfig(
      { ...settings, enabled: true, encryption },
      { resolveCa, systemRoots: ['system-root'] },
    );
    expect(resolveCa).toHaveBeenCalledWith(
      'company.pem',
      'ai.summary.trustProfiles.corporate',
    );
    expect(config.trustProfiles.corporate.ca).toEqual([
      'synthetic-certificate',
    ]);
    expect(() =>
      normalizeAiSummaryConfig({
        trustProfiles: { public: { caFile: '../escape.pem' } },
      }),
    ).toThrow();
  });

  it('shares strict provider fields for stored overrides, without keys or arbitrary headers', () => {
    expect(
      validateProviderOverride({
        provider: 'openai-compatible',
        model: 'local',
        baseUrl: 'http://model:11434/v1/',
        authMode: 'none',
      }).baseUrl,
    ).toBe('http://model:11434/v1');
    expect(
      validateProviderOverride({
        provider: 'cloudflare-workers-ai',
        model: '@cf/model',
        accountId: 'account',
        authMode: 'bearer',
      }).baseUrl,
    ).toBe('https://api.cloudflare.com/client/v4/accounts/account/ai/run');
    for (const bad of [
      {
        provider: 'anthropic',
        model: 'm',
        baseUrl: 'https://model.invalid',
        authMode: 'none',
      },
      {
        provider: 'openai-compatible',
        model: 'm',
        baseUrl: 'https://u:p@model.invalid',
        authMode: 'bearer',
      },
      {
        provider: 'openai-compatible',
        model: 'm',
        baseUrl: 'https://model.invalid/v1/../private',
        authMode: 'bearer',
      },
      {
        provider: 'openai-compatible',
        model: 'm',
        baseUrl: 'https://model.invalid/v1?secret=x',
        authMode: 'bearer',
      },
      ...[
        'https://model.invalid/v1?',
        'https://model.invalid/v1#',
        'https:///model.invalid/v1',
        'https:////model.invalid/v1',
        'https://@model.invalid/v1',
      ].map((baseUrl) => ({
        provider: 'openai-compatible',
        model: 'm',
        baseUrl,
        authMode: 'bearer',
      })),
      {
        provider: 'openai-compatible',
        model: 'm',
        baseUrl: 'https://model.invalid',
        authMode: 'bearer',
        apiKey: 'not-a-field',
      },
    ])
      expect(() => validateProviderOverride(bad)).toThrow();
  });
});
