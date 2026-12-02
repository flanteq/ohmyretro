import { adapterHeaders, SUMMARY_PROMPT_VERSION } from './adapters';
import type { AppConfig } from '../config/app-config';
import { createHash } from 'node:crypto';
import {
  DISABLED_AI_SUMMARY,
  type AiSummaryConfig,
} from '../../scripts/ai-summary-config.cjs';
import { AiCrypto } from './crypto';
import { AiSummaryError } from './errors';
import {
  AI_LIMITS,
  type FrozenRoute,
  type ProfileRow,
  type PersonalConnection,
  type PersonalReadiness,
} from './types';
import { transportPolicy } from './transport-policy';

export const profileAad = (
  owner: string,
  generation: string,
  id?: string | null,
) =>
  id
    ? `ai-profile:v2:${owner}:${id}:${generation}`
    : `ai-profile:v1:${owner}:${generation}`;
export const jobAad = (job: string, owner: string, source: string) =>
  `ai-job:v1:${job}:${owner}:${source}`;
export class RouteResolver {
  readonly settings: AiSummaryConfig;
  private readonly trustPolicy: Readonly<
    Record<
      string,
      {
        systemRoots: boolean;
        caFile?: string;
        caHashes: readonly string[];
      }
    >
  >;
  constructor(
    readonly config: AppConfig,
    readonly crypto: AiCrypto,
  ) {
    this.settings = config.ai?.summary ?? DISABLED_AI_SUMMARY;
    this.trustPolicy = Object.fromEntries(
      Object.entries(this.settings.trustProfiles).map(([id, trust]) => [
        id,
        {
          systemRoots: trust.systemRoots,
          ...(trust.caFile ? { caFile: trust.caFile } : {}),
          caHashes: (trust.ca ?? []).map((ca) =>
            createHash('sha256').update(ca).digest('hex'),
          ),
        },
      ]),
    );
  }
  modes(): ('direct' | 'global_proxy')[] {
    return [
      ...(!this.settings.egress.requireProxy ? ['direct' as const] : []),
      ...(this.settings.proxy ? ['global_proxy' as const] : []),
    ];
  }
  assertEndpoint(baseUrl: string) {
    const endpoint = new URL(baseUrl),
      path = endpoint.pathname.replace(/\/$/, '') || '/';
    const grant = this.settings.egress.rules.find((r) => {
      const base = r.basePath.replace(/\/$/, '') || '/';
      return (
        r.endpointOrigin === endpoint.origin &&
        (base === '/' || path === base || path.startsWith(`${base}/`))
      );
    });
    if (!grant || (!grant.allowPublicAddresses && !grant.allowedCidrs.length))
      throw new AiSummaryError('AI_ENDPOINT_FORBIDDEN');
    return grant;
  }
  private personalFields(profile: ProfileRow): PersonalConnection {
    const own = profile.provider_override;
    if (!own) throw new AiSummaryError('AI_CATALOG_NOT_READY');
    return {
      source: 'user_override',
      ...(profile.profile_id ? { profileId: profile.profile_id } : {}),
      provider: own.provider,
      baseUrl: own.baseUrl,
      ...(own.accountId ? { accountId: own.accountId } : {}),
      authMode: own.authMode,
      transportMode: profile.transport_mode,
      apiTrustProfile: 'public',
      profileRevision: profile.revision,
      credentialGeneration: profile.credential_generation,
    };
  }
  private personalCredentials(owner: string, profile: ProfileRow) {
    const own = profile.provider_override;
    if (!own) throw new AiSummaryError('AI_CATALOG_NOT_READY');
    if (own.authMode === 'none') return {};
    try {
      const value = this.crypto.open<{ apiKey: string }>(
        profile.secret_envelope,
        profileAad(owner, profile.credential_generation, profile.profile_id),
      );
      adapterHeaders(own, value.apiKey);
      return { apiKey: value.apiKey };
    } catch {
      throw new AiSummaryError('AI_CREDENTIAL_INVALID');
    }
  }
  private assertPersonalTransport(connection: PersonalConnection) {
    const { proxy } = transportPolicy(
      this.settings,
      connection,
      new URL(connection.baseUrl),
    );
    const api = this.settings.trustProfiles[connection.apiTrustProfile],
      proxyTrust = proxy
        ? this.settings.trustProfiles[proxy.trustProfile]
        : null;
    if (
      !api ||
      (!api.systemRoots && !api.ca?.length) ||
      (proxy &&
        (!proxyTrust || (!proxyTrust.systemRoots && !proxyTrust.ca?.length)))
    )
      throw new AiSummaryError('AI_ROUTE_UNAVAILABLE');
  }
  personalConnection(owner: string, profile: ProfileRow) {
    const credentials = this.personalCredentials(owner, profile);
    const connection = this.personalFields(profile);
    this.assertPersonalTransport(connection);
    return {
      connection,
      credentials: {
        ...credentials,
        ...(connection.transportMode === 'global_proxy'
          ? { proxy: this.settings.proxy }
          : {}),
      },
    };
  }
  personalReadiness(
    owner: string,
    profile: ProfileRow | null,
  ): PersonalReadiness | null {
    if (!profile?.provider_override) return null;
    const modelSelected = !!profile.provider_override.model;
    let credentialsReady = false;
    try {
      this.personalCredentials(owner, profile);
      credentialsReady = true;
    } catch {
      /* Missing/unreadable personal keys are not ready. */
    }
    const base = {
      credentialsReady,
      modelSelected,
      generationRouteReady: false,
      canDiscoverModels: false,
    };
    if (!this.settings.enabled) return { ...base, reason: 'AI_DISABLED' };
    if (!credentialsReady) return { ...base, reason: 'AI_CREDENTIAL_INVALID' };
    try {
      this.assertPersonalTransport(this.personalFields(profile));
    } catch (error) {
      const code =
        error instanceof AiSummaryError
          ? error.message
          : 'AI_ROUTE_UNAVAILABLE';
      const reason: PersonalReadiness['reason'] =
        code === 'AI_ENDPOINT_FORBIDDEN' || code === 'AI_TRANSPORT_FORBIDDEN'
          ? code
          : 'AI_ROUTE_UNAVAILABLE';
      return { ...base, reason };
    }
    return {
      ...base,
      canDiscoverModels: true,
      generationRouteReady: modelSelected,
      reason: modelSelected ? null : 'AI_MODEL_REQUIRED',
    };
  }
  catalogFingerprint(owner: string, connection: PersonalConnection) {
    return this.crypto.privateHmac(
      {
        owner,
        connection: {
          source: connection.source,
          provider: connection.provider,
          baseUrl: connection.baseUrl,
          ...(connection.accountId ? { accountId: connection.accountId } : {}),
          authMode: connection.authMode,
          transportMode: connection.transportMode,
          apiTrustProfile: connection.apiTrustProfile,
          credentialGeneration: connection.credentialGeneration,
          ...(connection.profileId ? { profileId: connection.profileId } : {}),
        },
        proxy: this.settings.proxy,
        trust: this.trustPolicy,
        egress: this.settings.egress,
      },
      'catalog',
    );
  }
  resolve(owner: string, profile: ProfileRow | null, withSecrets = false) {
    const cfg = this.settings,
      override = profile?.provider_override;
    const source = override
      ? ('user_override' as const)
      : ('server_default' as const);
    const original =
      override ??
      (cfg.default
        ? {
            provider: cfg.default.provider,
            model: cfg.default.model,
            baseUrl: cfg.default.baseUrl,
            ...(cfg.default.accountId
              ? { accountId: cfg.default.accountId }
              : {}),
            authMode: cfg.default.auth.mode,
          }
        : null);
    if (!original) throw new AiSummaryError('AI_ROUTE_UNAVAILABLE');
    if (!original.model) throw new AiSummaryError('AI_MODEL_REQUIRED');
    const mode =
      profile?.transport_mode ??
      cfg.default?.transport.mode ??
      (cfg.egress.requireProxy ? 'global_proxy' : 'direct');
    if (!this.modes().includes(mode))
      throw new AiSummaryError('AI_TRANSPORT_FORBIDDEN');
    const grant = this.assertEndpoint(original.baseUrl);
    const requestProfile =
      original.provider === 'openai-compatible'
        ? { tokenParameter: grant.chatTokenParameter }
        : undefined;
    const generation = profile?.credential_generation ?? '0';
    if (
      original.authMode !== 'none' &&
      (override ? !profile?.secret_envelope : !cfg.default?.auth.apiKey)
    )
      throw new AiSummaryError('AI_CREDENTIAL_INVALID');
    if (
      override &&
      original.authMode !== 'none' &&
      !cfg.encryption?.keys[profile.secret_envelope!.keyId]
    )
      throw new AiSummaryError('AI_CREDENTIAL_INVALID');
    const apiTrustProfile = override
      ? 'public'
      : cfg.default!.transport.apiTrustProfile;
    if (!cfg.trustProfiles[apiTrustProfile])
      throw new AiSummaryError('AI_ROUTE_UNAVAILABLE');
    const policy = {
      route: original,
      defaultAuth: override ? null : cfg.default?.auth,
      transport: mode,
      proxy: mode === 'global_proxy' ? cfg.proxy : null,
      trust: this.trustPolicy,
      apiTrustProfile,
      ...(requestProfile ? { requestProfile } : {}),
      grant,
      worker: cfg.worker,
      applicationTimeZone: this.config.app.displayTimeZone,
      limits: AI_LIMITS,
      prompt: SUMMARY_PROMPT_VERSION,
    };
    const configFingerprint = this.crypto.privateHmac(policy, 'config');
    const fingerprint = this.crypto.privateHmac(
      {
        configFingerprint,
        owner: override ? owner : null,
        profileRevision: profile?.revision ?? '0',
        generation,
      },
      'route',
    );
    const budgetScope = this.crypto.privateHmac(
      override
        ? {
            owner,
            generation,
            provider: original.provider,
            url: original.baseUrl,
          }
        : {
            provider: original.provider,
            url: original.baseUrl,
            auth: cfg.default?.auth,
          },
      'budget',
    );
    const route: FrozenRoute = {
      ...original,
      model: original.model,
      source,
      transportMode: mode,
      apiTrustProfile,
      ...(requestProfile ? { requestProfile } : {}),
      ...(mode === 'global_proxy' ? { proxyLabel: 'Прокси сервера' } : {}),
      credentialGeneration: generation,
      profileRevision: profile?.revision ?? '0',
      budgetScope,
      fingerprint,
      configFingerprint,
      limits: {
        ...AI_LIMITS,
        attemptTimeoutSeconds: cfg.worker.attemptTimeoutSeconds,
      },
    };
    const credentials: { apiKey?: string; proxy?: unknown } = {};
    if (withSecrets) {
      if (original.authMode !== 'none')
        credentials.apiKey = override
          ? this.crypto.open<{ apiKey: string }>(
              profile.secret_envelope,
              profileAad(owner, generation, profile.profile_id),
            ).apiKey
          : cfg.default!.auth.apiKey;
      if (mode === 'global_proxy') credentials.proxy = cfg.proxy;
    }
    return { route, credentials };
  }
  publicRoute(route: FrozenRoute) {
    const url = new URL(route.baseUrl);
    return {
      source: route.source,
      provider: route.provider,
      model: route.model,
      recipient: {
        origin: url.origin,
        basePath: route.source === 'server_default' ? '/' : url.pathname,
        downstreamKnown: false,
      },
      transportMode: route.transportMode,
      ...(route.proxyLabel ? { proxyLabel: route.proxyLabel } : {}),
      credentialGeneration: route.credentialGeneration,
      authMode: route.authMode,
      ...(route.requestProfile ? { requestProfile: route.requestProfile } : {}),
    };
  }
}
