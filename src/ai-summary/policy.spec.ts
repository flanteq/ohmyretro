import { adapterRequest, SUMMARY_PROMPT_VERSION } from './adapters';
import { HttpException } from '@nestjs/common';
import { testConfig, syntheticAiSummary } from '../../test/config-fixture';
import { stub } from '../../test/test-types';
import { AiCrypto } from './crypto';
import { profileAad, RouteResolver } from './route';
import { AiSummaryError } from './errors';
import {
  commandError,
  errorStatus,
  isPublicErrorCode,
} from '../boards/board-command.types';
import { SecurityExceptionFilter } from '../auth/security-exception.filter';
import * as flags from '../development/flags';
import { validateProviderOverride } from '../../scripts/ai-summary-config.cjs';
import type { AppConfig } from '../config/app-config';
import type { ProfileRow } from './types';

describe('AI summary route policy and compatible safe errors', () => {
  it('binds the actual shared prompt version into semantic route identity', () => {
    const config = testConfig({ ai: { summary: syntheticAiSummary() } }),
      crypto = new AiCrypto(config.ai!.summary);
    const hmac = jest.spyOn(crypto, 'privateHmac');
    const route = new RouteResolver(config, crypto).resolve(
      'owner',
      null,
    ).route;
    const policy = hmac.mock.calls.find(
      ([, purpose]) => purpose === 'config',
    )?.[0] as Record<string, unknown>;
    expect(policy).toMatchObject({ prompt: SUMMARY_PROMPT_VERSION });
    expect(SUMMARY_PROMPT_VERSION).toBe('summary-markdown-v6');
    expect(route.configFingerprint).not.toBe(
      crypto.privateHmac(
        { ...policy, prompt: 'summary-sections-v2' },
        'config',
      ),
    );
  });
  it('hashes bounded CA material for consent identity instead of embedding multi-megabyte PEM data', () => {
    const config = testConfig({ ai: { summary: syntheticAiSummary() } });
    const profiles = Object.fromEntries(
      Array.from({ length: 15 }, (_, i) => [
        `ca${i}`,
        { systemRoots: true, ca: ['synthetic-ca-'.repeat(21000)] },
      ]),
    );
    const first: AppConfig = {
      ...config,
      ai: {
        summary: {
          ...config.ai!.summary,
          trustProfiles: { ...config.ai!.summary.trustProfiles, ...profiles },
        },
      },
    };
    const second: AppConfig = {
      ...first,
      ai: {
        summary: {
          ...first.ai!.summary,
          trustProfiles: {
            ...first.ai!.summary.trustProfiles,
            ca0: { systemRoots: true, ca: ['changed synthetic ca'] },
          },
        },
      },
    };
    const a = new RouteResolver(first, new AiCrypto(first.ai!.summary)),
      b = new RouteResolver(second, new AiCrypto(second.ai!.summary));
    expect(a.resolve('owner', null).route.fingerprint).toHaveLength(64);
    expect(a.resolve('owner', null).route.fingerprint).not.toBe(
      b.resolve('owner', null).route.fingerprint,
    );
  });
  it('ships with source-only quota bypass disabled and with AI disabled by default', () => {
    expect(flags.DEV_BYPASS_SYSTEM_AI_DAILY_QUOTA).toBe(false);
    expect(testConfig().ai!.summary.enabled).toBe(false);
  });
  it('keeps semantic route identity across app mounts and wrapping-only changes', () => {
    const raw = syntheticAiSummary();
    const first = testConfig({ ai: { summary: raw } }),
      second = testConfig({
        app: { basePath: '/tools/retro' },
        ai: {
          summary: {
            ...raw,
            encryption: {
              ...raw.encryption,
              activeKeyId: 'new',
              keys: {
                ...raw.encryption.keys,
                new: Buffer.alloc(32, 8).toString('base64'),
              },
            },
          },
        },
      });
    const a = new RouteResolver(first, new AiCrypto(first.ai!.summary)),
      b = new RouteResolver(second, new AiCrypto(second.ai!.summary));
    expect(a.resolve('owner', null).route.fingerprint).toBe(
      b.resolve('owner', null).route.fingerprint,
    );
    const publicValue = JSON.stringify(
      a.publicRoute(a.resolve('owner', null).route),
    );
    for (const secret of [
      'synthetic-system-key',
      'identityKey',
      'ciphertext',
      'apiTrustProfile',
      'budgetScope',
      'fingerprint',
    ])
      expect(publicValue).not.toContain(secret);
  });
  it.each([
    {
      provider: 'cloudflare-workers-ai' as const,
      model: '@cf/test/model',
      accountId: 'synthetic_admin_account',
      baseUrl:
        'https://api.cloudflare.com/client/v4/accounts/synthetic_admin_account/ai/run',
      privateFragment: 'synthetic_admin_account',
      endpointSuffix: '/@cf/test/model',
    },
    {
      provider: 'openai-compatible' as const,
      model: 'fixture-model',
      baseUrl: 'https://llm.example.invalid/synthetic_admin_tenant/v1',
      privateFragment: 'synthetic_admin_tenant',
      endpointSuffix: '/chat/completions',
    },
  ])(
    'hides only the server $provider path without changing the frozen recipient or route identity',
    ({ privateFragment, endpointSuffix, ...fields }) => {
      const raw = syntheticAiSummary();
      const config = testConfig({
        ai: {
          summary: {
            ...raw,
            default: {
              ...fields,
              auth: raw.default.auth,
              transport: raw.default.transport,
            },
            egress: {
              requireProxy: false,
              rules: [
                {
                  id: 'synthetic-private-path',
                  endpointOrigin: new URL(fields.baseUrl).origin,
                  basePath: '/',
                  allowPublicAddresses: true,
                },
              ],
            },
          },
        },
      });
      const crypto = new AiCrypto(config.ai!.summary);
      const resolver = new RouteResolver(config, crypto);
      const frozen = resolver.resolve('owner', null).route;
      const before = structuredClone(frozen);
      Object.freeze(frozen);
      const projected = resolver.publicRoute(frozen);
      expect(projected.recipient).toEqual({
        origin: new URL(fields.baseUrl).origin,
        basePath: '/',
        downstreamKnown: false,
      });
      expect(projected).toMatchObject({
        source: 'server_default',
        provider: fields.provider,
        model: fields.model,
      });
      const serialized = JSON.stringify(projected);
      expect(serialized).not.toContain(privateFragment);
      expect(serialized).not.toContain('accountId');
      expect(serialized).not.toContain(new URL(fields.baseUrl).pathname);
      projected.recipient.basePath = '/changed-public-copy';
      expect(frozen).toEqual(before);
      expect(resolver.resolve('owner', null).route).toEqual(before);
      expect(
        adapterRequest(frozen, '["cards-counts-v2",[],[],[]]').endpoint.href,
      ).toBe(fields.baseUrl + endpointSuffix);
      if ('accountId' in fields)
        expect(frozen.accountId).toBe(fields.accountId);

      // A personal route remains inspectable in the owner's own profile/consent.
      const personalFields =
        fields.provider === 'cloudflare-workers-ai'
          ? {
              provider: fields.provider,
              model: fields.model,
              accountId: 'synthetic_personal_account',
              authMode: 'bearer',
            }
          : {
              provider: fields.provider,
              model: fields.model,
              baseUrl:
                'https://llm.example.invalid/synthetic_personal_tenant/v1',
              authMode: 'none',
            };
      const override = validateProviderOverride(personalFields);
      const profile: ProfileRow = {
        user_id: 'owner',
        revision: '1',
        credential_generation: '1',
        provider_override: override,
        transport_mode: 'direct',
        secret_envelope:
          override.authMode === 'none'
            ? null
            : crypto.seal(
                { apiKey: 'synthetic-personal-key' },
                profileAad('owner', '1'),
              ),
      };
      const personal = resolver.resolve('owner', profile).route;
      expect(resolver.publicRoute(personal).recipient).toEqual({
        origin: new URL(override.baseUrl).origin,
        basePath: new URL(override.baseUrl).pathname,
        downstreamKnown: false,
      });
      expect(personal.baseUrl).toBe(override.baseUrl);
      expect(JSON.stringify(resolver.publicRoute(personal))).not.toContain(
        privateFragment,
      );
    },
  );
  it('rejects forbidden endpoints and direct mode under the administrator proxy policy', () => {
    const raw = syntheticAiSummary();
    const config = testConfig({
      ai: {
        summary: {
          ...raw,
          default: {
            ...raw.default,
            transport: { ...raw.default.transport, mode: 'global_proxy' },
          },
          egress: { requireProxy: true, rules: raw.egress.rules },
          proxy: {
            type: 'https',
            host: 'proxy.example.invalid',
            port: 8443,
            trustProfile: 'public',
            allowPublicAddresses: true,
          },
        },
      },
    });
    const resolver = new RouteResolver(
      config,
      new AiCrypto(config.ai!.summary),
    );
    expect(() =>
      resolver.resolve('owner', {
        user_id: 'owner',
        revision: '1',
        credential_generation: '1',
        provider_override: null,
        transport_mode: 'direct',
        secret_envelope: null,
      }),
    ).toThrow('AI_TRANSPORT_FORBIDDEN');
    expect(() =>
      resolver.assertEndpoint('https://other.example.invalid/v1'),
    ).toThrow('AI_ENDPOINT_FORBIDDEN');
  });
  it('matches administrator path grants at segment boundaries, including personal Cloudflare account descendants', () => {
    const raw = syntheticAiSummary();
    const config = testConfig({
      ai: {
        summary: {
          ...raw,
          egress: {
            requireProxy: false,
            rules: [
              ...raw.egress.rules,
              {
                id: 'cloudflare',
                endpointOrigin: 'https://api.cloudflare.com',
                basePath: '/client/v4/accounts',
                allowPublicAddresses: true,
              },
            ],
          },
        },
      },
    });
    const resolver = new RouteResolver(
      config,
      new AiCrypto(config.ai!.summary),
    );
    expect(
      resolver.assertEndpoint('https://llm.example.invalid/v1/models'),
    ).toHaveProperty('id', 'fixture');
    expect(() =>
      resolver.assertEndpoint('https://llm.example.invalid/v1evil'),
    ).toThrow('AI_ENDPOINT_FORBIDDEN');
    expect(() =>
      resolver.assertEndpoint('https://llm.example.invalid/v'),
    ).toThrow('AI_ENDPOINT_FORBIDDEN');
    const route = validateProviderOverride({
      provider: 'cloudflare-workers-ai',
      model: '@cf/test/model',
      accountId: 'synthetic_account',
      authMode: 'bearer',
    });
    expect(resolver.assertEndpoint(route.baseUrl)).toHaveProperty(
      'id',
      'cloudflare',
    );
    expect(() =>
      resolver.assertEndpoint(
        'https://other.example.invalid/client/v4/accounts/test',
      ),
    ).toThrow('AI_ENDPOINT_FORBIDDEN');
  });
  it.each([
    ['AI_GUEST_FORBIDDEN', 409],
    ['AI_TRANSPORT_FORBIDDEN', 422],
    ['AI_DISABLED', 503],
    ['AI_PROFILE_VERSION_CONFLICT', 409],
  ])(
    'uses the exact HTTP mapping for %s before generic suffix mapping',
    (code, status) => {
      expect(errorStatus(String(code))).toBe(status);
      expect(isPublicErrorCode(String(code))).toBe(true);
    },
  );
  it('preserves deterministic command rejection and bounded quota metadata through the HTTP filter', () => {
    const commandId = `${Date.now()}:11111111-1111-4111-8111-111111111111`,
      res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const failure = commandError(
      new AiSummaryError('AI_DAILY_QUOTA_EXCEEDED', {
        nextAvailableAt: '2026-11-27T00:00:00.000Z',
        timeZone: 'UTC',
      }),
      commandId,
    );
    const filter = new SecurityExceptionFilter(testConfig());
    filter.catch(
      new HttpException(failure, 429),
      stub({
        getType: () => 'http',
        switchToHttp: () => ({
          getResponse: () => res,
          getRequest: () => ({ originalUrl: '/api/boards/id/ai-summary/jobs' }),
        }),
      }),
    );
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        status: 'rejected',
        retryable: false,
        commandId,
        details: {
          nextAvailableAt: '2026-11-27T00:00:00.000Z',
          timeZone: 'UTC',
        },
      }),
    );
    const disabled = commandError(new AiSummaryError('AI_DISABLED'), commandId);
    expect(disabled).toMatchObject({
      ok: false,
      status: 'rejected',
      retryable: false,
      code: 'AI_DISABLED',
    });
  });
});
