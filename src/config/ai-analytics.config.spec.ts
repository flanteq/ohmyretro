import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, validateConfig } from '../../scripts/app-config.cjs';

const base = {
  version: 1,
  app: { publicOrigins: ['https://retro.example.invalid'] },
  database: { host: 'db', name: 'retro_test', user: 'test', password: '' },
  auth: { jwtSecret: 'synthetic-only' },
};
const proxy = {
  type: 'https',
  host: 'proxy.example.invalid',
  port: 3128,
  allowedCidrs: ['192.0.2.0/24'],
};
const legacyProxy = {
  ...proxy,
  host: 'old-proxy.example.invalid',
  auth: { username: 'test-user', password: 'synthetic-secret-canary' },
};
const route = {
  provider: 'openai-compatible',
  model: 'test-embedding-model',
  baseUrl: 'https://models.example.invalid/v1',
  auth: { mode: 'none' },
};

describe('AI Analytics configuration', () => {
  it('disables analytics by default and gives embedding its own daily limit', () => {
    expect(validateConfig(base).ai?.analytics?.enabled).toBe(false);
    const config = validateConfig({
      ...base,
      ai: {
        summary: { quotas: { systemDailyLimit: 7 } },
        analytics: {
          enabled: true,
          embedding: { default: route, quotas: { systemDailyLimit: 3 } },
        },
      },
    });
    expect(config.ai?.summary.quotas.systemDailyLimit).toBe(7);
    expect(config.ai?.analytics?.embedding.quotas.systemDailyLimit).toBe(3);
    expect(config.ai?.analytics?.embedding.default?.model).toBe(route.model);
    expect(config.ai?.analytics?.egress.requireProxy).toBe(false);
  });

  it('keeps Cloudflare embedding support scoped to named profiles', () => {
    expect(() =>
      validateConfig({
        ...base,
        ai: {
          analytics: {
            enabled: true,
            embedding: {
              default: {
                provider: 'cloudflare-workers-ai',
                accountId: 'synthetic-own',
                model: '@cf/vendor/embedding',
                auth: { mode: 'bearer', apiKey: 'synthetic-key' },
              },
            },
          },
        },
      }),
    ).toThrow('CONFIG_INVALID ai.analytics.embedding.default.provider');
  });

  it('uses the entire new proxy configuration without inheriting legacy credentials', () => {
    const config = validateConfig({
      ...base,
      integrations: { proxy },
      ai: {
        summary: { proxy: legacyProxy, default: route },
        analytics: {
          enabled: true,
          embedding: { default: route },
          egress: { requireProxy: true },
        },
      },
    });
    expect(config.integrations?.proxy?.host).toBe(proxy.host);
    expect(config.ai?.summary.proxy).toEqual(config.integrations?.proxy);
    expect(config.ai?.analytics?.proxy).toEqual(config.integrations?.proxy);
    expect(config.ai?.analytics?.proxy?.auth).toBeUndefined();
    expect(config.ai?.summary.default?.transport.mode).toBe('direct');
    expect(config.ai?.analytics?.embedding.default?.transport.mode).toBe(
      'global_proxy',
    );
  });

  it('retains the legacy proxy with a fixed warning once when loading real files', () => {
    const directory = mkdtempSync(join(tmpdir(), 'retro-analytics-config-'));
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const file = join(directory, 'config.yml');
    try {
      writeFileSync(
        file,
        JSON.stringify({ ...base, ai: { summary: { proxy: legacyProxy } } }),
      );
      expect(loadConfig(file).ai?.summary.proxy?.host).toBe(legacyProxy.host);
      expect(loadConfig(file).ai?.analytics?.proxy?.host).toBe(
        legacyProxy.host,
      );
      expect(warn.mock.calls).toEqual([
        [
          '[WARN] ai.summary.proxy is deprecated. Move the proxy configuration to integrations.proxy.',
        ],
      ]);
    } finally {
      warn.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not fall back to the legacy proxy when the shared setting is null', () => {
    expect(() =>
      validateConfig({
        ...base,
        integrations: { proxy: null },
        ai: {
          summary: { proxy: legacyProxy },
          analytics: { enabled: true, egress: { requireProxy: true } },
        },
      }),
    ).toThrow('CONFIG_INVALID integrations.proxy');
  });

  it('makes a system summary route opt in and rejects non-boolean choices', () => {
    const settings = (allowForAnalytics?: unknown) => ({
      ...base,
      ai: { summary: { default: { ...route, allowForAnalytics } } },
    });
    expect(
      validateConfig(settings()).ai?.summary.default?.allowForAnalytics,
    ).not.toBe(true);
    expect(
      validateConfig(settings(true)).ai?.summary.default?.allowForAnalytics,
    ).toBe(true);
    expect(() => validateConfig(settings('true'))).toThrow(
      'CONFIG_INVALID ai.summary.default.allowForAnalytics',
    );
  });
});
